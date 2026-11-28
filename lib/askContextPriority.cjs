// Copyright (c) 2026 VeilAssist. All rights reserved.

/**
 * Decide which context leads an Ask turn.
 *
 * Ctrl+Enter (process / queue): screen-led only when a queued screenshot will attach;
 * spoken transcript stays supporting. Empty queue → audio/transcript-led (no live capture).
 *
 * Ctrl+Shift+Enter (capture-and-ask): enqueues a frame then process — screen-led.
 * Auto Answer / follow-up / explicit noScreen stay audio-led.
 * Typed questions stay typed-led.
 */
function resolveAskContextPriority({
  hasTypedQuestion = false,
  noScreen = false,
  isVisionAsk = false,
  isScreenRead = false,
  hasSpeech = false,
  fallbackAssistSource = 'speech',
} = {}) {
  const hasVisionRequest = Boolean(isVisionAsk || isScreenRead) && !noScreen
  // Kept for callers/tests: true only when speech is present alongside a vision ask
  // (speech is supporting, not primary).
  const speechLedVisionAsk = Boolean(hasVisionRequest && hasSpeech)

  const promptMode = hasTypedQuestion
    ? 'typed'
    : noScreen
      ? 'audio'
      : hasVisionRequest
        ? 'screen'
        : 'audio'

  const assistTrigger = hasTypedQuestion
    ? (fallbackAssistSource === 'action-chip' ? 'action-chip' : 'typed')
    : hasVisionRequest
      ? 'screen'
      : fallbackAssistSource

  return { promptMode, assistTrigger, speechLedVisionAsk }
}

module.exports = { resolveAskContextPriority }
