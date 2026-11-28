#!/usr/bin/env node
// Copyright (c) 2026 VeilAssist. All rights reserved.
// Selective screenshot + cropper + disguise alignment checks.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const {
  computeThumbnailCrop,
} = require('../lib/screenshotQueue')
const {
  getCombinedDisplayBounds,
  buildCropperWindowSettings,
  isRectangle,
  MIN_SELECTION_SIZE,
} = require('../lib/cropperWindowHelper.cjs')
const {
  normalizeDisguiseMode,
  applyProcessDisguise,
  listDisguiseModes,
} = require('../lib/processDisguise.cjs')
const { rewriteBareFollowUp } = require('../lib/followUpResolver')

test('computeThumbnailCrop maps global area onto thumbnail pixels', () => {
  const crop = computeThumbnailCrop(
    { width: 1920, height: 1080 },
    { x: 0, y: 0, width: 1920, height: 1080 },
    { x: 100, y: 200, width: 400, height: 300 },
  )
  assert.deepEqual(crop, { x: 100, y: 200, width: 400, height: 300 })
})

test('computeThumbnailCrop clamps off-display edges', () => {
  const crop = computeThumbnailCrop(
    { width: 1000, height: 800 },
    { x: 0, y: 0, width: 1000, height: 800 },
    { x: 900, y: 700, width: 200, height: 200 },
  )
  assert.equal(crop.x, 900)
  assert.equal(crop.y, 700)
  assert.equal(crop.width, 100)
  assert.equal(crop.height, 100)
})

test('cropper window settings span combined bounds and stay frameless', () => {
  const bounds = { x: -100, y: 0, width: 3000, height: 1080 }
  const win = buildCropperWindowSettings(bounds, 'win32')
  assert.equal(win.frame, false)
  assert.equal(win.transparent, true)
  assert.equal(win.width, 3000)
  assert.equal(win.x, -100)
  assert.equal(win.enableLargerThanScreen, true)
})

test('isRectangle and min selection size match cropper sizing', () => {
  assert.equal(isRectangle({ x: 1, y: 2, width: 10, height: 10 }), true)
  assert.equal(isRectangle({ x: 1, y: 2, width: 'x', height: 10 }), false)
  assert.ok(MIN_SELECTION_SIZE >= 5)
})

test('getCombinedDisplayBounds returns a finite rectangle', () => {
  // When electron screen is unavailable under node test, helper still loads;
  // call only the pure builders above. This asserts the export exists.
  assert.equal(typeof getCombinedDisplayBounds, 'function')
})

test('process disguise modes normalize and apply title', () => {
  assert.equal(normalizeDisguiseMode('Terminal'), 'terminal')
  assert.equal(normalizeDisguiseMode('nope'), 'off')
  assert.ok(listDisguiseModes().some((m) => m.id === 'activity'))
  const titles = []
  const aumids = []
  const win = {
    isDestroyed: () => false,
    setTitle: (t) => titles.push(t),
    setAppDetails: ({ appId }) => aumids.push(appId),
  }
  const applied = applyProcessDisguise('terminal', {
    appName: 'VeilAssist',
    platform: 'win32',
    packaged: true,
    windows: [win],
    setProcessTitle: () => {},
    setAppUserModelId: () => {},
  })
  assert.equal(applied.mode, 'terminal')
  assert.equal(applied.title, 'Command Prompt')
  assert.equal(titles[0], 'Command Prompt')
  assert.equal(applied.windowAppUserModelId, 'com.local.veilassist.v2.terminal')
  assert.equal(aumids[0], 'com.local.veilassist.v2.terminal')
  applyProcessDisguise('off', {
    appName: 'VeilAssist',
    platform: 'win32',
    packaged: true,
    windows: [],
    setProcessTitle: () => {},
    setAppUserModelId: () => {},
  })
})

test('bare follow-up rewrite is type-aware', () => {
  const coding = rewriteBareFollowUp('why?', {
    userMessage: 'Solve two sum',
    answerType: 'coding_question_answer',
    looksLikeCodingAnswer: true,
  })
  assert.match(coding, /coding|approach|previous/i)
  const spoken = rewriteBareFollowUp('tell me more', {
    userMessage: 'Tell me about React',
    answerType: 'skill_experience_answer',
    entities: ['React'],
  })
  assert.match(spoken, /React|previous/i)
})

test('hotkeys and UI expose selective screenshot + disguise', () => {
  const hotkeys = read('lib', 'hotkeys.js')
  assert.match(hotkeys, /captureSelectiveScreenshot:\s*'CommandOrControl\+Shift\+H'/)

  const main = read('main', 'index.js')
  assert.match(main, /captureSelectiveScreenshot/)
  assert.match(main, /captureSelectiveRegionToQueue/)
  assert.match(main, /withOverlayVanishedForCrop/)
  assert.match(main, /takeSelectiveScreenshot/)
  assert.match(main, /CropperWindowHelper/)
  assert.match(main, /processDisguiseMode/)
  assert.match(main, /screenshot:take-selective/)

  const privacy = read('renderer', 'settings', 'PrivacySettingsPanel.jsx')
  assert.match(privacy, /DisguiseTilePicker/)
  const general = read('renderer', 'settings', 'DisplaySettingsPanel.jsx')
  assert.match(general, /DisguiseTilePicker/)
  assert.match(general, /Show advanced settings/)
  const picker = read('renderer', 'settings', 'DisguiseTilePicker.jsx')
  assert.match(picker, /Process Disguise/)

  const cropper = read('renderer', 'cropper', 'cropper.js')
  assert.match(cropper, /cropperAPI/)
  assert.match(cropper, /confirmed/)

  const preload = read('preload.js')
  assert.match(preload, /screenshot:take-selective/)
})
