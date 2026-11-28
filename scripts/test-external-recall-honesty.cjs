#!/usr/bin/env node
/**
 * External recall uses the URL and key the user saves. It is not a hosted access-control call.
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const test = require('node:test')

const ROOT = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n')

test('main builds the recall adapter and the local gateway', () => {
  const main = read('main', 'index.js')
  assert.match(main, /createHindsightAdapter/)
  assert.match(main, /createHindsightLocalServer/)
  assert.match(main, /createVectorMemoryStore/)
  assert.match(main, /gatherRetrievalPorts/)
  assert.match(main, /localRecallServer\.isRunning\(\)/)
  assert.doesNotMatch(main, /hindsight-local:status[\s\S]{0,120}skipped: true/)
})

test('External recall controls are usable and say the call uses your URL', () => {
  const src = read('renderer', 'settings', 'IntelligenceSettingsPanel.jsx')
  const start = src.indexOf('<SettingsSection title="External recall"')
  const end = src.indexOf('<SettingsSection title="Memory"')
  assert.ok(start > 0 && end > start, 'section found')
  const section = src.slice(start, end)
  assert.match(section, /recall URL you enter/)
  assert.doesNotMatch(section, /not connected in this version/)
  assert.doesNotMatch(section, /<CheckmarkSelect\s+disabled\b/)
  assert.match(section, /127\.0\.0\.1:8888/)
})

test('the user guide describes the recall URL and the local gateway', () => {
  const guide = read('docs', 'user-guide', '08-intelligence-and-memory.md')
  const at = guide.indexOf('## External recall')
  assert.ok(at > 0, 'External recall heading exists')
  const body = guide.slice(at, guide.indexOf('## Do not save meetings'))
  assert.match(body, /127\.0\.0\.1:8888/)
  assert.match(body, /does not send that call through a hosted access-control server/)
  assert.doesNotMatch(body, /not connected in this version/)
})

