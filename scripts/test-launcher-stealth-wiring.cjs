// Copyright (c) 2026 VeilAssist. All rights reserved.
// Main-process wiring: Start Listen brings a hidden overlay back, "Hide from screen capture" covers the Launcher and the
// meeting toast, and recap progress no longer goes to the overlay.
//
//   node --test scripts/test-launcher-stealth-wiring.cjs
//
// The functions under test are cut out of main/index.js and run with stubbed globals, so this checks the real code.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const main = fs.readFileSync(path.join(__dirname, '..', 'main', 'index.js'), 'utf8').replace(/\r\n/g, '\n')

/** Source of a top-level `function name(...) { ... }` (ends at the first line that is exactly "}"). */
function functionSource(name) {
  const start = main.indexOf(`\nfunction ${name}(`)
  assert.ok(start >= 0, `main/index.js defines ${name}()`)
  const end = main.indexOf('\n}\n', start)
  assert.ok(end > start)
  return main.slice(start + 1, end + 2)
}

/** Run `name` with the given stubs standing in for the module-level variables it uses. */
function run(name, stubs, args = []) {
  const keys = Object.keys(stubs)
  const factory = new Function(...keys, `${functionSource(name)}\nreturn ${name}`)
  return factory(...keys.map((k) => stubs[k]))(...args)
}

// ---- Start Listen ---------------------------------------------------------------------------------------------------

function startListenHarness({ sessionActive = false, overlayVisible = true, windowState = 'alive' } = {}) {
  const log = []
  const win = windowState === 'alive' ? { isDestroyed: () => false } : windowState === 'destroyed' ? { isDestroyed: () => true } : null
  run('requestSessionStart', {
    sessionActive,
    overlayWindow: win,
    overlayVisible,
    createOverlayWindow: () => log.push('create'),
    showOverlay: () => log.push('show'),
    sendToOverlay: (channel) => log.push(`send:${channel}`),
  })
  return log
}

test('Start Listen with the overlay hidden shows it before sending the consent card', () => {
  assert.deepEqual(startListenHarness({ overlayVisible: false }), ['show', 'send:prompt-audio-consent'])
})

test('Start Listen with the overlay already visible does not touch its visibility', () => {
  assert.deepEqual(startListenHarness({ overlayVisible: true }), ['send:prompt-audio-consent'])
})

test('Start Listen creates a missing overlay once, and shows it if it was hidden', () => {
  assert.deepEqual(startListenHarness({ overlayVisible: true, windowState: 'missing' }), ['create', 'send:prompt-audio-consent'])
  assert.deepEqual(startListenHarness({ overlayVisible: true, windowState: 'destroyed' }), ['create', 'send:prompt-audio-consent'])
  assert.deepEqual(startListenHarness({ overlayVisible: false, windowState: 'missing' }), ['create', 'show', 'send:prompt-audio-consent'])
})

test('Start Listen does nothing when a session is already running', () => {
  assert.deepEqual(startListenHarness({ sessionActive: true, overlayVisible: false }), [])
})

test('every way of starting Listen goes through requestSessionStart: launcher button, hotkey, tray and overlay button', () => {
  assert.match(main, /ipcMain\.handle\('launcher:toggle-session', async \(\) => \{\s*if \(sessionActive\) await stopSession\(\)\s*else requestSessionStart\(\)/)
  assert.match(main, /hotkeys\.register\('toggleSession', \(\) => \(sessionActive \? stopSession\(\) : requestSessionStart\(\)\)\)/)
  assert.match(main, /label: sessionActive \? 'Stop Session' : 'Start Session', click: \(\) => \(sessionActive \? stopSession\(\) : requestSessionStart\(\)\)/)
  assert.match(main, /ipcMain\.on\('ui-toggle-session', \(\) => \(sessionActive \? stopSession\(\) : requestSessionStart\(\)\)\)/)
})

// ---- Hide from screen capture ---------------------------------------------------------------------------------------

test('the managed-window list covers the Launcher and the meeting toast, and skips missing or destroyed windows', () => {
  const alive = (id) => ({ id, isDestroyed: () => false })
  const dead = (id) => ({ id, isDestroyed: () => true })
  const stubs = {
    overlayWindow: alive('overlay'),
    overlayAux: { windows: () => [alive('pill'), dead('toggle'), null] },
    settingsWindow: null,
    consentWindow: dead('consent'),
    onboardingWindow: null,
    globalChatWindow: alive('chat'),
    quitConfirmWindow: null,
    launcherWindow: alive('launcher'),
    meetingToastWindow: alive('toast'),
  }
  const got = run('getStealthManagedWindows', stubs).map((w) => w.id)
  // The notch and the width button are windows of their own and are covered like the panel; a destroyed one is dropped.
  assert.deepEqual(got, ['overlay', 'pill', 'chat', 'launcher', 'toast'])
  // A destroyed launcher or toast is dropped like any other window.
  const gone = run('getStealthManagedWindows', { ...stubs, launcherWindow: dead('launcher'), meetingToastWindow: null }).map((w) => w.id)
  assert.deepEqual(gone, ['overlay', 'pill', 'chat'])
})

test('every window the app can show is in the managed list', () => {
  const body = functionSource('getStealthManagedWindows')
  for (const w of ['overlayWindow', 'overlayAux', 'settingsWindow', 'consentWindow', 'onboardingWindow', 'globalChatWindow', 'quitConfirmWindow', 'launcherWindow', 'meetingToastWindow']) {
    assert.ok(body.includes(w), `${w} is stealth-managed`)
  }
})

test('the Launcher and the toast are protected from their first frame, per the current setting', () => {
  assert.match(functionSource('createLauncherWindow'), /launcherWindow\.setContentProtection\(isStealthModeEnabled\(\)\)/)
  const toastStart = main.indexOf('meetingToastWindow = new BrowserWindow(')
  assert.ok(toastStart > 0)
  assert.match(main.slice(toastStart, toastStart + 2500), /meetingToastWindow\.setContentProtection\(isStealthModeEnabled\(\)\)/)
})

test('a later change of the setting reaches the Launcher and the toast through the shared apply path', () => {
  const apply = functionSource('applyContentProtectionAllWindows')
  assert.match(apply, /for \(const win of getStealthManagedWindows\(\)\)/)
  const reassert = functionSource('reassertStealthCaptureExclusionAfterWin32')
  assert.match(reassert, /getStealthManagedWindows\(\)/)
})

// ---- recap progress -------------------------------------------------------------------------------------------------

test('recap progress is sent to Settings and the Launcher, never to the overlay', () => {
  const sent = []
  run(
    'broadcastMeetingSummaryStatus',
    {
      sendToOverlay: (c) => sent.push(`overlay:${c}`),
      sendToSettingsWindow: (c) => sent.push(`settings:${c}`),
      sendToLauncher: (c) => sent.push(`launcher:${c}`),
    },
    [{ state: 'ready' }],
  )
  assert.deepEqual(sent, ['settings:meeting-summary-status', 'launcher:meeting-summary-status'])
})

test('no overlay code listens for meeting-summary-status (nothing would receive it)', () => {
  const root = path.join(__dirname, '..', 'renderer', 'overlay')
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]))
  for (const file of walk(root).filter((f) => /\.(jsx?|html)$/.test(f))) {
    assert.ok(!fs.readFileSync(file, 'utf8').includes('meeting-summary-status'), `${path.relative(root, file)} must not use it`)
  }
})
