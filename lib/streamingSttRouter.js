// Copyright (c) 2026 VeilAssist. All rights reserved.
// Routes main-process streaming STT — Deepgram, ElevenLabs, Azure, Google, Soniox.

const deepgramStt = require('./deepgramStt')
const elevenLabsStt = require('./elevenLabsStt')
const azureStt = require('./azureStt')
const googleStt = require('./googleStt')
const sonioxStt = require('./sonioxStt')
const nvidiaNimStt = require('./nvidiaNimStt')

const STREAMING_PROVIDERS = new Set(['deepgram', 'elevenlabs', 'azure', 'google', 'soniox', 'nvidia'])

/** @type {string | null} */
let activeProvider = null

/** The engines key their channels as 'mic' / 'sys'; 'system' (and the interviewer alias) mean 'sys'. */
function normChannel(channel) {
  return channel === 'sys' || channel === 'system' || channel === 'interviewer' ? 'sys' : 'mic'
}

function engineFor(prov) {
  if (prov === 'deepgram') return deepgramStt
  if (prov === 'elevenlabs') return elevenLabsStt
  if (prov === 'azure') return azureStt
  if (prov === 'google') return googleStt
  if (prov === 'soniox') return sonioxStt
  if (prov === 'nvidia') return nvidiaNimStt
  return null
}

function setStoreGetter(get) {
  deepgramStt.setStoreGetter(get)
  elevenLabsStt.setStoreGetter(get)
  azureStt.setStoreGetter(get)
  googleStt.setStoreGetter(get)
  sonioxStt.setStoreGetter(get)
  nvidiaNimStt.setStoreGetter(get)
}

function setTranscriptCallback(cb) {
  deepgramStt.setTranscriptCallback(cb)
  elevenLabsStt.setTranscriptCallback(cb)
  azureStt.setTranscriptCallback(cb)
  googleStt.setTranscriptCallback(cb)
  sonioxStt.setTranscriptCallback(cb)
  nvidiaNimStt.setTranscriptCallback(cb)
}

async function startListening(provider) {
  const prov = String(provider || '').trim()
  if (!STREAMING_PROVIDERS.has(prov)) {
    return { ok: false, error: `Streaming STT not configured for provider: ${prov || 'unknown'}` }
  }
  const eng = engineFor(prov)
  const res = await eng.startListening()
  if (res?.ok) activeProvider = prov
  return res
}

async function writeChunk(channel, pcm, sampleRate) {
  const eng = engineFor(activeProvider)
  if (!eng) return
  await eng.writeChunk(normChannel(channel), pcm, sampleRate)
}

function notifySpeechEnded(channel) {
  const eng = engineFor(activeProvider)
  eng?.notifySpeechEnded(normChannel(channel))
}

async function flushChannel(channel) {
  const eng = engineFor(activeProvider)
  if (!eng) return { ok: true, inactive: true }
  if (typeof eng.flushChannel === 'function') return eng.flushChannel(normChannel(channel))
  // Legacy fallback for unknown engines only.
  eng.notifySpeechEnded?.(normChannel(channel))
  await new Promise((resolve) => setTimeout(resolve, 140))
  return { ok: true, final: false, compatibilityWait: true }
}

/**
 * Flush mic + system before Stop closes sockets, so a pending interim sentence is kept.
 * Never hangs: total budget ~1200 ms.
 * @param {{ timeoutMs?: number }} [opts]
 */
async function flushAll(opts = {}) {
  const timeoutMs = Math.max(200, Math.min(3000, opts.timeoutMs || 1200))
  const eng = engineFor(activeProvider)
  if (!eng || typeof eng.flushChannel !== 'function') {
    return { ok: true, skipped: true }
  }
  const per = Math.floor(timeoutMs / 2)
  const race = (channel) =>
    Promise.race([
      Promise.resolve()
        .then(() => eng.flushChannel(channel))
        .catch((e) => ({ ok: false, error: String(e?.message || e) })),
      new Promise((resolve) => setTimeout(() => resolve({ ok: false, timedOut: true }), per)),
    ])
  // 'sys' is the channel key the engines use; flushing 'system' used to hit the mic twice and never the system audio.
  const [mic, system] = await Promise.all([race('mic'), race('sys')])
  return { ok: true, mic, system }
}

function stopListening() {
  deepgramStt.stopListening()
  elevenLabsStt.stopListening()
  azureStt.stopListening()
  googleStt.stopListening()
  sonioxStt.stopListening()
  nvidiaNimStt.stopListening()
  activeProvider = null
}

function isStreamingProvider(prov) {
  return STREAMING_PROVIDERS.has(prov)
}

module.exports = {
  startListening,
  stopListening,
  writeChunk,
  notifySpeechEnded,
  flushChannel,
  flushAll,
  setTranscriptCallback,
  setStoreGetter,
  isStreamingProvider,
  STREAMING_PROVIDERS,
  normChannel,
}
