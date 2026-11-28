#!/usr/bin/env node
/**
 * An ask with nothing to answer (no typed question, no heard speech, no screenshot) must never reach the model.
 *
 * Seen in the wild: Ctrl+Enter / empty Send with an empty transcript and empty screenshot queue produced a full
 * "first non-repeating character" solution, invented by the model from the interview-mode prompt alone. The old
 * guard checked the renderer's structuredUserPrompt, which is never empty ("## TASK Analyze the attached
 * screenshot…" / "No context available."), and the screen-led guard ran after screenLed had been demoted.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'main', 'index.js'), 'utf8')
const overlaySrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'overlay', 'App.jsx'), 'utf8')

function test(name, fn) {
  fn()
  console.log(`  PASS  ${name}`)
}

// The renderer really does send non-empty prompts for empty asks (that is why the main-side check cannot use it).
test('renderer structured prompt is non-empty even with no context', () => {
  assert.match(overlaySrc, /No context available\./)
  assert.match(overlaySrc, /## TASK\\nAnalyze the attached screenshot/)
})

const guardStart = mainSrc.indexOf('const hasPastMeeting')
const guardBlock = mainSrc.slice(guardStart, guardStart + 1400)

test('main refuses an ask with no question, transcript, image, recalled meeting or skill', () => {
  assert.ok(guardStart > 0, 'guard present')
  assert.match(guardBlock, /!visionB64 && !phoneVisionB64 && !hasActionableText && !hasPastMeeting && !hasSkill/)
  assert.match(guardBlock, /model not called/)
  assert.match(guardBlock, /return \{ ok: false \}/)
})

test('guard does not depend on the renderer structured prompt', () => {
  const condLine = guardBlock.split('\n').find((l) => l.includes('if (!visionB64 && !phoneVisionB64'))
  assert.ok(condLine)
  assert.ok(!/structured/.test(condLine))
})

test('guard runs after screen-led demotion and remembers the ask wanted the screen', () => {
  const demote = mainSrc.indexOf('demoted screen-led')
  const asked = mainSrc.indexOf('const askedForScreen = screenLed')
  assert.ok(asked > 0 && asked < demote, 'askedForScreen captured before demotion')
  assert.ok(guardStart > demote, 'guard after demotion')
  assert.match(guardBlock, /Capture a screenshot first \(Ctrl\+H\)/)
})

// Behavioural mirror of the guard condition.
test('a screenshot ask is not classified from its own instruction text', () => {
  // That sentence is what every screen ask used to send. It matches the coding detector
  // ("provide … code"), so the turn was forced into Approach / Code / Complexity and the
  // model invented a problem when the screenshot had none.
  const { routeContext } = require('../lib/contextRouter.js')
  const instruction =
    'Analyze the attached screenshot. Identify and fully answer the question, problem, or task visible on screen. If it is a coding or algorithm question, provide complete runnable solution code.'
  const leaked = routeContext({ userQuery: instruction, mode: 'technical-interview', source: 'manual_input' })
  assert.equal(leaked.plan.answerType, 'coding_question_answer')
  assert.doesNotMatch(mainSrc, /structured\.slice\(\s*0,\s*600\s*\)/, 'the instruction is no longer part of the routed question')
  const screenOnly = routeContext({ userQuery: '', mode: 'technical-interview', source: 'manual_input' })
  assert.notEqual(screenOnly.plan.answerType, 'coding_question_answer')
  const real = routeContext({
    userQuery: 'Write a function that returns the first non-repeating character.',
    mode: 'technical-interview',
    source: 'manual_input',
  })
  assert.equal(real.plan.answerType, 'coding_question_answer', 'a real coding question still routes as code')
})

test('screen rules refuse to invent a problem when the screenshot has no question', () => {
  const rules = fs.readFileSync(path.join(__dirname, '..', 'lib', 'screenQuestionRules.cjs'), 'utf8')
  assert.match(rules, /nothing to answer/)
  assert.match(rules, /Do not invent a problem/)
  assert.match(rules, /only when a coding problem is actually visible/)
})

test('guard truth table', () => {
  const blocked = ({ vision, phone, text, meeting, skill }) => !vision && !phone && !text && !meeting && !skill
  const actionable = (s) => /[a-z0-9]/i.test(s)
  assert.equal(blocked({ text: actionable('\n\n') }), true, 'empty everything')
  assert.equal(blocked({ vision: true }), false, 'screenshot only')
  assert.equal(blocked({ text: actionable('what is a mutex') }), false, 'question')
  assert.equal(blocked({ text: actionable('[INTERVIEWER]: tell me about yourself') }), false, 'heard speech')
  assert.equal(blocked({ meeting: true }), false, 'recalled meeting')
  assert.equal(blocked({ skill: true }), false, 'skill invocation')
})
