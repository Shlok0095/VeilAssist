#!/usr/bin/env node
/**
 * The user guide is published on the website straight from docs/user-guide (landing/src/config/docsNav.ts imports the files),
 * so a wrong path or a missing shortcut is public. This keeps it in step with the app:
 * - every "Settings -> <Tab>" path starts with a real tab name
 * - every default shortcut appears in the shortcuts chapter
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const test = require('node:test')

const ROOT = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n')
const guideDir = path.join(ROOT, 'docs', 'user-guide')
const guideFiles = fs.readdirSync(guideDir).filter((n) => n.endsWith('.md')).sort()

function tabLabels() {
  const src = read('renderer', 'settings', 'settingsTabs.js')
  const labels = [...src.matchAll(/\{ id: '[a-z]+', label: '([^']+)', group:/g)].map((m) => m[1])
  assert.equal(labels.length, 14, 'fourteen tabs found in settingsTabs.js')
  return labels
}

test('every "Settings → <Tab>" path in the guide names a real tab', () => {
  const labels = tabLabels()
  const bad = []
  for (const name of guideFiles) {
    const text = read('docs', 'user-guide', name)
    for (const m of text.matchAll(/Settings → ([^\n]+)/g)) {
      const before = text.slice(Math.max(0, m.index - 8), m.index)
      if (/Windows $/.test(before)) continue // Windows' own Settings app
      const rest = m[1]
      if (!labels.some((label) => rest.startsWith(label))) bad.push(`${name}: Settings → ${rest.slice(0, 40)}`)
    }
  }
  assert.deepEqual(bad, [], `paths that are not a Settings tab:\n${bad.join('\n')}`)
})

test('every default shortcut is listed in the shortcuts chapter', () => {
  const defaults = [...read('lib', 'hotkeys.js').matchAll(/^\s{2}([a-zA-Z]+): '([^']+)',?$/gm)].filter((m) => m[2].length > 1)
  assert.ok(defaults.length >= 19, `read ${defaults.length} default shortcuts`)
  const chapter = read('docs', 'user-guide', '12-keybinds.md')
  const missing = []
  for (const [, action, accel] of defaults) {
    const shown = accel.replace(/CommandOrControl/g, 'Ctrl').replace(/Return/g, 'Enter').replace(/\\\\/g, '\\')
    if (!chapter.includes('`' + shown + '`')) missing.push(`${action} (${shown})`)
  }
  assert.deepEqual(missing, [], `shortcuts missing from 12-keybinds.md: ${missing.join(', ')}`)
})

test('the guide does not describe screens the app no longer has', () => {
  for (const name of guideFiles) {
    const text = read('docs', 'user-guide', name)
    assert.doesNotMatch(text, /Live transcript panel|Me \/ Participant columns/, `${name} describes a transcript panel`)
  }
})

// Names the guide uses for controls. Each must be a real label in the Settings source, and the old wrong names must be gone.
const REAL_LABELS = [
  'Panel size', 'Move overlay to', 'Use microphone', 'Microphone device', 'Mic sensitivity', 'Speech language',
  'Transcript speed', 'Pause transcription', 'Local speech model', 'Answer structure', 'Response format',
  'Answer length', 'Language', 'Custom instructions', 'Remind me', 'Meeting app detection',
  'Allow phone connections', 'Remote mic', 'New QR code', 'Android device', 'Mirror window', 'Include in Ask',
  'Max width', 'Required tools', "Don't save meeting recaps", 'Hide from screen capture', 'Upload resume',
  'Personal background', 'Backup provider keys', 'Open when you log in', 'Process Disguise', 'Show advanced settings',
]
const STALE_NAMES = [
  'Settings → General → Do not save meetings', 'Settings → General → Hide from screen capture', 'Panel width / height',
  'Preferred microphone', 'Preferred speaker', 'Microphone on**', 'Local model preference', 'Reminder minutes',
  'Meeting foreground detection', 'Enable Phone Link', 'Include phone in Ask AI', '**Max size**', '**Response style**',
  'Add from template', 'Notes sections', 'Regenerate token', 'InterviewMan', 'Snap position', 'Settings → Audio → Microphone on',
  'Double-click the tray', 'Accent color', 'in Calendar', 'question check',
]

test('control names used in the guide are real labels in Settings', () => {
  const settingsDir = path.join(ROOT, 'renderer', 'settings')
  const source = fs
    .readdirSync(settingsDir)
    .filter((n) => /\.(jsx|js)$/.test(n))
    .map((n) => read('renderer', 'settings', n))
    .join('\n')
  const guide = guideFiles.map((n) => read('docs', 'user-guide', n)).join('\n')
  const notInApp = REAL_LABELS.filter((l) => !source.includes(l))
  assert.deepEqual(notInApp, [], `labels not found in Settings source: ${notInApp.join(', ')}`)
  const notInGuide = REAL_LABELS.filter((l) => !guide.includes(l))
  assert.deepEqual(notInGuide, [], `labels the guide should use but does not: ${notInGuide.join(', ')}`)
})

test('the guide no longer uses names the app does not have', () => {
  const guide = guideFiles.map((n) => read('docs', 'user-guide', n)).join('\n')
  const found = STALE_NAMES.filter((s) => guide.includes(s))
  assert.deepEqual(found, [], `stale names still in the guide: ${found.join(', ')}`)
})

test('the providers chapter lists every chat provider the app has', () => {
  const { getProviderMetadataForUI } = require('../lib/providers.js')
  const chapter = read('docs', 'user-guide', '07-ai-providers.md')
  const missing = getProviderMetadataForUI()
    .map((m) => m.label)
    .filter((label) => !chapter.includes(label.split(' (')[0]))
  assert.deepEqual(missing, [], `providers missing from 07-ai-providers.md: ${missing.join(', ')}`)
})
