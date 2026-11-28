// Copyright (c) 2026 VeilAssist. All rights reserved.
// Follow-ups: "other solution to do the same code?", "make it shorter", "Continue." must be answered against the
// previous answer, and nothing else may ever receive an earlier answer.
//
// Reported: those messages were answered cold, so in Interview mode the model invented resume stories. The follow-up
// resolver existed but Ask never called it.
//
//   node --test scripts/test-follow-up-wiring.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { resolveConversationFollowUp } = require('../lib/followUpResolver')
const { createConversationMemoryService } = require('../lib/conversationMemoryService')
const { routeContext } = require('../lib/contextRouter')

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8')
const main = read('main', 'index.js')

function memoryWith(turns) {
  const memory = createConversationMemoryService()
  for (const t of turns) memory.record({ sessionId: 'overlay', ...t })
  return memory
}
const CODE_TURN = {
  userMessage: 'provide me the python code to find the second largest number from the list.',
  assistantAnswer: '```python\ndef second_largest(nums):\n    return sorted(set(nums))[-2]\n```\nO(n log n).',
}
const TALK_TURN = { userMessage: 'tell me about yourself', assistantAnswer: 'I am an ML engineer who builds LLM applications.' }
const kindOf = (q, memory = memoryWith([TALK_TURN, CODE_TURN])) => resolveConversationFollowUp({ question: q, sessionId: 'overlay', memory })?.kind || null

test('coding follow-ups are recognised', () => {
  for (const q of [
    'other solution to do the same code?',
    'same code differently',
    'give me another approach',
    'any other solution?',
    'a faster algorithm',
    'now in Java',
    'do it in Python',
    'in JavaScript',
    'do it in O(n)',
    'constant space',
    'without extra space',
    'optimize it',
  ]) assert.equal(kindOf(q), 'coding', q)
})

test('tone and length edits are edits to the last answer, not code requests', () => {
  for (const q of ['make it more casual', 'make it more confident', 'make it more formal', 'make it shorter', 'shorten it', 'simplify it', 'another way', 'another version of that answer']) {
    assert.equal(kindOf(q), 'refinement', q)
  }
})

test('bare continuations resolve against the last turn', () => {
  const r = resolveConversationFollowUp({ question: 'Continue.', sessionId: 'overlay', memory: memoryWith([TALK_TURN, CODE_TURN]) })
  assert.equal(r.kind, 'bare')
  assert.match(r.contextBlock, /CURRENT FOLLOW-UP/)
  assert.match(r.contextBlock, /second_largest/, 'the previous answer is attached')
})

test('new questions are NOT follow-ups, so they never receive an earlier answer', () => {
  for (const q of [
    'what is a mutex?',
    'provide me the python code to find the second largest number from the list.',
    'tell me about your last project',
    'how do I reverse a linked list in java?',
    'explain hash maps in Python',
    'walk me through your approach to caching',
  ]) assert.equal(kindOf(q), null, q)
})

test('with no earlier answer a follow-up asks for clarification instead of reaching the model', () => {
  const empty = createConversationMemoryService()
  for (const q of ['Continue.', 'other solution to do the same code?', 'make it shorter']) {
    const r = resolveConversationFollowUp({ question: q, sessionId: 'overlay', memory: empty })
    assert.equal(r.needsClarification, true, q)
  }
})

test('a coding follow-up routes as coding with the resume forbidden, even in Interview mode', () => {
  const routed = routeContext({
    mode: 'looking-for-work',
    profileAvailable: true,
    source: 'manual_input',
    userQuery: `other solution to do the same code? ${CODE_TURN.userMessage}`,
  })
  assert.equal(routed.plan.answerType, 'coding_question_answer')
  assert.equal(routed.useResume, false)
})

test('main wires follow-ups for typed, hotkey and spoken asks, never for auto asks', () => {
  assert.match(main, /const conversationMemory = createConversationMemoryService\(\)/)
  assert.match(main, /const mayBeFollowUp = !isAutoSpeechAsk && !!followUpText && \(!isActionChipAsk \|\| chipRefersToLastAnswer\)/)
  // the text judged is the typed question, or the LATEST thing said (an interviewer's spoken follow-up)
  assert.match(main, /const followUpText = userQ\s*\? currentQuestion\s*: normalizeFollowUpQuestion\(structuredActiveQuestion \|\| lastSpokenLine\(audioCombined\)\)/)
  // a spoken question that only LOOKS like a follow-up, with nothing earlier, is answered normally
  assert.match(main, /if \(followUp\?\.needsClarification && !userQ\) followUp = null/)
  assert.match(main, /if \(followUp\?\.contextBlock\)/)
  assert.match(main, /withActiveCodingProblem/)
  assert.match(main, /buildCodingContractPrompt/)
  // a resolved follow-up owns the turn: no screenshot, no screen-led instructions, no stale pre-captured image
  assert.match(main, /const followUpOwnsTurn = !!followUp\?\.turn/)
  assert.match(main, /let screenLed = isScreenMode && !followUpOwnsTurn/)
  assert.match(main, /const noScreen = !!_askMeta\?\.noScreen \|\| isAutoSpeechAsk \|\| followUpOwnsTurn/)
  assert.match(main, /if \(followUpOwnsTurn \|\| noScreen\) askRequestState\.clearPendingVision\(\)/)
  assert.match(main, /if \(screenLed && routeDecision\) \{/)
  assert.match(main, /if \(screenLed\) \{\s*fullSystem \+= `\\n\\n---\\n\$\{SCREEN_QUESTION_RULES\}`/)
  assert.match(main, /resolveConversationFollowUp\(\{\s*question: followUpText,\s*sessionId: conversationSessionId,/)
  assert.match(main, /followUp\?\.kind === 'coding' \|\| followUp\?\.kind === 'rewrite'\)/)
  assert.match(main, /There is no earlier answer to follow up on yet\. Ask a question first\./)
  // no-leak: coding follow-ups skip the mode/resume profile block
  assert.match(main, /forbidProfileContext/)
  assert.match(main, /maxTokensForCodingContract/)
  // no toggle: the old default-off setting stays gone
  assert.doesNotMatch(main, /conversationFollowUpsEnabled/)
})

test('main records a finished answer and forgets it on Clear, Listen start and Listen stop', () => {
  assert.match(main, /conversationMemory\.record\(\{\s*sessionId: conversationSessionId,/)
  // Empty, too-short and "I don't have enough information" replies are not kept (they would poison the next follow-up).
  assert.match(main, /if \(!looksLikeNonAnswer\(fullText\)\)/)
  assert.match(main, /describeScreenTurnQuestion\(currentQuestion \|\| userQ, fullText\)/)
  const clears = main.match(/conversationMemory\.clearSession\('overlay'\)/g) || []
  assert.equal(clears.length, 3, 'clearChat hotkey + stopSession + startSession')
  assert.match(main, /hotkeys\.register\('clearChat', \(\) => \{[\s\S]{0,160}conversationMemory\.clearSession\('overlay'\)/)
})

test('follow-ups expire: an answer older than 20 minutes is treated as a new topic', () => {
  assert.match(main, /const FOLLOW_UP_MAX_AGE_MS = 20 \* 60 \* 1000/)
  assert.match(main, /const freshTurn = \(turn\) => \(turn && Date\.now\(\) - Number\(turn\.timestamp \|\| 0\) <= FOLLOW_UP_MAX_AGE_MS \? turn : null\)/)
})

test('the Clarify and Follow up chips carry their id so main attaches the last answer', () => {
  const app = read('renderer', 'overlay', 'App.jsx')
  assert.match(app, /source: 'action-chip',\s*chipId: chip\.id,/)
  assert.match(app, /chipId: opts\.source === 'action-chip' \? opts\.chipId \|\| undefined : undefined,/)
  assert.match(main, /_askMeta\?\.chipId === 'clarify' \|\| _askMeta\?\.chipId === 'followup' \|\| _askMeta\?\.chipId === 'shorten'/)
})
