// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * Speech trimming for the per-utterance (REST) STT providers: Azure, Google, Deepgram REST.
 *
 * Those channels collect every chunk between two speech-end events. Without trimming, a quiet minute before the
 * next sentence is uploaded with it: Azure rejects audio over 60 s (so the speech is lost too), and a stretch of
 * room noise with no speech in it comes back as phantom text ("Thank you.", "you"). Natively's batch providers only
 * ever receive speech segments, so this brings the same property here: audio below the speech level is never sent,
 * and a segment with no speech in it is not sent at all.
 *
 * Level threshold = Natively's VAD start RMS (185 in 16-bit units), measured per 20 ms frame.
 */

const { pcmRms } = require('./sttStallWatchdog.cjs')

const DEFAULTS = Object.freeze({
  sampleRate: 16000,
  frameMs: 20,
  speechRms: 185,
  /** Less speech than this in total is a click or a cough, not a sentence. */
  minSpeechMs: 240,
  /** Audio kept before the first speech frame so the first word is not clipped. */
  prerollMs: 300,
  /** Audio kept after the last speech frame so the last word is not clipped. */
  tailMs: 500,
})

/**
 * @param {Buffer} pcm 16-bit mono little-endian PCM
 * @param {Partial<typeof DEFAULTS>} [opts]
 * @returns {Buffer | null} the speech part (with pre-roll and tail), or null when there is no speech
 */
function trimToSpeech(pcm, opts = {}) {
  const o = { ...DEFAULTS, ...opts }
  if (!pcm || pcm.length < 2) return null
  const frameBytes = Math.max(2, ((o.sampleRate * o.frameMs) / 1000) * 2) & ~1
  const total = Math.floor(pcm.length / frameBytes)
  if (total === 0) return null
  let first = -1
  let last = -1
  let speechFrames = 0
  for (let f = 0; f < total; f++) {
    const rms = pcmRms(pcm.subarray(f * frameBytes, (f + 1) * frameBytes), 1)
    if (rms >= o.speechRms) {
      if (first < 0) first = f
      last = f
      speechFrames += 1
    }
  }
  if (first < 0 || speechFrames * o.frameMs < o.minSpeechMs) return null
  const preFrames = Math.ceil(o.prerollMs / o.frameMs)
  const tailFrames = Math.ceil(o.tailMs / o.frameMs)
  const startByte = Math.max(0, first - preFrames) * frameBytes
  const endByte = Math.min(pcm.length, (Math.min(total - 1, last + tailFrames) + 1) * frameBytes)
  return pcm.subarray(startByte, endByte)
}

/** Keeps at most `maxBytes` of audio in `chunks`, dropping the oldest. Returns the new byte total. */
function capChunks(chunks, totalBytes, maxBytes) {
  let total = totalBytes
  while (total > maxBytes && chunks.length > 1) {
    total -= chunks.shift().length
  }
  return total
}

module.exports = { trimToSpeech, capChunks, SPEECH_TRIM_DEFAULTS: DEFAULTS }
