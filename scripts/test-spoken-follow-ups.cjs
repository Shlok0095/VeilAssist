// Copyright (c) 2026 VeilAssist. All rights reserved.
// A follow-up the interviewer SPEAKS ("can you do the same code in simplistic way without function keywords?") must be
// answered against the previous answer.
//
// Reported from a real session: the user pressed Ask right after that was said. A hotkey ask with speech is
// "screen-led" with no typed text, which the first follow-up wiring ignored, so the model got a screenshot with no code
// on it and answered "I don't see any code in the screenshot".
//
//   node --test scripts/test-spoken-follow-ups.cjs

const test = require('node:test')
const assert = require('node:assert/strict')

const { resolveConversationFollowUp, lastSpokenLine, normalizeFollowUpQuestion } = require('../lib/followUpResolver')
const { createConversationMemoryService } = require('../lib/conversationMemoryService')

const memoryWithCode = () => {
  const m = createConversationMemoryService()
  m.record({
    sessionId: 'overlay',
    userMessage: 'provide me the python code to find the second largest number from the list.',
    assistantAnswer: '```python\ndef second_largest(nums):\n    return sorted(set(nums))[-2]\n```\nO(n log n).',
  })
  return m
}
const kind = (q) => resolveConversationFollowUp({ question: q, sessionId: 'overlay', memory: memoryWithCode() })?.kind || null

test('the sentence from the real session is a coding follow-up', () => {
  assert.equal(kind('can you do the same code in simplistic way without function keywords?'), 'coding')
})

test('spoken variants: fillers, longer wording, removed constructs', () => {
  for (const q of [
    'Hmm, can you do the same code in a simpler way without using a function?',
    'uh, can you do the same solution in a cleaner way',
    'do it without a loop',
    'can you write that without recursion',
    'simplify the code',
    'make the code shorter',
    'can you do this without using sort',
  ]) assert.equal(kind(q), 'coding', q)
})

test('"can you explain that more?" is a bare follow-up, but a real question is not', () => {
  for (const q of ['can you explain that more?', 'can you elaborate on that', 'can you go on', 'Can you explain that a bit more?']) assert.equal(kind(q), 'bare', q)
  for (const q of ['can you explain recursion?', 'can you explain how a hash map handles collisions', 'can you tell me about your last role']) assert.equal(kind(q), null, q)
})

test('ordinary spoken questions and brand-new problems are not follow-ups', () => {
  for (const q of [
    'what is a mutex?',
    'walk me through your approach to caching',
    'tell me about a time you led a team',
    'provide me the python code to find the second largest number from the list.',
    'write a function that reverses a linked list',
    'how would you design a rate limiter',
    'okay so next question, what is your experience with Kafka',
  ]) assert.equal(kind(q), null, q)
})

test('lastSpokenLine judges the newest line, so a long transcript neither hides nor fakes a follow-up', () => {
  const transcript = 'Participant: tell me about yourself\nMe: I build LLM applications\nParticipant: can you do the same code simpler?'
  assert.equal(lastSpokenLine(transcript), 'can you do the same code simpler?')
  assert.equal(lastSpokenLine('Participant: hello'), 'hello')
  assert.equal(lastSpokenLine(''), '')
  assert.equal(lastSpokenLine(null), '')
  assert.equal(lastSpokenLine('Me: first\n\n  Participant: last one  \n'), 'last one')
})

test('only true disfluencies are stripped before judging; cue words like so/well/okay/right stay', () => {
  assert.equal(normalizeFollowUpQuestion('Participant: uh, okay, so can you explain that more?'), 'okay, so can you explain that more?')
  assert.equal(normalizeFollowUpQuestion('um, hmm, what is a mutex'), 'what is a mutex')
  assert.equal(normalizeFollowUpQuestion('so what is a mutex'), 'so what is a mutex')
  assert.equal(normalizeFollowUpQuestion('Right now we are using Python'), 'Right now we are using Python')
  assert.equal(kind('uh, okay, so can you explain that more?'), 'bare', 'the resolver still reads past the cue words')
})

test('with nothing earlier to refer to, a coding follow-up asks for clarification (main then answers a SPOKEN one normally)', () => {
  const empty = createConversationMemoryService()
  const r = resolveConversationFollowUp({ question: 'can you do the same code in simplistic way without function keywords?', sessionId: 'overlay', memory: empty })
  assert.equal(r.needsClarification, true)
})

test('the earlier answer reaches the model: the context block names the problem and carries the code', () => {
  const r = resolveConversationFollowUp({ question: 'can you do the same code in simplistic way without function keywords?', sessionId: 'overlay', memory: memoryWithCode() })
  assert.match(r.contextBlock, /PRIOR CODING PROBLEM/)
  assert.match(r.contextBlock, /second largest number/)
  assert.match(r.contextBlock, /def second_largest/)
  assert.match(r.contextBlock, /CURRENT FOLLOW-UP\s+can you do the same code in simplistic way/)
  assert.match(r.contextBlock, /do not ask which problem/i)
})
