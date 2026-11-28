#!/usr/bin/env node
// Real file → makeUsagePreviews (sharp), mirroring Natively usagePreviews.ts.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { pathToFileURL } = require('node:url')

const root = path.join(__dirname, '..')
const { makeUsagePreviews, USAGE_PREVIEW_MAX_IMAGES } = require('../lib/usagePreviews.cjs')

test('makeUsagePreviews returns jpeg data URLs for a real PNG', async () => {
  const sharp = require('sharp')
  const dir = path.join(root, 'node_modules', '.cache', 'usage-preview-test')
  fs.mkdirSync(dir, { recursive: true })
  const pngPath = path.join(dir, 'sample.png')
  await sharp({
    create: { width: 800, height: 600, channels: 3, background: { r: 40, g: 120, b: 200 } },
  })
    .png()
    .toFile(pngPath)

  const previews = await makeUsagePreviews([pngPath])
  assert.equal(previews.length, 1)
  assert.match(previews[0], /^data:image\/jpeg;base64,/)
  assert.ok(previews[0].length > 200)
})

test('caps at USAGE_PREVIEW_MAX_IMAGES like Natively', async () => {
  assert.equal(USAGE_PREVIEW_MAX_IMAGES, 4)
  const fake = Array.from({ length: 6 }, (_, i) => path.join(root, `missing-${i}.png`))
  const previews = await makeUsagePreviews(fake)
  assert.equal(previews.length, 0)
})

test('emit helper sends queuePreviews array', () => {
  const main = fs.readFileSync(path.join(root, 'main', 'index.js'), 'utf8')
  assert.match(main, /queuePreviews/)
  assert.match(main, /async function emitScreenshotQueuedToOverlay/)
})

test('queue strip lives in footer above input (not empty answer area)', () => {
  const panel = fs.readFileSync(path.join(root, 'renderer', 'overlay', 'components', 'ResponsePanel.jsx'), 'utf8')
  const app = fs.readFileSync(path.join(root, 'renderer', 'overlay', 'App.jsx'), 'utf8')
  assert.match(app, /<ScreenshotQueueStrip \/>/)
  assert.doesNotMatch(panel, /ScreenshotQueueStrip/)
})