// Copyright (c) 2026 VeilAssist. All rights reserved.
// Auto Answer dispatch gate (mapped from reference evaluateAutoAnswerGate).

/**
 * @param {{
 *   enabled: boolean,
 *   meetingActive: boolean,
 *   generationNow: number,
 *   generationAtSchedule: number,
 *   lastQuestion?: string|null,
 *   lastAnsweredQuestion?: string|null,
 *   engineAccepting: boolean,
 * }} input
 */
function evaluateAutoAnswerGate(input) {
  if (!input.enabled) return { dispatch: false, reason: 'disabled' }
  if (!input.meetingActive) return { dispatch: false, reason: 'meeting_inactive' }
  if (input.generationNow !== input.generationAtSchedule) {
    return { dispatch: false, reason: 'stale_generation' }
  }
  const question = String(input.lastQuestion ?? '').trim()
  if (!question) return { dispatch: false, reason: 'no_question' }
  if (question === String(input.lastAnsweredQuestion ?? '').trim()) {
    return { dispatch: false, reason: 'already_answered' }
  }
  if (!input.engineAccepting) return { dispatch: false, reason: 'engine_busy_or_cooling' }
  return { dispatch: true, question }
}

module.exports = { evaluateAutoAnswerGate }
