// Copyright (c) 2026 VeilAssist. All rights reserved.
// Phase 7 — Google Cloud Speech-to-Text (REST recognize per utterance).

const { filterTranscript } = require('./localStt/hallucinationFilter')
const { resampleToF32, TARGET_RATE } = require('./localStt/audioResampler')
const { f32ToLinear16, MIN_SEND_BYTES } = require('./sttAudioUtils')
const { trimToSpeech, capChunks } = require('./sttSpeechTrim.cjs')
const { getSttContextTerms, googleSpeechContexts } = require('./sttContextTerms.cjs')

/** Google synchronous recognize accepts up to 1 minute of audio; keep a rolling window under it. */
const MAX_UTTERANCE_BYTES = TARGET_RATE * 2 * 50

/** @type {Record<string, GoogleRestChannel>} */
const channels = {}
let transcriptCallback = null
let storeGet = null

function sttLocaleFromStore(get) {
  const override = String(get('googleSttLanguage') || '').trim()
  if (override) return override
  const { resolveListenLanguage } = require('./listenLanguages.cjs')
  const res = resolveListenLanguage(get('micListenLanguage') || 'en', 'google')
  return res.supported && res.code ? String(res.code) : 'en-US'
}

function getConfig() {
  if (!storeGet) return null
  const apiKey = storeGet('googleSttKey')
  if (!apiKey) return null
  return {
    apiKey,
    language: sttLocaleFromStore(storeGet),
    speechContexts: googleSpeechContexts(getSttContextTerms(storeGet)),
  }
}

async function googleRecognize(cfg, pcm16) {
  const url = `https://speech.googleapis.com/v1/speech:recognize?key=${encodeURIComponent(cfg.apiKey)}`
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      config: {
        encoding: 'LINEAR16',
        sampleRateHertz: TARGET_RATE,
        languageCode: cfg.language || 'en-US',
        enableAutomaticPunctuation: true,
        // Names and jargon from Settings (Natively sttContextTerms -> googleSpeechContexts).
        ...(cfg.speechContexts?.length ? { speechContexts: cfg.speechContexts } : {}),
      },
      audio: { content: pcm16.toString('base64') },
    }),
  })
  if (!res.ok) throw new Error(`Google STT HTTP ${res.status}`)
  const data = await res.json()
  return String(data?.results?.[0]?.alternatives?.[0]?.transcript || '').trim()
}

class GoogleRestChannel {
  constructor(channel, onFinal) {
    this.channel = channel
    this.onFinal = onFinal
    this.chunks = []
    this.chunkBytes = 0
    this.inputSampleRate = TARGET_RATE
    this.active = false
    this.uploading = false
  }

  start() {
    this.active = true
    this.chunks = []
    this.chunkBytes = 0
  }

  write(pcm, sampleRate = TARGET_RATE) {
    if (!this.active || !pcm?.byteLength) return
    if (sampleRate > 0) this.inputSampleRate = sampleRate
    const f32 = resampleToF32(pcm, this.inputSampleRate)
    const lin = f32ToLinear16(f32)
    this.chunks.push(lin)
    this.chunkBytes = capChunks(this.chunks, this.chunkBytes + lin.length, MAX_UTTERANCE_BYTES)
  }

  async flush() {
    if (!this.active || !this.chunks.length || this.uploading) return
    const cfg = getConfig()
    if (!cfg?.apiKey) return
    const all = Buffer.concat(this.chunks)
    this.chunks = []
    this.chunkBytes = 0
    // Only speech goes up (no silence prefix, no phantom text from room noise).
    const pcm = trimToSpeech(all)
    if (!pcm || pcm.length < MIN_SEND_BYTES) return
    this.uploading = true
    try {
      const text = await googleRecognize(cfg, pcm)
      const cleaned = filterTranscript(text) || ''
      if (cleaned) this.onFinal(cleaned)
    } catch (e) {
      console.warn(`[google-stt:${this.channel}]`, e?.message || e)
    } finally {
      this.uploading = false
    }
  }

  notifySpeechEnded() {
    void this.flush()
  }

  async flushAndWait() {
    await this.flush()
    return { ok: true, final: true, rest: true }
  }

  stop() {
    this.active = false
    void this.flush()
    this.chunks = []
    this.chunkBytes = 0
  }
}

function ensureChannel(ch) {
  const key = ch === 'sys' ? 'sys' : 'mic'
  if (channels[key]) return channels[key]
  const inst = new GoogleRestChannel(key, (text) => {
    if (transcriptCallback) transcriptCallback({ channel: key, text, isFinal: true })
  })
  channels[key] = inst
  return inst
}

function setTranscriptCallback(cb) {
  transcriptCallback = typeof cb === 'function' ? cb : null
}

function setStoreGetter(get) {
  storeGet = typeof get === 'function' ? get : null
}

async function startListening() {
  const cfg = getConfig()
  if (!cfg?.apiKey) return { ok: false, error: 'No Google Cloud STT key configured' }
  ensureChannel('mic').start()
  return { ok: true, sttKind: 'google_rest' }
}

async function writeChunk(channel, pcm, sampleRate) {
  const buf = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm)
  if (!buf.byteLength) return
  const ch = channel === 'sys' ? 'sys' : 'mic'
  const inst = ensureChannel(ch)
  if (!inst.active) inst.start()
  inst.write(buf, Number(sampleRate) || TARGET_RATE)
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
}
