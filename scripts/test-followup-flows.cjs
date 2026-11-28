// Copyright (c) 2026 VeilAssist. All rights reserved.
// 26 multi-turn follow-ups through the real pieces main uses: conversation memory -> resolveConversationFollowUp /
// resolveAutoFollowUp -> context block. Each case records the earlier turn(s) the way the ask pipeline does, then asks.
//
//   node --test scripts/test-followup-flows.cjs

const test = require('node:test')
const assert = require('node:assert/strict')

const { createConversationMemoryService } = require('../lib/conversationMemoryService')
const {
  resolveConversationFollowUp,
  resolveAutoFollowUp,
  describeScreenTurnQuestion,
  looksLikeNonAnswer,
} = require('../lib/followUpResolver')

const ML_Q = 'tell me what is machine learning and how does it different from deep learning?'
const ML_A =
  'Machine learning teaches a model patterns from data; deep learning is the subset that uses many-layer neural networks and learns its own features, usually needing far more data and compute.'
const TRANSFORMER_Q = 'why we are using transformers architecture.'
const TRANSFORMER_A =
  'Transformers use self-attention, so every token can look at every other token in parallel. That trains faster than RNNs and captures long-range context.'
const TWO_SUM_Q = 'Solve two sum.'
const TWO_SUM_A =
  '## Approach\nUse a hash map from value to index while scanning once.\n\n## Code\n```python\ndef two_sum(nums, target):\n    seen = {}\n    for i, n in enumerate(nums):\n        if target - n in seen:\n            return [seen[target - n], i]\n        seen[n] = i\n```\n\n## Complexity\nTime O(n), space O(n).'
const SCREEN_A =
  '## Approach\nCheck the empty input first, then loop once with a boolean flag.\n\n## Code\n```python\ndef f(xs):\n    return bool(xs)\n```\n\n## Complexity\nTime O(1), space O(1).'

function session(turns = []) {
  const memory = createConversationMemoryService()
  const id = 's1'
  const now = Date.now()
  turns.forEach((t, i) =>
    memory.record({
      sessionId: id,
      userMessage: t.q,
      assistantAnswer: t.a,
      answerType: t.type || '',
      looksLikeCodingAnswer: !!t.coding,
      timestamp: t.at ?? now - (turns.length - i) * 1000,
    }),
  )
  return { memory, id, now }
}

const ask = (s, question, surface = 'interview') =>
  resolveConversationFollowUp({ question, sessionId: s.id, memory: s.memory, surface })

test('1 bare "tell me more" binds the most recent answer', () => {
  const s = session([{ q: ML_Q, a: ML_A, type: 'technical_concept_answer' }])
  const r = ask(s, 'tell me more')
  assert.ok(r && !r.needsClarification)
  assert.match(r.contextBlock, /machine learning/i)
})

test('2 bare "why?" after transformers', () => {
  const s = session([{ q: TRANSFORMER_Q, a: TRANSFORMER_A, type: 'technical_concept_answer' }])
  const r = ask(s, 'why?')
  assert.ok(r && !r.needsClarification)
  assert.match(r.resolvedQuestion || r.contextBlock, /transformer|attention/i)
})

test('3 "what is the complexity" after code is a coding follow-up', () => {
  const s = session([{ q: TWO_SUM_Q, a: TWO_SUM_A, type: 'coding_question_answer', coding: true }])
  const r = ask(s, 'what is the complexity')
  assert.equal(r.kind, 'coding')
  assert.equal(r.forbidProfileContext, true)
  assert.match(r.contextBlock, /two sum/i)
})

test('4 "do it in java" after code keeps the problem and blocks the profile', () => {
  const s = session([{ q: TWO_SUM_Q, a: TWO_SUM_A, type: 'coding_question_answer', coding: true }])
  const r = ask(s, 'do it in java')
  assert.equal(r.kind, 'coding')
  assert.equal(r.forbidProfileContext, true)
})

test('5 "dry run it" after code', () => {
  const s = session([{ q: TWO_SUM_Q, a: TWO_SUM_A, type: 'coding_question_answer', coding: true }])
  const r = ask(s, 'dry run it')
  assert.equal(r.kind, 'coding')
  assert.match(r.contextBlock, /def two_sum/)
})

test('6 "just the code" after code', () => {
  const s = session([{ q: TWO_SUM_Q, a: TWO_SUM_A, type: 'coding_question_answer', coding: true }])
  const r = ask(s, 'just the code')
  assert.equal(r.kind, 'coding')
  assert.equal(r.explicitCodingContract, 'code_only')
})

test('7 topic shift after a skill answer rewrites to the new skill', () => {
  const s = session([{ q: 'Rate your Python skills out of 10.', a: 'About an 8, mostly data tooling.', type: 'skill_experience_answer' }])
  const r = ask(s, 'and what about SQL?')
  assert.ok(r && r.resolvedQuestion, JSON.stringify(r))
  assert.match(r.resolvedQuestion, /SQL/)
})

test('8 behavioral improvement follow-up', () => {
  const s = session([{ q: 'What is your biggest weakness?', a: 'I over-polish before sharing work.', type: 'behavioral_interview_answer' }])
  const r = ask(s, 'how are you improving on it')
  assert.ok(r && r.resolvedQuestion, JSON.stringify(r))
  assert.match(r.resolvedQuestion, /improving/i)
})

test('9 project drill-in', () => {
  const s = session([{ q: 'Tell me about a project you built.', a: 'I built ShadowAssist, an Electron overlay.', type: 'project_answer' }])
  const r = ask(s, 'how was it built?')
  assert.ok(r && !r.needsClarification, JSON.stringify(r))
})

test('10 correction swaps the named technology', () => {
  const s = session([{ q: 'What is the difference between REST and gRPC?', a: 'REST is resource oriented over HTTP; gRPC uses protobuf over HTTP/2.', type: 'technical_concept_answer' }])
  const r = ask(s, 'sorry I meant GraphQL')
  assert.ok(r && r.resolvedQuestion, JSON.stringify(r))
  assert.match(r.resolvedQuestion, /GraphQL and gRPC/)
})

test('11 "make it shorter" edits the prior answer', () => {
  const s = session([{ q: ML_Q, a: ML_A, type: 'technical_concept_answer' }])
  const r = ask(s, 'make it shorter')
  assert.equal(r.kind, 'refinement')
  assert.match(r.contextBlock, /Previous answer/)
  assert.match(r.contextBlock, /neural networks/)
})

test('12 "rewrite this meeting summary" names a new subject, so "this" does not point at the last answer', () => {
  const s = session([{ q: ML_Q, a: ML_A, type: 'technical_concept_answer' }])
  assert.equal(ask(s, 'rewrite this meeting summary'), null)
  // ...while the same verb with a real back-reference still edits the answer (Natively agrees on both).
  assert.equal(ask(s, 'rewrite that answer').kind, 'refinement')
})

test('13 bare "why?" with no prior asks for context instead of guessing', () => {
  const r = ask(session([]), 'why?', 'what_to_answer')
  assert.equal(r.needsClarification, true)
  assert.ok(r.clarificationText)
})

test('14 bare "go on" on the coding surface with no prior', () => {
  const r = ask(session([]), 'go on', 'coding')
  assert.equal(r.needsClarification, true)
})

test('15 a fresh long question is not a follow-up', () => {
  const s = session([{ q: ML_Q, a: ML_A, type: 'technical_concept_answer' }])
  assert.equal(ask(s, 'explain how garbage collection works in the JVM and why pauses happen'), null)
})

test('16 a new coding problem is not a continuation of the old one', () => {
  const s = session([{ q: TWO_SUM_Q, a: TWO_SUM_A, type: 'coding_question_answer', coding: true }])
  const r = ask(s, 'solve reverse a linked list')
  assert.ok(!r || r.kind !== 'coding' || /reverse|shift|PREVIOUS FORMAT/i.test(r.contextBlock || ''))
})

test('17 "eli5" after an answer is a refinement', () => {
  const s = session([{ q: TRANSFORMER_Q, a: TRANSFORMER_A, type: 'technical_concept_answer' }])
  assert.equal(ask(s, 'eli5').kind, 'refinement')
})

test('18 "where have you used it" after a skill answer', () => {
  const s = session([{ q: 'What is your experience with Python?', a: 'Four years, mostly data pipelines.', type: 'skill_experience_answer' }])
  const r = ask(s, 'where have you used it')
  assert.ok(r && r.resolvedQuestion, JSON.stringify(r))
})

test('19 "of using those?" after a concept answer completes from the prior exchange', () => {
  const s = session([{ q: ML_Q, a: ML_A, type: 'technical_concept_answer' }])
  const r = resolveAutoFollowUp({ question: 'of using those?', sessionId: s.id, memory: s.memory })
  assert.ok(r, 'treated as a follow-up')
  assert.match(r.contextBlock, /machine learning/i)
  assert.match(r.contextBlock, /fragment or a trailing clause/)
  assert.match(r.contextBlock, /Never reply that you lack context/)
})

test('20 "of using those?" after a SCREEN turn has a real referent', () => {
  const s = session([{ q: describeScreenTurnQuestion('What should I say about this?', SCREEN_A), a: SCREEN_A, type: 'coding_question_answer', coding: true }])
  const r = resolveAutoFollowUp({ question: 'of using those?', sessionId: s.id, memory: s.memory })
  assert.ok(r)
  assert.match(r.contextBlock, /Check the empty input first/)
  assert.doesNotMatch(r.contextBlock, /Asked \(most recent\): What should I say about this\?\s*\n/)
})

test('21 a spoken "and how does that scale" within ten minutes gets the prior exchange', () => {
  const s = session([{ q: TRANSFORMER_Q, a: TRANSFORMER_A }])
  const r = resolveAutoFollowUp({ question: 'and how does that scale', sessionId: s.id, memory: s.memory })
  assert.ok(r)
})

test('22 an answer older than ten minutes is not attached', () => {
  const old = Date.now() - 11 * 60 * 1000
  const s = session([{ q: TRANSFORMER_Q, a: TRANSFORMER_A, at: old }])
  assert.equal(resolveAutoFollowUp({ question: 'and how does that scale', sessionId: s.id, memory: s.memory }), null)
})

test('23 an explicit topic change is not a follow-up', () => {
  const s = session([{ q: TRANSFORMER_Q, a: TRANSFORMER_A }])
  assert.equal(resolveAutoFollowUp({ question: 'moving on, what is docker used for', sessionId: s.id, memory: s.memory }), null)
})

test('24 refusals are not remembered as exchanges', () => {
  assert.equal(looksLikeNonAnswer("The question on the screen is asking about the usage of something, but I don't have enough information to answer."), true)
  assert.equal(looksLikeNonAnswer("I'm not sure."), true)
  assert.equal(looksLikeNonAnswer(ML_A), false)
})

test('25 a specific screen question keeps its own words as the referent', () => {
  assert.equal(describeScreenTurnQuestion('Find the longest palindromic substring', SCREEN_A), 'Find the longest palindromic substring')
  assert.match(describeScreenTurnQuestion('What should I say about this?', SCREEN_A), /^What should I say about this\? \(the screen question; your answer began: Check the empty input first/)
})

test('26 with two topics in memory, "tell me more" binds the latest one', () => {
  const s = session([
    { q: ML_Q, a: ML_A, type: 'technical_concept_answer' },
    { q: TRANSFORMER_Q, a: TRANSFORMER_A, type: 'technical_concept_answer' },
  ])
  const r = ask(s, 'tell me more')
  assert.ok(r && !r.needsClarification)
  assert.match(r.contextBlock, /self-attention|transformer/i)
  assert.doesNotMatch(r.contextBlock, /Previous question:[\s\S]*machine learning/i)
})
