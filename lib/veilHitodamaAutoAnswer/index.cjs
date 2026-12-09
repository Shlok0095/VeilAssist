// Copyright (c) 2026 VeilAssist contributors.
// Hitodama Auto Answer — public exports (clean-room).

'use strict';

const {
  HitodamaOrchestrator,
  createHitodamaOrchestrator,
  createSimpleAutoAnswerEngine,
  acceptsLocalSpeechEndHint,
  composeJudgeBrief,
  buildJudgePrompt,
} = require('./orchestrator.cjs');

module.exports = {
  HitodamaOrchestrator,
  createHitodamaOrchestrator,
  createSimpleAutoAnswerEngine,
  /** @deprecated alias kept for call sites that imported the class name */
  SimpleAutoAnswerEngine: HitodamaOrchestrator,
  acceptsLocalSpeechEndHint,
  composeJudgeBrief,
  buildJudgePrompt,
};
