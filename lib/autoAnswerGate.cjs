// Copyright (c) 2026 VeilAssist contributors.
// Hitodama Auto Answer dispatch gate (clean-room). Does not load nativelyPort.

'use strict';

const { collapseSpaces, sameAsk } = require('./veilHitodamaAutoAnswer/text.cjs');

/**
 * @param {{
 *   enabled: boolean,
 *   meetingActive: boolean,
 *   generationNow: number,
 *   generationAtSchedule: number,
 *   lastQuestion: string,
 *   lastAnsweredQuestion?: string,
 *   engineAccepting: boolean,
 * }} input
 */
function evaluateAutoAnswerGate(input) {
  const question = collapseSpaces(input?.lastQuestion);
  if (!question) return { dispatch: false, reason: 'empty_question', question: '' };
  if (input?.enabled !== true) return { dispatch: false, reason: 'disabled', question };
  if (input?.meetingActive !== true) return { dispatch: false, reason: 'no_meeting', question };
  if (input?.engineAccepting === false) return { dispatch: false, reason: 'engine_busy', question };

  const now = Number(input?.generationNow) || 0;
  const at = Number(input?.generationAtSchedule);
  if (Number.isFinite(at) && at !== now) {
    return { dispatch: false, reason: 'stale_generation', question };
  }

  if (input?.lastAnsweredQuestion && sameAsk(question, input.lastAnsweredQuestion)) {
    return { dispatch: false, reason: 'duplicate', question };
  }

  return { dispatch: true, reason: 'ok', question };
}

module.exports = { evaluateAutoAnswerGate };
