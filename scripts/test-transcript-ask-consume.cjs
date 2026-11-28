// Copyright (c) 2026 VeilAssist. All rights reserved.
// What an Ask consumes from the transcript, and what must survive it.
//
// Before: after every successful manual Ask the overlay wiped ALL of its speech, including whatever was said while
// the answer streamed (typically the interviewer's next question), and the main process deleted any late final whose
// sentence STARTED before the snapshot. Its "recent speech" check also counted from the start of a segment, so a long
// question looked stale the moment it finalized. A failed Ask wiped the speech too, so a retry had nothing to answer.
//
//   node --test scripts/test-transcript-ask-consume.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { consumeSegmentsByIds, consumeSegmentsThrough, rebuildSpeechBufferFromSegments } = require('../lib/transcriptConsume.cjs')
const { commitFinalSegment } = require('../lib/sttRevision.cjs')
const sessionMemory = require('../lib/sessionMemory')

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8')

function withClock(startAt, fn) {
  const real = Date.now
  let now = startAt
  Date.now = () => now
  try {
    return fn((ms) => { now += ms }, () => now)
  } finally {
    Date.now = real
  }
}

test('consume by id drops only the listed segments', () => {
  const segs = [{ id: 1, text: 'a' }, { id: 2, text: 'b' }, { id: 3, text: 'c' }]
  assert.deepEqual(consumeSegmentsByIds(segs, [1, 3]).remaining.map((s) => s.id), [2])
  assert.deepEqual(consumeSegmentsByIds(segs, []).remaining.map((s) => s.id), [1, 2, 3])
  assert.deepEqual(consumeSegmentsByIds(segs, new Set([2])).remaining.map((s) => s.id), [1, 3])
})

test('a sentence that was interim at snapshot time survives the Ask that could not use it', () => {
  let nextId = 0
  const mk = () => ++nextId
  // Interviewer line is final; the next sentence is still interim (heard, not finalized) when the Ask snapshots.
  let segs = commitFinalSegment([], { speaker: 'other', channel: 'sys', text: 'tell me about your recent role', capturedAt: 1000, now: 1000, nextId: mk })
  segs = [...segs, { id: mk(), speaker: 'other', channel: 'sys', text: 'and what was the hardest part', capturedAt: 4000, updatedAt: 4000, interim: true }]
  const snapshotIds = segs.filter((s) => !s.interim).map((s) => s.id)
  assert.equal(snapshotIds.length, 1)

  // While the answer streams: the interim finalizes IN PLACE (keeps its old id) and a new question is heard.
  segs = commitFinalSegment(segs, { speaker: 'other', channel: 'sys', text: 'and what was the hardest part there', capturedAt: 4000, now: 6000, nextId: mk })
  segs = commitFinalSegment(segs, { speaker: 'other', channel: 'sys', text: 'how would you scale it to a million users', capturedAt: 9000, now: 9500, nextId: mk })

  // The old watermark rule ("everything up to the newest id at snapshot") would delete the in-place final:
  const byWatermark = consumeSegmentsThrough(segs, 2).remaining.map((s) => s.text)
  assert.ok(!byWatermark.includes('and what was the hardest part there'), 'documents the bug the id-based consume fixes')

  const { remaining } = consumeSegmentsByIds(segs, snapshotIds)
  assert.deepEqual(remaining.map((s) => s.text), ['and what was the hardest part there', 'how would you scale it to a million users'])
  assert.equal(rebuildSpeechBufferFromSegments(remaining), 'and what was the hardest part there how would you scale it to a million users')
})

test('main buffer: a final that ARRIVED after the snapshot survives the post-answer clear, even if its speech began earlier', () => {
  withClock(1_000_000, (advance, nowFn) => {
    sessionMemory.wipe()
    sessionMemory.appendTranscriptSegment('Participant: tell me about your recent role', nowFn() - 2000)
    const snapshotAt = nowFn() + 100
    advance(300)
    // A long sentence that started speaking BEFORE the snapshot but only finalized after it.
    sessionMemory.appendTranscriptSegment('Participant: how would you scale it', snapshotAt - 1500)
    sessionMemory.clearTranscriptThrough(snapshotAt)
    assert.equal(sessionMemory.getTranscriptText(), 'Participant: how would you scale it')
    sessionMemory.wipe()
  })
})

test('main buffer: freshness counts from arrival, so a long question is not stale the moment it finalizes', () => {
  withClock(2_000_000, (advance, nowFn) => {
    sessionMemory.wipe()
    // 6 s question, finalized just now: its segment began 6 s ago.
    sessionMemory.appendTranscriptSegment('Participant: walk me through the design', nowFn() - 6000)
    advance(1000)
    assert.equal(sessionMemory.getTranscriptIfRecent(3500), 'Participant: walk me through the design')
    advance(3000) // 4 s since it arrived: stale again
    assert.equal(sessionMemory.getTranscriptIfRecent(3500), '')
    sessionMemory.wipe()
  })
})

test('main buffer: stale speech still blocks (the age gate is not weakened), and a clear empties the gate', () => {
  withClock(3_000_000, (advance, nowFn) => {
    sessionMemory.wipe()
    sessionMemory.appendTranscriptSegment('Participant: old question', nowFn())
    advance(25_000)
    assert.equal(sessionMemory.getTranscriptIfRecent(3500), '')
    sessionMemory.clearTranscript()
    assert.equal(sessionMemory.getTranscriptIfRecent(3500), '')
    sessionMemory.wipe()
  })
})

test('overlay wiring: consume only what the Ask used, only after it succeeded', () => {
  const app = read('renderer', 'overlay', 'App.jsx')
  assert.match(app, /const snapshotSegmentIds = segmentSnapshot\.filter\(\(segment\) => !segment\.interim\)\.map\(\(segment\) => segment\.id\)/)
  assert.match(app, /if \(askResult\?\.ok === true && isManualAsk && consumesTranscriptSnapshot\) \{\s*consumeRollingSpeechIds\(snapshotSegmentIds\)\s*\}/)
  // The old wipe-everything clears after a manual Ask are gone: not on success, and not on thinking(false).
  const askStart = app.indexOf('const askP = ipc?.invoke(\'ask-ai-with-transcript\'')
  const afterAsk = app.slice(askStart, askStart + 1200)
  assert.doesNotMatch(afterAsk, /clearRollingSpeech\(\)/)
  const thinking = app.slice(app.indexOf('lastAskWasAutoRef.current) {\n        pushLiveTranscriptSegments'), app.indexOf('requestAnimationFrame(() => {\n        setIsThinking(false)'))
  assert.doesNotMatch(thinking, /clearRollingSpeech\(\)/)
  assert.match(app, /consumeRollingSpeechIds\(snapshotSegmentIds\)/)
})

test('overlay wiring: a typed ask does not skip the flush while a sentence is still interim', () => {
  const app = read('renderer', 'overlay', 'App.jsx')
  assert.match(app, /const hasLiveInterim = speechSegmentsRef\.current\.some\(\(segment\) => segment\.interim\)/)
  assert.match(app, /!hasLocalPendingBlobs && !hasLiveInterim\)/)
  assert.match(app, /\[ask-flush\] channels=/)
})
