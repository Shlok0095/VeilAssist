#!/usr/bin/env node
// Copyright (c) 2026 VeilAssist. All rights reserved.
/** Unit tests: speechEdge + transcriptionPause + transcriptSpeaker + transcriptChunker */
const assert = require('node:assert/strict')
const {
  normalizeSpeechEdge,
  createSpeechEdgeTracker,
  computeJoint,
  mapCaptureChannel,
  JOINT,
} = require('../lib/speechEdge.cjs')
const { TranscriptionPause, AudioLevelMeter, level } = require('../lib/transcriptionPause.cjs')
const {
  canonicalSpeaker,
  cleanTranscriptLine,
  normalizeTranscriptSegments,
  speakerFromCapture,
  formatNormalizedSegment,
} = require('../lib/transcriptSpeaker.cjs')
const { TranscriptChunker, tokenEstimate } = require('../lib/transcriptChunker.cjs')
const { createSttStallWatchdog } = require('../lib/sttStallWatchdog.cjs')

let passed = 0
function ok(name, cond) {
  assert.ok(cond, name)
  passed += 1
  console.log(`  PASS  ${name}`)
}

console.log('\n── speechEdge ──')
ok('map mic→user', mapCaptureChannel('mic') === 'user')
ok('map sys→interviewer', mapCaptureChannel('sys') === 'interviewer')
ok('normalize rejects bad channel', normalizeSpeechEdge({ channel: 'foo' }) === null)
ok(
  'normalize user edge',
  normalizeSpeechEdge({ channel: 'user', speaking: true, joint: 'user_speaking' })?.channel === 'user',
)
ok('computeJoint both', computeJoint(true, true) === JOINT.both)

const tracker = createSpeechEdgeTracker({ now: () => 1000 })
const e1 = tracker.noteSpeaking('mic', true, 1000)
ok('edge speaking user', e1?.speaking === true && e1.joint === JOINT.user_speaking)
const e2 = tracker.noteSpeaking('sys', true, 1500)
ok('edge both + msSinceOther', e2?.joint === JOINT.both && e2.msSinceOtherEdge === 500)
tracker.noteSpeaking('mic', false, 2000)
const st = tracker.getState()
ok('interviewer still speaking', st.interviewerSpeaking === true && st.joint === JOINT.interviewer_speaking)
ok('interviewerSpokeWithin', st.interviewerSpokeWithin(5000) === true)

console.log('\n── transcriptionPause ──')
const pause = new TranscriptionPause()
const pcm = Buffer.alloc(32, 7)
ok('gate live passes through', pause.gate(pcm).equals(pcm))
ok('setPaused changes', pause.setPaused(true) === true)
ok('gate paused is silence', pause.gate(pcm).every((b) => b === 0))
ok('level finite', Number.isFinite(level(pcm)))

let levels = null
let clock = 10_000
const meter = new AudioLevelMeter((payload) => {
  levels = payload
}, () => clock)
meter.note('mic', 0.5)
clock += 200
meter.note('sys', 0.2)
ok('audio levels emitted', levels && levels.mic === 0.5 && levels.system === 0.2)

console.log('\n── transcriptSpeaker ──')
ok('canonical me', canonicalSpeaker('me').speakerId === 'me')
ok('canonical interviewer→Participant', canonicalSpeaker('interviewer').speaker === 'Participant')
ok('clean fillers', cleanTranscriptLine('um, hello there uh') === 'hello there')
ok('speakerFromCapture mic', speakerFromCapture({ channel: 'mic' }).speaker === 'Me')
ok('speakerFromCapture sys diarize', speakerFromCapture({ channel: 'sys', speakerIndex: 1 }).speaker === 'Speaker 2')

const norm = normalizeTranscriptSegments([
  { speaker: 'Me', text: 'um' },
  { speaker: 'Me', text: 'I built the API' },
  { speaker: 'Me', text: 'I built the API' },
  { speaker: 'other', text: 'What was the hardest part?' },
])
ok('drops noise + dupes', norm.segments.length === 2 && norm.dropped >= 2)
ok(
  'format segment',
  formatNormalizedSegment({ speaker: 'Me', text: 'hi', elapsedMs: 5000 }) === '[5s] Me: hi',
)

console.log('\n── transcriptChunker ──')
const shortSegs = Array.from({ length: 3 }, (_, i) => ({
  segmentId: `s${i}`,
  speaker: 'Me',
  text: 'short line',
  timestamp: i * 1000,
}))
const shortChunks = new TranscriptChunker().chunk({ segments: shortSegs })
ok('short stays one chunk', shortChunks.length === 1)

const longText = 'word '.repeat(800)
const longSegs = Array.from({ length: 20 }, (_, i) => ({
  segmentId: `l${i}`,
  speaker: i % 2 ? 'Participant' : 'Me',
  text: longText,
  timestamp: i * 1000,
}))
const longChunks = new TranscriptChunker({ chunkTargetTokens: 500, overlapTargetTokens: 50 }).chunk({
  segments: longSegs,
  totalTokensEstimate: tokenEstimate(longText) * 20,
})
ok('long splits', longChunks.length > 1)
ok('overlap flag on later chunks', longChunks.slice(1).every((c) => c.overlapFromPrevious === true))

console.log('\n── sttStallWatchdog (Natively SttGapTracker rule) ──')
{
  const SR = 16000
  const mkChunk = (amp, ms = 100) => {
    const n = Math.round((SR * ms) / 1000)
    const b = Buffer.alloc(n * 2)
    for (let i = 0; i < n; i++) b.writeInt16LE(i % 2 ? amp : -amp, i * 2)
    return b
  }
  const run = (amp, totalMs, wd, clock, ch = 'mic') => {
    for (let i = 0; i < totalMs / 100; i++) {
      clock.t += 100
      wd.notePcm(mkChunk(amp), SR, ch)
    }
  }

  // Silence is not a stall, however long it lasts.
  {
    const clock = { t: 0 }
    const stalls = []
    const wd = createSttStallWatchdog({ now: () => clock.t, onStall: (i) => stalls.push(i) })
    wd.start()
    run(5, 120000, wd, clock)
    ok('quiet room never stalls (2 min of near-silence)', stalls.length === 0)
  }
  // Speech with no transcript stalls after stallMs, once.
  {
    const clock = { t: 0 }
    const stalls = []
    const wd = createSttStallWatchdog({ now: () => clock.t, onStall: (i) => stalls.push(i) })
    wd.start()
    run(3000, 14000, wd, clock)
    ok('no stall before 15 s', stalls.length === 0)
    run(3000, 1500, wd, clock)
    ok('stall after 15 s of speech with no transcript', stalls.length === 1 && stalls[0].consecutive === 1)
    ok('stall reports channel and speech ms', stalls[0].channel === 'mic' && stalls[0].speechMs >= 4000)
    // Backoff: the next stall needs 30 s, then 60 s.
    run(3000, 29000, wd, clock)
    ok('second stall backs off (not at 15 s)', stalls.length === 1)
    run(3000, 2000, wd, clock)
    ok('second stall at 30 s', stalls.length === 2)
    run(3000, 58000, wd, clock)
    ok('third stall not before 60 s', stalls.length === 2)
    run(3000, 3000, wd, clock)
    ok('third stall at 60 s', stalls.length === 3)
    // A transcript resets backoff and the clock.
    wd.noteTranscript('mic')
    run(3000, 14000, wd, clock)
    ok('transcript resets: no stall at 14 s', stalls.length === 3)
    run(3000, 1500, wd, clock)
    ok('transcript resets backoff to 15 s', stalls.length === 4 && stalls[3].consecutive === 1)
  }
  // Speech that is too short is ignored; channels are independent.
  {
    const clock = { t: 0 }
    const stalls = []
    const wd = createSttStallWatchdog({ now: () => clock.t, onStall: (i) => stalls.push(i) })
    wd.start()
    run(3000, 2000, wd, clock) // 2 s of speech, then silence
    run(5, 30000, wd, clock)
    ok('under 4 s of speech never stalls', stalls.length === 0)
    const clock2 = { t: 0 }
    const stalls2 = []
    const wd2 = createSttStallWatchdog({ now: () => clock2.t, onStall: (i) => stalls2.push(i) })
    wd2.start()
    for (let i = 0; i < 160; i++) {
      clock2.t += 100
      wd2.notePcm(mkChunk(3000), SR, 'sys') // interviewer speaks, nothing comes back
      wd2.notePcm(mkChunk(3000), SR, 'mic')
      if (i % 20 === 0) wd2.noteTranscript('mic') // mic transcripts keep arriving
    }
    ok('a working channel does not hide a dead one', stalls2.length >= 1 && stalls2.every((s) => s.channel === 'sys'))
  }
  // Room noise above the speech level is not speech when the voice detector gates the count.
  {
    const clock = { t: 0 }
    const stalls = []
    const wd = createSttStallWatchdog({ requireVad: true, now: () => clock.t, onStall: (i) => stalls.push(i) })
    wd.start()
    run(800, 90000, wd, clock) // fan / keyboard: above 185 RMS the whole time, detector says nobody is speaking
    ok('steady room noise never stalls when the voice detector gates it', stalls.length === 0)
    wd.noteSpeaking('mic', true)
    run(3000, 16000, wd, clock) // now the detector hears speech and the provider returns nothing
    ok('a real stall is still detected once the detector reports speech', stalls.length === 1)
    ok('speech after a long idle is judged from speech onset, not from the idle time', stalls[0].quietForMs >= 15000 && stalls[0].quietForMs < 16000)
    wd.noteSpeaking('mic', false)
    run(3000, 60000, wd, clock) // loud audio after the speaker stopped
    ok('audio after the detector reports silence is not counted', stalls.length === 1)
  }
  // A recovery restart keeps the backoff, so a silent provider is not restarted every 15 s.
  {
    const clock = { t: 0 }
    const stalls = []
    const wd = createSttStallWatchdog({ now: () => clock.t, onStall: (i) => stalls.push(i) })
    wd.start()
    run(3000, 16000, wd, clock)
    ok('first stall', stalls.length === 1 && stalls[0].consecutive === 1)
    wd.start() // what streaming-stt:start does during recovery
    run(3000, 16000, wd, clock)
    ok('a restart right after a stall does not reset the backoff (no second stall at 16 s)', stalls.length === 1)
    run(3000, 15000, wd, clock)
    ok('second stall comes at 30 s and reports #2', stalls.length === 2 && stalls[1].consecutive === 2)
    clock.t += 120000
    wd.start() // a deliberate restart long after: fresh state
    run(3000, 16000, wd, clock)
    ok('a start long after the last stall begins from the base wait again', stalls.length === 3 && stalls[2].consecutive === 1)
  }
  // Not listening: ignored.
  {
    const clock = { t: 0 }
    let n = 0
    const wd = createSttStallWatchdog({ now: () => clock.t, onStall: () => n++ })
    run(3000, 40000, wd, clock)
    ok('ignored when not listening', n === 0)
  }
}

console.log(`\n── ${passed} assertions passed ──\n`)
