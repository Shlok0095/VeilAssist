#!/usr/bin/env node
// Dual screenshot queues (screen + extra) aligned with Natively ScreenshotHelper.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const root = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8')

test('screenshotQueue exposes dual-queue API', () => {
  const src = read('lib', 'screenshotQueue.js')
  for (const token of [
    'extra_screenshots',
    'addExternalImage',
    'getExtraQueue',
    'buildQueuePreviewsForOverlay',
    'setView',
    'getView',
    'extraQueue',
  ]) {
    assert.match(src, new RegExp(token))
  }
  assert.match(src, /takeVisionPayloads[\s\S]*getExtraQueue/)
})

test('main emits combined queue previews and phone queue IPC', () => {
  const main = read('main', 'index.js')
  assert.match(main, /buildQueuePreviewsForOverlay/)
  assert.match(main, /extraQueuePreviews/)
  assert.match(main, /screenQueuePreviews/)
  assert.match(main, /phone-mirror:queue-screenshot/)
  assert.match(main, /addExternalImage/)
})

test('overlay attachments bar merges screen and phone queues', () => {
  const strip = read('renderer', 'overlay', 'components', 'ScreenshotQueueStrip.jsx')
  assert.match(strip, /screenshots attached/)
  assert.match(strip, /screenQueuePreviews/)
  assert.match(strip, /extraQueuePreviews/)
})

test('preload allowlists new screenshot + phone mirror channels', () => {
  const pre = read('preload.js')
  assert.match(pre, /phone-mirror:queue-screenshot/)
  assert.match(pre, /screenshot:set-view/)
  assert.match(pre, /screenshot:get-view/)
})

test('settings Companion tab drives screenshot:set-view', () => {
  const app = read('renderer', 'settings', 'App.jsx')
  assert.match(app, /activeTab === 'phone' \? 'extra' : 'queue'/)
})