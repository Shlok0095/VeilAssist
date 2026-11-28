// Copyright (c) 2026 VeilAssist. All rights reserved.
// Past-meeting search must return real hits from saved recaps (no stub empty array).
//
//   node --test scripts/test-past-meeting-search.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {
  searchMeetingSessions,
  toPastMeetingSearchHits,
  buildPastMeetingHitContext,
  formatMeetingRecallBlock,
  tokenize,
} = require('../lib/meetingRecall')

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8')

const SESSIONS = [
  {
    id: 's1',
    modeName: 'Interview',
    startedAt: Date.UTC(2026, 10, 1, 10, 0),
    summary: 'We decided to use Parakeet for speech and keep NVIDIA as the chat provider. Pricing was deferred.',
    transcriptPreview: 'Candidate: I built RAG pipelines.\nInterviewer: Tell me about pricing.',
  },
  {
    id: 's2',
    modeName: 'Sales',
    startedAt: Date.UTC(2026, 10, 10, 15, 0),
    summary: 'Priya said the enterprise deal needs a security review before next week.',
    transcriptPreview: 'Priya: security review is blocking the deal.',
  },
  {
    id: 's3',
    modeName: 'Team',
    startedAt: Date.UTC(2026, 9, 20, 9, 0),
    summary: 'Standup notes only.',
    transcriptPreview: 'Ship the overlay polish.',
  },
]

test('tokenize drops stop words and keeps meaningful tokens', () => {
  const t = tokenize('what did Priya say about pricing last meeting')
  assert.ok(t.includes('priya'))
  assert.ok(t.includes('pricing'))
  assert.ok(!t.includes('what'))
  assert.ok(!t.includes('about'))
})

test('search ranks matching sessions and ignores misses', () => {
  const hits = searchMeetingSessions(SESSIONS, 'Priya pricing security')
  assert.ok(hits.length >= 1)
  assert.equal(hits[0].id, 's2')
  assert.deepEqual(searchMeetingSessions(SESSIONS, 'zzzz-no-match'), [])
  assert.deepEqual(searchMeetingSessions([], 'pricing'), [])
})

test('overlay hit shape includes text snippet and sessionId', () => {
  const matches = searchMeetingSessions(SESSIONS, 'Parakeet NVIDIA')
  const rows = toPastMeetingSearchHits(matches, 'Parakeet NVIDIA')
  assert.equal(rows[0].sessionId, 's1')
  assert.match(rows[0].text, /Parakeet|NVIDIA|speech/i)
  assert.equal(rows[0].modeName, 'Interview')
  assert.ok(rows[0].startedAt)
  assert.ok(['summary', 'transcript'].includes(rows[0].source))
})

test('hit context and recall block are non-empty for matches', () => {
  const ctx = buildPastMeetingHitContext(SESSIONS[1])
  assert.match(ctx, /Priya/)
  const block = formatMeetingRecallBlock([SESSIONS[1], SESSIONS[0]])
  assert.match(block, /PAST MEETINGS/)
  assert.match(block, /Priya/)
})

test('main no longer stubs memory:search-past-meetings', () => {
  const main = read('main', 'index.js')
  assert.doesNotMatch(main, /memory:search-past-meetings',\s*async \(\) => \(\{ hits: \[\] \}\)/)
  assert.match(main, /searchMeetingSessions\(sessions, q/)
  assert.match(main, /toPastMeetingSearchHits\(matches, q\)/)
  assert.match(main, /formatMeetingRecallBlock/)
  assert.match(main, /globalMeetingSearchEnabled/)
})

test('preload still allows the search channel', () => {
  assert.match(read('preload.js'), /'memory:search-past-meetings'/)
})
