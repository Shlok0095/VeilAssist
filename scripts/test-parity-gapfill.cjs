#!/usr/bin/env node
// Copyright (c) 2026 VeilAssist. All rights reserved.
// Gap-fill wiring: modes v2, source badges, meeting ask, diarize, diagnostic, usage.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const {
  BUILTIN_MODE_IDS,
  SALES_MODE_ID,
  ensureBuiltinModes,
  isMeetingLikeMode,
} = require('../lib/builtinModes.cjs')
const { buildAnswerSourceBadges } = require('../lib/answerSources.cjs')
const { recordAskUsage, getUsageStats, clearUsageStats } = require('../lib/usageStats.cjs')
const { buildDiagnosticReport } = require('../lib/diagnosticReport.cjs')
const { askAboutMeeting } = require('../lib/meetingAsk.cjs')
const { buildListenParams } = require('../lib/deepgramStt.js')

test('builtin modes v2 includes sales/recruiting/lecture', () => {
  assert.equal(BUILTIN_MODE_IDS.length, 6)
  assert.equal(isMeetingLikeMode(SALES_MODE_ID), true)
  const mem = { contextPrompts: [], activeContextPromptId: '' }
  ensureBuiltinModes((k) => mem[k], (k, v) => { mem[k] = v })
  assert.equal(mem.builtinModesV2, true)
  assert.deepEqual(mem.contextPrompts.map((m) => m.id), BUILTIN_MODE_IDS)
})

test('source badges cover resume / vision / follow-up', () => {
  const badges = buildAnswerSourceBadges({
    routeDecision: { useResume: true, useJd: true },
    hasVision: true,
    hasTranscript: true,
    followUp: true,
  })
  assert.ok(badges.includes('Screen'))
  assert.ok(badges.includes('Resume'))
  assert.ok(badges.includes('Job description'))
  assert.ok(badges.includes('Follow-up'))
})

test('usage stats record locally', () => {
  const mem = {}
  const store = { get: (k) => mem[k], set: (k, v) => { mem[k] = v } }
  recordAskUsage(store, { provider: 'nvidia', model: 'x', hasVision: true })
  const stats = getUsageStats(store)
  assert.equal(stats.asks, 1)
  assert.equal(stats.visionAsks, 1)
  assert.equal(stats.byProvider.nvidia.asks, 1)
  clearUsageStats(store)
  assert.equal(getUsageStats(store).asks, 0)
})

test('diagnostic report masks secrets', () => {
  const report = buildDiagnosticReport({
    getAll: () => ({ nvidiaKey: 'sk-secret', answerLength: 'medium', webhookUrl: 'https://x' }),
    encryptedKeys: ['nvidiaKey'],
    appVersion: '1.0.0',
  })
  assert.equal(report.settings.nvidiaKey, '[configured]')
  assert.equal(report.settings.webhookUrl, '[configured]')
  assert.equal(report.settings.answerLength, 'medium')
  assert.ok(!JSON.stringify(report).includes('sk-secret'))
})

test('meeting ask falls back without a key', async () => {
  const session = {
    modeName: 'Sync',
    durationMs: 60000,
    summary: '## Overview\n- Met\n\n## Action items\n- Ship docs',
    transcriptLines: [{ speaker: 'me', text: 'hello' }],
  }
  const out = await askAboutMeeting(session, 'What are the action items?', {
    store: { get: () => undefined },
    getAiClient: () => ({}),
  })
  assert.equal(out.ok, true)
  assert.match(out.text, /Ship docs|action/i)
})

test('deepgram listen params include diarize when enabled', () => {
  const params = buildListenParams({
    model: 'nova-3-general',
    endpointing: 800,
    utteranceEndMs: 2800,
    diarize: true,
  })
  assert.equal(params.get('diarize'), 'true')
})

test('UI and IPC surface the gap-fill features', () => {
  const main = read('main', 'index.js')
  const preload = read('preload.js')
  assert.match(main, /meeting-sessions:ask/)
  assert.match(main, /diagnostic-report:export/)
  assert.match(main, /usage:get/)
  assert.match(main, /buildAnswerSourceBadges/)
  assert.match(preload, /meeting-sessions:ask/)
  assert.match(preload, /diagnostic-report:export/)
  assert.match(preload, /usage:get/)
  assert.match(read('renderer', 'settings', 'ProfileModesPanel.jsx'), /mode-sales/)
  assert.match(read('renderer', 'settings', 'MeetingDetailsModal.jsx'), /Ask about this meeting/)
  assert.match(read('renderer', 'settings', 'AboutSettingsPanel.jsx'), /Export diagnostic JSON/)
  assert.match(read('renderer', 'settings', 'SpeechSettingsPanel.jsx'), /speakerDiarizationEnabled/)
  assert.match(read('renderer', 'settings', 'SpeechSettingsPanel.jsx'), /transcription:set-paused/)
  assert.match(read('renderer', 'settings', 'SpeechSettingsPanel.jsx'), /Pause transcription/)
  assert.match(read('renderer', 'overlay', 'App.jsx'), /sourceBadges/)
  assert.match(read('lib', 'connectors', 'catalog.cjs'), /Linear, Jira or Asana/)
})
