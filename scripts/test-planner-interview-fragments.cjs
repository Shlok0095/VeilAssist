// Copyright (c) 2026 VeilAssist. All rights reserved.
// In Interview mode, typed or hotkey text that is not about the candidate must not pull the resume.
//
// Reported: "Continue." and "other solution to do the same code?" were answered with stories from the resume
// ("in my recent role at ...") because the interview branch of the planner gave EVERY unmatched message the resume.
//
//   node --test scripts/test-planner-interview-fragments.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const { routeContext } = require('../lib/contextRouter')

const base = { mode: 'looking-for-work', profileAvailable: true, jdAvailable: false, referenceFilesAvailable: false, hasLiveTranscript: false }
const route = (userQuery, extra = {}) => routeContext({ ...base, source: 'manual_input', userQuery, ...extra })

test('requests and fragments typed in Interview mode never use the resume', () => {
  for (const q of [
    'Continue.',
    'other solution to do the same code?',
    'same code differently',
    'give me another approach',
    'make it shorter',
    'can you explain more?',
    'now in Java',
    'expand on that',
  ]) {
    const r = route(q)
    assert.equal(r.useResume, false, `"${q}" must not use the resume`)
    assert.equal(r.plan.profileContextPolicy, 'forbidden', q)
    assert.notEqual(r.plan.answerType, 'behavioral_interview_answer', q)
  }
})

test('questions about the candidate still use the resume', () => {
  for (const q of [
    'tell me about your last project',
    'have you used Kafka in production?',
    'why did you leave your previous company?',
    'what is your biggest weakness?',
    'tell me about a time you led a team',
    'tell me about yourself',
    'what would you do differently next time?',
    'help me answer this about my experience',
  ]) {
    const r = route(q)
    assert.equal(r.useResume, true, `"${q}" must use the resume`)
    assert.equal(r.plan.answerType === 'behavioral_interview_answer' || r.plan.answerType === 'identity_answer', true, q)
  }
})

test('a question heard from the interviewer keeps the resume even when its wording is neutral', () => {
  for (const source of ['what_to_answer', 'transcript']) {
    const r = route('walk me through the migration', { source, hasLiveTranscript: true })
    assert.equal(r.useResume, true, source)
    assert.equal(r.plan.answerType, 'behavioral_interview_answer', source)
  }
})

test('empty text (a hotkey ask with no typed question) keeps the previous interview behaviour', () => {
  const r = route('')
  assert.equal(r.plan.answerType, 'behavioral_interview_answer')
  assert.equal(r.useResume, true)
})

test('other modes are untouched', () => {
  for (const mode of ['general', 'team-meet', 'sales']) {
    const r = routeContext({ ...base, mode, source: 'manual_input', userQuery: 'Continue.' })
    assert.equal(r.useResume, false, mode)
  }
})

test('coding and concept routes in Interview mode are unchanged', () => {
  assert.equal(route('provide me the python code to find the second largest number from the list.').plan.answerType, 'coding_question_answer')
  assert.equal(route('explain how a transformer attention mechanism works').plan.answerType, 'technical_concept_answer')
})
