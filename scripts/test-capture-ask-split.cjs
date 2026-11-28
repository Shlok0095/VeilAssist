#!/usr/bin/env node
/**
 * Capture ≠ ask (reference alignment):
 *   Ctrl+H            → queue only
 *   Ctrl+Enter        → process queue / transcript ask (no live capture)
 *   Ctrl+Shift+Enter  → full-screen capture passed straight into the ask (not queued)
 *   Follow-up / Auto  → no screen
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const test = require('node:test')

const root = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8')

test('hotkey defaults match capture / process / capture-and-ask split', () => {
  const hotkeys = read('lib', 'hotkeys.js')
  assert.match(hotkeys, /askAI:\s*'CommandOrControl\+Return'/)
  assert.match(hotkeys, /askAINoScreen:\s*'CommandOrControl\+Shift\+Return'/)
  assert.match(hotkeys, /captureScreenshot:\s*'CommandOrControl\+H'/)
  assert.match(hotkeys, /Process screenshot queue/)
  assert.match(hotkeys, /Full-screen capture/)
})

test('main: Ctrl+Enter does not pre-capture; Shift+Enter passes the frame and skips the queue', () => {
  const main = read('main', 'index.js')
  const askBlock = main.slice(main.indexOf("hotkeys.register('askAI'"), main.indexOf("hotkeys.register('askAINoScreen'"))
  assert.match(askBlock, /trigger-ask-ai/)
  assert.doesNotMatch(askBlock, /setPendingVision|captureScreenForVision|takeScreenshot/)

  const captureAsk = main.slice(
    main.indexOf("hotkeys.register('askAINoScreen'"),
    main.indexOf("hotkeys.register('followUp'"),
  )
  assert.match(captureAsk, /screenshotQueue\.captureDirectAskFrame/)
  assert.match(captureAsk, /withOverlayExcludedFromScreenCapture/)
  assert.match(captureAsk, /setPendingVision/)
  assert.match(captureAsk, /directCapture: true/)
  assert.doesNotMatch(captureAsk, /emitScreenshotQueuedToOverlay|takeScreenshot\(/)
  assert.match(captureAsk, /trigger-ask-ai/)
  assert.doesNotMatch(captureAsk, /captureSelectiveRegionToQueue/)
  assert.match(main, /directCapture === true/)
  assert.match(main, /not falling back to the queue/)
})

test('main: vision path is queue-first and skips live capture unless forced', () => {
  const main = read('main', 'index.js')
  assert.match(main, /forceLiveCapture/)
  assert.match(main, /queue empty — skipping live capture/)
  assert.match(main, /demoted screen-led → transcript\/audio-led/)
  assert.match(main, /takeVisionPayloads/)
  // Live capture only behind forceLiveCapture.
  assert.match(
    main,
    /if \(!forceLiveCapture\) \{[\s\S]{0,280}return \{ primary: null, queued: \[\], paths: \[\] \}[\s\S]{0,220}captureScreenForVision/,
  )
})

test('main: auto speech and follow-ups still force noScreen', () => {
  const main = read('main', 'index.js')
  assert.match(main, /const noScreen = !!_askMeta\?\.noScreen \|\| isAutoSpeechAsk \|\| followUpOwnsTurn/)
})

test('overlay process trigger is queue policy; follow-up stays noScreen', () => {
  const overlay = read('renderer', 'overlay', 'App.jsx')
  assert.match(overlay, /screenPolicy: 'queue'/)
  assert.match(overlay, /source: 'follow-up'[\s\S]{0,40}noScreen: true|noScreen: true, source: 'follow-up'/)
  assert.match(overlay, /Continue\.', \{ noScreen: true, source: 'follow-up' \}/)
})

test('settings labels describe the H then Enter workflow', () => {
  const defs = read('renderer', 'settings', 'settingsConstants.js')
  assert.match(defs, /Process screenshots \/ Ask/)
  assert.match(defs, /Capture full screen & ask \(not added to the queue\)/)
  assert.match(defs, /Take screenshot \(queue only\)/)
  const display = read('renderer', 'settings', 'DisplaySettingsPanel.jsx')
  assert.match(display, /takes a screenshot into the queue/)
  assert.match(display, /does not grab a new frame/)
})
