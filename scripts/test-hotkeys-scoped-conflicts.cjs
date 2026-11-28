// Copyright (c) 2026 VeilAssist. All rights reserved.
// Overlay-only shortcuts (Escape, Ctrl+Arrow nudge, Ctrl+Shift+Arrow scroll) are not claimed while the overlay is hidden,
// so the OS never refuses them and they used to be reported "ok" however they were bound. A clash with another action of
// VeilAssist was therefore found only when the overlay next showed. This checks that:
//   - the Settings validator (renderer/settings/hotkeyUtils.js) already refuses a scoped/global duplicate, both ways;
//   - lib/hotkeys.js backs that up: committing a scoped (or global) action onto another action's key is reported
//     straight away, whatever the overlay state, and reverting clears it;
//   - the no-clash status of scoped shortcuts is unchanged (scripts/test-hotkeys-scoping.cjs keeps asserting that).
//
//   node --test scripts/test-hotkeys-scoped-conflicts.cjs
//
// Runs the real lib/hotkeys.js against a fake globalShortcut that, like Electron's, refuses a key it already holds.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { pathToFileURL } = require('node:url')

const ROOT = path.join(__dirname, '..')

function loadHotkeys({ storedHotkeys = {} } = {}) {
  const held = new Map()
  const db = { hotkeys: { ...storedHotkeys } }
  const fakeElectron = {
    globalShortcut: {
      register: (acc, cb) => {
        if (held.has(acc)) return false
        held.set(acc, cb)
        return true
      },
      unregister: (acc) => void held.delete(acc),
      unregisterAll: () => void held.clear(),
    },
  }
  const fakeStore = {
    get: (k) => (k === 'hotkeys' ? { ...db.hotkeys } : undefined),
    set: (k, v) => {
      if (k === 'hotkeys') db.hotkeys = { ...v }
    },
  }
  const fakeWin32 = {
    isWin32Accelerator: () => false,
    registerAccelerator: () => false,
    unregisterAccelerator: () => {},
    unregisterAll: () => {},
  }
  const original = Module._load
  Module._load = function patched(request, parent, ...rest) {
    if (parent && /lib[\\/]hotkeys\.js$/.test(parent.filename || '')) {
      if (request === 'electron') return fakeElectron
      if (request === './store') return fakeStore
      if (request === './win32Hotkeys') return fakeWin32
    }
    return original.call(this, request, parent, ...rest)
  }
  const file = path.join(ROOT, 'lib', 'hotkeys.js')
  delete require.cache[file]
  let hk
  try {
    hk = require(file)
  } finally {
    Module._load = original
  }
  for (const action of Object.keys(hk.DEFAULT_HOTKEYS)) hk.register(action, () => `fired:${action}`)
  return { hk, held, db }
}

const status = (hk, action) => hk.getStatus().registration[action]
const quiet = (fn) => {
  const warn = console.warn
  console.warn = () => {}
  try {
    return fn()
  } finally {
    console.warn = warn
  }
}

// ---- main process ----------------------------------------------------------------------------------------

test('shipped defaults: no two actions share a key, and every status is ok hidden or shown', () => {
  const { hk } = loadHotkeys()
  const seen = new Map()
  for (const [action, acc] of Object.entries(hk.DEFAULT_HOTKEYS)) {
    assert.ok(!seen.has(acc), `${action} and ${seen.get(acc)} share ${acc}`)
    seen.set(acc, action)
  }
  hk.registerAll()
  for (const action of Object.keys(hk.DEFAULT_HOTKEYS)) assert.equal(status(hk, action).ok, true, `${action} hidden`)
  for (const action of hk.OVERLAY_SCOPED_ACTIONS) assert.deepEqual(status(hk, action), { accelerator: hk.DEFAULT_HOTKEYS[action], ok: true, via: 'scoped' })
  hk.setOverlayActive(true)
  for (const action of Object.keys(hk.DEFAULT_HOTKEYS)) assert.equal(status(hk, action).ok, true, `${action} shown`)
})

test('committing an overlay-only action onto a global action key is reported while the overlay is hidden', () => {
  const { hk, held } = loadHotkeys()
  hk.registerAll()
  // moveUp -> clearChat's Ctrl+R, in several spellings
  for (const spelling of ['CommandOrControl+R', 'Ctrl+R', 'control+r', 'CmdOrCtrl+R']) {
    assert.equal(quiet(() => hk.updateHotkey('moveUp', spelling)), true)
    const reg = status(hk, 'moveUp')
    assert.equal(reg.ok, false, `${spelling} is refused`)
    assert.match(reg.error, /clearChat/, 'names the action that already has it')
    assert.equal(status(hk, 'clearChat').ok, true, 'the global shortcut keeps working')
    assert.ok(held.has('CommandOrControl+R'), 'and stays registered')
  }
})

test('committing a global action onto an overlay-only key is reported on the action being committed', () => {
  const { hk } = loadHotkeys()
  hk.registerAll()
  quiet(() => hk.updateHotkey('clearChat', 'CommandOrControl+Up')) // moveUp's key, not held while hidden
  assert.equal(status(hk, 'clearChat').ok, false)
  assert.match(status(hk, 'clearChat').error, /moveUp/)
})

test('two overlay-only actions on one key are reported too', () => {
  const { hk } = loadHotkeys()
  hk.registerAll()
  quiet(() => hk.updateHotkey('moveLeft', 'CommandOrControl+Right'))
  assert.equal(status(hk, 'moveLeft').ok, false)
  assert.match(status(hk, 'moveLeft').error, /moveRight/)
})

test('putting the working shortcut back (what Settings does on a refusal) clears the problem', () => {
  const { hk } = loadHotkeys()
  hk.registerAll()
  quiet(() => hk.updateHotkey('moveUp', 'CommandOrControl+R'))
  assert.equal(status(hk, 'moveUp').ok, false)
  quiet(() => hk.updateHotkey('moveUp', hk.DEFAULT_HOTKEYS.moveUp))
  for (const action of Object.keys(hk.DEFAULT_HOTKEYS)) assert.equal(status(hk, action).ok, true, `${action} ok again`)
})

test('a free binding for an overlay-only action stays ok (no false alarm)', () => {
  const { hk, held } = loadHotkeys()
  hk.registerAll()
  hk.updateHotkey('moveUp', 'CommandOrControl+Alt+J')
  assert.deepEqual(status(hk, 'moveUp'), { accelerator: 'CommandOrControl+Alt+J', ok: true, via: 'scoped' })
  assert.ok(!held.has('CommandOrControl+Alt+J'), 'still not claimed while hidden')
})

test('a clash already in the saved settings is shown for the overlay-only action, hidden or shown, and is not lost on hide', () => {
  const { hk } = loadHotkeys({ storedHotkeys: { moveDown: 'CommandOrControl+R' } })
  quiet(() => hk.registerAll())
  assert.equal(status(hk, 'moveDown').ok, false)
  assert.match(status(hk, 'moveDown').error, /clearChat/)
  quiet(() => hk.setOverlayActive(true))
  assert.equal(status(hk, 'moveDown').ok, false, 'the real registration is refused once the overlay is shown')
  quiet(() => hk.setOverlayActive(false))
  assert.equal(status(hk, 'moveDown').ok, false, 'and it is flagged again when the overlay hides')
  assert.equal(status(hk, 'clearChat').ok, true)
})

test('while Settings has shortcuts suspended the status is still just "suspended"', () => {
  const { hk } = loadHotkeys()
  hk.registerAll()
  hk.setSuspended(true)
  quiet(() => hk.updateHotkey('moveUp', 'CommandOrControl+R'))
  assert.equal(status(hk, 'moveUp').error, 'suspended')
})

test('Reset-all (update every action to its default in turn) ends clean even from a swapped state', () => {
  const { hk, db } = loadHotkeys({ storedHotkeys: { askAI: 'CommandOrControl+Shift+Q', moveUp: 'CommandOrControl+Return' } })
  hk.registerAll()
  for (const action of Object.keys(hk.DEFAULT_HOTKEYS)) quiet(() => hk.updateHotkey(action, hk.DEFAULT_HOTKEYS[action]))
  for (const action of Object.keys(hk.DEFAULT_HOTKEYS)) assert.equal(status(hk, action).ok, true, `${action} ok after reset`)
  assert.equal(db.hotkeys.moveUp, hk.DEFAULT_HOTKEYS.moveUp)
})

// ---- the Settings validator ------------------------------------------------------------------------------

test('Settings validator: a scoped action cannot take a global key, nor a global action a scoped key', async () => {
  const util = await import(pathToFileURL(path.join(ROOT, 'renderer', 'settings', 'hotkeyUtils.js')).href)
  const consts = await import(pathToFileURL(path.join(ROOT, 'renderer', 'settings', 'settingsConstants.js')).href)
  const map = { ...consts.DEFAULT_HOTKEYS_MAP }
  const ctx = { defs: consts.HOTKEY_DEFS, defaults: consts.DEFAULT_HOTKEYS_MAP }
  const { hk } = loadHotkeys()
  const SCOPED = [...hk.OVERLAY_SCOPED_ACTIONS]

  // scoped -> global key
  const a = util.validateAccelerator(map.clearChat, 'moveUp', map, ctx)
  assert.equal(a.ok, false)
  assert.equal(a.code, 'duplicate')
  assert.equal(a.conflictAction, 'clearChat')
  // global -> scoped key
  const b = util.validateAccelerator(map.moveUp, 'clearChat', map, ctx)
  assert.equal(b.code, 'duplicate')
  assert.equal(b.conflictAction, 'moveUp')

  // every scoped action against every other action, in both directions
  for (const scoped of SCOPED) {
    for (const other of Object.keys(map)) {
      if (other === scoped) continue
      const toScoped = util.validateAccelerator(map[other], scoped, map, ctx)
      assert.equal(toScoped.ok, false, `${scoped} onto ${other}'s key is refused`)
      if (map[other] === 'Escape') {
        assert.equal(toScoped.code, 'unmodified')
      } else {
        assert.equal(toScoped.code, 'duplicate', `${scoped} onto ${other}'s key`)
        assert.equal(toScoped.conflictAction, other)
      }
      const toOther = util.validateAccelerator(map[scoped], other, map, ctx)
      assert.equal(toOther.ok, false, `${other} onto ${scoped}'s key is refused`)
      if (map[scoped] === 'Escape') {
        // bare Escape is only valid for "Hide overlay" itself, so any other action is refused for that reason first
        assert.equal(toOther.code, 'unmodified')
      } else {
        assert.equal(toOther.code, 'duplicate', `${other} onto ${scoped}'s key`)
        assert.equal(toOther.conflictAction, scoped)
      }
    }
  }
  // spelled differently it is still the same key
  assert.equal(util.validateAccelerator('Ctrl+R', 'scrollUp', map, ctx).conflictAction, 'clearChat')
  assert.equal(util.validateAccelerator('Control+Up', 'clearChat', map, ctx).conflictAction, 'moveUp')
  // and a free key is fine for both kinds
  assert.equal(util.validateAccelerator('CommandOrControl+Alt+J', 'moveUp', map, ctx).ok, true)
  assert.equal(util.validateAccelerator('CommandOrControl+Alt+J', 'clearChat', map, ctx).ok, true)
})

test('Settings hands the validator the whole shortcut map (scoped actions included) and verifies registration after saving', () => {
  const panel = fs.readFileSync(path.join(ROOT, 'renderer', 'settings', 'KeybindsSettingsPanel.jsx'), 'utf8')
  assert.match(panel, /validateAccelerator\(next, action, hotkeysMap, \{/)
  const consts = fs.readFileSync(path.join(ROOT, 'renderer', 'settings', 'settingsConstants.js'), 'utf8')
  for (const action of ['hideOverlay', 'moveUp', 'moveDown', 'moveLeft', 'moveRight', 'scrollUp', 'scrollDown', 'scrollCodeLeft', 'scrollCodeRight']) {
    assert.match(consts, new RegExp(`\\b${action}: '`), `${action} is in DEFAULT_HOTKEYS_MAP`)
  }
  const app = fs.readFileSync(path.join(ROOT, 'renderer', 'settings', 'App.jsx'), 'utf8')
  assert.match(app, /const refused = await hotkeyRegistrationFailure\(action\)/)
})

test('Settings turns main\'s "same shortcut as <action>" into a plain message naming that shortcut', () => {
  const { hk } = loadHotkeys()
  hk.registerAll()
  quiet(() => hk.updateHotkey('moveUp', 'CommandOrControl+R'))
  const error = status(hk, 'moveUp').error
  const app = fs.readFileSync(path.join(ROOT, 'renderer', 'settings', 'App.jsx'), 'utf8')
  const m = app.match(/const clash = typeof refused\.error === 'string' \? (\/.+\/)\.exec\(refused\.error\) : null/)
  assert.ok(m, 'commitHotkey parses the clash message')
  const re = new RegExp(m[1].slice(1, -1))
  assert.equal(re.exec(error)?.[1], 'clearChat', 'the pattern in Settings matches what main reports')
  assert.match(app, /is already used by "\$\{clashLabel\}"\. Change that shortcut first\./)
})
