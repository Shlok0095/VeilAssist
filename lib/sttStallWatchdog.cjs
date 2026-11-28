// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * Detect a silent STT provider while Listen is active. Provider-agnostic recovery signal: callers decide whether
 * to reconnect.
 *
 * Same rule as Natively's SttGapTracker. A provider is only "stalled" when real speech went in and nothing came
 * back: no transcript for `stallMs` AND at least `stallSpeechMs` of speech-level audio in that time. A quiet room
 * is not a stall, so the session is not torn down (and its held partials flushed) just because nobody spoke.
 * Repeated stalls with no transcript between them back off (15 s, 30 s, 60 s, up to 2 min), so a provider that
 * is down does not get restarted in a loop. Any transcript proves the connection works and resets all of it.
 * State is kept per channel (mic / system) so a working channel cannot hide a dead one.
 *
 * Natively counts only audio its native voice gate let through. Our capture stream is not gated, so a room with a fan
 * or a keyboard sits above the speech level all day. `requireVad` makes the app's own voice detector (the same one
 * that drives the Hearing / speech edges) the gate: a channel only accrues speech time while it reports speaking.
 */

/** Natively GAP_DEFAULTS (the parts the stall rule uses). */
const STALL_DEFAULTS = Object.freeze({
  /** No transcript this long... */
  stallMs: 15000,
  /** ...while at least this much speech-level audio went in. */
  stallSpeechMs: 4000,
  /** Repeated stalls with no transcript between them back off to this. */
  maxStallBackoffMs: 120000,
  /** Frame RMS (16-bit sample units) that counts as speech: the native VAD's start level. */
  speechRms: 185,
})

/** A start() this soon after a stall is the recovery restarting the engines: the backoff is kept. */
const RECOVERY_WINDOW_MS = 60000

/** RMS of 16-bit little-endian mono PCM, sampling every `stride`-th sample. */
function pcmRms(chunk, stride = 4) {
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk || [])
  const samples = buf.length >> 1
  if (samples === 0) return 0
  let sum = 0
  let n = 0
  for (let i = 0; i < samples; i += stride) {
    const s = buf.readInt16LE(i << 1)
    sum += s * s
    n++
  }
  return Math.sqrt(sum / n)
}

function pcmDurationMs(bytes, sampleRate) {
  return sampleRate > 0 ? ((bytes >> 1) / sampleRate) * 1000 : 0
}

function shouldDeclareStall(s) {
  if (s.nowMs - s.quietSinceMs < s.stallMs) return false
  return s.speechMsSinceQuiet >= s.stallSpeechMs
}

function stallBackoffMs(consecutive, stallMs, maxMs) {
  return Math.min(maxMs, stallMs * Math.pow(2, Math.max(0, consecutive)))
}

function createSttStallWatchdog({
  stallMs = STALL_DEFAULTS.stallMs,
  stallSpeechMs = STALL_DEFAULTS.stallSpeechMs,
  maxStallBackoffMs = STALL_DEFAULTS.maxStallBackoffMs,
  speechRms = STALL_DEFAULTS.speechRms,
  requireVad = false,
  now = () => Date.now(),
  onStall,
} = {}) {
  let listening = false
  let listenStartedAt = 0
  let stalled = false
  let lastStallAt = 0
  /** Voice-detector state per channel; survives a recovery restart (the detector only reports changes). */
  const speaking = { mic: false, sys: false }
  /** @type {Map<string, { quietSinceMs: number, speechMsSinceQuiet: number, consecutive: number, lastPcmAt: number, lastTranscriptAt: number }>} */
  const sources = new Map()

  const keyOf = (channel) => (channel === 'sys' || channel === 'system' || channel === 'interviewer' ? 'sys' : 'mic')

  function sourceFor(channel, t) {
    const key = keyOf(channel)
    let s = sources.get(key)
    if (!s) {
      s = { quietSinceMs: t, speechMsSinceQuiet: 0, consecutive: 0, lastPcmAt: 0, lastTranscriptAt: 0 }
      sources.set(key, s)
    }
    return { key, s }
  }

  function start() {
    const t = now()
    // start() is also how a stall recovery re-opens the engines. Restarting inside the recovery window must not erase
    // the backoff, or a provider that stays silent would be restarted every stallMs forever.
    const keep = lastStallAt > 0 && t - lastStallAt < RECOVERY_WINDOW_MS ? new Map(sources) : null
    listening = true
    stalled = false
    listenStartedAt = t
    sources.clear()
    if (keep) {
      for (const [key, prev] of keep) {
        sources.set(key, {
          quietSinceMs: t,
          speechMsSinceQuiet: 0,
          consecutive: prev.consecutive,
          lastPcmAt: 0,
          lastTranscriptAt: prev.lastTranscriptAt,
        })
      }
    } else {
      lastStallAt = 0
    }
  }

  function stop() {
    listening = false
    stalled = false
    lastStallAt = 0
    speaking.mic = false
    speaking.sys = false
    sources.clear()
  }

  /** The voice detector's verdict for a channel (true while that channel is speaking). */
  function noteSpeaking(channel, isSpeaking) {
    const key = keyOf(channel)
    const was = speaking[key]
    speaking[key] = isSpeaking === true
    // Speech starting after a quiet spell is a new utterance: the provider owes a transcript from *now*, not from the
    // last one. Without this, the first 4 s of speech after a long idle would be judged against minutes of silence.
    if (requireVad && listening && speaking[key] && !was) {
      const s = sources.get(key)
      if (s && s.speechMsSinceQuiet === 0) s.quietSinceMs = Math.max(s.quietSinceMs, now())
    }
  }

  /**
   * One chunk of audio went to the provider. Returns true when this chunk makes the watchdog declare a stall.
   * @param {Buffer} chunk 16-bit mono PCM
   * @param {number} sampleRate Hz
   * @param {'mic'|'sys'} [channel]
   */
  function notePcm(chunk, sampleRate, channel = 'mic') {
    if (!listening || !chunk || chunk.length < 2 || !(sampleRate > 0)) return false
    const t = now()
    const { key, s } = sourceFor(channel, t)
    const durMs = pcmDurationMs(chunk.length, sampleRate)
    // The quiet clock starts when the first audio arrives, as in Natively (not when Listen was pressed).
    if (s.lastPcmAt === 0) s.quietSinceMs = t - durMs
    s.lastPcmAt = t
    if ((!requireVad || speaking[key]) && pcmRms(chunk) >= speechRms) s.speechMsSinceQuiet += durMs
    const wait = stallBackoffMs(s.consecutive, stallMs, maxStallBackoffMs)
    if (!shouldDeclareStall({ nowMs: t, quietSinceMs: s.quietSinceMs, speechMsSinceQuiet: s.speechMsSinceQuiet, stallMs: wait, stallSpeechMs })) {
      return false
    }
    const info = {
      channel: key,
      quietForMs: t - s.quietSinceMs,
      speechMs: Math.round(s.speechMsSinceQuiet),
      consecutive: s.consecutive + 1,
      lastTranscriptAt: s.lastTranscriptAt,
    }
    s.consecutive += 1
    s.quietSinceMs = t
    s.speechMsSinceQuiet = 0
    stalled = true
    lastStallAt = t
    try {
      onStall?.(info)
    } catch {
      /* ignore */
    }
    return true
  }

  /** Any transcript, interim or final, proves the provider is alive. Pass the channel it came from when known. */
  function noteTranscript(channel) {
    const t = now()
    const reset = (s) => {
      s.quietSinceMs = t
      s.speechMsSinceQuiet = 0
      s.consecutive = 0
      s.lastTranscriptAt = t
    }
    if (channel == null) sources.forEach(reset)
    else reset(sourceFor(channel, t).s)
    stalled = false
  }

  function getState() {
    return { listening, listenStartedAt, stalled, sources: Object.fromEntries(sources) }
  }

  return { start, stop, notePcm, noteTranscript, noteSpeaking, getState }
}

module.exports = { createSttStallWatchdog, STALL_DEFAULTS, pcmRms, pcmDurationMs, shouldDeclareStall, stallBackoffMs }
