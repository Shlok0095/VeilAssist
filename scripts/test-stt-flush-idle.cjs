// Copyright (c) 2026 VeilAssist. All rights reserved.
// Ask-time flush for streaming STT providers: an idle channel must not make the Ask wait the full timeout.
//
// Before: the flush waited for a NEW final. When the sentence had already been finalized (or nothing was said)
// no new final ever came, so every such Ask started 1.5 s late (Deepgram, Soniox, ElevenLabs).
// Now: nothing pending and no sign of life within a short grace period returns at once; anything pending, or any
// interim that shows up, still waits for the final exactly as before.
//
//   node --test scripts/test-stt-flush-idle.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { waitForFinalAfterNotify, DEFAULT_IDLE_GRACE_MS } = require('../lib/sttFlushUtils')
const { DeepgramChannel } = require('../lib/deepgramStt')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8')

test('callers that give no activity signal behave exactly as before (wait for a new final, else time out)', async () => {
  const t0 = Date.now()
  const out = await waitForFinalAfterNotify({ notify() {}, getLastFinalAt: () => 0, timeoutMs: 200 })
  assert.equal(out.timedOut, true)
  assert.ok(Date.now() - t0 >= 190)
  let finalAt = 0
  const done = waitForFinalAfterNotify({ notify: () => setTimeout(() => { finalAt = Date.now() }, 60), getLastFinalAt: () => finalAt, timeoutMs: 1500 })
  assert.equal((await done).final, true)
})

test('nothing pending and no activity: returns idle after the short grace, not after the full timeout', async () => {
  const t0 = Date.now()
  const out = await waitForFinalAfterNotify({
    notify() {},
    getLastFinalAt: () => 0,
    getActivityAt: () => 0,
    hasPending: () => false,
    idleGraceMs: 80,
    timeoutMs: 1500,
  })
  const took = Date.now() - t0
  assert.equal(out.idle, true)
  assert.equal(out.final, false)
  assert.ok(took >= 70 && took < 400, `idle return took ${took} ms`)
})

test('something pending: waits for the final that the flush produces', async () => {
  let finalAt = 0
  const t0 = Date.now()
  const out = await waitForFinalAfterNotify({
    notify: () => setTimeout(() => { finalAt = Date.now() }, 150),
    getLastFinalAt: () => finalAt,
    getActivityAt: () => 0,
    hasPending: () => true,
    idleGraceMs: 50,
    timeoutMs: 1500,
  })
  assert.equal(out.final, true)
  assert.ok(Date.now() - t0 >= 140, 'must not return idle while something is pending')
})

test('an interim that appears during the grace period turns the wait into a normal wait for the final', async () => {
  let activityAt = 0
  let finalAt = 0
  const out = await waitForFinalAfterNotify({
    notify: () => {
      setTimeout(() => { activityAt = Date.now() }, 40) // provider answers the flush with an interim
      setTimeout(() => { finalAt = Date.now() }, 220) // and the final follows
    },
    getLastFinalAt: () => finalAt,
    getActivityAt: () => activityAt,
    hasPending: () => false,
    idleGraceMs: 100,
    timeoutMs: 1500,
  })
  assert.equal(out.final, true)
  assert.equal(out.idle, undefined)
})

test('pending but the provider never delivers: still bounded by the timeout', async () => {
  const t0 = Date.now()
  const out = await waitForFinalAfterNotify({ notify() {}, getLastFinalAt: () => 0, getActivityAt: () => 0, hasPending: () => true, timeoutMs: 250 })
  assert.equal(out.timedOut, true)
  assert.ok(Date.now() - t0 >= 240)
})

test('without an explicit pending signal, very recent activity counts as pending', async () => {
  const out = await waitForFinalAfterNotify({
    notify() {},
    getLastFinalAt: () => 0,
    getActivityAt: () => Date.now() - 200, // a partial 200 ms ago: the speaker was just talking
    idleGraceMs: 50,
    timeoutMs: 300,
  })
  assert.equal(out.timedOut, true, 'recent activity must not be treated as idle')
})

test('Deepgram channel: an idle flush returns in about the grace period instead of 1.5 s', async () => {
  const finals = []
  const ch = new DeepgramChannel('sys', () => ({ apiKey: 'x' }), (text, isFinal) => finals.push([text, isFinal]))
  const t0 = Date.now()
  const out = await ch.flushAndWait()
  const took = Date.now() - t0
  assert.equal(out.idle, true)
  assert.ok(took < DEFAULT_IDLE_GRACE_MS + 250, `took ${took} ms`)
  assert.deepEqual(finals, [])
})

test('Deepgram channel: held finals are committed by the flush and the wait ends with the final', async () => {
  const finals = []
  const ch = new DeepgramChannel('sys', () => ({ apiKey: 'x' }), (text, isFinal) => finals.push([text, isFinal]))
  ch.handleMessage({ is_final: true, channel: { alternatives: [{ transcript: 'tell me about your recent role' }] } })
  assert.equal(ch.hasPending(), true)
  const out = await ch.flushAndWait()
  assert.equal(out.final, true)
  assert.deepEqual(finals.filter(([, f]) => f), [['tell me about your recent role', true]])
  assert.equal(ch.hasPending(), false)
})

test('Deepgram channel: an interim counts as pending until it is finalized, UtteranceEnd clears it', () => {
  const ch = new DeepgramChannel('mic', () => ({ apiKey: 'x' }), () => {})
  assert.equal(ch.hasPending(), false)
  ch.handleMessage({ is_final: false, channel: { alternatives: [{ transcript: 'and what would be' }] } })
  assert.equal(ch.hasPending(), true)
  assert.ok(ch.lastActivityAt > 0)
  ch.handleMessage({ type: 'UtteranceEnd' })
  assert.equal(ch.hasPending(), false)
})

test('Soniox and ElevenLabs hand the same activity signal to the shared waiter', () => {
  for (const file of ['sonioxStt.js', 'elevenLabsStt.js', 'deepgramStt.js']) {
    const src = read('lib', file)
    assert.match(src, /getActivityAt: \(\) => this\.lastActivityAt/, `${file} passes getActivityAt`)
  }
  // Soniox: turn text still waiting for its <end> / <fin> marker counts as pending.
  assert.match(read('lib', 'sonioxStt.js'), /hasPending: \(\) => this\.hasPending\(\)/)
  assert.match(read('lib', 'deepgramStt.js'), /hasPending: \(\) => this\.hasPending\(\)/)
})
