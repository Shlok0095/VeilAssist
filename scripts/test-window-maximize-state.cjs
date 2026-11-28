// Copyright (c) 2026 VeilAssist. All rights reserved.
// The Maximize / Restore icon of the Settings, consent and onboarding frames follows the real window state.
//
//   node --test scripts/test-window-maximize-state.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const root = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')
const load = () => import(pathToFileURL(path.join(root, 'renderer', 'shared', 'windowMaximize.js')).href)

/** A stand-in for window.shadowAPI with a controllable window state. */
function fakeApi({ maximized = false, toggleReturns, invokeFails = false, onThrows = false } = {}) {
  const listeners = new Map()
  const state = { maximized, calls: [] }
  return {
    state,
    emit: (channel, value) => (listeners.get(channel) || []).forEach((fn) => fn(value)),
    listenerCount: (channel) => (listeners.get(channel) || []).length,
    invoke(channel) {
      state.calls.push(channel)
      if (invokeFails) return Promise.reject(new Error('ipc down'))
      if (channel === 'window:is-maximized') return Promise.resolve(state.maximized)
      if (channel === 'window:maximize-toggle') {
        state.maximized = !state.maximized
        return Promise.resolve(toggleReturns === undefined ? state.maximized : toggleReturns)
      }
      return Promise.resolve(undefined)
    },
    on(channel, fn) {
      if (onThrows) throw new Error('blocked channel')
      listeners.set(channel, [...(listeners.get(channel) || []), fn])
      return () => listeners.set(channel, (listeners.get(channel) || []).filter((x) => x !== fn))
    },
  }
}
const tick = () => new Promise((r) => setImmediate(r))

test('on mount the icon takes the real state, so a window that is already maximized shows Restore', async () => {
  const { subscribeWindowMaximized } = await load()
  const api = fakeApi({ maximized: true })
  const seen = []
  subscribeWindowMaximized(api, (v) => seen.push(v))
  await tick()
  assert.deepEqual(seen, [true])
  assert.ok(api.state.calls.includes('window:is-maximized'))
})

test('it follows maximize / unmaximize pushed by main (double-click on the title strip, Win+Up)', async () => {
  const { subscribeWindowMaximized } = await load()
  const api = fakeApi({ maximized: false })
  const seen = []
  subscribeWindowMaximized(api, (v) => seen.push(v))
  await tick()
  api.emit('window:maximize-changed', true)
  api.emit('window:maximize-changed', false)
  api.emit('window:maximize-changed', true)
  assert.deepEqual(seen, [false, true, false, true])
})

test('an event that arrives before the initial read finishes is not overwritten by the older answer', async () => {
  const { subscribeWindowMaximized } = await load()
  const api = fakeApi({ maximized: false })
  const seen = []
  subscribeWindowMaximized(api, (v) => seen.push(v))
  api.emit('window:maximize-changed', true) // before the promise from window:is-maximized resolves
  await tick()
  assert.deepEqual(seen, [true], 'the stale "false" answer is ignored')
})

test('unsubscribing stops updates and removes the listener', async () => {
  const { subscribeWindowMaximized } = await load()
  const api = fakeApi({ maximized: true })
  const seen = []
  const off = subscribeWindowMaximized(api, (v) => seen.push(v))
  assert.equal(api.listenerCount('window:maximize-changed'), 1)
  off()
  assert.equal(api.listenerCount('window:maximize-changed'), 0)
  api.emit('window:maximize-changed', true)
  await tick()
  assert.deepEqual(seen, [], 'nothing delivered after unsubscribe, not even the pending read')
})

test('the toggle resolves to the state main reports, never a guess', async () => {
  const { toggleWindowMaximized } = await load()
  const api = fakeApi({ maximized: false })
  assert.equal(await toggleWindowMaximized(api), true)
  assert.equal(await toggleWindowMaximized(api), false)
  // Main could not maximize (value stays false): the icon must not claim otherwise.
  assert.equal(await toggleWindowMaximized(fakeApi({ maximized: false, toggleReturns: false })), false)
  // An older main that returns nothing: no answer, so the caller keeps the state it has.
  assert.equal(await toggleWindowMaximized(fakeApi({ toggleReturns: null })), null)
})

test('missing or failing IPC never throws and leaves the icon at "Maximize"', async () => {
  const { subscribeWindowMaximized, toggleWindowMaximized } = await load()
  assert.equal(await toggleWindowMaximized(null), null)
  assert.equal(await toggleWindowMaximized(fakeApi({ invokeFails: true })), null)
  const seen = []
  assert.doesNotThrow(() => subscribeWindowMaximized(null, (v) => seen.push(v))())
  assert.doesNotThrow(() => subscribeWindowMaximized(fakeApi({ invokeFails: true }), (v) => seen.push(v))())
  assert.doesNotThrow(() => subscribeWindowMaximized(fakeApi({ onThrows: true }), (v) => seen.push(v))())
  await tick()
  assert.ok(!seen.includes(true))
})

// ---- the frames ------------------------------------------------------------------------------------------------------

test('both frames use the shared hook and no longer flip a local boolean', () => {
  for (const file of [['renderer', 'settings', 'SettingsWindowFrame.jsx'], ['renderer', 'shared', 'AppWindowFrame.jsx']]) {
    const src = read(...file)
    assert.match(src, /useWindowMaximized\(api\)/, `${file.join('/')} reads the real state`)
    assert.ok(!/setMaximized\(\(m\) => !m\)/.test(src), `${file.join('/')} must not toggle a local guess`)
    assert.ok(!/useState/.test(src), `${file.join('/')} keeps no maximize state of its own`)
    assert.match(src, /title=\{maximized \? 'Restore' : 'Maximize'\}/)
  }
})

// ---- main ------------------------------------------------------------------------------------------------------------

const main = read('main', 'index.js')

function runToggleHandler(win) {
  const start = main.indexOf("ipcMain.handle('window:maximize-toggle'")
  assert.ok(start > 0)
  const end = main.indexOf('\n  })', start) + 5
  const handlers = {}
  const ipcMain = { handle: (name, fn) => (handlers[name] = fn) }
  const windowFromSender = () => win
  new Function('ipcMain', 'windowFromSender', main.slice(start, end))(ipcMain, windowFromSender)
  return handlers['window:maximize-toggle']({})
}

test('main: the toggle returns the real state after changing it', () => {
  const make = (initial, canMaximize = true) => {
    const w = { max: initial, isMaximized: () => w.max, maximize: () => { if (canMaximize) w.max = true }, unmaximize: () => { w.max = false } }
    return w
  }
  assert.equal(runToggleHandler(make(false)), true)
  assert.equal(runToggleHandler(make(true)), false)
  assert.equal(runToggleHandler(make(false, false)), false, 'a window that cannot maximize reports false')
  assert.equal(runToggleHandler(null), false, 'no window: false, not undefined')
})

test('main: window:is-maximized answers for the asking window', () => {
  const start = main.indexOf("ipcMain.handle('window:is-maximized'")
  assert.ok(start > 0)
  const line = main.slice(start, main.indexOf('\n', start))
  const handlers = {}
  new Function('ipcMain', 'windowFromSender', line)({ handle: (n, f) => (handlers[n] = f) }, (e) => e.win)
  assert.equal(handlers['window:is-maximized']({ win: { isMaximized: () => true } }), true)
  assert.equal(handlers['window:is-maximized']({ win: { isMaximized: () => false } }), false)
  assert.equal(handlers['window:is-maximized']({ win: null }), false)
})

test('main: every hardened window pushes maximize / unmaximize to its page', () => {
  const start = main.indexOf('\nfunction hardenWindow(')
  const src = main.slice(start + 1, main.indexOf('\n}\n', start) + 2)
  const winHandlers = {}
  const sent = []
  const win = {
    isDestroyed: () => false,
    webContents: { setWindowOpenHandler() {}, on() {}, isDestroyed: () => false, send: (...a) => sent.push(a) },
    on: (evt, fn) => (winHandlers[evt] = fn),
  }
  new Function('shell', 'Menu', 'attachDisguiseTitleGuard', `${src}\nreturn hardenWindow`)({}, {}, () => {})(win)
  assert.equal(typeof winHandlers.maximize, 'function')
  assert.equal(typeof winHandlers.unmaximize, 'function')
  winHandlers.maximize()
  winHandlers.unmaximize()
  assert.deepEqual(sent, [['window:maximize-changed', true], ['window:maximize-changed', false]])
  // A window that is already gone is not written to.
  win.isDestroyed = () => true
  winHandlers.maximize()
  assert.equal(sent.length, 2)
})

test('preload: the event is listenable and the new query is invokable', () => {
  const preload = read('preload.js')
  const invoke = preload.slice(preload.indexOf('const INVOKE_CHANNELS'), preload.indexOf('const SEND_CHANNELS'))
  const on = preload.slice(preload.indexOf('const ON_CHANNELS'), preload.indexOf('let verboseLogging'))
  assert.ok(invoke.includes("'window:is-maximized'") && invoke.includes("'window:maximize-toggle'"))
  assert.ok(on.includes("'window:maximize-changed'"))
})
