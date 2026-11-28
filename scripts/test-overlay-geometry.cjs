// Copyright (c) 2026 VeilAssist. All rights reserved.
// The overlay's three windows (notch, width button, answer panel) as rectangle arithmetic: where each one sits, how
// wide the panel's window is, and how an old saved position is carried over.
//
//   node --test scripts/test-overlay-geometry.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const g = require('../lib/overlayGeometry.cjs')

test('the wide width keeps Natively\'s 614 -> 732 ratio, in whole pixels either side of the panel', () => {
  assert.equal(g.wideWidthFor(614), 732)
  assert.equal(g.wideWidthFor(480), 572)
  assert.equal(g.wideWidthFor(580), 690)
  assert.equal(g.wideWidthFor(860), 860, 'the largest overlay has no wider width')
  assert.equal(g.wideWidthFor(800), 860, 'never past the largest overlay')
  assert.equal(g.wideWidthFor(0), 0)
  for (let w = 280; w <= 860; w += 1) {
    const wide = g.wideWidthFor(w)
    assert.ok(wide >= w && wide <= g.MAX_OVERLAY_WIDTH, `${w} -> ${wide} is in range`)
    assert.equal((wide - w) % 2, 0, `${w} -> ${wide}: even difference, so the panel sits on whole pixels when centred`)
  }
})

test('the width button exists only where there is room to widen', () => {
  assert.equal(g.canWiden(480), true)
  assert.equal(g.canWiden(860), false)
  assert.equal(g.canWiden(850), false, 'a few pixels of room is not worth a button')
  assert.equal(g.canWiden(280), true)
})

test('the panel\'s window is the envelope: as wide as the panel gets, with the resting panel centred in it', () => {
  const panel = { x: 400, y: 300, width: 580, height: 500 }
  const win = g.windowRectFromPanel(panel)
  assert.equal(win.width, g.wideWidthFor(580))
  assert.equal(win.y, 300)
  assert.equal(win.height, 500)
  assert.equal(win.x + (win.width - 580) / 2, 400, 'the resting panel starts where the panel was asked to')
  assert.deepEqual(g.panelRectFromWindow(win, 580), panel, 'and the two conversions are inverses')
})

test('the notch is centred over the panel\'s window, a fixed distance above it', () => {
  const win = { x: 100, y: 200, width: 690, height: 400 }
  const pill = g.pillRect(win, { width: 250, height: 42 })
  assert.equal(pill.x + pill.width / 2, win.x + win.width / 2)
  assert.equal(pill.y, win.y - g.GROUP_TOP)
  assert.equal(pill.y + pill.height + g.GROUP_GAP, win.y, 'the gap under the notch is the same at every width')
  const wider = g.pillRect({ ...win, width: 860 }, { width: 250, height: 42 })
  assert.equal(wider.x + wider.width / 2, win.x + 430)
})

test('the width button rides the panel\'s top-right corner, just above it', () => {
  const win = { x: 100, y: 200, width: 690, height: 400 }
  const rest = g.toggleRect(win, g.panelRightFor(win.width, 580))
  const wide = g.toggleRect(win, g.panelRightFor(win.width, 690))
  assert.ok(wide.x > rest.x, 'it moves right as the panel widens')
  assert.equal(wide.x - rest.x, 55, 'by exactly the distance the corner moved')
  assert.equal(rest.y + rest.height - g.TOGGLE_MARGIN + g.TOGGLE_RISE, win.y + 0, 'its bottom edge sits a few pixels above the panel')
  assert.equal(rest.width, g.TOGGLE_WINDOW)
  assert.equal(rest.height, g.TOGGLE_WINDOW)
})

test('the whole group stays on the screen: the notch\'s top is on it, the panel\'s bottom is on it', () => {
  const wa = { x: 0, y: 0, width: 1920, height: 1040 }
  const up = g.clampPanelToWorkArea({ x: 500, y: 5, width: 580, height: 400 }, wa)
  assert.equal(up.y, g.GROUP_TOP, 'pushed down so the notch is not above the screen')
  const down = g.clampPanelToWorkArea({ x: 500, y: 900, width: 580, height: 400 }, wa)
  assert.equal(down.y, 1040 - 400)
  const left = g.clampPanelToWorkArea({ x: -50, y: 300, width: 580, height: 400 }, wa)
  assert.equal(left.x, 0)
  const right = g.clampPanelToWorkArea({ x: 1800, y: 300, width: 580, height: 400 }, wa)
  assert.equal(right.x, 1920 - 580)
  const tall = g.clampPanelToWorkArea({ x: 10, y: 300, width: 580, height: 5000 }, wa)
  assert.equal(tall.y, g.GROUP_TOP, 'a panel taller than the screen is held at the top rather than thrown off it')
})

test('rectsOverlap: touching edges do not overlap', () => {
  assert.equal(g.rectsOverlap({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 }), true)
  assert.equal(g.rectsOverlap({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 }), false)
})

test('an old saved overlay position (the notch\'s top) becomes the panel\'s top', () => {
  assert.deepEqual(g.migrateLegacyOverlayBounds({ x: 40, y: 20, width: 580, height: 500 }), {
    x: 40,
    y: 20 + g.GROUP_TOP,
    width: 580,
    height: 500,
  })
  assert.equal(g.migrateLegacyOverlayBounds(undefined), undefined)
  assert.deepEqual(g.migrateLegacyOverlayBounds({ width: 580 }), { width: 580 }, 'no y, nothing to move')
})

test('the renderer\'s copy of the geometry (ESM) agrees with the main process\'s', async () => {
  const esm = await import(pathToFileURL(path.join(__dirname, '..', 'lib', 'overlayGeometry.js')).href)
  for (const name of Object.keys(g)) assert.ok(name in esm, `${name} exists in lib/overlayGeometry.js`)
  for (const w of [280, 300, 480, 580, 614, 700, 800, 850, 860]) {
    assert.equal(esm.wideWidthFor(w), g.wideWidthFor(w), `wideWidthFor(${w})`)
    assert.equal(esm.canWiden(w), g.canWiden(w), `canWiden(${w})`)
  }
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'overlay', 'overlayWidthModel.js'), 'utf8')
  assert.match(src, /overlayGeometry/, 'the width model takes its numbers from the shared geometry')
})
