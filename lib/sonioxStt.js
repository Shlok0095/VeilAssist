// Copyright (c) 2026 VeilAssist. All rights reserved.
// Soniox real-time WebSocket STT (stt-rt). Protocol handling follows Natively's SonioxStreamingSTT.

const { filterTranscript } = require('./localStt/hallucinationFilter')
const { resampleToF32, TARGET_RATE } = require('./localStt/audioResampler')
const { f32ToLinear16, MIN_SEND_BYTES } = require('./sttAudioUtils')
const { waitForFinalAfterNotify } = require('./sttFlushUtils')
const { SONIOX_MAX_ENDPOINT_DELAY_MS, ASK_FLUSH_WAIT_MS } = require('./sttConversationalHold.cjs')
const { runsByVoice, shouldDiarize } = require('./sttDiarization.cjs')
const { createReconnector, sonioxCloseAction, MAX_BUFFERED_CHUNKS } = require('./sttReconnect.cjs')
const { getSttContextTerms } = require('./sttContextTerms.cjs')

const WS_URL = 'wss://stt-rt.soniox.com/transcribe-websocket'
const DEFAULT_MODEL = 'stt-rt-v5'
/** Soniox closes a connection with no audio for a while; a keepalive frame holds it open (Natively: every 5 s). */
const KEEPALIVE_MS = 5000

/**
 * Soniox end-of-turn markers arrive as tokens, not as stream events:
 *   `<end>`  endpoint detection fired (the speaker finished a turn)
 *   `<fin>`  the answer to a manual `{type:"finalize"}`
 * Sending an EMPTY frame is a different thing: it ends the whole audio stream, the server finishes and closes the
 * socket. It is used on stop only, never as a per-utterance flush.
 */
const MARK_END = '<end>'
const MARK_FIN = '<fin>'

class SonioxChannel {
  constructor(channel, getConfig, onFinal) {
    this.channel = channel
    this.getConfig = getConfig
    this.onFinal = onFinal
    this.ws = null
    this.enabled = false
    /** Socket open and config frame sent. */
    this.active = false
    this.connecting = null
    this.configured = false
    this.pendingPcm = []
    this.pendingBytes = 0
    this.inputSampleRate = TARGET_RATE
    this.finalText = ''
    this.lastFinalAt = 0
    /** Time of the last token of any kind: lets an Ask flush tell an idle channel from one mid-sentence. */
    this.lastActivityAt = 0
    this.lastAudioSentAt = 0
    this.lastServerErrorCode = null
    /** @type {Array<{ text: string, speaker?: unknown }>} */
    this.finalTokens = []
    this.nonFinalText = ''
    this.retrying = false
    this.keepalive = null
    this.holdTimer = null
    this.holdMs = SONIOX_MAX_ENDPOINT_DELAY_MS + 2000
    this._forceFlushTimer = null
    this.reconnector = createReconnector({
      connect: () => void this.reconnectNow(),
      onTerminal: (e) => console.error(`[soniox:${channel}] giving up: ${e?.message || e}`),
    })
  }

  start() {
    this.enabled = true
    this.reconnector.enable()
  }

  buildConfigFrame(cfg) {
    const diarize = cfg.diarize === true && shouldDiarize(this.channel, { remoteFlag: true, roomSpeakers: false })
    const terms = cfg.terms || []
    return {
      api_key: cfg.apiKey,
      model: cfg.model || DEFAULT_MODEL,
      audio_format: 'pcm_s16le',
      sample_rate: TARGET_RATE,
      num_channels: 1,
      enable_endpoint_detection: true,
      // Patient semantic endpoint (scenario questions with mid-sentence pauses).
      max_endpoint_delay_ms: SONIOX_MAX_ENDPOINT_DELAY_MS,
      endpoint_latency_adjustment_level: 0,
      endpoint_sensitivity: 0.0,
      language_hints: cfg.languageHints || ['en'],
      ...(diarize ? { enable_speaker_diarization: true } : {}),
      // Names and jargon (Natively: config.context.terms).
      ...(terms.length ? { context: { terms } } : {}),
    }
  }

  async connect() {
    if (this.connecting) return this.connecting
    if (this.active) return
    const cfg = this.getConfig()
    if (!cfg?.apiKey) throw new Error('Soniox API key missing')
    const WebSocketImpl = globalThis.WebSocket
    if (!WebSocketImpl) throw new Error('WebSocket unavailable in main process')

    this.connecting = new Promise((resolve, reject) => {
      const ws = new WebSocketImpl(WS_URL)
      this.ws = ws
      let settled = false
      let opened = false
      const fail = (err) => {
        if (settled) return
        settled = true
        this.connecting = null
        reject(err instanceof Error ? err : new Error(String(err || 'Soniox WebSocket error')))
      }
      ws.addEventListener('open', () => {
        if (settled || ws !== this.ws) return
        if (!this.enabled) {
          try {
            ws.close()
          } catch {}
          fail(new Error('Soniox stopped while connecting'))
          return
        }
        try {
          ws.send(JSON.stringify(this.buildConfigFrame(cfg)))
        } catch (e) {
          fail(e)
          return
        }
        settled = true
        opened = true
        this.lastServerErrorCode = null
        this.lastAudioSentAt = 0
        this.active = true
        this.configured = true
        this.retrying = false
        this.connecting = null
        this.reconnector.connected()
        this.startKeepalive()
        this.flushSend()
        resolve()
      })
      ws.addEventListener('message', (evt) => {
        if (ws !== this.ws) return
        try {
          this.handleMessage(JSON.parse(String(evt.data || '{}')))
        } catch {}
      })
      ws.addEventListener('error', () => {
        if (!settled) fail(new Error('Soniox WebSocket error'))
      })
      ws.addEventListener('close', (ev) => {
        if (ws !== this.ws) return
        this.ws = null
        this.active = false
        this.configured = false
        this.connecting = null
        this.clearKeepalive()
        this.reconnector.disconnected()
        if (!settled) fail(new Error(`Soniox WebSocket closed (${ev?.code || 'unknown'})`))
        // Held text for an endpoint that can no longer arrive is released now, not on the next utterance.
        try {
          this.emitHeld()
        } catch {}
        const action = sonioxCloseAction(this.enabled, ev?.code ?? 1006, this.lastServerErrorCode)
        if (action === 'backoff') {
          if (opened || this.retrying) {
            const delay = this.reconnector.schedule(`closed ${ev?.code || ''}`.trim())
            if (delay != null) console.warn(`[soniox:${this.channel}] socket closed (${ev?.code || 'unknown'}); reconnecting in ${delay} ms`)
          }
        } else if (action === 'lazy') {
          console.warn(`[soniox:${this.channel}] server closed an idle session (408); reconnecting on the next audio`)
        } else if (action === 'inactive' && this.enabled && this.lastServerErrorCode != null) {
          // A server error that retrying cannot fix (bad key, bad request).
          console.error(`[soniox:${this.channel}] closed on server error ${this.lastServerErrorCode}; not reconnecting`)
          this.reconnector.disable()
        }
      })
    })
    return this.connecting
  }

  async reconnectNow() {
    if (!this.enabled || this.active || this.connecting) return
    this.retrying = true
    try {
      await this.connect()
    } catch (e) {
      console.warn(`[soniox:${this.channel}] reconnect failed:`, e?.message || e)
    }
  }

  /** One Soniox socket message; separate from the socket wiring so tests can drive it. */
  handleMessage(msg) {
    if (msg?.error_code) {
      this.lastServerErrorCode = Number(msg.error_code) || null
      console.warn(`[soniox:${this.channel}]`, msg.error_message || msg.error_code)
      return
    }
    if (Array.isArray(msg?.tokens)) {
      let endpointSeen = false
      let finSeen = false
      let nonFinal = ''
      for (const token of msg.tokens) {
        if (!token?.text) continue
        if (token.text === MARK_FIN) {
          finSeen = true
          continue
        }
        if (token.text === MARK_END) {
          endpointSeen = true
          continue
        }
        this.lastActivityAt = Date.now()
        if (token.is_final) {
          this.finalText += token.text
          this.finalTokens.push({ text: token.text, speaker: token.speaker ?? token.speaker_id ?? token.speakerId })
        } else {
          nonFinal += token.text
        }
      }
      this.nonFinalText = nonFinal
      if (endpointSeen || finSeen) {
        this.emitHeld()
      } else if (this.finalText || nonFinal) {
        // Live partial: everything finalized so far in this turn plus the still-moving tail.
        const preview = filterTranscript(`${this.finalText}${nonFinal}`.replace(/\s+/g, ' ').trim()) || ''
        this.armHoldTimer()
        if (preview) this.onFinal(preview, false)
      }
    }
    if (msg?.finished) this.emitHeld()
  }

  /** Emit the turn collected so far as final text (by voice when diarizing). */
  emitHeld() {
    this.clearHoldTimer()
    const text = (this.finalText || this.nonFinalText).trim()
    const tokens = this.finalTokens
    this.finalText = ''
    this.finalTokens = []
    this.nonFinalText = ''
    const cleaned = filterTranscript(text) || ''
    if (!cleaned) return
    this.lastFinalAt = Date.now()
    const runs = runsByVoice(
      tokens,
      (p) => p.text,
      (p) => p.speaker,
    )
    if (runs.length) {
      for (const run of runs) {
        const piece = filterTranscript(run.text) || String(run.text || '').trim()
        if (!piece) continue
        let speaker
        if (run.speakerId) {
          const n = Number(String(run.speakerId).replace(/^speaker_/i, ''))
          if (Number.isFinite(n) && n >= 1) speaker = n - 1
        }
        this.onFinal(piece, true, speaker != null ? { speaker } : undefined)
      }
      return
    }
    this.onFinal(cleaned, true)
  }

  hasPending() {
    return !!this.finalText.trim() || !!this.nonFinalText.trim()
  }

  clearHoldTimer() {
    if (this.holdTimer) clearTimeout(this.holdTimer)
    this.holdTimer = null
  }

  /** `<end>` is driven by the audio clock; if audio stops reaching Soniox the held turn is released on the wall clock. */
  armHoldTimer() {
    this.clearHoldTimer()
    if (!this.hasPending()) return
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null
      try {
        this.emitHeld()
      } catch {}
    }, this.holdMs)
    this.holdTimer?.unref?.()
  }

  startKeepalive() {
    this.clearKeepalive()
    this.keepalive = setInterval(() => {
      try {
        if (this.ws?.readyState === 1 && Date.now() - this.lastAudioSentAt > KEEPALIVE_MS - 1000) {
          this.ws.send(JSON.stringify({ type: 'keepalive' }))
        }
      } catch {}
    }, KEEPALIVE_MS)
    this.keepalive?.unref?.()
  }

  clearKeepalive() {
    if (this.keepalive) clearInterval(this.keepalive)
    this.keepalive = null
  }

  write(pcm, sampleRate = TARGET_RATE) {
    if (!this.enabled || !pcm?.byteLength) return
    if (sampleRate > 0) this.inputSampleRate = sampleRate
    const f32 = resampleToF32(pcm, this.inputSampleRate)
    const lin = f32ToLinear16(f32)
    this.pendingPcm.push(lin)
    this.pendingBytes += lin.length
    while (this.pendingPcm.length > MAX_BUFFERED_CHUNKS) this.pendingBytes -= this.pendingPcm.shift().length
    if (!this.active || !this.configured) {
      if (!this.connecting && !this.reconnector.pending) {
        if (this.reconnector.enabled || this.reconnector.reviveIfDue({ isConnecting: !!this.connecting, hasSocket: !!this.ws })) {
          void this.reconnectNow()
        }
      }
      return
    }
    if (this.pendingBytes >= MIN_SEND_BYTES) this.flushSend()
  }

  flushSend() {
    if (!this.ws || this.ws.readyState !== 1 || !this.configured || !this.pendingPcm.length) return
    const buf = Buffer.concat(this.pendingPcm)
    this.pendingPcm = []
    this.pendingBytes = 0
    try {
      this.ws.send(buf)
      this.lastAudioSentAt = Date.now()
    } catch (e) {
      console.warn(`[soniox:${this.channel}] send failed:`, e?.message || e)
    }
  }

  /** Local VAD saw the speaker stop. Only pushes the audio out: Soniox's own endpointing owns the turn boundary. */
  notifySpeechEnded() {
    this.flushSend()
  }

  /** Ask / explicit flush: a manual finalize makes Soniox finalize every pending token and answer with `<fin>`. */
  forceFinalize() {
    this.flushSend()
    try {
      if (this.ws?.readyState === 1 && this.configured) this.ws.send(JSON.stringify({ type: 'finalize' }))
    } catch {}
    if (this._forceFlushTimer) clearTimeout(this._forceFlushTimer)
    this._forceFlushTimer = setTimeout(() => {
      this._forceFlushTimer = null
      try {
        this.emitHeld()
      } catch {}
    }, 700)
    this._forceFlushTimer?.unref?.()
  }

  async flushAndWait(timeoutMs = ASK_FLUSH_WAIT_MS) {
    return waitForFinalAfterNotify({
      notify: () => this.forceFinalize(),
      getLastFinalAt: () => this.lastFinalAt,
      getActivityAt: () => this.lastActivityAt,
      // Finalized tokens still waiting for the end-of-turn marker count as pending.
      hasPending: () => this.hasPending() || (this.lastActivityAt > 0 && Date.now() - this.lastActivityAt < 1500),
      timeoutMs,
    })
  }

  stop() {
    this.enabled = false
    this.reconnector.disable()
    this.retrying = false
    this.clearKeepalive()
    this.flushSend()
    this.emitHeld()
    this.clearHoldTimer()
    if (this._forceFlushTimer) {
      clearTimeout(this._forceFlushTimer)
      this._forceFlushTimer = null
    }
    const ws = this.ws
    this.ws = null
    try {
      // The empty frame ends the audio stream (stop only).
      if (ws?.readyState === 1 && this.configured) ws.send('')
    } catch {}
    try {
      ws?.close?.()
    } catch {}
    this.active = false
    this.configured = false
    this.connecting = null
    this.pendingPcm = []
    this.pendingBytes = 0
  }
}

/** @type {Record<string, SonioxChannel>} */
const channels = {}
let transcriptCallback = null
let storeGet = null

function languageHintsFromStore(get) {
  const { resolveListenLanguage } = require('./listenLanguages.cjs')
  const res = resolveListenLanguage(get('micListenLanguage') || 'en', 'soniox')
  if (res.supported && Array.isArray(res.code) && res.code.length) return res.code
  if (res.supported && typeof res.code === 'string' && res.code) return [res.code]
  return ['en']
}

function getConfig() {
  if (!storeGet) return null
  const apiKey = storeGet('sonioxKey')
  if (!apiKey) return null
  return {
    apiKey,
    model: storeGet('sonioxModel') || DEFAULT_MODEL,
    languageHints: languageHintsFromStore(storeGet),
    diarize: storeGet('speakerDiarizationEnabled') === true,
    terms: getSttContextTerms(storeGet),
  }
}

function setTranscriptCallback(cb) {
  transcriptCallback = typeof cb === 'function' ? cb : null
}

function setStoreGetter(get) {
  storeGet = typeof get === 'function' ? get : null
}

function createChannel(key) {
  const inst = new SonioxChannel(key, getConfig, (text, isFinal = true, meta = {}) => {
    if (transcriptCallback) {
      transcriptCallback({
        channel: key,
        text,
        isFinal: isFinal !== false,
        ...(meta?.speaker != null ? { speaker: meta.speaker } : {}),
      })
    }
  })
  inst.start()
  channels[key] = inst
  return inst
}

async function ensureChannel(ch) {
  const key = ch === 'sys' ? 'sys' : 'mic'
  const inst = channels[key] || createChannel(key)
  if (!inst.active) await inst.connect()
  return inst
}

async function startListening() {
  const cfg = getConfig()
  if (!cfg?.apiKey) return { ok: false, error: 'No Soniox API key configured' }
  try {
    await ensureChannel('mic')
    return { ok: true, sttKind: 'soniox_streaming' }
  } catch (e) {
    try {
      channels.mic?.stop()
    } catch {}
    delete channels.mic
    return { ok: false, error: e?.message || String(e) }
  }
}

async function writeChunk(channel, pcm, sampleRate) {
  const buf = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm)
  if (!buf.byteLength) return
  const ch = channel === 'sys' ? 'sys' : 'mic'
  try {
    // A channel created here connects (and reconnects, with backoff) from its own write path.
    const inst = channels[ch] || createChannel(ch)
    inst.write(buf, Number(sampleRate) || TARGET_RATE)
  } catch (e) {
    console.warn(`[soniox] writeChunk ${ch}:`, e?.message || e)
  }
}

function notifySpeechEnded(channel) {
  const ch = channel === 'sys' ? 'sys' : 'mic'
  channels[ch]?.notifySpeechEnded()
}

async function flushChannel(channel) {
  const ch = channel === 'sys' ? 'sys' : 'mic'
  const inst = channels[ch]
  if (!inst?.active) return { ok: true, final: false, inactive: true }
  if (typeof inst.flushAndWait === 'function') return inst.flushAndWait()
  inst.notifySpeechEnded?.()
  return { ok: true, final: false, compatibilityWait: true }
}

function stopListening() {
  for (const key of Object.keys(channels)) {
    try {
      channels[key]?.stop()
    } catch {}
    delete channels[key]
  }
}

module.exports = {
  startListening,
  stopListening,
  writeChunk,
  notifySpeechEnded,
  flushChannel,
  setTranscriptCallback,
  setStoreGetter,
  SonioxChannel,
}
