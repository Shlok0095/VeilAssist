const test = require('node:test')
const assert = require('node:assert/strict')
const { detectCodingShape } = require('../lib/codingShape.cjs')
const { resolveCodingPromptSignals } = require('../lib/codingPromptSignals.cjs')
const { referentScopeAllows } = require('../lib/referentScopeCheck.cjs')

test('detectCodingShape picks narrow vs solve shapes', () => {
  assert.equal(detectCodingShape('give me the code'), 'code')
  assert.equal(detectCodingShape('solve two sum'), 'solve')
  assert.equal(detectCodingShape('what is the time complexity'), 'complexity')
  assert.equal(detectCodingShape('walk me through your solution'), 'walkthrough')
})

test('continuation-only formats drop on producing shapes without prior', () => {
  const r = resolveCodingPromptSignals({
    question: 'give the time and space complexity',
    answerType: 'coding_question_answer',
    priorCodingTurnExists: false,
  })
  assert.ok(!r.codingFormat || r.codingShape)
})

test('referent scope blocks cross-family stale turn', () => {
  const latest = { id: 'b', answerType: 'coding_question_answer', timestamp: Date.now() }
  const old = { id: 'a', answerType: 'behavioral_interview_answer', timestamp: Date.now() - 1000 }
  assert.equal(referentScopeAllows('why?', old, latest), false)
  assert.equal(referentScopeAllows('why?', latest, latest), true)
})