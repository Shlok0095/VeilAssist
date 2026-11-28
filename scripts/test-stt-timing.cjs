// Copyright (c) 2026 VeilAssist. All rights reserved.
// Transcript speed ("Balanced" / "Fast"): how long silence must last before a sentence counts as finished.
// Balanced is exactly the behaviour from before the setting existed; Fast is opt-in.
//
//   node --test scripts/test-stt-timing.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { PROFILES, resolveSttResponsiveness, setSttResponsiveness, getSttTiming } = require('../lib/sttTiming.cjs')
const { VadProcessor, WINDOW_SIZE } = require('../lib/localStt/vadProcessor')
const { buildListenParams } = require('../lib/deepgramStt')

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8')

test.afterEach(() => setSttResponsiveness('balanced'))

test('Balanced is exactly the timing the app had before this setting existed', () => {
  assert.deepEqual(
    { ...PROFILES.balanced },
    { id: 'balanced', speechEndedHoldMs: 1200, vadHangoverFrames: 40, localGapFlushMs: 1200, localSpeechEndedArmMs: 800, deepgramUtteranceEndMs: 2800 },
  )
  assert.equal(getSttTiming().id, 'balanced', 'the default profile is Balanced')
})

test('Fast is strictly quicker on every timer and stays inside the provider limits', () => {
  for (const k of ['speechEndedHoldMs', 'vadHangoverFrames', 'localGapFlushMs', 'localSpeechEndedArmMs', 'deepgramUtteranceEndMs']) {
    assert.ok(PROFILES.fast[k] < PROFILES.balanced[k], k)
  }
  assert.ok(PROFILES.fast.deepgramUtteranceEndMs >= 1000, 'Deepgram rejects utterance_end_ms below 1000')
  assert.ok(PROFILES.fast.vadHangoverFrames * 30 >= 500, 'never below half a second: that would cut ordinary mid-sentence pauses')
})

test('unknown values mean Balanced', () => {
  for (const v of [undefined, null, '', 'turbo', 42, 'FAST ']) assert.equal(resolveSttResponsiveness(v), 'balanced', String(v))
  assert.equal(resolveSttResponsiveness('fast'), 'fast')
  assert.equal(setSttResponsiveness('nonsense').id, 'balanced')
  assert.equal(setSttResponsiveness('fast').id, 'fast')
})

// ---- the VAD really changes where a pause splits a sentence ----
const RATE = 16000
const frames = (ms, loud) => {
  const n = Math.round((ms / 1000) * RATE)
  const out = new Float32Array(n)
  if (loud) for (let i = 0; i < n; i += 1) out[i] = 0.1 * Math.sin((2 * Math.PI * 440 * i) / RATE)
  return out
}
function segmentsFor(pauseMs) {
  const vad = new VadProcessor()
  const parts = [frames(1000, true), frames(pauseMs, false), frames(1000, true), frames(2000, false)]
  let closed = 0
  for (const part of parts) {
    for (let o = 0; o + WINDOW_SIZE <= part.length; o += WINDOW_SIZE) closed += vad.push(part.subarray(o, o + WINDOW_SIZE)).length
  }
  closed += vad.flush().length
  return closed
}

test('a thinking pause stays inside one segment on Balanced but splits on Fast', () => {
  setSttResponsiveness('balanced')
  assert.equal(segmentsFor(900), 1, 'balanced holds a 0.9 s pause')
  assert.equal(segmentsFor(1500), 2, 'balanced splits at 1.5 s')
  setSttResponsiveness('fast')
  assert.equal(segmentsFor(500), 1, 'fast still holds a 0.5 s pause')
  assert.equal(segmentsFor(900), 2, 'fast splits at 0.9 s')
})

test('the profile is read when a VAD is created, so a live switch applies to the next sentence', () => {
  setSttResponsiveness('balanced')
  const before = new VadProcessor()
  setSttResponsiveness('fast')
  const after = new VadProcessor()
  assert.equal(before.hangoverFrames, 40)
  assert.equal(after.hangoverFrames, 22)
  assert.equal(new VadProcessor({ hangoverFrames: 10 }).hangoverFrames, 10, 'an explicit value still wins')
})

test('Deepgram receives the profile\'s utterance end', () => {
  const params = buildListenParams({ apiKey: 'x', utteranceEndMs: PROFILES.fast.deepgramUtteranceEndMs })
  assert.equal(params.get('utterance_end_ms'), '1500')
  assert.match(read('lib', 'deepgramStt.js'), /utteranceEndMs: getSttTiming\(\)\.deepgramUtteranceEndMs/)
})

test('wiring: store default, main startup and change handler, local STT and overlay all follow the profile', () => {
  assert.match(read('lib', 'store.js'), /sttResponsiveness: \{ type: 'string', default: 'balanced' \}/)
  const main = read('main', 'index.js')
  assert.match(main, /setSttResponsiveness\(store\.get\('sttResponsiveness'\)\)/)
  assert.match(main, /if \(key === 'sttResponsiveness'\) \{[\s\S]{0,260}sendToOverlay\('overlay-display-update', \{ sttResponsiveness: profile\.id \}\)/)
  const session = read('lib', 'localStt', 'streamingSession.js')
  assert.match(session, /armGapFlush\(getSttTiming\(\)\.localGapFlushMs\)/)
  assert.match(session, /armGapFlush\(getSttTiming\(\)\.localSpeechEndedArmMs\)/)
  assert.doesNotMatch(session, /GAP_FLUSH_MS/)
  const app = read('renderer', 'overlay', 'App.jsx')
  assert.doesNotMatch(app, /SPEECH_ENDED_HOLD_MS/)
  assert.equal((app.match(/speechHoldMs\(\)/g) || []).length >= 12, true)
  assert.match(app, /if \(typeof p\?\.sttResponsiveness === 'string'\) setSttResponsiveness\(p\.sttResponsiveness\)/)
  assert.match(app, /ipc\.invoke\('get-store', 'sttResponsiveness'\)\.then\(\(v\) => setSttResponsiveness\(v\)\)/)
})
