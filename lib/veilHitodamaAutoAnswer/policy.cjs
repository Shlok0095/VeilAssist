// Copyright (c) 2026 VeilAssist contributors.
// Hitodama Auto Answer — independent decision thresholds (clean-room).

'use strict';

const DEFAULTS = Object.freeze({
  respondFloor: 0.55,
  heuristicFloor: 0.62,
  minWords: 3,
  settleMs: 650,
  earlyJudgeMs: 280,
  maxBufferChars: 1200,
});

function mergePolicy(input) {
  const src = input && typeof input === 'object' ? input : {};
  return {
    respondFloor: num(src.respondFloor ?? src.answerFloor, DEFAULTS.respondFloor),
    heuristicFloor: num(src.heuristicFloor, DEFAULTS.heuristicFloor),
    minWords: Math.max(1, Math.floor(num(src.minWords, DEFAULTS.minWords))),
    settleMs: Math.max(0, Math.floor(num(src.settleMs ?? src.stabilityMs, DEFAULTS.settleMs))),
    earlyJudgeMs: Math.max(0, Math.floor(num(src.earlyJudgeMs, DEFAULTS.earlyJudgeMs))),
    maxBufferChars: Math.max(80, Math.floor(num(src.maxBufferChars, DEFAULTS.maxBufferChars))),
  };
}

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function shouldRespond(blob, policy, heuristicOk) {
  if (!blob) return heuristicOk && true;
  if (blob.decision === 'skip') return false;
  if (blob.decision === 'hold') return false;
  if (blob.decision === 'respond') return blob.score >= policy.respondFloor;
  return false;
}

module.exports = { DEFAULTS, mergePolicy, shouldRespond };
