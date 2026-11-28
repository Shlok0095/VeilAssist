// Copyright (c) 2026 VeilAssist. All rights reserved.
// Settings, Audio: the "Transcript speed" control (Balanced / Fast).
//
//   node --test scripts/test-transcript-speed-ui.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8')
const panel = read('renderer', 'settings', 'SpeechSettingsPanel.jsx')
const registry = read('renderer', 'settings', 'settingsRegistry.js')
const constants = read('renderer', 'settings', 'settingsConstants.js')

test('the Audio page has an anchored Transcript speed row with Balanced and Fast', () => {
  assert.match(panel, /label="Transcript speed"[\s\S]{0,400}anchor="transcript-speed"/)
  assert.match(panel, /const RESPONSIVENESS_OPTIONS = \[\s*\{ id: 'balanced', label: 'Balanced' \},\s*\{ id: 'fast', label: 'Fast' \},\s*\]/)
  assert.match(panel, /<SegmentedControl\s+value=\{snap\?\.sttResponsiveness === 'fast' \? 'fast' : 'balanced'\}/)
})

test('choosing a speed saves it (main applies it live) and the hint explains the trade-off', () => {
  assert.match(panel, /onChange=\{\(v\) => patchAndSave\('sttResponsiveness', v === 'fast' \? 'fast' : 'balanced'\)\}/)
  assert.match(panel, /Fast shows text sooner but may split a long question at a thinking pause/)
})

test('the page-level Reset restores Balanced, and Balanced is the default', () => {
  assert.match(panel, /patchAndSave\('sttResponsiveness', SETTINGS_DEFAULTS\.sttResponsiveness\)/)
  assert.match(constants, /sttResponsiveness: 'balanced'/)
})

test('search finds it', () => {
  assert.match(registry, /tab: 'audio', section: 'transcript-speed', label: 'Transcript speed'/)
})

test('it is greyed out together with the other microphone rows when the microphone is off', () => {
  const row = panel.slice(panel.indexOf('label="Transcript speed"'), panel.indexOf('</SettingsRow>', panel.indexOf('label="Transcript speed"')))
  assert.match(row, /disabled=\{micOff\}/)
})
