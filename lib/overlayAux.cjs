// Copyright (c) 2026 VeilAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.
//
// The overlay's two small windows: the notch (pill) and the width button (toggle). They sit beside the body window
// (the answer panel) and follow it, the way Natively's do (WindowHelper.ts: pill + toggle are their own BrowserWindows
// that main positions from the body window's bounds).
//
// Everything that decides whether a window is on screen, and whether a screen capture can see it, goes through this
// one module, so a second window cannot become a way to leak the overlay:
//   - content protection follows the stealth switch, and is armed for the pill/toggle BEFORE they are first shown;
//   - they are shown at opacity 0 first when a Windows stealth shield is up, and only raised when it is released;
//   - they are never in the taskbar, never take focus, and are listed in `windows()` so the main process's
//     stealth / background-process / shutdown loops cover them like any other window.
//
// Electron is injected, so the placement, visibility and drag rules are tested here without a screen.

const geometry = require('./overlayGeometry.cjs')

const ROLE_PILL = 'pill'
const ROLE_TOGGLE = 'toggle'

/** The width button must clear the pill by at least this much, or it is hidden (a narrow overlay). */
const TOGGLE_CLEARANCE_PX = 4

const sameRect = (a, b) =>
  !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

/**
 * @param {object} deps
 * @param {typeof import('electron').BrowserWindow} deps.BrowserWindow
 * @param {() => import('electron').BrowserWindow | null} deps.getBody       the answer-panel window
 * @param {() => boolean} deps.isOverlayVisible                              the user's Show/Hide state
 * @param {() => number} deps.getOpacity                                     the user's opacity setting (0..1)
 * @param {() => boolean} deps.isStealth                                     "Hide from screen capture"
 * @param {() => number} deps.getRestWidth                                   the panel's resting width
 * @param {(win: import('electron').BrowserWindow, role: string) => void} deps.loadPage
 * @param {(win: import('electron').BrowserWindow, role: string) => void} [deps.prepareWindow]  hardening / styles
 * @param {object} [deps.webPreferences]
 * @param {string} [deps.platform]
 * @param {(win: object) => object} [deps.windowOptions]  extra BrowserWindow options (icon, ...)
 * @param {(channel: string, payload: unknown) => void} [deps.sendToBody]   deliver a UI action to the panel
 */
function createOverlayAux(deps) {
  const {
    BrowserWindow,
    getBody,
    isOverlayVisible,
    getOpacity,
    isStealth,
    getRestWidth,
    loadPage,
    prepareWindow = () => {},
    webPreferences = {},
    platform = process.platform,
    windowOptions = () => ({}),
  } = deps

  const entries = {
    [ROLE_PILL]: { win: null, rect: null, protection: null, opacity: null, ignore: null, shown: false },
    [ROLE_TOGGLE]: { win: null, rect: null, protection: null, opacity: null, ignore: null, shown: false },
  }

  let pillSize = { ...geometry.DEFAULT_PILL }
  let ui = {
    sessionOn: false,
    panelOpen: false,
    bodyOpen: false,
    toggleWanted: false,
    wide: false,
    panelRight: null,
  }
  let drag = null
  let destroyed = false

  const alive = (win) => !!win && !win.isDestroyed()
  const bodyWindow = () => {
    const body = getBody()
    return alive(body) ? body : null
  }

  function create() {
    if (destroyed) return
    for (const role of [ROLE_PILL, ROLE_TOGGLE]) {
      const entry = entries[role]
      if (alive(entry.win)) continue
      const size = role === ROLE_PILL ? pillSize : { width: geometry.TOGGLE_WINDOW, height: geometry.TOGGLE_WINDOW }
      const opts = {
        width: size.width,
        height: size.height,
        x: -32000,
        y: -32000,
        transparent: true,
        frame: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        // Pressing a button here must not take the keyboard away from the app underneath, or from the answer
        // panel's input.
        focusable: false,
        hasShadow: false,
        resizable: false,
        minWidth: 1,
        minHeight: 1,
        show: false,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false, ...webPreferences },
        ...windowOptions(role),
      }
      let win
      try {
        win = new BrowserWindow(platform === 'darwin' ? { ...opts, type: 'toolbar' } : opts)
      } catch (e) {
        console.warn(`[overlay-aux] ${role} window failed:`, e?.message || e)
        continue
      }
      entry.win = win
      entry.rect = null
      entry.protection = null
      entry.opacity = null
      entry.ignore = null
      entry.shown = false
      try {
        win.setMenuBarVisibility(false)
      } catch (_) {}
      // Armed before the page loads and before the first show: there is no moment when the window is up unprotected.
      applyProtection(role, true)
      try {
        win.setOpacity(0)
        entry.opacity = 0
        win.setIgnoreMouseEvents(true)
        entry.ignore = true
      } catch (_) {}
      prepareWindow(win, role)
      loadPage(win, role)
      win.once('ready-to-show', () => sync())
      win.webContents.on('did-finish-load', () => {
        pushState()
        sync()
      })
      win.on('closed', () => {
        if (entry.win === win) {
          entry.win = null
          entry.rect = null
          entry.shown = false
        }
      })
    }
    position()
  }

  function destroy() {
    destroyed = true
    drag = null
    for (const entry of Object.values(entries)) {
      const win = entry.win
      entry.win = null
      entry.rect = null
      if (alive(win)) {
        try {
          win.destroy()
        } catch (_) {}
      }
    }
  }

  /** The windows, for the main process's stealth / background-process / taskbar loops. */
  function windows() {
    return [entries[ROLE_PILL].win, entries[ROLE_TOGGLE].win].filter(alive)
  }

  function roleOf(win) {
    for (const [role, entry] of Object.entries(entries)) if (entry.win === win) return role
    return null
  }

  function applyProtection(role, force = false) {
    const entry = entries[role]
    if (!alive(entry.win)) return
    const want = !!isStealth()
    if (!force && entry.protection === want) return
    try {
      entry.win.setContentProtection(want)
      entry.protection = want
    } catch (_) {
      entry.protection = null
    }
  }

  /** Re-assert the stealth switch on both windows (the main process calls this wherever it re-asserts the body's). */
  function applyContentProtection(force = false) {
    applyProtection(ROLE_PILL, force)
    applyProtection(ROLE_TOGGLE, force)
  }

  /** A capture in "visible" mode arms protection for the snap only; `armed` false restores the real setting. */
  function setCaptureProtection(armed) {
    for (const role of [ROLE_PILL, ROLE_TOGGLE]) {
      const entry = entries[role]
      if (!alive(entry.win)) continue
      const want = armed ? true : !!isStealth()
      try {
        entry.win.setContentProtection(want)
        entry.protection = want
      } catch (_) {
        entry.protection = null
      }
    }
  }

  /** Where the panel's right edge is, in body-window pixels. */
  function panelRight(bodyBounds) {
    if (typeof ui.panelRight === 'number' && Number.isFinite(ui.panelRight)) return ui.panelRight
    return geometry.panelRightFor(bodyBounds.width, getRestWidth())
  }

  function rects() {
    const body = bodyWindow()
    if (!body) return null
    const b = body.getBounds()
    return {
      pill: geometry.pillRect(b, pillSize),
      toggle: geometry.toggleRect(b, panelRight(b)),
    }
  }

  /** Does the width button clear the pill? A narrow overlay puts it where the pill is, and then it is hidden. */
  function toggleClearsPill(r) {
    return r.toggle.x >= r.pill.x + r.pill.width + TOGGLE_CLEARANCE_PX
  }

  function toggleVisible() {
    if (!ui.toggleWanted || !ui.bodyOpen) return false
    const r = rects()
    return !!r && toggleClearsPill(r)
  }

  function place(role, rect) {
    const entry = entries[role]
    if (!alive(entry.win) || !rect) return
    if (sameRect(entry.rect, rect)) return
    entry.rect = rect
    try {
      // Always setBounds with the full rect: setPosition grows a window at fractional display scale (see dragEvent).
      entry.win.setBounds(rect)
    } catch (_) {}
  }

  /** Put both windows where the body window says. Cheap when nothing moved. */
  function position() {
    const r = rects()
    if (!r) return
    place(ROLE_PILL, r.pill)
    place(ROLE_TOGGLE, r.toggle)
    // The button's presence depends on where it lands, so re-evaluate the click-through state too.
    syncToggleMouse()
  }

  function syncToggleMouse() {
    const entry = entries[ROLE_TOGGLE]
    if (!alive(entry.win)) return
    const ignore = !(isOverlayVisible() && toggleVisible())
    if (entry.ignore === ignore) return
    entry.ignore = ignore
    try {
      entry.win.setIgnoreMouseEvents(ignore)
    } catch (_) {}
  }

  /**
   * Visibility, opacity, protection and click-through for both windows, from the user's Show/Hide state.
   * `shielded`: the Windows stealth shield is up, so stay at opacity 0 (protection is armed first).
   */
  function sync({ shielded = false } = {}) {
    if (destroyed) return
    const visible = !!(isOverlayVisible() && bodyWindow())
    const opacity = visible && !shielded ? Math.max(0, Math.min(1, Number(getOpacity()) || 0)) : 0
    position()
    for (const role of [ROLE_PILL, ROLE_TOGGLE]) {
      const entry = entries[role]
      const win = entry.win
      if (!alive(win)) continue
      // Protection first, always — before the window is shown or made visible.
      applyProtection(role)
      try {
        win.setSkipTaskbar(true)
      } catch (_) {}
      if (visible && !entry.shown) {
        try {
          win.setAlwaysOnTop(true, 'screen-saver')
          win.setVisibleOnAllWorkspaces(true)
        } catch (_) {}
      }
      if (visible && !win.isVisible()) {
        try {
          win.showInactive()
        } catch (_) {}
      }
      entry.shown = win.isVisible()
      const wantOpacity = role === ROLE_TOGGLE && !toggleVisible() ? 0 : opacity
      if (entry.opacity !== wantOpacity) {
        entry.opacity = wantOpacity
        try {
          win.setOpacity(wantOpacity)
        } catch (_) {}
      }
      if (role === ROLE_PILL) {
        const ignore = !visible
        if (entry.ignore !== ignore) {
          entry.ignore = ignore
          try {
            win.setIgnoreMouseEvents(ignore)
          } catch (_) {}
        }
      }
    }
    syncToggleMouse()
  }

  /** Take both windows off the compositor for a screenshot (the body does the same). */
  function hideForCapture() {
    for (const role of [ROLE_PILL, ROLE_TOGGLE]) {
      const entry = entries[role]
      if (!alive(entry.win)) continue
      try {
        entry.win.setOpacity(0)
        entry.opacity = 0
        if (entry.win.isVisible()) entry.win.hide()
        entry.shown = false
      } catch (_) {}
    }
  }

  // ── State shared with the two pages ─────────────────────────────────────────────────────────────────────────────

  function snapshot() {
    return {
      sessionOn: !!ui.sessionOn,
      panelOpen: !!ui.panelOpen,
      wide: !!ui.wide,
      toggleVisible: toggleVisible(),
    }
  }

  function pushState() {
    const payload = snapshot()
    for (const entry of Object.values(entries)) {
      if (!alive(entry.win) || entry.win.webContents.isDestroyed()) continue
      try {
        entry.win.webContents.send('overlay-aux:state', payload)
      } catch (_) {}
    }
  }

  /** The panel's page reports what it shows. Only known keys are taken; anything else is ignored. */
  function setUiState(next) {
    if (!next || typeof next !== 'object') return
    const prev = snapshot()
    const take = (key, type) => {
      if (typeof next[key] === type) ui[key] = next[key]
    }
    take('sessionOn', 'boolean')
    take('panelOpen', 'boolean')
    take('bodyOpen', 'boolean')
    take('toggleWanted', 'boolean')
    take('wide', 'boolean')
    if (typeof next.panelRight === 'number' && Number.isFinite(next.panelRight)) ui.panelRight = next.panelRight
    else if (next.panelRight === null) ui.panelRight = null
    position()
    const now = snapshot()
    if (now.sessionOn !== prev.sessionOn || now.panelOpen !== prev.panelOpen || now.wide !== prev.wide || now.toggleVisible !== prev.toggleVisible) {
      pushState()
    }
    if (now.toggleVisible !== prev.toggleVisible) sync()
  }

  function getUiState() {
    return { ...ui }
  }

  /** The pill reports its real size (it hugs its contents). */
  function setPillSize(size) {
    const width = Math.round(Number(size?.width))
    const height = Math.round(Number(size?.height))
    if (!(width >= 40 && width <= 900 && height >= 20 && height <= 120)) return
    if (width === pillSize.width && height === pillSize.height) return
    pillSize = { width, height }
    position()
    pushState()
    sync()
  }

  function getPillSize() {
    return { ...pillSize }
  }

  /** The panel (body) keeps its position; the rule of "no animation" means a plain re-place. */
  function bodyMoved() {
    position()
  }

  // ── Dragging the group by the pill ───────────────────────────────────────────────────────────────────────────────
  //
  // `-webkit-app-region: drag` makes Windows run its own modal move loop, which freezes the windows that are meant to
  // travel with it. So the pill reports pointer movement and the main process moves all three windows itself.

  /** @param {{ phase: 'start' | 'move' | 'end', dx?: number, dy?: number }} msg */
  function dragEvent(msg, { clamp, onMove, onEnd, size } = {}) {
    const body = bodyWindow()
    if (!body || !msg) return false
    if (msg.phase === 'start') {
      // `size`: the window's nominal size, as the owner last set it. getBounds() alone returns a size rounded up to
      // physical pixels at fractional display scale, which would make the window a little bigger for the whole drag.
      const nominal = size ? size() : null
      drag = { origin: { ...body.getBounds(), ...(nominal ? { width: nominal.width, height: nominal.height } : null) } }
      return true
    }
    if (!drag) return false
    if (msg.phase === 'move') {
      const dx = Math.round(Number(msg.dx) || 0)
      const dy = Math.round(Number(msg.dy) || 0)
      let next = { x: drag.origin.x + dx, y: drag.origin.y + dy, width: drag.origin.width, height: drag.origin.height }
      if (clamp) next = clamp(next)
      // The pill sends one message per frame even when the pointer paused: no new place, nothing to repaint.
      if (drag.last && drag.last.x === next.x && drag.last.y === next.y) return true
      drag.last = { x: next.x, y: next.y }
      try {
        // setBounds with the SAME size every time (the one read at drag start). Not setPosition: at 125 % / 150 %
        // display scale Electron grows the window by about 1.7 DIP on every setPosition call (measured: 620x378 ->
        // 660x438 after 40 moves), and re-applying a size read back from getBounds() grows it the same way.
        body.setBounds(next)
      } catch (_) {}
      if (onMove) onMove()
      position()
      return true
    }
    if (msg.phase === 'end') {
      drag = null
      if (onEnd) onEnd()
      return true
    }
    return false
  }

  function isDragging() {
    return !!drag
  }

  return {
    ROLE_PILL,
    ROLE_TOGGLE,
    create,
    destroy,
    windows,
    roleOf,
    sync,
    position,
    bodyMoved,
    hideForCapture,
    applyContentProtection,
    setCaptureProtection,
    setUiState,
    getUiState,
    getPillSize,
    setPillSize,
    snapshot,
    pushState,
    toggleVisible,
    dragEvent,
    isDragging,
    // for tests
    _rects: rects,
  }
}

module.exports = { createOverlayAux, ROLE_PILL, ROLE_TOGGLE, TOGGLE_CLEARANCE_PX }
