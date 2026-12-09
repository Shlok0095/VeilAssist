// Copyright (c) 2026 VeilAssist contributors.
// Hitodama Auto Answer — utterance text helpers (clean-room). Original for VeilAssist remediation.

'use strict';

const ASK_CUES = /\b(who|what|when|where|why|how|which|whose|whom|can|could|would|should|will|is|are|was|were|do|does|did|may|might|shall|am)\b/i;

const TRIVIAL = new Set([
  'ok', 'okay', 'thanks', 'thank you', 'ty', 'cool', 'nice', 'great', 'sure',
  'yeah', 'yep', 'yup', 'mm', 'mmm', 'mhm', 'uh huh', 'uh-huh', 'right', 'got it',
]);

function collapseSpaces(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

function wordList(s) {
  const t = collapseSpaces(s);
  if (!t) return [];
  return t.split(' ').filter(Boolean);
}

function looksTrivial(s) {
  const key = collapseSpaces(s).toLowerCase().replace(/[.!,]+$/g, '');
  return TRIVIAL.has(key);
}

function looksLikeAsk(s) {
  const t = collapseSpaces(s);
  if (!t || looksTrivial(t)) return false;
  if (/\?\s*$/.test(t)) return true;
  if (ASK_CUES.test(t) && wordList(t).length >= 3) return true;
  return false;
}

function sameAsk(a, b) {
  return collapseSpaces(a).toLowerCase() === collapseSpaces(b).toLowerCase();
}

module.exports = {
  collapseSpaces,
  wordList,
  looksTrivial,
  looksLikeAsk,
  sameAsk,
};
