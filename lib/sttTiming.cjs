// Copyright (c) 2026 VeilAssist. All rights reserved.
// How long VeilAssist waits in silence before it treats a spoken sentence as finished. These holds were raised on
// purpose so a long question with a thinking pause stays in one piece ("Balanced", the default and the behaviour
// before this setting existed). "Fast" commits sooner at the price of splitting a question whose pause is longer.

const PROFILES = Object.freeze({
  balanced: Object.freeze({
    id: 'balanced',
    speechEndedHoldMs: 1200, // overlay: silence before it tells the STT the speaker stopped
    vadHangoverFrames: 40, // local VAD: 30 ms frames of silence that close a segment (about 1200 ms)
    localGapFlushMs: 1200, // local STT: flush a segment when no audio arrives for this long
    localSpeechEndedArmMs: 800, // local STT: flush this long after the overlay reports speech ended
    deepgramUtteranceEndMs: 2800, // Deepgram: silence that closes a turn (the API minimum is 1000)
  }),
  fast: Object.freeze({
    id: 'fast',
    speechEndedHoldMs: 700,
    vadHangoverFrames: 22, // about 660 ms
    localGapFlushMs: 700,
    localSpeechEndedArmMs: 500,
    deepgramUtteranceEndMs: 1500,
  }),
})

let current = PROFILES.balanced

function resolveSttResponsiveness(value) {
  return value === 'fast' ? 'fast' : 'balanced'
}

/** Switch the active profile ('balanced' | 'fast'; anything else means balanced). Returns the profile. */
function setSttResponsiveness(value) {
  current = PROFILES[resolveSttResponsiveness(value)]
  return current
}

function getSttTiming() {
  return current
}

module.exports = { PROFILES, resolveSttResponsiveness, setSttResponsiveness, getSttTiming }
