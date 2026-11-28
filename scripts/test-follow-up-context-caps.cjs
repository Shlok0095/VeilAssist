// Copyright (c) 2026 VeilAssist. All rights reserved.
// provider-aligned follow-up context: caps, format contracts, no-profile coding path.
//
//   node --test scripts/test-follow-up-context-caps.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const {
  MAX_CODING_PRIOR_ANSWER_CHARS,
  MAX_CODING_PRIOR_QUESTION_CHARS,
  MAX_TURN_ANSWER_CHARS,
  MAX_TURN_QUESTION_CHARS,
  buildContextBlock,
  codingFormatDirective,
  detectExplicitCodingContract,
  maxTokensForCodingContract,
  resolveConversationFollowUp,
} = require('../lib/followUpResolver')
const { createConversationMemoryService } = require('../lib/conversationMemoryService')

const main = fs.readFileSync(path.join(__dirname, '..', 'main', 'index.js'), 'utf8')
const overlay = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'overlay', 'App.jsx'), 'utf8')

const HUGE_CODE = `${'x'.repeat(500)}\n\`\`\`python\n${'print(1)\n'.repeat(400)}\n\`\`\`\n${'y'.repeat(500)}`
const HUGE_Q = `Q: ${'find the second largest '.repeat(40)}`

function memoryWithCode(answer = HUGE_CODE) {
  const memory = createConversationMemoryService()
  memory.record({
    sessionId: 'overlay',
    userMessage: HUGE_Q,
    assistantAnswer: answer,
    mode: 'coding_answer',
  })
  return memory
}

test('Context caps match codingFollowup / conversation-state', () => {
  assert.equal(MAX_CODING_PRIOR_QUESTION_CHARS, 400)
  assert.equal(MAX_CODING_PRIOR_ANSWER_CHARS, 2400)
  assert.equal(MAX_TURN_QUESTION_CHARS, 1200)
  assert.equal(MAX_TURN_ANSWER_CHARS, 1200)
})

test('coding prior context is clipped to 400 / 2400 (not the old 4200 dump)', () => {
  const block = buildContextBlock(
    'coding',
    { userMessage: HUGE_Q, assistantAnswer: HUGE_CODE },
    'give the time and space complexity',
    'complexity_only',
  )
  assert.ok(block.length < 4200, `block still too large: ${block.length}`)
  assert.match(block, /PRIOR CODING PROBLEM/)
  assert.match(block, /ANSWER FORMAT/)
  assert.match(block, /time and space complexity/i)
  assert.match(block, /Do not include resume/)
  assert.ok(!block.includes('x'.repeat(500)) || block.indexOf('…') > 0)
  const priorAns = block.split('Previous answer/solution:\n')[1]?.split('\n\n##')[0] || ''
  assert.ok(priorAns.length <= MAX_CODING_PRIOR_ANSWER_CHARS + 5, priorAns.length)
})

test('refinement / bare prior answers use the 1200 ring cap', () => {
  const long = 'A'.repeat(5000)
  const refinement = buildContextBlock('refinement', { userMessage: 'intro', assistantAnswer: long }, 'make it shorter')
  const bare = buildContextBlock('bare', { userMessage: 'intro', assistantAnswer: long }, 'Continue.')
  for (const block of [refinement, bare]) {
    const prior = block.split('Previous answer:\n')[1] || block.split('You answered:\n')[1] || ''
    const body = prior.split('\n\n##')[0] || prior
    assert.ok(body.length <= MAX_TURN_ANSWER_CHARS + 5, body.length)
  }
})

test('explicit coding contracts detect and shrink maxTokens', () => {
  assert.equal(detectExplicitCodingContract('Give the time and space complexity'), 'complexity_only')
  assert.equal(detectExplicitCodingContract('just the code'), 'code_only')
  assert.equal(detectExplicitCodingContract('dry run it'), 'dry_run_only')
  assert.equal(detectExplicitCodingContract('explain only, no code'), 'explain_only')
  assert.equal(
    detectExplicitCodingContract(
      'can you do the same code in simplistic way without function keywords?',
    ),
    'inline_script_only',
  )
  assert.equal(maxTokensForCodingContract('complexity_only'), 320)
  assert.equal(maxTokensForCodingContract('code_only'), 900)
  assert.match(codingFormatDirective('inline_script_only'), /Forbidden: def/)
  assert.match(codingFormatDirective('complexity_only'), /complexity/i)
})

test('resolveConversationFollowUp sets forbidProfileContext on coding', () => {
  const r = resolveConversationFollowUp({
    question: 'other solution to do the same code?',
    sessionId: 'overlay',
    memory: memoryWithCode('```python\ndef f():\n  return 1\n```'),
  })
  assert.equal(r.kind, 'coding')
  assert.equal(r.forbidProfileContext, true)
  assert.ok(r.contextBlock.length < 3500, r.contextBlock.length)
})

test('complexity follow-up attaches format contract and prior code', () => {
  const r = resolveConversationFollowUp({
    question: 'Give the time and space complexity',
    sessionId: 'overlay',
    memory: memoryWithCode('```python\ndef second_largest(nums):\n    return sorted(set(nums))[-2]\n```'),
  })
  assert.equal(r.kind, 'coding')
  assert.equal(r.explicitCodingContract, 'complexity_only')
  assert.match(r.contextBlock, /second_largest/)
  assert.match(r.contextBlock, /ANSWER FORMAT/)
  assert.doesNotMatch(r.contextBlock, /teamwork/)
})

test('main skips profile and VL wait on coding follow-ups', () => {
  assert.match(main, /forbidProfileContext/)
  assert.match(main, /profile skipped \(no-leak coding path\)/)
  assert.match(main, /maxTokensForCodingContract/)
  assert.match(main, /followUpOwnsTurn\s*\?\s*4000/)
  assert.match(main, /followUpOwnsTurn \|\| !nvidiaKey \|\| provider !== 'nvidia'/)
  assert.match(main, /followUpOwnsTurn \|\| hasOverlaySpeechContext/)
})

test('overlay skips STT flush for the Continue / follow-up hotkey', () => {
  assert.match(overlay, /opts\.source === 'follow-up'/)
})

test('overlay skips STT flush for queue-only screen asks (H then Enter)', () => {
  assert.match(overlay, /queueScreenAsk/)
  assert.match(overlay, /screenPolicy === 'queue'/)
})
