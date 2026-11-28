// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * Turning the listen switch on used to freeze the main process for 350-510 ms: the system-audio request is answered by
 * `getDisplayMediaLoopbackPayload`, which listed the screens (`desktopCapturer.getSources`, synchronous on the main
 * thread) just to name a video source for loopback audio. On Windows it now names the first screen directly.
 *
 * This pins that no listing happens on Windows, that the payload keeps the shape Electron needs, that other platforms
 * still list and pick the screen under the cursor, and the premise the change rests on (the overlay stops the video
 * track and never reads it).
 *
 *   node --test scripts/test-loopback-source.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')

const calls = { getSources: 0 }
let sources = []
let cursorDisplayId = 2
const electronStub = {
  desktopCapturer: {
    getSources: async () => {
      calls.getSources += 1
      return sources
    },
  },
  screen: {
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    getDisplayNearestPoint: () => ({ id: cursorDisplayId }),
    getPrimaryDisplay: () => ({ id: 1, size: { width: 1920, height: 1080 }, scaleFactor: 1 }),
  },
}
const electronPath = require.resolve('electron')
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: electronStub }
const screenCapture = require(path.join(root, 'lib', 'screenCapture.js'))

function withPlatform(platform, fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  return Promise.resolve()
    .then(fn)
    .finally(() => Object.defineProperty(process, 'platform', real))
}

test('Windows: loopback payload names the first screen and never lists the screens', async () => {
  calls.getSources = 0
  const payload = await withPlatform('win32', () => screenCapture.getDisplayMediaLoopbackPayload())
  assert.equal(calls.getSources, 0, 'desktopCapturer.getSources holds the main thread for ~0.4 s')
  assert.equal(payload.audio, 'loopback')
  assert.equal(payload.video.id, 'screen:0:0')
  assert.equal(typeof payload.video.name, 'string')
})

test('Windows: every call gets its own payload object (Electron may keep or mutate it)', async () => {
  const a = await withPlatform('win32', () => screenCapture.getDisplayMediaLoopbackPayload())
  const b = await withPlatform('win32', () => screenCapture.getDisplayMediaLoopbackPayload())
  assert.notEqual(a, b)
  assert.notEqual(a.video, b.video)
})

test('other platforms: still lists the screens and picks the one under the cursor', async () => {
  calls.getSources = 0
  sources = [
    { id: 'screen:0:0', display_id: '1', name: 'Screen 1' },
    { id: 'screen:1:0', display_id: '2', name: 'Screen 2' },
  ]
  cursorDisplayId = 2
  const payload = await withPlatform('linux', () => screenCapture.getDisplayMediaLoopbackPayload())
  assert.equal(calls.getSources, 1)
  assert.equal(payload.video.id, 'screen:1:0')
  assert.equal(payload.audio, 'loopback')
})

test('other platforms: no screens means an empty payload, as before', async () => {
  sources = []
  const payload = await withPlatform('darwin', () => screenCapture.getDisplayMediaLoopbackPayload())
  assert.deepEqual(payload, {})
})

test('wiring: the display-media handler still answers from getDisplayMediaLoopbackPayload and drops an empty result', () => {
  const main = read('main', 'index.js')
  assert.match(main, /setDisplayMediaRequestHandler\(\(request, callback\) => \{\s*screenCapture\s*\.getDisplayMediaLoopbackPayload\(\)/)
  assert.match(main, /callback\(payload && payload\.video \? payload : \{\}\)/)
})

test('premise: the overlay stops the video track of the loopback stream and falls back when there is no audio track', () => {
  const app = read('renderer', 'overlay', 'App.jsx')
  const fn = app.slice(app.indexOf('async function acquireSystemAudioStream()'), app.indexOf('async function acquireSystemAudioStreamLegacyDesktop()'))
  assert.match(fn, /getDisplayMedia\(\{\s*video: true,\s*audio: true,?\s*\}\)/)
  assert.match(fn, /vTracks\.forEach\(\(t\) => \{\s*try \{\s*t\.stop\(\)/, 'the video track is stopped, so which screen it names does not matter')
  assert.match(fn, /return acquireSystemAudioStreamLegacyDesktop\(\)/, 'no audio track still falls back to the legacy path')
})

test('source: the Windows branch does not call getSources, the other branch does', () => {
  const src = read('lib', 'screenCapture.js')
  const fn = src.slice(src.indexOf('async function getDisplayMediaLoopbackPayload()'), src.indexOf('module.exports'))
  const win = fn.slice(0, fn.indexOf('const sources'))
  assert.match(win, /process\.platform === 'win32'/)
  assert.doesNotMatch(win, /getSources/)
  assert.match(fn, /desktopCapturer\.getSources/)
})
