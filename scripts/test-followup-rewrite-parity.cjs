// Reference-style follow-up rewrite parity smoke tests.
const test = require('node:test')
const assert = require('node:assert/strict')
const { resolveFollowUp, followUpContextFromTurn } = require('../lib/followUpRewrite.cjs')
const {
  resolveConversationFollowUp,
  detectExplicitCodingContract,
} = require('../lib/followUpResolver')
const { createConversationMemoryService } = require('../lib/conversationMemoryService')
const { isBareCodeRequest, isCodingContinuation } = require('../lib/codingFollowup.cjs')

test('topic shift after skill rating rewrites to experience question', () => {
  const ctx = {
    latestQuestion: 'and what about react?',
    previousQuestion: 'Rate your Python skills out of 10.',
    previousAnswerType: 'skill_experience_answer',
    lastEntity: '',
    lastSkill: 'python',
    hasPriorContext: true,
  }
  const r = resolveFollowUp(ctx)
  assert.equal(r.reason, 'topic_shift_skill')
  assert.match(r.resolvedQuestion, /react/i)
})

test('bare code token request is coding continuation', () => {
  assert.equal(isBareCodeRequest('just the code'), true)
  assert.equal(isCodingContinuation('just the code'), true)
})

test('inline script contract on spoken follow-up', () => {
  assert.equal(
    detectExplicitCodingContract('can you do the same code without function keywords?'),
    'inline_script_only',
  )
})

test('rewrite path resolves expand after coding turn', () => {
  const memory = createConversationMemoryService()
  memory.record({
    sessionId: 'overlay',
    userMessage: 'second largest in a list',
    assistantAnswer: '```python\ndef f():\n  pass\n```',
    answerType: 'coding_question_answer',
    looksLikeCodingAnswer: true,
  })
  const r = resolveConversationFollowUp({
    question: 'expand',
    sessionId: 'overlay',
    memory: {
      getLastCodingTurn: (sid) => memory.getLastCodingTurn(sid),
      resolveSameSession: (sid, q) => memory.resolveSameSession(sid, q),
    },
  })
  assert.ok(r)
  assert.equal(r.kind, 'bare')
  assert.match(r.resolvedQuestion, /previous coding/i)
})

test('main wires coding contract prompt and conversation state', () => {
  const fs = require('node:fs')
  const main = fs.readFileSync(require('node:path').join(__dirname, '..', 'main', 'index.js'), 'utf8')
  assert.match(main, /buildCodingContractPrompt/)
  assert.match(main, /codingConversationState\.recordCodingTurn/)
  assert.match(main, /withActiveCodingProblem/)
})