#!/usr/bin/env node
/**
 * Screen-coding promotion (Natively isPromotedScreenCodingTurn): a screenshot Ask with empty /
 * "What should I say about this?" must enter the coding lane — not Conversational hmm/uh.
 *
 * Must NOT restore the rejected TASK rewrite that forced every screenshot into coding via instruction text
 * (see test-empty-ask-guard.cjs).
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {
  isDeicticAsk,
  isScreenOnlyAsk,
  isImageCodingAsk,
  isPromotedScreenCodingTurn,
  screenPromotedCodingSignals,
  isRepeatPressAsk,
} = require('../lib/codingPromptSignals.cjs')

function test(name, fn) {
  fn()
  console.log(`  PASS  ${name}`)
}

test('empty ask + image promotes', () => {
  assert.equal(
    isPromotedScreenCodingTurn({ alreadyCoding: false, question: '', hasImages: true }),
    true,
  )
})

test('What should I say about this? + image promotes', () => {
  assert.equal(isDeicticAsk('What should I say about this?'), true)
  assert.equal(isScreenOnlyAsk('What should I say about this?'), true)
  assert.equal(isImageCodingAsk('What should I say about this?'), true)
  assert.equal(
    isPromotedScreenCodingTurn({
      alreadyCoding: false,
      question: 'What should I say about this?',
      hasImages: true,
    }),
    true,
  )
})

test('bare What should I say? + image promotes', () => {
  assert.equal(
    isPromotedScreenCodingTurn({ alreadyCoding: false, question: 'What should I say?', hasImages: true }),
    true,
  )
})

test('non-coding deictic over an image does NOT promote ("what would you change in this?")', () => {
  // Has a demonstrative (deictic) but names no code — Natively #742 keeps its own route.
  assert.equal(isDeicticAsk('what would you change in this?'), true)
  assert.equal(isImageCodingAsk('what would you change in this?'), false)
  assert.equal(
    isPromotedScreenCodingTurn({
      alreadyCoding: false,
      question: 'what would you change in this?',
      hasImages: true,
    }),
    false,
  )
})

test('already-coding turns are not re-promoted', () => {
  assert.equal(
    isPromotedScreenCodingTurn({ alreadyCoding: true, question: '', hasImages: true }),
    false,
  )
})

test('text-only promotion needs a structural stub, not any page', () => {
  assert.equal(
    isPromotedScreenCodingTurn({
      alreadyCoding: false,
      question: '',
      hasImages: false,
      screenText: 'Welcome to our CRM dashboard',
    }),
    false,
  )
  assert.equal(
    isPromotedScreenCodingTurn({
      alreadyCoding: false,
      question: '',
      hasImages: false,
      screenText: 'class Solution:\n  def twoSum(self, nums, target):\n    pass',
    }),
    true,
  )
})

test('screenPromotedCodingSignals marks codingTask and solve for an empty ask', () => {
  const s = screenPromotedCodingSignals('')
  assert.equal(s.codingTask, true)
  assert.equal(s.codingShape, 'solve')
  assert.equal(isRepeatPressAsk('', s.codingShape), true)
})

test('main wires promotion before the interview suffix (CODING, not spoken hmm/uh)', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main', 'index.js'), 'utf8')
  assert.match(main, /isPromotedScreenCodingTurn\(/)
  assert.match(main, /screenPromotedCodingSignals\(/)
  assert.match(main, /SCREEN_DIRECT_VISION_INSTRUCTION/)
  assert.match(main, /promotedScreenCodingTurn/)
  const promoteAt = main.indexOf('promotedScreenCodingTurn = true')
  const suffixAt = main.indexOf('getInterviewAnswerSuffixFromStore(store, interviewSuffixOpts)')
  const contractAt = main.indexOf('buildCodingContractPrompt(appliedCodingFormat')
  assert.ok(promoteAt > 0 && suffixAt > promoteAt, 'promotion before interview suffix')
  assert.ok(contractAt > suffixAt, 'coding contract after suffix')
  // Reminder uses the same opts that force coding after promotion
  assert.match(main, /forceCodingContract: effectiveAnswerContract === 'coding_answer'/)
  // Still must not route from the old TASK instruction text
  assert.doesNotMatch(main, /provide complete runnable solution code/)
})

test('looksLikeCodingAnswer is recorded for promoted / answer-text coding turns', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main', 'index.js'), 'utf8')
  const rec = main.slice(main.indexOf('const looksCoding ='), main.indexOf('conversationMemory.record({'))
  assert.match(rec, /promotedScreenCodingTurn/)
  assert.match(rec, /looksLikeCodingAnswer\(fullText\)/)
})

console.log('All screen-coding promotion checks passed.')
