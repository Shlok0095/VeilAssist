// Copyright (c) 2026 VeilAssist. All rights reserved.
// The notch and the width button as windows of their own (lib/overlayAux.cjs), run against a fake BrowserWindow:
// where they sit, when the width button hides, and above all that neither of them can ever be on screen without the
// "Hide from screen capture" setting applied.
//
//   node --test scripts/test-overlay-aux.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const { createOverlayAux, ROLE_PILL, ROLE_TOGGLE, TOGGLE_CLEARANCE_PX } = require('../lib/overlayAux.cjs')
const geometry = require('../lib/overlayGeometry.cjs')

/** A window that records every call, in order, in one shared log. */
function fakeWindowClass(log) {
  let nextId = 1
  return class FakeWindow {
    constructor(opts) {
      this.id = nextId++
      this.opts = opts
      this.bounds = { x: opts.x ?? 0, y: opts.y ?? 0, width: opts.width, height: opts.height }
      this.visible = false
      this.destroyed = false
      this.opacity = 1
      this.protection = false
      this.ignore = false
      this.handlers = {}
      this.webContents = { on() {}, send: (channel, payload) => log.push([this.id, 'send', channel, payload]), isDestroyed: () => false }
      log.push([this.id, 'new', opts])
    }
    isDestroyed() { return this.destroyed }
    isVisible() { return this.visible }
    getBounds() { return { ...this.bounds } }
    setBounds(b) { this.bounds = { ...b }; log.push([this.id, 'setBounds', b]) }
    setPosition(x, y) { this.bounds = { ...this.bounds, x, y }; log.push([this.id, 'setPosition', { x, y }]) }
    setContentProtection(v) { this.protection = !!v; log.push([this.id, 'protect', !!v]) }
    setOpacity(v) { this.opacity = v; log.push([this.id, 'opacity', v]) }
    setIgnoreMouseEvents(v) { this.ignore = !!v; log.push([this.id, 'ignore', !!v]) }
    showInactive() { this.visible = true; log.push([this.id, 'show']) }
    hide() { this.visible = false; log.push([this.id, 'hide']) }
    setSkipTaskbar() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setMenuBarVisibility() {}
    once(ev, fn) { this.handlers[ev] = fn }
    on(ev, fn) { this.handlers[ev] = fn }
    destroy() { this.destroyed = true; log.push([this.id, 'destroy']) }
  }
}

function rig(over = {}) {
  const log = []
  const Win = fakeWindowClass(log)
  const body = new Win({ x: 100, y: 200, width: 690, height: 400 })
  const state = { visible: true, stealth: false, opacity: 1, restWidth: 580, ...over }
  const aux = createOverlayAux({
    BrowserWindow: Win,
    getBody: () => body,
    isOverlayVisible: () => state.visible,
    getOpacity: () => state.opacity,
    isStealth: () => state.stealth,
    getRestWidth: () => state.restWidth,
    loadPage: (win, role) => log.push([win.id, 'load', role]),
  })
  aux.create()
  const win = (role) => aux.windows().find((w) => aux.roleOf(w) === role)
  return { aux, body, log, state, win, Win }
}

test('both windows are created never-focusable, out of the taskbar, transparent and hidden', () => {
  const { aux, win } = rig()
  assert.equal(aux.windows().length, 2)
  for (const role of [ROLE_PILL, ROLE_TOGGLE]) {
    const o = win(role).opts
    assert.equal(o.focusable, false, `${role} never takes focus`)
    assert.equal(o.skipTaskbar, true)
    assert.equal(o.transparent, true)
    assert.equal(o.frame, false)
    assert.equal(o.show, false, 'created hidden')
  }
})

test('content protection is armed before a window is first shown, and before its page loads', () => {
  const { log, state } = rig({ stealth: true })
  void state
  for (const id of [...new Set(log.map((e) => e[0]))]) {
    const own = log.filter((e) => e[0] === id)
    const firstShow = own.findIndex((e) => e[1] === 'show')
    const protect = own.findIndex((e) => e[1] === 'protect' && e[2] === true)
    const load = own.findIndex((e) => e[1] === 'load')
    if (own.some((e) => e[1] === 'load')) {
      assert.ok(protect >= 0, `window ${id} is protected`)
      assert.ok(protect < load, `window ${id}: protected before its page loads`)
      if (firstShow >= 0) assert.ok(protect < firstShow, `window ${id}: protected before it is shown`)
    }
  }
})

test('a window made while stealth is OFF is still protected at birth, then set to the real setting before it shows', () => {
  const { aux, win, log } = rig({ stealth: false })
  aux.sync()
  for (const role of [ROLE_PILL, ROLE_TOGGLE]) {
    const id = win(role).id
    const own = log.filter((e) => e[0] === id)
    const firstShow = own.findIndex((e) => e[1] === 'show')
    const lastProtectBeforeShow = own.slice(0, firstShow < 0 ? undefined : firstShow).filter((e) => e[1] === 'protect').pop()
    assert.ok(lastProtectBeforeShow, `${role} has a protection call before it shows`)
    assert.equal(win(role).protection, false, `${role} follows the setting once it is up`)
  }
})

test('turning stealth on or off reaches both windows; a screenshot arms them for the snap only', () => {
  const { aux, state, win } = rig({ stealth: false })
  aux.sync()
  state.stealth = true
  aux.applyContentProtection()
  assert.equal(win(ROLE_PILL).protection, true)
  assert.equal(win(ROLE_TOGGLE).protection, true)
  state.stealth = false
  aux.applyContentProtection()
  assert.equal(win(ROLE_PILL).protection, false)
  aux.setCaptureProtection(true)
  assert.equal(win(ROLE_PILL).protection, true)
  assert.equal(win(ROLE_TOGGLE).protection, true)
  aux.setCaptureProtection(false)
  assert.equal(win(ROLE_PILL).protection, false, 'back to the real setting')
})

test('the notch sits centred above the panel\'s window and follows it', () => {
  const { aux, body, win } = rig()
  aux.sync()
  const pill = win(ROLE_PILL).bounds
  assert.equal(pill.x + pill.width / 2, body.bounds.x + body.bounds.width / 2)
  assert.equal(pill.y, body.bounds.y - geometry.GROUP_TOP)
  body.bounds = { ...body.bounds, x: 300, y: 350 }
  aux.bodyMoved()
  const moved = win(ROLE_PILL).bounds
  assert.equal(moved.x + moved.width / 2, 300 + body.bounds.width / 2)
  assert.equal(moved.y, 350 - geometry.GROUP_TOP)
})

test('hidden means invisible and click-through; shown means the user\'s opacity', () => {
  const { aux, state, win } = rig({ opacity: 0.8 })
  aux.sync()
  assert.equal(win(ROLE_PILL).visible, true)
  assert.equal(win(ROLE_PILL).opacity, 0.8)
  assert.equal(win(ROLE_PILL).ignore, false)
  state.visible = false
  aux.sync()
  assert.equal(win(ROLE_PILL).opacity, 0)
  assert.equal(win(ROLE_PILL).ignore, true, 'an invisible notch must not catch clicks')
  assert.equal(win(ROLE_TOGGLE).ignore, true)
})

test('while the Windows stealth shield is up the windows stay at opacity 0', () => {
  const { aux, win } = rig({ stealth: true })
  aux.setUiState({ bodyOpen: true, toggleWanted: true, panelRight: 635 })
  aux.sync({ shielded: true })
  assert.equal(win(ROLE_PILL).opacity, 0)
  assert.equal(win(ROLE_TOGGLE).opacity, 0)
  aux.sync()
  assert.equal(win(ROLE_PILL).opacity, 1)
})

test('the width button is only there when the panel asks for it, and it is clickable only then', () => {
  const { aux, win } = rig()
  aux.sync()
  assert.equal(win(ROLE_TOGGLE).opacity, 0, 'no answer yet: no button')
  assert.equal(win(ROLE_TOGGLE).ignore, true)
  aux.setUiState({ bodyOpen: true, panelOpen: true, toggleWanted: true })
  assert.equal(aux.toggleVisible(), true)
  assert.equal(win(ROLE_TOGGLE).opacity, 1)
  assert.equal(win(ROLE_TOGGLE).ignore, false)
  aux.setUiState({ toggleWanted: false })
  assert.equal(win(ROLE_TOGGLE).opacity, 0)
  assert.equal(win(ROLE_TOGGLE).ignore, true)
})

test('a folded panel has no width button', () => {
  const { aux, win } = rig()
  aux.setUiState({ bodyOpen: true, panelOpen: true, toggleWanted: true })
  assert.equal(aux.toggleVisible(), true)
  aux.setUiState({ bodyOpen: false, panelOpen: false })
  assert.equal(aux.toggleVisible(), false)
  assert.equal(win(ROLE_TOGGLE).ignore, true)
})

test('a narrow panel hides the width button instead of putting it on the notch', () => {
  const narrow = rig({ restWidth: 300 })
  narrow.body.bounds = { x: 100, y: 200, width: geometry.wideWidthFor(300), height: 400 }
  narrow.aux.setUiState({ bodyOpen: true, panelOpen: true, toggleWanted: true, panelRight: null })
  narrow.aux.sync()
  const r = narrow.aux._rects()
  assert.ok(r.toggle.x < r.pill.x + r.pill.width + TOGGLE_CLEARANCE_PX, 'it would land on the notch')
  assert.equal(narrow.aux.toggleVisible(), false)
  assert.equal(narrow.win(ROLE_TOGGLE).opacity, 0)
  assert.equal(narrow.win(ROLE_TOGGLE).ignore, true, 'and it does not catch clicks')

  const roomy = rig({ restWidth: 580 })
  roomy.aux.setUiState({ bodyOpen: true, panelOpen: true, toggleWanted: true })
  assert.equal(roomy.aux.toggleVisible(), true)
})

test('the button follows the panel\'s corner while the panel animates', () => {
  const { aux, win } = rig()
  aux.setUiState({ bodyOpen: true, panelOpen: true, toggleWanted: true, panelRight: 635 })
  const x0 = win(ROLE_TOGGLE).bounds.x
  aux.setUiState({ panelRight: 690 })
  assert.equal(win(ROLE_TOGGLE).bounds.x - x0, 55)
})

test('the page can only set the keys it is allowed to; junk is ignored', () => {
  const { aux } = rig()
  aux.setUiState({ sessionOn: true, evil: 'x', bodyOpen: 'yes', panelRight: 'NaN', __proto__: { polluted: true } })
  const ui = aux.getUiState()
  assert.equal(ui.sessionOn, true)
  assert.equal(ui.bodyOpen, false, 'wrong type: ignored')
  assert.equal('evil' in ui, false)
  assert.equal(({}).polluted, undefined)
  aux.setUiState(null)
  aux.setUiState('x')
})

test('the notch reports its size; absurd sizes are refused', () => {
  const { aux, win } = rig()
  aux.setPillSize({ width: 300, height: 42 })
  assert.deepEqual(aux.getPillSize(), { width: 300, height: 42 })
  assert.equal(win(ROLE_PILL).bounds.width, 300)
  aux.setPillSize({ width: 100000, height: 42 })
  aux.setPillSize({ width: 10, height: 10 })
  aux.setPillSize({ width: NaN, height: 42 })
  assert.deepEqual(aux.getPillSize(), { width: 300, height: 42 })
})

test('dragging the notch moves the panel and both small windows together, by pointer movement', () => {
  const { aux, body, win } = rig()
  aux.sync()
  const start = { ...body.bounds }
  const pill0 = { ...win(ROLE_PILL).bounds }
  assert.equal(aux.dragEvent({ phase: 'move', dx: 5, dy: 5 }), false, 'a move with no start does nothing')
  assert.equal(aux.dragEvent({ phase: 'start' }), true)
  assert.equal(aux.isDragging(), true)
  aux.dragEvent({ phase: 'move', dx: 40, dy: 25 })
  assert.deepEqual(body.bounds, { ...start, x: start.x + 40, y: start.y + 25 })
  assert.equal(win(ROLE_PILL).bounds.x, pill0.x + 40)
  assert.equal(win(ROLE_PILL).bounds.y, pill0.y + 25)
  // measured from the START each time, so a late or repeated message cannot drift the group
  aux.dragEvent({ phase: 'move', dx: 40, dy: 25 })
  assert.equal(body.bounds.x, start.x + 40)
  let ended = 0
  aux.dragEvent({ phase: 'end' }, { onEnd: () => ended++ })
  assert.equal(ended, 1)
  assert.equal(aux.isDragging(), false)
})

test('a drag never uses setPosition and never changes the size (setPosition grows a window at 125 % display scale)', () => {
  // Measured in the real app: 620x378 became 660x438 after 40 setPosition calls at 1.25 scale. Only setBounds with a
  // constant size is stable, so the drag must use it, with the owner's nominal size rather than a rounded read-back.
  const { aux, body, log } = rig()
  aux.sync()
  body.setPosition = () => assert.fail('the drag must not use setPosition')
  const nominal = { width: body.bounds.width, height: body.bounds.height }
  // getBounds() reads a size a little bigger than the one we set (physical-pixel rounding).
  const realGet = body.getBounds.bind(body)
  body.getBounds = () => ({ ...realGet(), width: nominal.width + 2, height: nominal.height + 2 })
  aux.dragEvent({ phase: 'start' }, { size: () => nominal })
  for (let i = 1; i <= 10; i++) aux.dragEvent({ phase: 'move', dx: i * 3, dy: i * 2 }, { size: () => nominal })
  const sizes = new Set(log.filter(([id, call]) => id === body.id && call === 'setBounds').map(([, , b]) => `${b.width}x${b.height}`))
  assert.deepEqual([...sizes], [`${nominal.width}x${nominal.height}`], 'every setBounds of the drag asks for the nominal size')
})

test('a drag message that changes nothing is not applied again (each setBounds repaints a transparent window)', () => {
  const { aux, body, log } = rig()
  aux.sync()
  aux.dragEvent({ phase: 'start' })
  aux.dragEvent({ phase: 'move', dx: 10, dy: 10 })
  const n = log.filter(([id, call]) => id === body.id && call === 'setBounds').length
  aux.dragEvent({ phase: 'move', dx: 10, dy: 10 })
  aux.dragEvent({ phase: 'move', dx: 10, dy: 10 })
  assert.equal(log.filter(([id, call]) => id === body.id && call === 'setBounds').length, n)
  aux.dragEvent({ phase: 'move', dx: 11, dy: 10 })
  assert.equal(log.filter(([id, call]) => id === body.id && call === 'setBounds').length, n + 1)
})

test('the owner is told about each step of a drag (so a resize asked for mid-drag lands where the group is)', () => {
  const { aux } = rig()
  let moves = 0
  aux.dragEvent({ phase: 'start' })
  aux.dragEvent({ phase: 'move', dx: 4, dy: 4 }, { onMove: () => moves++ })
  aux.dragEvent({ phase: 'move', dx: 8, dy: 8 }, { onMove: () => moves++ })
  assert.equal(moves, 2)
})

test('a drag is held on the screen by the clamp it is given', () => {
  const { aux, body } = rig()
  aux.dragEvent({ phase: 'start' })
  aux.dragEvent({ phase: 'move', dx: -5000, dy: -5000 }, { clamp: (r) => ({ ...r, x: Math.max(0, r.x), y: Math.max(geometry.GROUP_TOP, r.y) }) })
  assert.equal(body.bounds.x, 0)
  assert.equal(body.bounds.y, geometry.GROUP_TOP)
})

test('a screenshot takes both windows off the screen, and destroying them leaves nothing behind', () => {
  const { aux, win } = rig()
  aux.sync()
  const pill = win(ROLE_PILL)
  const toggle = win(ROLE_TOGGLE)
  aux.hideForCapture()
  assert.equal(pill.visible, false)
  assert.equal(toggle.visible, false)
  assert.equal(pill.opacity, 0)
  aux.destroy()
  assert.equal(aux.windows().length, 0)
  assert.equal(pill.destroyed && toggle.destroyed, true)
  aux.sync()
  aux.create()
  assert.equal(aux.windows().length, 0, 'nothing comes back after destroy')
})

test('no body window: nothing is shown', () => {
  const { aux, body, win } = rig()
  body.destroyed = true
  aux.sync()
  assert.equal(win(ROLE_PILL).visible, false)
  assert.equal(aux.toggleVisible(), false)
})
