// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * Canonical speaker labels + light line cleaning for live / saved transcripts.
 * Keeps Me vs Participant (or Speaker N) stable across providers.
 */

const TYPED_SPEAKER = 'Me (typed)'
const ASSISTANT_REPLY_SPEAKER = 'Assistant'
const FILLER_WORDS = new Set(['uh', 'um', 'ah', 'hmm', 'er', 'erm'])
const UNKNOWN_SPEAKER_RE = /^(unknown|speaker|participant|audio|system|ai|assistant|model)$/i
const AI_SPEAKER_RE = /^(assistant|ai|model)$/i

function isAssistantTurn(seg) {
  if (!seg) return false
  if (seg.origin === 'assistant') return true
  return AI_SPEAKER_RE.test(String(seg.speaker || '').trim())
}

function cleanTranscriptLine(text) {
  return String(text || '')
    .replace(/\b(\w+)(\s+\1\b){2,}/gi, '$1')
    .replace(/\b(uh|um|ah|hmm|er|erm)\b[,.]?\s*/gi, '')
    .replace(/\b(you know|i mean)\b[,.]?\s*/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim()
}

function canonicalSpeaker(speaker) {
  const raw = String(speaker || '').trim()
  if (AI_SPEAKER_RE.test(raw)) {
    return { speaker: ASSISTANT_REPLY_SPEAKER, speakerId: 'assistant', uncertainSpeaker: false }
  }
  if (!raw || UNKNOWN_SPEAKER_RE.test(raw)) {
    if (/^(system|audio)$/i.test(raw)) {
      return { speaker: 'Speaker 1', speakerId: 'speaker_1', uncertainSpeaker: true }
    }
    return { speaker: raw || 'Unknown', speakerId: 'unknown', uncertainSpeaker: true }
  }
  if (/^(user|me)$/i.test(raw)) return { speaker: 'Me', speakerId: 'me', uncertainSpeaker: false }
  if (/^(interviewer|them|other|participant)$/i.test(raw)) {
    return { speaker: 'Participant', speakerId: 'speaker_1', uncertainSpeaker: false }
  }
  const id = raw.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'speaker'
  return { speaker: raw, speakerId: id, uncertainSpeaker: raw.length <= 2 }
}

function displayNameForId(speakerId, fallback) {
  if (speakerId === 'me') return 'Me'
  if (speakerId === 'assistant') return ASSISTANT_REPLY_SPEAKER
  const m = /^speaker_(\d+)$/.exec(String(speakerId || ''))
  if (m) return Number(m[1]) === 1 ? 'Participant' : `Speaker ${m[1]}`
  return fallback
}

function isInterimNoise(text) {
  const stripped = String(text || '')
    .toLowerCase()
    .replace(/[\s.,!?;:]/g, '')
  if (!stripped) return true
  if (FILLER_WORDS.has(stripped)) return true
  return stripped.length <= 1
}

/**
 * @param {Array<object>} segments
 * @returns {{ segments: object[], dropped: number, warnings: string[] }}
 */
function normalizeTranscriptSegments(segments) {
  const normalized = []
  const warnings = []
  let previousKey = ''
  let dropped = 0
  let lastTimestamp

  for (let i = 0; i < (Array.isArray(segments) ? segments.length : 0); i += 1) {
    const raw = segments[i]
    const isChatReply = isAssistantTurn(raw) && raw?.chatReply === true
    if (isAssistantTurn(raw) && !isChatReply) {
      dropped += 1
      continue
    }
    const isTyped = !isChatReply && raw?.origin === 'manual_chat'
    const text = cleanTranscriptLine(raw?.text || '')
    if (!text || (!isTyped && !isChatReply && isInterimNoise(text))) {
      dropped += 1
      continue
    }
    const base = isChatReply
      ? { speaker: ASSISTANT_REPLY_SPEAKER, speakerId: 'assistant', uncertainSpeaker: false }
      : isTyped
        ? { speaker: TYPED_SPEAKER, speakerId: 'me', uncertainSpeaker: false }
        : canonicalSpeaker(raw?.speaker)
    const speakerId = raw?.speakerId || base.speakerId
    const speaker =
      raw?.speakerId && !isTyped && !isChatReply
        ? displayNameForId(speakerId, base.speaker)
        : base.speaker
    const timestamp = typeof raw?.timestamp === 'number' && Number.isFinite(raw.timestamp) ? raw.timestamp : 0
    const key = `${speaker.toLowerCase()}::${text.toLowerCase()}`
    if (key === previousKey) {
      dropped += 1
      continue
    }
    previousKey = key
    if (lastTimestamp !== undefined && timestamp > 0 && timestamp - lastTimestamp > 7 * 60 * 1000) {
      warnings.push('long_gap')
    }
    if (timestamp > 0) lastTimestamp = timestamp
    normalized.push({
      segmentId: raw?.segmentId || `seg_${i}`,
      speaker,
      speakerId,
      text,
      timestamp,
      uncertainSpeaker: base.uncertainSpeaker,
      originalIndex: i,
      ...(isChatReply ? { chat: 'assistant_reply' } : isTyped ? { chat: 'typed' } : {}),
    })
  }

  return { segments: normalized, dropped, warnings }
}

function formatNormalizedSegment(segment) {
  const timestamp = typeof segment.elapsedMs === 'number' ? `[${Math.floor(segment.elapsedMs / 1000)}s] ` : ''
  return `${timestamp}${segment.speaker}: ${segment.text}`
}

/** Map capture channel (+ optional Deepgram speaker index) to a display speaker. */
function speakerFromCapture({ channel, speakerIndex } = {}) {
  const ch = String(channel || '').toLowerCase()
  if (ch === 'mic' || ch === 'user' || ch === 'me') {
    return { speaker: 'Me', speakerId: 'me' }
  }
  if (Number.isFinite(speakerIndex) && speakerIndex >= 0) {
    const n = Math.floor(speakerIndex) + 1
    return {
      speaker: n === 1 ? 'Participant' : `Speaker ${n}`,
      speakerId: `speaker_${n}`,
    }
  }
  return { speaker: 'Participant', speakerId: 'speaker_1' }
}

module.exports = {
  TYPED_SPEAKER,
  ASSISTANT_REPLY_SPEAKER,
  isAssistantTurn,
  cleanTranscriptLine,
  canonicalSpeaker,
  displayNameForId,
  isInterimNoise,
  normalizeTranscriptSegments,
  formatNormalizedSegment,
  speakerFromCapture,
}
