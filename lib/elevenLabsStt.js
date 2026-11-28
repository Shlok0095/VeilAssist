// Copyright (c) 2026 VeilAssist. All rights reserved.
// ElevenLabs Scribe v2 Realtime — WebSocket in main process.

const { filterTranscript } = require('./localStt/hallucinationFilter')
const { resampleToF32, TARGET_RATE } = require('./localStt/audioResampler')
const { waitForFinalAfterNotify } = require('./sttFlushUtils')
const { ELEVENLABS_VAD_SILENCE_SECS, ASK_FLUSH_WAIT_MS } = require('./sttConversationalHold.cjs')
const {
  createElevenLabsShadowProbe,
  openElevenLabsProbeSocket,
} = require('./elevenLabsShadowProbe.cjs')

const {
  createReconnector,
  MAX_BUFFERED_CHUNKS,
  elevenLabsCloseAction,
  elevenLabsServerErrorAction,
} = require('./sttReconnect.cjs')

const MIN_SEND_BYTES = 3200
const DEFAULT_MODEL = 'scribe_v2_realtime'
/** Natively holds audio until session_started; this is how long we wait for it before sending anyway. */
const SESSION_READY_FALLBACK_MS = 3000

function f32ToLinear16(f32) {
  const out = Buffer.alloc(f32.length * 2)
  for (let i = 0; i < f32.length; i++) {
    const s = Math.max(-1, Math.min(1, f32[i]))
    out.writeInt16LE(s < 0 ? s * 0x8000 : s * 0x7fff, i * 2)
  }
  return out
}

class ElevenLabsChannel {
  /**
   * @param {'mic'|'sys'} channel
   * @param {() => { apiKey: string, model?: string } | null} getConfig
   * @param {(text: string, isFinal?: boolean) => void} onFinal
   */
  constructor(channel, getConfig, onFinal) {
    this.channel = channel
    this.getConfig = getConfig
    this.onFinal = onFinal
    this.ws = null
    this.enabled = false
    /** Socket open. */
    this.active = false
    this.connecting = null
    /** `session_started` seen: audio is only sent after it (Natively buffers until then). */
    this.sessionReady = false
    this.sessionOpenedAt = 0
    this.pendingPcm = []
    this.pendingBytes = 0
    this.inputSampleRate = TARGET_RATE
    this.lastFinalAt = 0
    /** Time of the last partial or committed transcript: lets an Ask flush tell an idle channel from one mid-sentence. */
    this.lastActivityAt = 0
    /** Latest partial that has not been committed yet. */
    this.partialText = ''
    this.lastCommittedText = ''
    this.lastCommittedAt = 0
    this.retrying = false
    this.readyTimer = null
    this.reconnector = createReconnector({
      connect: () => void this.reconnectNow(),
      onTerminal: (e) => console.error(`[elevenlabs:${channel}] giving up: ${e?.message || e}`),
    })
  }

  start() {
    this.enabled = true
    this.reconnector.enable()
  }

  async connect() {
    if (this.connecting) return this.connecting
    if (this.active) return
    const cfg = this.getConfig()
    if (!cfg?.apiKey) throw new Error('ElevenLabs API key missing')
    const model = cfg.model || DEFAULT_MODEL
    const params = new URLSearchParams({
      model_id: model,
      sample_rate: String(TARGET_RATE),
      commit_strategy: 'vad',
      vad_silence_threshold_secs: ELEVENLABS_VAD_SILENCE_SECS,
    })
    const url = `wss://api.elevenlabs.io/v1/speech-to-text/realtime?${params}`

    const WebSocketImpl = globalThis.WebSocket
    if (!WebSocketImpl) throw new Error('WebSocket unavailable in main process')

    this.connecting = new Promise((resolve, reject) => {
      const ws = new WebSocketImpl(url, {
        headers: { 'xi-api-key': cfg.apiKey },
      })
      this.ws = ws
      let settled = false
      let opened = false
      const fail = (err) => {
        if (settled) return
        settled = true
        this.connecting = null
        reject(err instanceof Error ? err : new Error(String(err || 'ElevenLabs WebSocket error')))
      }
      ws.addEventListener('open', () => {
        if (settled || ws !== this.ws) return
        settled = true
        opened = true
        this.active = true
        this.sessionReady = false
        this.sessionOpenedAt = Date.now()
        this.retrying = false
        this.connecting = null
        this.reconnector.connected()
        // Some API versions never announce the session: do not hold audio forever.
        if (this.readyTimer) clearTimeout(this.readyTimer)
        this.readyTimer = setTimeout(() => {
          this.readyTimer = null
          if (this.active && !this.sessionReady) this.markSessionReady()
        }, SESSION_READY_FALLBACK_MS)
        this.readyTimer?.unref?.()
        resolve()
      })
      ws.addEventListener('message', (evt) => {
        if (ws !== this.ws) return
        try {
          this.handleMessage(JSON.parse(String(evt.data || '{}')))
        } catch {}
      })
      ws.addEventListener('error', () => {
        if (!settled) fail(new Error('ElevenLabs WebSocket error'))
      })
      ws.addEventListener('close', (ev) => {
        if (ws !== this.ws) return
        const livedMs = this.sessionOpenedAt ? Date.now() - this.sessionOpenedAt : 0
        this.ws = null
        this.active = false
        this.sessionReady = false
        this.sessionOpenedAt = 0
        this.connecting = null
        if (this.readyTimer) clearTimeout(this.readyTimer)
        this.readyTimer = null
        this.reconnector.disconnected()
        if (!settled) fail(new Error(`ElevenLabs WebSocket closed (${ev?.code || 'unknown'})`))
        // A partial that never got committed is kept, not stranded.
        this.commitPartial()
        const action = elevenLabsCloseAction(this.enabled, ev?.code ?? 1006, livedMs)
        if (action === 'reconnect' && (opened || this.retrying)) {
          const delay = this.reconnector.schedule(`closed ${ev?.code || ''}`.trim())
          if (delay != null) console.warn(`[elevenlabs:${this.channel}] socket closed (${ev?.code || 'unknown'}); reconnecting in ${delay} ms`)
        }
        // 'lazy': a healthy session ended normally; the next audio opens a new one.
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
      console.warn(`[elevenlabs:${this.channel}] reconnect failed:`, e?.message || e)
    }
  }

  markSessionReady() {
    this.sessionReady = true
    this.lastActivityAt = Date.now()
    this.flushSend()
  }

  /** One ElevenLabs socket message; separate from the socket wiring so tests can drive it. */
  handleMessage(msg) {
    const type = String(msg?.message_type || msg?.type || '')
    if (type === 'session_started') {
      this.markSessionReady()
      shadowProbe?.noteActivity()
      return
    }
    if (type === 'partial_transcript') {
      const text = String(msg.text || msg.transcript || '').trim()
      if (!text) return
      this.lastActivityAt = Date.now()
      shadowProbe?.noteActivity()
      const cleaned = filterTranscript(text) || ''
      if (!cleaned) return
      this.partialText = cleaned
      this.onFinal(cleaned, false)
      return
    }
    if (type === 'committed_transcript' || type === 'committed_transcript_with_timestamps') {
      const text = String(msg.text || msg.transcript || '').trim()
      this.partialText = ''
      if (!text) return
      this.lastActivityAt = Date.now()
      shadowProbe?.noteActivity()
      this.emitCommitted(text)
      return
    }
    if (msg?.error || type.includes('error') || type === 'commit_throttled' || type === 'insufficient_audio_activity') {
      this.handleServerError(msg, type)
      return
    }
    if (type.includes('session') || type.includes('ready')) {
      this.lastActivityAt = Date.now()
      shadowProbe?.noteActivity()
    }
  }

  /** With include_timestamps a commit can arrive twice, back to back; a speaker repeating a phrase later is kept. */
  emitCommitted(text) {
    const cleaned = filterTranscript(text) || ''
    if (!cleaned) return
    const now = Date.now()
    if (cleaned === this.lastCommittedText && now - this.lastCommittedAt < 1500) return
    this.lastCommittedText = cleaned
    this.lastCommittedAt = now
    this.lastFinalAt = now
    this.onFinal(cleaned, true)
  }

  commitPartial() {
    const text = this.partialText
    this.partialText = ''
    if (text) this.emitCommitted(text)
  }

  /** A server message carrying an error. Terminal types stop reconnecting (auth, quota, terms, bad request). */
  handleServerError(msg, type) {
    const action = elevenLabsServerErrorAction(type)
    if (action === 'idle') {
      console.log(`[elevenlabs:${this.channel}] server closed an idle session; reconnecting on the next audio`)
      return
    }
    console.warn(`[elevenlabs:${this.channel}]`, msg?.error || msg?.message || type)
    if (action === 'terminal') {
      this.reconnector.disable()
      try {
        this.ws?.close?.()
      } catch {}
    }
  }

  /** @param {Buffer} pcm @param {number} sampleRate */
  write(pcm, sampleRate = TARGET_RATE) {
    if (!this.enabled || !pcm?.byteLength) return
    if (sampleRate > 0) this.inputSampleRate = sampleRate
    const f32 = resampleToF32(pcm, this.inputSampleRate)
    const lin = f32ToLinear16(f32)
    this.pendingPcm.push(lin)
    this.pendingBytes += lin.length
    while (this.pendingPcm.length > MAX_BUFFERED_CHUNKS) this.pendingBytes -= this.pendingPcm.shift().length
    if (!this.active) {
      if (!this.connecting && !this.reconnector.pending) {
        if (this.reconnector.enabled || this.reconnector.reviveIfDue({ isConnecting: !!this.connecting, hasSocket: !!this.ws })) {
          void this.reconnectNow()
        }
      }
      return
    }
    if (this.sessionReady && this.pendingBytes >= MIN_SEND_BYTES) this.flushSend()
  }

  flushSend() {
    if (!this.ws || this.ws.readyState !== 1 || !this.sessionReady || !this.pendingPcm.length) return
    const buf = Buffer.concat(this.pendingPcm)
    this.pendingPcm = []
    this.pendingBytes = 0
    try {
      this.ws.send(
        JSON.stringify({
          message_type: 'input_audio_chunk',
          audio_base_64: buf.toString('base64'),
          commit: false,
          sample_rate: TARGET_RATE,
        }),
      )
    } catch (e) {
      console.warn(`[elevenlabs:${this.channel}] send failed:`, e?.message || e)
    }
  }

  /**
   * The speaker stopped: push the audio out and let the server's VAD commit.
   *
   * Never send `commit: true` here. A manual commit with under 0.3 s of uncommitted audio is answered with
   * `commit_throttled` and the server CLOSES the socket; the VAD commit is invisible until its transcript arrives, so
   * the client cannot know whether 0.3 s is still uncommitted (Natively measured this live and removed the commit).
   */
  notifySpeechEnded() {
    this.flushSend()
  }

  hasPending() {
    return !!this.partialText
  }

  async flushAndWait(timeoutMs = ASK_FLUSH_WAIT_MS) {
    return waitForFinalAfterNotify({
      notify: () => this.notifySpeechEnded(),
      getLastFinalAt: () => this.lastFinalAt,
      getActivityAt: () => this.lastActivityAt,
      hasPending: () => this.hasPending(),
      timeoutMs,
    })
  }

  stop() {
    this.enabled = false
    this.reconnector.disable()
    this.retrying = false
    if (this.readyTimer) clearTimeout(this.readyTimer)
    this.readyTimer = null
    this.flushSend()
    this.commitPartial()
    const ws = this.ws
    this.ws = null
    try {
      ws?.close?.()
    } catch {}
    this.active = false
    this.sessionReady = false
    this.connecting = null
    this.pendingPcm = []
    this.pendingBytes = 0
  }
}

/** @type {Record<string, ElevenLabsChannel>} */
const channels = {}
/** @type {((evt: { channel: string, text: string, isFinal: boolean }) => void) | null} */
let transcriptCallback = null
/** @type {((key: string) => any) | null} */
let storeGet = null
/** @type {ReturnType<typeof createElevenLabsShadowProbe> | null} */
let shadowProbe = null
let shadowRecovering = false

function setTranscriptCallback(cb) {
  transcriptCallback = typeof cb === 'function' ? cb : null
}

function setStoreGetter(get) {
  storeGet = typeof get === 'function' ? get : null
}

async function reconnectChannels() {
  if (shadowRecovering) return
  shadowRecovering = true
  try {
    const active = Object.keys(channels)
    stopListening({ keepProbe: true })
    for (const ch of active.length ? active : ['mic']) {
      await ensureChannel(ch)
    }
    shadowProbe?.noteActivity()
    console.warn('[elevenlabs] shadow probe triggered primary reconnect')
  } catch (e) {
    console.warn('[elevenlabs] shadow reconnect failed:', e?.message || e)
  } finally {
    shadowRecovering = false
  }
}

function ensureShadowProbe() {
  if (shadowProbe) return shadowProbe
  shadowProbe = createElevenLabsShadowProbe({
    openProbeWebSocket: openElevenLabsProbeSocket,
    onProbeResult: (result) => {
      // Probe alive while primary silent → zombie session; reconnect.
      // Probe dead → also reconnect (provider outage / bad socket).
      if (result) void reconnectChannels()
    },
  })
  return shadowProbe
}

function getConfig() {
  if (!storeGet) return null
  const key = storeGet('elevenLabsKey')
  if (!key) return null
  return { apiKey: key, model: storeGet('elevenLabsModel') || DEFAULT_MODEL }
}

function createChannel(key) {
  const inst = new ElevenLabsChannel(key, getConfig, (text, isFinal = true) => {
    if (transcriptCallback) transcriptCallback({ channel: key, text, isFinal: isFinal !== false })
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
  if (!cfg?.apiKey) return { ok: false, error: 'No ElevenLabs API key configured' }
  if (!globalThis.WebSocket) {
    return { ok: false, error: 'WebSocket unavailable — use Groq/OpenAI batch STT instead' }
  }
  try {
    ensureShadowProbe().start()
    await ensureChannel('mic')
    return { ok: true, sttKind: 'elevenlabs_streaming' }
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
    shadowProbe?.notePcm()
    // A channel created here connects (and reconnects, with backoff) from its own write path.
    const inst = channels[ch] || createChannel(ch)
    inst.write(buf, Number(sampleRate) || TARGET_RATE)
    const probe = ensureShadowProbe()
    const pending = probe.tick(getConfig, () => {
      const primary = channels[ch]
      // A channel that is down (reconnecting with backoff) is the reconnector's job, not the probe's.
      if (!primary?.active) return !primary?.reconnector?.pending
      const quiet = Date.now() - (primary.lastActivityAt || 0)
      return quiet >= probe.SILENCE_WATCHDOG_MS
    })
    if (pending && typeof pending.then === 'function') void pending
  } catch (e) {
    console.warn(`[elevenlabs] writeChunk ${ch}:`, e?.message || e)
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

function stopListening(opts = {}) {
  for (const key of Object.keys(channels)) {
    try {
      channels[key]?.stop()
    } catch {}
    delete channels[key]
  }
  if (!opts.keepProbe) {
    shadowProbe?.stop()
    shadowProbe = null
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
  /** @internal tests */
  _getShadowProbe: () => shadowProbe,
  _ensureShadowProbe: ensureShadowProbe,
}
