#!/usr/bin/env node
// Overlay screenshot UX: queue strip, usage previews on ai-start, emit helper.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const root = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8')

test('main builds usage previews when vision paths exist', () => {
  const main = read('main', 'index.js')
  assert.match(main, /makeUsagePreviews/)
  assert.match(main, /usagePreviews/)
  assert.match(main, /emitScreenshotQueuedToOverlay/)
  assert.match(main, /queuePreviews/)
  assert.match(main, /buildQueuePreviewsForOverlay/)
})

test('overlay shows waiting queue in answer panel and usage on replies', () => {
  const app = read('renderer', 'overlay', 'App.jsx')
  const panel = read('renderer', 'overlay', 'components', 'ResponsePanel.jsx')
  assert.match(app, /ScreenshotQueueStrip/)
  assert.doesNotMatch(panel, /ScreenshotQueueStrip/, 'queue strip is above the input, not in the scrollable answer area')
  assert.match(app, /activeUsagePreviews/)
  assert.match(app, /usagePreviews/)
  assert.match(panel, /ScreenshotUsageStrip/)
})

test('selective captures use distinct chip copy', async () => {
  const { screenshotChipFor } = await import(
    `file:///${path.join(root, 'renderer', 'overlay', 'screenshotChip.js').replace(/\\/g, '/')}`
  )
  const full = screenshotChipFor('screenshot:queued', {}, 1)
  const area = screenshotChipFor('screenshot:queued', { selective: true }, 1)
  assert.match(full.text, /^Screenshot added/)
  assert.match(area.text, /^Area screenshot added/)
})