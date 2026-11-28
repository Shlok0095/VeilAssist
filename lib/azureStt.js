// Copyright (c) 2026 VeilAssist. All rights reserved.
// Phase 7 — Azure Speech STT (REST per utterance; same PCM path as Deepgram REST fallback).

const { filterTranscript } = require('./localStt/hallucinationFilter')
const { resampleToF32, TARGET_RATE } = require('./localStt/audioResampler')
const { addWavHeader, f32ToLinear16, MIN_SEND_BYTES } = require('./sttAudioUtils')
const { trimToSpeech, capChunks } = require('./sttSpeechTrim.cjs')

/** Azure short-audio REST rejects audio over 60 s; keep a rolling window well under it. */
const MAX_UTTERANCE_BYTES = TARGET_RATE * 2 * 45

/** @type {Record<string, AzureRestChannel>} */
const channels = {}
/** @type {((evt: { channel: string, text: string, isFinal: boolean }) => void) | null} */
let transcriptCallback = null
/** @type {((key: string) => any) | null} */
let storeGet = null

function sttLocaleFromStore(get) {
  // An explicit locale from Settings (Audio, Azure language) wins; empty follows the Listen language.
  const override = String(get('azureSpeechLanguage') || '').trim()
  if (override) return override
  const { resolveListenLanguage } = require('./listenLanguages.cjs')
  const res = resolveListenLanguage(get('micListenLanguage') || 'en', 'azure')
  return res.supported && res.code ? String(res.code) : 'en-US'
}

function getConfig() {
  if (!storeGet) return null
  const apiKey = storeGet('azureSpeechKey')
  if (!apiKey) return null
  return {
    apiKey,
    region: String(storeGet('azureSpeechRegion') || 'eastus').trim() || 'eastus',
    language: sttLocaleFromStore(storeGet),
  }
}

async function azureRecognize(cfg, pcm16) {
  const region = cfg.region
  const lang = cfg.language || 'en-US'
  const wav = addWavHeader(pcm16, TARGET_RATE)
  const url = `https://${region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=${encodeURIComponent(lang)}&format=detailed`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': cfg.apiKey,
      'Content-Type': 'audio/wav; codecs=audio/pcm; samplerate=16000',
    },
    body: wav,
  })
  if (!res.ok) throw new Error(`Azure Speech HTTP ${res.status}`)
  const data = await res.json()
  return String(data?.DisplayText || data?.NBest?.[0]?.Display || '').trim()
}

class AzureRestChannel {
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
    // Only speech goes up: quiet audio before it is dropped, and a segment with no speech in it is not sent (no phantom text).
    const pcm = trimToSpeech(all)
    if (!pcm || pcm.length < MIN_SEND_BYTES) return
    this.uploading = true
    try {
      const text = await azureRecognize(cfg, pcm)
      const cleaned = filterTranscript(text) || ''
      if (cleaned) this.onFinal(cleaned)
    } catch (e) {
      console.warn(`[azure:${this.channel}]`, e?.message || e)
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
  const inst = new AzureRestChannel(key, (text) => {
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
  if (!cfg?.apiKey) return { ok: false, error: 'No Azure Speech key configured' }
  ensureChannel('mic').start()
  return { ok: true, sttKind: 'azure_rest' }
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
  sttLocaleFromStore,
}
