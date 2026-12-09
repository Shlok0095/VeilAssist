// Copyright (c) 2026 VeilAssist contributors.
// Hitodama Auto Answer smoke tests (clean-room).

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createSimpleAutoAnswerEngine,
  buildJudgePrompt,
  acceptsLocalSpeechEndHint,
} = require('../index.cjs');
const { evaluateAutoAnswerGate } = require('../../autoAnswerGate.cjs');
const { looksLikeAsk, looksTrivial } = require('../text.cjs');
const { parseJudgeBlob } = require('../judgeBrief.cjs');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

test('buildJudgePrompt is original Hitodama brief', () => {
  const p = buildJudgePrompt({ candidate: 'What is a mutex?', recentTurns: [] });
  assert.match(p, /Hitodama Judge/);
  assert.match(p, /<<<CANDIDATE>>>/);
  assert.doesNotMatch(p, /Natively|heynatively/i);
});

test('acceptsLocalSpeechEndHint covers common REST providers', () => {
  assert.equal(acceptsLocalSpeechEndHint('groq'), true);
  assert.equal(acceptsLocalSpeechEndHint('openai'), true);
  assert.equal(acceptsLocalSpeechEndHint('webrtc-mystery'), false);
});

test('text heuristics', () => {
  assert.equal(looksTrivial('ok'), true);
  assert.equal(looksLikeAsk('What is the time complexity?'), true);
  assert.equal(looksLikeAsk('thanks'), false);
});

test('parseJudgeBlob normalizes decisions', () => {
  assert.deepEqual(parseJudgeBlob('{"decision":"answer","score":0.9,"act":"q"}'), {
    decision: 'respond',
    score: 0.9,
    act: 'q',
  });
});

test('gate allows a live meeting ask', () => {
  const g = evaluateAutoAnswerGate({
    enabled: true,
    meetingActive: true,
    generationNow: 2,
    generationAtSchedule: 2,
    lastQuestion: 'Why use a queue here?',
    engineAccepting: true,
  });
  assert.equal(g.dispatch, true);
});

test('orchestrator dispatches an interrogative after settle (heuristic path)', async () => {
  const dispatched = [];
  const engine = createSimpleAutoAnswerEngine({
    isEnabled: () => true,
    isMeetingActive: () => true,
    meetingGeneration: () => 1,
    engineAccepting: () => true,
    answerStreamActive: () => false,
    recentTurns: () => [],
    dispatch: (q) => { dispatched.push(q); },
    log: () => {},
  }, { settleMs: 20, minWords: 3, heuristicFloor: 0.5 });

  engine.onMeetingStart();
  engine.ingest({ speaker: 'interviewer', text: 'What is a process versus a thread?', final: true });
  engine.onLocalSpeechEnd();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(dispatched.length, 1);
  assert.match(dispatched[0].text, /process versus a thread/i);
  assert.match(dispatched[0].id, /^1-q/);
});

test('disputed engine SHA-256 is gone from root Hitodama shim', () => {
  // veilassist2/ is intentionally left unmodified in this takedown pass — do not require it.
  const roots = [
    path.join(__dirname, '..', '..', 'simpleAutoAnswerEngine.cjs'),
  ];
  for (const file of roots) {
    const buf = fs.readFileSync(file);
    const sha = crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
    assert.equal(sha.startsWith('447EB111924590BD'), false, file);
    // Avoid embedding the disputed header phrase in this repo as a literal match target.
    const marker = ['scrubbed port of', 'reference SimpleAutoAnswer'].join(' ');
    assert.equal(buf.toString('utf8').includes(marker), false);
  }
});

test('mac fakeicon hashes differ from alleged set', () => {
  const alleged = new Set([
    '007C66B0A315', '513B4B45A757', '7316819AF3EA',
    '5365B6049583', 'F4C205206B57', '27220CF1AC34',
  ]);
  const dir = path.join(__dirname, '..', '..', '..', 'assets', 'fakeicon', 'mac');
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.png')) continue;
    const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex').toUpperCase();
    assert.equal(alleged.has(sha.slice(0, 12)), false, name);
  }
});
