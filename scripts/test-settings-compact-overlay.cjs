#!/usr/bin/env node
// Compact settings from overlay + screenshot view follows Companion tab.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const root = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8')

test('overlay opens settings on Overlay tab (full-size shell)', () => {
  // The notch lives in its own window now (renderer/overlay-aux), so the settings button is wired there.
  const notch = read('renderer', 'overlay-aux', 'App.jsx')
  assert.match(notch, /open-settings',\s*\{\s*tab:\s*'overlay'\s*\}/)
  assert.doesNotMatch(notch, /compact:\s*true/)
  assert.doesNotMatch(read('renderer', 'overlay', 'App.jsx'), /compact:\s*true/)
})

test('settings query parser exposes compact', () => {
  const { parseSettingsQuery } = require('../renderer/settings/settingsTabs.js')
  const q = parseSettingsQuery('?compact=1&tab=overlay')
  assert.equal(q.compact, true)
  assert.equal(q.tab, 'overlay')
})

test('Companion tab sets screenshot queue view', () => {
  const app = read('renderer', 'settings', 'App.jsx')
  assert.match(app, /activeTab === 'phone' \? 'extra' : 'queue'/)
  assert.match(app, /screenshot:set-view/)
})

test('main resets screenshot view when settings closes', () => {
  const main = read('main', 'index.js')
  assert.match(main, /settingsWindow\.on\('closed'[\s\S]*screenshotQueue\.setView\('queue'\)/)
})