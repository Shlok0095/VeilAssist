// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * Provider speaker labels (diarization) + gap-based voice epochs for providers
 * that only expose mic vs system channels (e.g. NVIDIA Parakeet).
 */

/** Live APIs that can label distinct voices on a stream. */
const DIARIZING_STT_PROVIDERS = new Set(['deepgram', 'soniox'])

function canProviderDiarize(provider) {
  return DIARIZING_STT_PROVIDERS.has(String(provider || '').toLowerCase())
}

/**
 * @param {string} channel mic|sys|user|interviewer
 * @param {{ roomSpeakers?: boolean, remoteFlag?: boolean }} opts
 */
function shouldDiarize(channel, opts = {}) {
  const ch = String(channel || '').toLowerCase()
  if (ch === 'mic' || ch === 'user' || ch === 'me') return opts.roomSpeakers === true
  if (ch === 'sys' || ch === 'system' || ch === 'interviewer' || ch === 'other') {
    return opts.remoteFlag === true
  }
  return false
}

/** Provider 1-based / string label → canonical speaker_N id. */
function voiceIdFromLabel(label) {
  if (typeof label === 'number') {
    return Number.isInteger(label) && label >= 1 ? `speaker_${label}` : undefined
  }
  if (typeof label !== 'string') return undefined
  const s = label.trim()
  if (!s) return undefined
  if (/^\d+$/.test(s)) return Number(s) >= 1 ? `speaker_${Number(s)}` : undefined
  const safe = s.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  return safe ? `speaker_${safe}` : undefined
}

/** Deepgram word speaker index is 0-based. */
function voiceIdFromDeepgramIndex(index) {
  if (!Number.isFinite(index) || index < 0) return undefined
  return `speaker_${Math.floor(index) + 1}`
}

function runsByVoice(pieces, textOf, labelOf) {
  const runs = []
  for (const p of pieces || []) {
    const text = textOf(p)
    if (!text) continue
    const id = voiceIdFromLabel(labelOf(p))
    const last = runs[runs.length - 1]
    if (last && (id === undefined || last.speakerId === undefined || id === last.speakerId)) {
      last.text += text
      if (last.speakerId === undefined && id !== undefined) last.speakerId = id
      continue
    }
    runs.push({ text, ...(id !== undefined ? { speakerId: id } : {}) })
  }
  return runs.filter((r) => r.text.trim().length > 0)
}

let lastVoiceEpoch = 0
function nextVoiceEpoch() {
  lastVoiceEpoch += 1
  return lastVoiceEpoch
}

function withVoiceEpoch(speakerId, epoch) {
  return typeof epoch === 'number' && Number.isInteger(epoch) && epoch >= 0
    ? `${speakerId}@${epoch}`
    : speakerId
}

function parseVoiceId(id) {
  const s = String(id || '')
  const at = s.lastIndexOf('@')
  return at > 0 ? { voice: s.slice(0, at), epoch: s.slice(at + 1) } : { voice: s, epoch: '' }
}

/**
 * Gap-based speaker bump for sys/channel-only providers (Parakeet, Groq, …).
 * After a long silence on the same capture channel, treat the next final as a new voice window.
 */
function createGapSpeakerTracker({ gapMs = 12000, now = () => Date.now() } = {}) {
  let epoch = 1
  let lastAt = 0

  function noteFinal(channel, enabled) {
    if (!enabled) return { speakerIndex: 0, speakerId: 'speaker_1', epoch: 1 }
    const ch = String(channel || '').toLowerCase()
    if (ch === 'mic' || ch === 'user' || ch === 'me') {
      return { speakerIndex: null, speakerId: 'me', epoch: 0 }
    }
    const t = now()
    if (lastAt > 0 && t - lastAt >= gapMs) epoch += 1
    lastAt = t
    const speakerIndex = Math.max(0, epoch - 1)
    return {
      speakerIndex,
      speakerId: withVoiceEpoch(`speaker_${epoch}`, epoch),
      epoch,
    }
  }

  function reset() {
    epoch = 1
    lastAt = 0
  }

  return { noteFinal, reset }
}

module.exports = {
  DIARIZING_STT_PROVIDERS,
  canProviderDiarize,
  shouldDiarize,
  voiceIdFromLabel,
  voiceIdFromDeepgramIndex,
  runsByVoice,
  nextVoiceEpoch,
  withVoiceEpoch,
  parseVoiceId,
  createGapSpeakerTracker,
}
