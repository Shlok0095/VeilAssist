#!/usr/bin/env node
/**
 * Screenshots belong to the user's message: a bubble with the thumbnails above the text. A screen-only ask (Ctrl+Enter
 * or Ctrl+Shift+Enter, nothing typed) says "What should I say about this?". Also guards the bug that made the
 * "N screenshots attached" strip empty itself: window.shadowAPI.on passes the payload only, not (event, payload).
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const test = require('node:test')
const { pathToFileURL } = require('url')

const ROOT = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n')
const IMG = 'data:image/jpeg;base64,AAAA'

test('a screen-only ask gets a bubble with the thumbnails and "What should I say about this?"', async () => {
  const { attachScreenshotsToAsk, SCREEN_ASK_TEXT } = await import(pathToFileURL(path.join(ROOT, 'renderer', 'overlay', 'askAttachments.js')).href)
  assert.equal(SCREEN_ASK_TEXT, 'What should I say about this?')
  let id = 10
  const out = attachScreenshotsToAsk([{ role: 'user', text: 'old', id: 1 }, { role: 'ai', text: 'old answer', id: 2 }], [IMG, IMG], () => ++id)
  assert.equal(out.length, 3)
  assert.deepEqual(out[2], { role: 'user', text: SCREEN_ASK_TEXT, attachments: [IMG, IMG], id: 11 })
})

test('a typed or chip ask keeps its own text and receives the thumbnails on that bubble', async () => {
  const { attachScreenshotsToAsk } = await import(pathToFileURL(path.join(ROOT, 'renderer', 'overlay', 'askAttachments.js')).href)
  const out = attachScreenshotsToAsk([{ role: 'ai', text: 'x', id: 1 }, { role: 'user', text: 'Explain this error', id: 2 }], [IMG], () => 99)
  assert.equal(out.length, 2)
  assert.deepEqual(out[1], { role: 'user', text: 'Explain this error', id: 2, attachments: [IMG] })
})

test('the same ask announced twice does not add the thumbnails twice; junk and empty input change nothing', async () => {
  const { attachScreenshotsToAsk } = await import(pathToFileURL(path.join(ROOT, 'renderer', 'overlay', 'askAttachments.js')).href)
  const once = attachScreenshotsToAsk([], [IMG], () => 1)
  const twice = attachScreenshotsToAsk(once, [IMG, IMG], () => 2)
  assert.equal(twice.length, 1)
  assert.equal(twice[0].attachments.length, 1)
  const base = [{ role: 'ai', text: 'a', id: 1 }]
  assert.equal(attachScreenshotsToAsk(base, [], () => 5), base)
  assert.equal(attachScreenshotsToAsk(base, ['http://x/y.png', 7, null], () => 5), base)
  const many = attachScreenshotsToAsk([], [IMG, IMG, IMG, IMG, IMG, IMG], () => 1)
  assert.equal(many[0].attachments.length, 4, 'at most four thumbnails')
})

test('chips show a short label in the bubble, and "What to answer" with a screenshot shows the screen question', async () => {
  const { chipBubbleText, SCREEN_ASK_TEXT } = await import(pathToFileURL(path.join(ROOT, 'renderer', 'overlay', 'askAttachments.js')).href)
  const whatToSay = { id: 'whatToSay', label: 'What to answer', prompt: 'a very long prompt' }
  assert.equal(chipBubbleText(whatToSay, true), SCREEN_ASK_TEXT)
  assert.equal(chipBubbleText(whatToSay, false), 'What should I say?')
  assert.equal(chipBubbleText({ id: 'clarify', label: 'Clarify', prompt: 'long' }, true), 'Clarify')
  assert.equal(chipBubbleText(null, true), '')
})

test('the overlay wires the attachments onto the user bubble and the bubble draws them', () => {
  const app = read('renderer', 'overlay', 'App.jsx')
  assert.match(app, /attachScreenshotsToAsk\(m, usagePreviews, \(\) => \+\+msgId\.current\)/)
  assert.match(app, /displayText: chipBubbleText\(chip, queuedShotsRef\.current > 0\)/)
  assert.match(app, /text: opts\.displayText \|\| q\?\.trim\(\)/)
  assert.match(app, /usagePreviews: \[\],/, 'the answer bubble no longer repeats the thumbnails')
  const panel = read('renderer', 'overlay', 'components', 'ResponsePanel.jsx')
  assert.match(panel, /attachments=\{turn\.user\.attachments\}/)
  assert.match(panel, /crystal-user-attachments/)
})

test('the queue strip handlers take the payload only (window.shadowAPI.on drops the Electron event)', () => {
  const preload = read('preload.js')
  assert.match(preload, /const wrapped = \(_event, \.\.\.args\) => listener\(\.\.\.args\)/, 'preload passes the payload without the event')
  const strip = read('renderer', 'overlay', 'components', 'ScreenshotQueueStrip.jsx')
  assert.match(strip, /const onQueued = \(payload\) => applyPayload\(payload\)/)
  assert.match(strip, /const onPhase = \(payload\) =>/)
  assert.doesNotMatch(strip, /const on\w+ = \(_, /, 'a leading (_, ...) would receive the payload as the event')
  // Same rule for any other component that listens through window.shadowAPI.on directly.
  for (const dir of ['overlay', 'settings', 'shared', 'global-chat', 'launcher']) {
    const base = path.join(ROOT, 'renderer', dir)
    if (!fs.existsSync(base)) continue
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]))
    for (const file of walk(base).filter((f) => /\.(jsx?|tsx?)$/.test(f))) {
      const src = fs.readFileSync(file, 'utf8')
      if (!/(window\.shadowAPI|\bapi)\.on\(/.test(src) || /createIpcShim/.test(src) && !/api\.on\(/.test(src)) continue
      assert.doesNotMatch(src.replace(/ipc\??\.on\([^)]*\)/g, ''), /\b(?:api|shadowAPI)\.on\([^,]+,\s*\(_[,)]/, `${path.relative(ROOT, file)}: a direct shadowAPI.on listener must not start with (_, ...)`)
    }
  }
})
