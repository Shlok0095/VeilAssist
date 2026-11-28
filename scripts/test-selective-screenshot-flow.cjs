#!/usr/bin/env node
/**
 * Ctrl+Shift+H (selective screenshot) regressions, all found by running the real flow on Windows:
 *  1. setOpacity() on the cropper made the transparent window ignore every click (measured with real OS input: Windows
 *     hit-tested the window underneath), so the area could not be selected and the overlay stayed hidden for the full
 *     30 s timeout. The cropper must never touch its opacity.
 *  2. The screen was captured only AFTER the drag (~0.5 s), and from a 1280x720 thumbnail (a 500x300 area came out as
 *     417x250 px instead of 625x375). It is now grabbed once at full resolution before the selector opens.
 * The behaviour itself is checked by scripts/e2e-cropper-os-click.cjs (real mouse, opt-in).
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const test = require('node:test')

const ROOT = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

test('the cropper window never changes its opacity', () => {
  const code = stripComments(read('lib', 'cropperWindowHelper.cjs'))
  assert.doesNotMatch(code, /setOpacity\s*\(/, 'setOpacity makes the transparent cropper click-through on Windows')
})

test('on Windows the cropper never takes focus, so the app underneath sees no blur (Natively attachNoActivate)', () => {
  const code = stripComments(read('lib', 'cropperWindowHelper.cjs'))
  assert.match(code, /revealWindow\(\)\s*\{[\s\S]*?showInactive\(\)[\s\S]*?moveTop\(\)/)
  assert.match(code, /process\.platform !== 'win32'[\s\S]*?\.focus\(\)/, 'focus() only on platforms that need it')
  assert.match(code, /setFocusable\(false\)/)
  const { buildCropperWindowSettings } = require('../lib/cropperWindowHelper.cjs')
  assert.equal(buildCropperWindowSettings({ x: 0, y: 0, width: 10, height: 10 }, 'win32').focusable, false)
  assert.equal(buildCropperWindowSettings({ x: 0, y: 0, width: 10, height: 10 }, 'darwin').focusable, true)
})

test('the selector is always excluded from screen capture, stealth on or off, and re-armed after show', () => {
  const code = stripComments(read('lib', 'cropperWindowHelper.cjs'))
  assert.match(code, /revealWindow\(\)\s*\{[\s\S]*?protect\(\)[\s\S]*?showInactive\(\)[\s\S]*?protect\(\)/)
  const { CropperWindowHelper } = require('../lib/cropperWindowHelper.cjs')
  const helper = Object.create(CropperWindowHelper.prototype)
  helper.cropperWindow = null
  helper.setContentProtection(false)
  assert.equal(helper.contentProtection, true, 'cannot be switched off')
  const main = read('main', 'index.js')
  assert.doesNotMatch(main, /cropperWindowHelper\.setContentProtection\(isStealthModeEnabled\(\)\)/)
})

test('Settings, launcher and global chat hide while the area is selected, like Natively hideWindowsForScreenshot', () => {
  const main = read('main', 'index.js')
  const start = main.indexOf('function hideSideWindowsForCapture')
  const body = main.slice(start, main.indexOf('let captureSessionBusy'))
  assert.match(body, /settingsWindow, launcherWindow, globalChatWindow/)
  assert.match(body, /win\.hide\(\)/)
  assert.match(body, /win\.showInactive\(\)/, 'restored without stealing focus')
  const crop = main.slice(main.indexOf('async function withOverlayVanishedForCrop'), main.indexOf('function sendScreenshotCapturePhase'))
  assert.match(crop, /hideSideWindowsForCapture\(\)/)
})

test('all three capture shortcuts share one capture session: one at a time, side windows out of the picture', () => {
  const main = read('main', 'index.js')
  const session = main.slice(main.indexOf('async function withCaptureSession'), main.indexOf('async function captureFullScreenToQueue'))
  assert.match(session, /if \(captureSessionBusy\) return \{ busy: true \}/)
  assert.match(session, /hideSideWindowsForCapture\(\)/)
  assert.match(session, /captureSessionBusy = false/)
  // Ctrl+H (and the screenshot:take IPC) go through captureFullScreenToQueue, Ctrl+Shift+Enter through withCaptureSession.
  assert.match(main, /hotkeys\.register\('captureScreenshot'[\s\S]{0,300}captureFullScreenToQueue\(\)/)
  assert.match(main, /ipcMain\.handle\('screenshot:take'[\s\S]{0,400}captureFullScreenToQueue\(\)/)
  assert.match(main, /hotkeys\.register\('askAINoScreen'[\s\S]{0,300}withCaptureSession\(/)
  // The selector shares the same flag, so a Ctrl+H pressed while selecting is ignored.
  const selective = main.slice(main.indexOf('async function captureSelectiveRegionToQueue'), main.indexOf('async function emitScreenshotQueuedToOverlay'))
  assert.match(selective, /captureSessionBusy \|\| cropperWindowHelper\.isWaiting\(\)/)
  assert.doesNotMatch(main, /selectiveCaptureBusy/)
})

test('Escape: the selector borrows it from the hotkey layer, and cancelling never re-registers every shortcut', () => {
  const src = read('lib', 'cropperWindowHelper.cjs')
  assert.match(src, /claimTemporary\(ESCAPE_ACCELERATOR/)
  assert.match(src, /releaseTemporary\(ESCAPE_ACCELERATOR/)
  assert.doesNotMatch(src, /registerAll\(\)/, 'registerAll() inside the Escape handler re-armed hide-overlay on the same key press')
  assert.match(src, /before-input-event/)
  assert.match(src, /render-process-gone/)
})

test('a thin sliver clears the selection; only a real click captures the whole screen (Natively)', () => {
  const src = read('renderer', 'cropper', 'cropper.js')
  assert.match(src, /width > MIN && height > MIN/)
  assert.match(src, /width <= MIN && height <= MIN/)
  assert.match(src, /api\?\.drag\?\.\(true\)/)
  assert.match(src, /api\?\.drag\?\.\(false\)/)
  assert.match(read('preload-cropper.cjs'), /cropper-drag/)
  assert.match(read('renderer', 'cropper', 'cropper.css'), /\*,\s*\*::before,\s*\*::after \{\s*cursor: default !important/)
})

test('mixed-DPI screens: cover the screen under the mouse and follow it (Natively planCropperCoverage)', () => {
  const h = require('../lib/cropperWindowHelper.cjs')
  const a = { id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }
  const b = { id: 2, scaleFactor: 1.5, bounds: { x: 1920, y: -200, width: 1280, height: 720 } }
  assert.equal(h.hasMixedScaleFactors([a, b]), true)
  const mixed = h.planCropperCoverage([a, b], { x: 2500, y: 100 }, 'win32')
  assert.equal(mixed.displayId, 2)
  assert.deepEqual(mixed.bounds, b.bounds)
  assert.equal(h.planCropperCoverage([a, b], { x: 10, y: 10 }, 'win32').displayId, 1)
  const same = h.planCropperCoverage([a, { ...b, scaleFactor: 1 }], { x: 10, y: 10 }, 'win32')
  assert.equal(same.displayId, null)
  assert.deepEqual(same.bounds, { x: 0, y: -200, width: 3200, height: 1280 })
  assert.equal(h.planCropperCoverage([a, b], { x: 10, y: 10 }, 'darwin').displayId, null)
  // A point in the gap belongs to the nearest screen; the hint sits top centre of it, in window coordinates.
  assert.equal(h.displayAtPoint([a, b], { x: 1919, y: 1500 }).id, 1)
  assert.deepEqual(h.hudPositionFor([a, b], { x: 2500, y: 100 }, b.bounds), { x: 640, y: 32 })
  assert.deepEqual(h.hudPositionFor([a, b], { x: 10, y: 10 }, { x: 0, y: -200, width: 3200, height: 1280 }), { x: 960, y: 232 })
  assert.deepEqual(h.intersectRect({ x: 1800, y: 10, width: 300, height: 50 }, a.bounds), { x: 1800, y: 10, width: 120, height: 50 })
  assert.equal(h.intersectRect({ x: 2000, y: 10, width: 50, height: 50 }, a.bounds), null)
})

test('the cropper is a transparent, frameless window that spans the displays', () => {
  const { buildCropperWindowSettings } = require('../lib/cropperWindowHelper.cjs')
  const s = buildCropperWindowSettings({ x: 0, y: 0, width: 1536, height: 864 }, 'win32')
  assert.equal(s.transparent, true)
  assert.equal(s.frame, false)
  assert.equal(s.alwaysOnTop, true)
})

test('main grabs the screen before it shows the selector and hands the frame to the crop', () => {
  const main = read('main', 'index.js')
  const start = main.indexOf('async function captureSelectiveRegionToQueue')
  const end = main.indexOf('async function emitScreenshotQueuedToOverlay')
  assert.ok(start > 0 && end > start, 'function found')
  const body = main.slice(start, end)
  const grab = body.indexOf('grabScreenFrames()')
  const show = body.indexOf('showCropper()')
  assert.ok(grab > 0 && show > 0 && grab < show, 'the grab is started before the selector is awaited')
  assert.match(body, /isRevealed\(\)/, 'a frame taken after the dim layer is up is not reused')
  assert.match(body, /takeSelectiveScreenshot\(area,\s*\{\s*frames\s*\}\)/)
  assert.match(body, /takeScreenshot\(\{\s*frames\s*\}\)/, 'a click for the whole screen reuses the frame too')
  assert.match(body, /pre-grab failed/, 'a failed grab falls back to capturing after the drag')
})

test('the screenshot queue crops from a full-resolution frame and reuses an early one', () => {
  const sq = read('lib', 'screenshotQueue.js')
  assert.match(sq, /function nativeThumbnailSize\(\)/)
  assert.match(sq, /d\.size\.width \* scale/, 'native size = DIP size x scale factor')
  assert.match(sq, /async function grabScreenFrames\(\)/)
  assert.match(sq, /takeSelectiveScreenshot\(area,\s*options = \{\}\)/)
  assert.match(sq, /getScreenSourceForDisplay\(display,\s*options && options\.frames\)/)
  assert.match(sq, /grabScreenFrames,/, 'exported')
})

test('computeThumbnailCrop keeps native resolution when the frame is full size (125% scaling)', () => {
  const { computeThumbnailCrop } = require('../lib/screenshotQueue')
  // 1536x864 DIP display captured at 1920x1080 physical pixels.
  const crop = computeThumbnailCrop({ width: 1920, height: 1080 }, { x: 0, y: 0, width: 1536, height: 864 }, { x: 200, y: 150, width: 500, height: 300 })
  assert.deepEqual(crop, { x: 250, y: 188, width: 625, height: 375 })
  // the old 1280x720 thumbnail would have produced a smaller, blurrier crop
  const old = computeThumbnailCrop({ width: 1280, height: 720 }, { x: 0, y: 0, width: 1536, height: 864 }, { x: 200, y: 150, width: 500, height: 300 })
  assert.ok(old.width < crop.width && old.height < crop.height)
})
