#!/usr/bin/env node
/**
 * Overlay expansion model, ported from Natively 3.2.1 (NativelyInterface-*.js yh / th / bh / m2 / FY, wh tween).
 * The visible panel owns its height and animates; the OS window leads it. These tests pin the numbers and the wiring.
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const test = require('node:test')
const { pathToFileURL } = require('node:url')

const ROOT = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n')
const load = () => import(pathToFileURL(path.join(ROOT, 'renderer', 'overlay', 'overlayHeightPolicy.js')).href)

test('constants match Natively: 300 ms tween, 96 px stream buffer, 320 ms settle, 560 px scroller, 90 % screen', async () => {
  const p = await load()
  assert.equal(p.HEIGHT_TWEEN_MS, 300)
  assert.equal(p.STREAM_BUFFER_PX, 96)
  assert.equal(p.SETTLE_MS, 320)
  assert.equal(p.STREAM_SETTLE_MS, 400)
  assert.equal(p.SCROLL_MAX_PX, 560)
  assert.equal(p.HEIGHT_BUDGET_RATIO, 0.9)
  assert.deepEqual(p.TWEEN_EASE, [0.22, 1, 0.36, 1])
  assert.equal(p.REPORT_INTERVAL_MS, 33)
  assert.equal(p.GROW_ACK_MS, 80)
})

test('planHeightChange: tween for discrete changes, snap while streaming / dragging / first measure, ignore noise', async () => {
  const { planHeightChange } = await load()
  const base = { from: 200, to: 320, streamingWithText: false, resizing: false, reducedMotion: false }
  assert.deepEqual(planHeightChange({ ...base, from: null }), { action: 'snap', height: 320, reason: 'first-measure' })
  assert.equal(planHeightChange({ ...base, to: 201 }).action, 'none', 'a 1 px wobble is noise')
  assert.deepEqual(planHeightChange(base), { action: 'tween', height: 320, reason: 'discrete' })
  assert.equal(planHeightChange({ ...base, streamingWithText: true }).reason, 'streaming')
  assert.equal(planHeightChange({ ...base, resizing: true }).reason, 'resize-drag')
  assert.equal(planHeightChange({ ...base, reducedMotion: true }).reason, 'reduced-motion')
  // a drag wins over streaming, like Natively's ordering
  assert.equal(planHeightChange({ ...base, resizing: true, streamingWithText: true }).reason, 'resize-drag')
})

test('planStreamCommit: window runs 96 px ahead of the text and only commits when the text outgrows it', async () => {
  const { planStreamCommit } = await load()
  // thinking, no text yet: exact
  assert.equal(planStreamCommit({ streamId: 1, lastStreamId: null, committedHeight: 0, measuredHeight: 300, hasText: false }).action, 'exact')
  // first text of a new stream: measured + 96
  let r = planStreamCommit({ streamId: 1, lastStreamId: null, committedHeight: 0, measuredHeight: 300, hasText: true })
  assert.deepEqual(r, { action: 'commit', height: 396, nextStreamId: 1, nextCommittedHeight: 396 })
  // text still inside the buffer: nothing to do
  r = planStreamCommit({ streamId: 1, lastStreamId: 1, committedHeight: 396, measuredHeight: 380, hasText: true })
  assert.equal(r.action, 'none')
  // text outgrew the committed height: next step
  r = planStreamCommit({ streamId: 1, lastStreamId: 1, committedHeight: 396, measuredHeight: 420, hasText: true })
  assert.equal(r.height, 516)
  // a new stream always re-commits
  r = planStreamCommit({ streamId: 2, lastStreamId: 1, committedHeight: 516, measuredHeight: 200, hasText: true })
  assert.equal(r.height, 296)
  // nothing measured
  assert.equal(planStreamCommit({ streamId: 1, lastStreamId: null, committedHeight: 0, measuredHeight: 0, hasText: true }).action, 'none')
})

test('screenHeightCap: 90 % of the screen minus 8 px minus the chrome, never below 120', async () => {
  const { screenHeightCap } = await load()
  assert.equal(screenHeightCap({ availHeight: 1040, chromeHeight: 250 }), Math.floor(1040 * 0.9) - 8 - 250)
  assert.equal(screenHeightCap({ availHeight: 400, chromeHeight: 330 }), 120)
  assert.equal(screenHeightCap({ availHeight: 0, chromeHeight: 250 }), Infinity)
})

test('scrollLimits: grows to 560, pinned ceiling is fixed, pinned floor still grows', async () => {
  const { scrollLimits } = await load()
  const base = { chromeHeight: 250, availHeight: 1080 }
  assert.deepEqual(scrollLimits({ ...base, pinnedHeight: null, pinIsCeiling: false }), { maxHeight: 560, minHeight: 0, ceiling: false })
  // a short screen caps the scroller below 560
  assert.ok(scrollLimits({ chromeHeight: 250, availHeight: 700, pinnedHeight: null, pinIsCeiling: false }).maxHeight < 560)
  // pinned as ceiling: min = max = pinned - chrome
  assert.deepEqual(scrollLimits({ ...base, pinnedHeight: 600, pinIsCeiling: true }), { maxHeight: 350, minHeight: 350, ceiling: true })
  // pinned as floor: at least pinned - chrome, may still grow
  const floor = scrollLimits({ ...base, pinnedHeight: 600, pinIsCeiling: false })
  assert.equal(floor.minHeight, 350)
  assert.ok(floor.maxHeight >= 350 && floor.ceiling === false)
  // a pinned height is itself capped to 90 % of the screen
  assert.equal(scrollLimits({ chromeHeight: 100, availHeight: 1000, pinnedHeight: 5000, pinIsCeiling: true }).maxHeight, 900 - 100)
})

test('windowHeightFor: never shorter than a pinned height, carries 1 px for the bottom radius', async () => {
  const { windowHeightFor } = await load()
  assert.equal(windowHeightFor({ stackHeight: 400.2, pinnedHeight: null }), 402)
  assert.equal(windowHeightFor({ stackHeight: 400, pinnedHeight: 700 }), 700)
  assert.equal(windowHeightFor({ stackHeight: 800, pinnedHeight: 700 }), 801)
})

test('shouldReportDuringTween throttles to 33 ms and skips an unchanged height', async () => {
  const { shouldReportDuringTween } = await load()
  assert.equal(shouldReportDuringTween({ now: 1000, lastReportAt: 990, lastReported: 300, height: 310 }), false)
  assert.equal(shouldReportDuringTween({ now: 1040, lastReportAt: 1000, lastReported: 300, height: 310 }), true)
  assert.equal(shouldReportDuringTween({ now: 2000, lastReportAt: 0, lastReported: 310, height: 310 }), false)
  assert.equal(shouldReportDuringTween({ now: 2000, lastReportAt: 0, lastReported: 310, height: 0 }), false)
})

test('the easing is Natively cubic-bezier(.22, 1, .36, 1): fast start, long settle', async () => {
  const { easeHeight, cubicBezier } = await load()
  assert.equal(easeHeight(0), 0)
  assert.equal(easeHeight(1), 1)
  assert.ok(easeHeight(0.2) > 0.5, 'most of the distance is covered in the first fifth')
  assert.ok(easeHeight(0.5) > 0.9)
  let prev = -1
  for (let i = 0; i <= 20; i += 1) {
    const v = easeHeight(i / 20)
    assert.ok(v >= prev - 1e-9, 'monotonic')
    prev = v
  }
  const linear = cubicBezier(0, 0, 1, 1)
  assert.ok(Math.abs(linear(0.37) - 0.37) < 1e-3, 'solver agrees with a linear curve')
})

test('the engine grows the window AHEAD of a growing tween and follows a shrinking one', () => {
  const engine = read('renderer', 'overlay', 'useOverlayHeightEngine.js')
  assert.match(engine, /if \(grow && chrome > 0\)[\s\S]*?ahead = report\(lastReported\)/, 'window gets the final height first')
  assert.match(engine, /ahead\.then\(go, go\)[\s\S]*?window\.setTimeout\(go, GROW_ACK_MS\)/, 'tween waits for the window ack, at most 80 ms')
  assert.match(engine, /window\.innerHeight >= lastReported \|\| retries >= 4/, 'a slow window is re-sent up to 4 times')
  assert.match(engine, /shouldReportDuringTween/, 'shrinks report throttled while easing down')
  assert.match(engine, /st\.suppressUntil = Math\.max\(st\.suppressUntil, Date\.now\(\) \+ HEIGHT_TWEEN_MS \+ SETTLE_MS\)/)
  assert.match(engine, /planStreamCommit/)
  assert.match(engine, /STREAM_SETTLE_MS/)
})

test('a new answer turns a dragged ceiling into a floor; a bottom drag pins a ceiling', () => {
  const engine = read('renderer', 'overlay', 'useOverlayHeightEngine.js')
  // Keep overlay size (on by default) keeps the dragged height as the ceiling; off, the next answer relaxes it.
  assert.match(engine, /if \(pinIsCeilingRef\.current && keepSizeRef\?\.current === false\) \{\s*pinIsCeilingRef\.current = false/)
  assert.match(engine, /pinIsCeilingRef\.current = true/)
  const app = read('renderer', 'overlay', 'App.jsx')
  assert.match(app, /onResizeLive\?\.\(pending\.h\)/)
  assert.match(app, /edge === 'bottom' \|\| edge === 'se' \|\| edge === 'sw'/)
})

test('layout: panel is content-sized, scroller has no flex-1, window report goes through the engine only', () => {
  const css = read('renderer', 'overlay', 'index.css')
  assert.match(css, /\.crystal-chrome--expanded \{\s*flex: 0 0 auto;\s*\}/)
  assert.match(css, /\.crystal-chrome-body \{[^}]*flex: 0 0 auto;/)
  assert.match(css, /\.response-scroll \{\s*[^}]*max-height: 560px;/)
  const panel = read('renderer', 'overlay', 'components', 'ResponsePanel.jsx')
  assert.match(panel, /className="response-scroll z-0 overflow-y-auto overflow-x-hidden"/)
  assert.doesNotMatch(panel, /response-scroll z-0 min-h-0 flex-1/)
  const app = read('renderer', 'overlay', 'App.jsx')
  assert.doesNotMatch(app, /CONTENT_LAYOUT_H - 8/, 'the old content-fit pass is gone')
  assert.match(app, /syncOverlayWindowSize\(w, CONTENT_LAYOUT_H\)/, 'a provisional open height until the engine measures')
})

test('transparent window area stays click-through: the only hit regions in the body window are the panel and the consent card', () => {
  const app = read('renderer', 'overlay', 'App.jsx')
  // The notch and the width button are windows of their own now, so they are not regions of this one.
  assert.match(app, /boundedRegionRefs = useMemo\(\s*\(\) => \[chromePanelRef, consentRef\]/)
  assert.doesNotMatch(app, /notchRef|widthToggleRef/)
})
