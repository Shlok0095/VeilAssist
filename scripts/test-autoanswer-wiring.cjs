#!/usr/bin/env node
// Copyright (c) 2026 VeilAssist. All rights reserved.
// Auto Answer is enabled again: store, main IPC, overlay ask path, General UI, transcript order.

const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const test = require('node:test')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const {
  DETECT_DEBOUNCE_MS,
  createTranscriptDetectScheduler,
  buildAutoAnswerUserPrompt,
  clipTranscriptTail,
} = require('../lib/autoAnswerTranscript.cjs')
const { evaluateAutoAnswerGate } = require('../lib/autoAnswerGate.cjs')

test('detect debounce matches reference Auto Answer stability (~900ms)', () => {
  assert.equal(DETECT_DEBOUNCE_MS, 900)
})

test('transcript detect order: endpoint then quiet then onDetect', async () => {
  const events = []
  let now = 1000
  const timers = []
  const sched = createTranscriptDetectScheduler({
    debounceMs: 900,
    coalesceMs: 5000,
    interimEmitMs: 100,
    now: () => now,
    setTimeoutFn: (fn, ms) => {
      const id = { fn, at: now + ms }
      timers.push(id)
      return id
    },
    clearTimeoutFn: (id) => {
      const i = timers.indexOf(id)
      if (i >= 0) timers.splice(i, 1)
    },
    onDetect: (text) => events.push(String(text)),
  })
  sched.endpoint('Participant: what is your biggest strength?')
  assert.equal(events.length, 0)
  now += 899
  for (const t of [...timers]) {
    if (t.at <= now) {
      const i = timers.indexOf(t)
      if (i >= 0) timers.splice(i, 1)
      t.fn()
    }
  }
  assert.equal(events.length, 0)
  now += 2
  for (const t of [...timers]) {
    if (t.at <= now) {
      const i = timers.indexOf(t)
      if (i >= 0) timers.splice(i, 1)
      t.fn()
    }
  }
  assert.equal(events.length, 1)
  assert.match(events[0], /biggest strength/i)
  sched.dispose?.()
})

test('auto-answer user prompt keeps transcript then last question then answered block', () => {
  const prompt = buildAutoAnswerUserPrompt('Participant: Tell me about React.\nMe: Sure.', 'Tell me about React', {
    durationSeconds: 30,
    answeredQuestions: ['What is JSX?'],
  })
  assert.match(prompt, /<transcription>/)
  assert.match(prompt, /Last question asked: Tell me about React/)
  assert.match(prompt, /<answered_questions>/)
  assert.match(prompt, /What is JSX/)
  assert.ok(prompt.indexOf('<transcription>') < prompt.indexOf('Last question asked'))
  assert.ok(prompt.indexOf('Last question asked') < prompt.indexOf('<answered_questions>'))
})

test('gate evaluates Hitodama Auto Answer dispatch rules', () => {
  const allowed = evaluateAutoAnswerGate({
      enabled: true,
      meetingActive: true,
      generationNow: 1,
      generationAtSchedule: 1,
      lastQuestion: 'Why React?',
      lastAnsweredQuestion: '',
      engineAccepting: true,
    })
  assert.equal(allowed.dispatch, true)
  assert.equal(allowed.question, 'Why React?')
  assert.equal(
    evaluateAutoAnswerGate({
      enabled: false,
      meetingActive: true,
      generationNow: 1,
      generationAtSchedule: 1,
      lastQuestion: 'Why React?',
      lastAnsweredQuestion: '',
      engineAccepting: true,
    }).reason,
    'disabled',
  )
})

test('main + overlay + General UI re-enable Auto Answer end-to-end wiring', () => {
  const main = read('main', 'index.js')
  assert.match(main, /key === 'assistAutoTrigger'[\s\S]{0,220}store\.set\('assistAutoTrigger',\s*v\)/)
  assert.doesNotMatch(
    main,
    /key === 'assistAutoTrigger'[\s\S]{0,160}store\.set\('assistAutoTrigger',\s*false\)/,
  )
  assert.match(main, /createSimpleAutoAnswerRuntime/)
  assert.match(main, /auto-answer:ingest/)
  assert.match(main, /auto-answer-dispatch/)
  assert.match(main, /simpleAutoAnswer\.onMeetingStart/)
  assert.match(main, /simpleAutoAnswer\.onEngineIdle/)

  const overlay = read('renderer', 'overlay', 'App.jsx')
  assert.doesNotMatch(overlay, /if \(opts\.auto === true\) return/)
  assert.match(overlay, /const isAuto = opts\.auto === true/)
  assert.match(overlay, /assistAutoTriggerRef\.current = v === true/)
  assert.match(overlay, /SPEECH_STABILITY_MS = 900/)
  assert.match(overlay, /auto-answer:ingest/)
  assert.match(overlay, /auto-answer-dispatch/)
  assert.match(overlay, /buildAutoAnswerUserPrompt/)
  assert.match(overlay, /decideAutoAnswerAction/)

  const display = read('renderer', 'settings', 'DisplaySettingsPanel.jsx')
  assert.match(display, /Auto Answer \(BETA\)/)
  assert.match(display, /assistAutoTriggerUi/)
  assert.match(display, /assistAutoTriggerUi/)
  assert.match(display, /questionDetectionEngine/)

  const store = read('lib', 'store.js')
  assert.match(store, /assistAutoTrigger:\s*\{\s*type:\s*'boolean'/)
  assert.match(store, /migrateDropToggleAutoAnswerHotkey/)
  assert.doesNotMatch(store, /migrateRetireAutoAnswer/)

  const engine = require('../lib/simpleAutoAnswerEngine.cjs')
  assert.equal(typeof engine.createSimpleAutoAnswerEngine, 'function')
  assert.equal(typeof engine.buildJudgePrompt, 'function')
  assert.match(engine.buildJudgePrompt({ candidate: 'Why?' }), /Hitodama Judge/)
  assert.equal(typeof clipTranscriptTail, 'function')
})

test('transcript order: final ingest then endpoint confirm then gate dispatch', () => {
  const events = []
  const { createSimpleAutoAnswerRuntime, detectVerdictToJudgeJson } = require('../lib/simpleAutoAnswerRuntime.cjs')
  let generation = 1
  let enabled = true
  let meeting = true
  let accepting = true
  const runtime = createSimpleAutoAnswerRuntime({
    isEnabled: () => enabled,
    isMeetingActive: () => meeting,
    meetingGeneration: () => generation,
    engineAccepting: () => accepting,
    answerStreamActive: () => false,
    recentTurns: () => [],
    dispatchToOverlay: (question) => events.push({ type: 'dispatch', question }),
    judgeCandidate: async (req) =>
      detectVerdictToJudgeJson(
        { ok: true, question: String(req.candidateText || '').trim(), questionFinal: true },
        req.candidateText,
      ),
    log: () => {},
  })
  runtime.onMeetingStart()
  runtime.ingest({
    text: 'What is your biggest strength?',
    final: true,
    speaker: 'interviewer',
    sttProvider: 'deepgram',
    punctuationSource: 'provider',
  })
  runtime.onProviderEndpoint()
  // Engine arms ENDPOINT_CONFIRM_MS (350) then consults; wait past stability+judge budget.
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const tick = () => {
      if (events.some((e) => e.type === 'dispatch')) {
        assert.match(events[0].question, /biggest strength/i)
        resolve()
        return
      }
      if (Date.now() - started > 8000) {
        reject(new Error(`no dispatch after wait; events=${JSON.stringify(events)}`))
        return
      }
      setTimeout(tick, 50)
    }
    tick()
  })
})
