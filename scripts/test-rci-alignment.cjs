#!/usr/bin/env node
// Copyright (c) 2026 VeilAssist. All rights reserved.
// Retrieval / Connectors / Intelligence alignment checks.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const {
  listCoreFlags,
  listAdvancedFlags,
  areCoreFlagsEnabled,
  applyMasterSwitch,
  CORE_FLAG_KEYS,
} = require('../lib/intelligenceFlags.js')
const {
  contextSourcesFromRoute,
  applyFollowUpSourceContinuity,
} = require('../lib/followUpSourceContinuity.cjs')

test('intelligence flags expose core + customize advanced', () => {
  assert.ok(CORE_FLAG_KEYS.includes('intelligenceRoutingEnabled'))
  assert.ok(CORE_FLAG_KEYS.includes('followUpSourceContinuityEnabled'))
  assert.ok(listCoreFlags().length >= 4)
  assert.ok(listAdvancedFlags().some((f) => f.storeKey === 'globalMeetingSearchEnabled'))
  assert.ok(listAdvancedFlags().some((f) => f.storeKey === 'answerDiversityEnabled'))
})

test('master switch toggles core flags together', () => {
  const mem = {}
  applyMasterSwitch(false, (k, v) => { mem[k] = v })
  assert.equal(areCoreFlagsEnabled((k) => mem[k]), false)
  applyMasterSwitch(true, (k, v) => { mem[k] = v })
  assert.equal(areCoreFlagsEnabled((k) => mem[k]), true)
})

test('follow-up source continuity reclaims prior pools', () => {
  const sources = contextSourcesFromRoute({
    useResume: true,
    useJd: true,
    useReferenceFiles: true,
    useMeetingSummary: true,
  })
  assert.deepEqual(sources, ['resume', 'jd', 'reference', 'meeting'])
  const next = applyFollowUpSourceContinuity(
    { useResume: false, useJd: false, useReferenceFiles: false },
    sources,
    true,
  )
  assert.equal(next.useResume, true)
  assert.equal(next.useJd, true)
  assert.equal(next.useReferenceFiles, true)
  assert.equal(next.useMeetingSummary, true)
})

test('Intelligence / Retrieval / Connectors UI surfaces', () => {
  const intel = read('renderer', 'settings', 'IntelligenceSettingsPanel.jsx')
  assert.match(intel, /Enable smart features/)
  assert.match(intel, /External recall/)
  assert.match(intel, /Customize/)
  assert.match(intel, /Clear long-term memory/)
  assert.match(intel, /intel-master-card/)
  assert.match(intel, /intel-status-line/)

  const retrieval = read('renderer', 'settings', 'RetrievalSettingsPanel.jsx')
  assert.match(retrieval, /retrieval-master-card/)
  assert.match(retrieval, /retrieval-stage-card/)
  assert.match(retrieval, /Find the right passages/)
  assert.match(retrieval, /Fall back to the local reranker/)
  assert.match(retrieval, /Document index/)

  const connectors = read('renderer', 'settings', 'ConnectorsSettingsPanel.jsx')
  assert.match(connectors, /Connections/)
  assert.match(connectors, /connector-master-card/)
  assert.match(connectors, /Send a recap/)
  assert.match(connectors, /connector-master-status/)

  const tabs = read('renderer', 'settings', 'settingsTabs.js')
  assert.match(tabs, /id: 'intelligence'/)
  assert.match(tabs, /outputs: 'connectors'/)

  const main = read('main', 'index.js')
  assert.match(main, /applyFollowUpSourceContinuity/)
  assert.match(main, /contextSourcesFromRoute/)
  assert.match(main, /followUpSourceContinuityEnabled/)
})
