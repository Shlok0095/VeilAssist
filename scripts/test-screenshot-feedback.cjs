// Copyright (c) 2026 VeilAssist. All rights reserved.
// Screenshot feedback in the overlay (Ctrl+H): the three events reach the page and show a small, self-hiding chip.
//
//   node --test scripts/test-screenshot-feedback.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const root = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')
const esm = (...p) => import(pathToFileURL(path.join(root, ...p)).href)

/** Fake IPC + fake timers, so the controller runs without Electron or real waiting. */
function harness(controllerFactory) {
  const handlers = new Map()
  const shown = []
  const timers = []
  let now = 0
  const api = {
    subscribe: (channel, fn) => {
      handlers.set(channel, fn)
      return () => handlers.delete(channel)
    },
    onChip: (chip) => shown.push(chip),
    schedule: (fn, ms) => {
      const t = { fn, at: now + ms, live: true }
      timers.push(t)
      return t
    },
    cancel: (t) => {
      if (t) t.live = false
    },
  }
  const dispose = controllerFactory(api)
  return {
    dispose,
    shown,
    handlers,
    emit: (channel, payload) => handlers.get(channel)?.(payload),
    advance(ms) {
      now += ms
      for (const t of timers) if (t.live && t.at <= now) { t.live = false; t.fn() }
    },
    last: () => shown[shown.length - 1],
  }
}

async function make(opts = {}) {
  const m = await esm('renderer', 'overlay', 'screenshotChip.js')
  return { m, h: harness((api) => m.createScreenshotChipController({ ...api, ...opts })) }
}

test('queued screenshots use the attachment bar only (no toast chip)', async () => {
  const { h } = await make()
  h.emit('screenshot:queued', {
    queueSize: 1,
    queuePreviews: [{ preview: 'data:image/jpeg;base64,abc', selective: false }],
  })
  assert.equal(h.shown.length, 0)
  h.emit('screenshot:queued', { queueSize: 2 })
  assert.equal(h.shown.length, 0)
})

test('a failed capture shows a fixed message and never echoes the error text (it can hold file paths)', async () => {
  const { h } = await make()
  h.emit('screenshot:error', { error: 'EPERM: C:\\Users\\someone\\AppData\\screenshots\\x.png' })
  assert.deepEqual({ text: h.last().text, tone: h.last().tone }, { text: 'Screenshot failed', tone: 'error' })
  assert.ok(!JSON.stringify(h.shown).includes('someone'))
})

test('"Screenshots cleared" appears when waiting screenshots are cleared, and stays quiet when the queue was already empty', async () => {
  const { h } = await make()
  h.emit('screenshot:queue-cleared')
  assert.equal(h.shown.length, 0)
  h.emit('screenshot:queued', { queueSize: 2 })
  h.emit('screenshot:queue-cleared')
  assert.equal(h.last().text, 'Screenshots cleared')
})

test('the chip hides itself after about 2.5 seconds', async () => {
  const { m, h } = await make()
  assert.equal(m.SCREENSHOT_CHIP_MS, 2500)
  h.emit('screenshot:error', { error: 'fail' })
  h.advance(2499)
  assert.equal(h.last().text, 'Screenshot failed', 'still showing just before')
  h.advance(1)
  assert.equal(h.last(), null, 'hidden at 2.5 s')
})

test('a newer error replaces the chip and restarts the clock instead of hiding early', async () => {
  const { h } = await make()
  h.emit('screenshot:error', { error: 'a' })
  h.advance(2000)
  h.emit('screenshot:error', { error: 'b' })
  h.advance(1000)
  assert.equal(h.last().text, 'Screenshot failed')
  h.advance(1500)
  assert.equal(h.last(), null)
})

test('disposing stops everything: no listeners, no pending hide, no late chip', async () => {
  const { h } = await make()
  h.emit('screenshot:error', { error: 'x' })
  const before = h.shown.length
  h.dispose()
  assert.equal(h.handlers.size, 0, 'all three listeners removed')
  h.advance(10_000)
  assert.equal(h.shown.length, before, 'the pending hide does not fire after dispose')
})

test('a channel the page is not allowed to listen on only means no chip, never a crash', async () => {
  const m = await esm('renderer', 'overlay', 'screenshotChip.js')
  const shown = []
  let dispose
  assert.doesNotThrow(() => {
    dispose = m.createScreenshotChipController({
      subscribe: () => {
        throw new Error('Blocked IPC listener')
      },
      onChip: (c) => shown.push(c),
    })
  })
  assert.doesNotThrow(() => dispose())
  assert.deepEqual(shown, [])
})

test('the three channels are exactly the ones main sends', async () => {
  const m = await esm('renderer', 'overlay', 'screenshotChip.js')
  const main = read('main', 'index.js')
  for (const ch of m.SCREENSHOT_CHANNELS) {
    assert.ok(main.includes(`sendToOverlay('${ch}'`), `main sends ${ch} to the overlay`)
  }
  assert.deepEqual([...m.SCREENSHOT_CHANNELS].sort(), ['screenshot:error', 'screenshot:queue-cleared', 'screenshot:queued'])
})

test('preload: the page may listen on all three', () => {
  const preload = read('preload.js')
  const on = preload.slice(preload.indexOf('const ON_CHANNELS'), preload.indexOf('let verboseLogging'))
  for (const ch of ['screenshot:queued', 'screenshot:error', 'screenshot:queue-cleared']) assert.ok(on.includes(`'${ch}'`), ch)
})

test('the chip markup is an always-present polite status region with the text inside, and nothing interactive', async (t) => {
  let esbuild
  try {
    esbuild = require('esbuild')
  } catch {
    t.skip('esbuild is not installed')
    return
  }
  const outDir = path.join(root, 'node_modules', '.cache', 'screenshot-feedback-test')
  fs.mkdirSync(outDir, { recursive: true })
  const out = path.join(outDir, 'ScreenshotChip.cjs')
  esbuild.buildSync({
    entryPoints: [path.join(root, 'renderer', 'overlay', 'components', 'ScreenshotChip.jsx')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    outfile: out,
    loader: { '.jsx': 'jsx', '.js': 'jsx' },
    logLevel: 'silent',
  })
  const React = require('react')
  const { renderToStaticMarkup } = require('react-dom/server')
  const { ScreenshotChipView } = require(out)
  const html = (chip) => renderToStaticMarkup(React.createElement(ScreenshotChipView, { chip }))

  const empty = html(null)
  assert.match(empty, /role="status"/)
  assert.match(empty, /aria-live="polite"/)
  assert.match(empty, /aria-atomic="true"/)
  assert.ok(!/overlay-shot-chip"/.test(empty), 'no chip text while idle, but the region exists')

  const ok = html({ id: 1, text: 'Screenshot added (2)', tone: 'ok' })
  assert.match(ok, /<span class="overlay-shot-chip">Screenshot added \(2\)<\/span>/)
  assert.ok(!ok.includes('overlay-shot-chip-error'))

  const bad = html({ id: 2, text: 'Screenshot failed', tone: 'error' })
  assert.match(bad, /overlay-shot-chip overlay-shot-chip-error/)
  assert.ok(!/<(button|a|input|textarea|select)\b/.test(ok + bad), 'nothing to click or focus in a stealth surface')
})

test('layout: the chip takes no space, ignores the mouse, uses solid theme tokens and respects reduced motion', () => {
  const css = read('renderer', 'overlay', 'index.css')
  const rule = (sel) => {
    const at = css.indexOf(`\n${sel} {`)
    assert.ok(at >= 0, `${sel} exists`)
    return css.slice(at, css.indexOf('}', at))
  }
  const slot = rule('.overlay-shot-chip-slot')
  assert.match(slot, /pointer-events:\s*none/)
  assert.doesNotMatch(slot, /position:\s*absolute/, 'chip is in normal footer flow, not floating over action chips')
  const chip = rule('.overlay-shot-chip')
  assert.match(chip, /var\(--im-scheme-surface/)
  assert.match(chip, /var\(--im-on-surface/)
  assert.match(chip, /white-space:\s*nowrap/)
  assert.match(rule('.overlay-shot-chip-error'), /var\(--danger-text-rgb/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.overlay-shot-chip\s*\{\s*animation:\s*none/)
})

test('attachment strip shows placeholders when queue count exceeds preview payloads', async () => {
  const m = await esm('renderer', 'overlay', 'screenshotChip.js')
  assert.equal(m.queueAttachmentTotal({ queueSize: 2, extraQueueSize: 1 }), 3)
  assert.equal(m.queueAttachmentTotal({ queuePreviews: [{ preview: 'data:image/x' }] }), 1)
  const strip = read('renderer', 'overlay', 'components', 'ScreenshotQueueStrip.jsx')
  assert.match(strip, /overlay-queue-thumb-pending/)
  assert.match(strip, /screenshot:capture-phase/)
  assert.match(strip, /queueAttachmentTotal/)
})

test('selective capture uses display-scoped thumbnail retries', () => {
  const sq = read('lib', 'screenshotQueue.js')
  assert.match(sq, /getScreenSourceForDisplay/)
  assert.match(sq, /captureScreenSources/)
})

test('attachments bar lives in the compose stack above the input', () => {
  const app = read('renderer', 'overlay', 'App.jsx')
  assert.match(app, /crystal-compose/)
  assert.match(app, /<ScreenshotQueueStrip \/>/)
  assert.match(read('renderer', 'overlay', 'components', 'ScreenshotQueueStrip.jsx'), /screenshots attached/)
  const panel = read('renderer', 'overlay', 'components', 'ResponsePanel.jsx')
  assert.doesNotMatch(panel, /ScreenshotQueueStrip/)
})
