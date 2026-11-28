// Copyright (c) 2026 VeilAssist. All rights reserved.
// The area selector (Ctrl+Shift+H) borrows Escape while it is up, like Natively's global Escape. The borrow goes through
// lib/hotkeys so the overlay's own Escape (hide overlay) steps aside and comes back alone. Before, closing the selector
// re-registered every shortcut inside the Escape handler and the same key press also hid the overlay.
//
// Runs the real lib/hotkeys.js against a fake globalShortcut.
//
//   node --test scripts/test-hotkeys-loan.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const Module = require('node:module')

const ROOT = path.join(__dirname, '..')

function loadHotkeys() {
  const held = new Map()
  const log = []
  const fakeElectron = {
    globalShortcut: {
      register: (acc, cb) => (log.push(`register ${acc}`), held.set(acc, cb), true),
      unregister: (acc) => (log.push(`unregister ${acc}`), void held.delete(acc)),
      unregisterAll: () => (log.push('unregisterAll'), void held.clear()),
    },
  }
  const fakeStore = { get: () => undefined, set: () => {} }
  const fakeWin32 = { isWin32Accelerator: () => false, registerAccelerator: () => false, unregisterAccelerator: () => {}, unregisterAll: () => {} }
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
  let hides = 0
  for (const action of Object.keys(hk.DEFAULT_HOTKEYS)) hk.register(action, () => (action === 'hideOverlay' ? ++hides : undefined))
  hk.registerAll()
  hk.setOverlayActive(true)
  return { hk, held, log, hides: () => hides }
}

test('the borrower is the only owner of Escape while it is lent', () => {
  const { hk, held, hides } = loadHotkeys()
  let cancels = 0
  assert.equal(hk.claimTemporary('Escape', () => (cancels += 1)), true)
  held.get('Escape')()
  assert.equal(cancels, 1)
  assert.equal(hides(), 0, 'the overlay Escape does not run while the selector has the key')
})

test('a re-sync while the key is lent cannot take it away (overlay shown again, settings rebinding, registerAll)', () => {
  const { hk, held, hides } = loadHotkeys()
  let cancels = 0
  hk.claimTemporary('Escape', () => (cancels += 1))
  hk.setOverlayActive(false)
  hk.setOverlayActive(true)
  held.get('Escape')()
  assert.equal(cancels, 1, 'still the selector after the overlay re-synced')
  hk.registerAll()
  held.get('Escape')()
  assert.equal(cancels, 2, 'still the selector after registerAll() wiped and rebuilt everything')
  assert.equal(hides(), 0)
  assert.equal(hk.getStatus().registration.hideOverlay.via, 'lent')
})

test('handing it back returns Escape to the overlay, touches nothing else, and ignores the press that ended the loan', () => {
  const { hk, held, log, hides } = loadHotkeys()
  hk.claimTemporary('Escape', () => {})
  const others = [...held.keys()].filter((k) => k !== 'Escape')
  log.length = 0
  assert.equal(hk.releaseTemporary('Escape'), true)
  assert.ok(!log.includes('unregisterAll'), 'no registerAll-style rebuild: other shortcuts never blink')
  assert.deepEqual(log.filter((l) => !/Escape/.test(l)), [], 'only the Escape key was touched')
  assert.deepEqual(others.filter((k) => !held.has(k)), [], 'every other shortcut is still held')
  assert.ok(held.has('Escape'), 'the overlay has Escape back')
  // Windows delivers the press that closed the selector to the re-armed owner too: that one must not hide the overlay.
  held.get('Escape')()
  assert.equal(hides(), 0, 'the press that ended the loan is ignored')
})

test('after the hold-off the overlay Escape works again', () => {
  const { hk, held, hides } = loadHotkeys()
  hk.claimTemporary('Escape', () => {})
  hk.releaseTemporary('Escape', { holdOffMs: 0 })
  held.get('Escape')()
  assert.equal(hides(), 1)
})

test('a loan while the overlay is hidden returns the key to other apps', () => {
  const { hk, held } = loadHotkeys()
  hk.setOverlayActive(false)
  assert.ok(!held.has('Escape'))
  hk.claimTemporary('Escape', () => {})
  assert.ok(held.has('Escape'))
  hk.releaseTemporary('Escape')
  assert.ok(!held.has('Escape'), 'overlay-only keys are not claimed while the overlay is hidden')
})

test('releasing a key that was never lent does nothing', () => {
  const { hk, log } = loadHotkeys()
  log.length = 0
  assert.equal(hk.releaseTemporary('Escape'), false)
  assert.deepEqual(log, [])
})
