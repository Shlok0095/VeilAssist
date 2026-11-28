// Copyright (c) 2026 ShadowAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.

const { globalShortcut } = require('electron')
const store = require('./store')
const win32Hotkeys = require('./win32Hotkeys')

const DEFAULT_HOTKEYS = {
  toggleOverlay: 'CommandOrControl+\\',
  /** Escape hides the overlay (does not quit or stop the session). */
  hideOverlay: 'Escape',
  /** Process screenshot queue / ask (no live capture) — Ctrl+Enter. Pair with Ctrl+H. */
  askAI: 'CommandOrControl+Return',
  /** Full-screen capture passed straight into the ask — Ctrl+Shift+Enter. Not queued. */
  askAINoScreen: 'CommandOrControl+Shift+Return',
  /** Continue from the relevant prior conversation turn (no new capture). */
  followUp: 'CommandOrControl+4',
  clearChat: 'CommandOrControl+R',
  toggleSession: 'CommandOrControl+Shift+\\',
  moveUp: 'CommandOrControl+Up',
  moveDown: 'CommandOrControl+Down',
  moveLeft: 'CommandOrControl+Left',
  moveRight: 'CommandOrControl+Right',
  scrollUp: 'CommandOrControl+Shift+Up',
  scrollDown: 'CommandOrControl+Shift+Down',
  /** Scroll the nearest wide code block sideways (Natively: Ctrl+Alt+Left / Right). */
  scrollCodeLeft: 'CommandOrControl+Alt+Left',
  scrollCodeRight: 'CommandOrControl+Alt+Right',
  settings: 'CommandOrControl+Shift+S',
  copyResponse: 'CommandOrControl+Shift+C',
  /** Take screenshot into the queue only (no model call) — Ctrl+H. */
  captureScreenshot: 'CommandOrControl+H',
  /** Selective area → queue only (overlay hidden during drag) — Ctrl+Shift+H. */
  captureSelectiveScreenshot: 'CommandOrControl+Shift+H',
  /** Show overlay and focus the ask input (stealth typing). */
  focusOverlayInput: 'CommandOrControl+Shift+T',
  /** Toggle mouse passthrough (click-through behind overlay). */
  toggleMousePassthrough: 'CommandOrControl+Shift+P',
}

/**
 * Shortcuts that only act on the overlay window itself. A global shortcut swallows its keys in EVERY app, so
 * claiming Escape, Ctrl+Arrow and Ctrl+Shift+Arrow all day broke them everywhere else while VeilAssist ran
 * (Escape in dialogs, Ctrl+Arrow word-jumps in every text box). They are claimed only while the overlay is on
 * screen (see setOverlayActive) and released when it is hidden or closed. Everything else stays global because it
 * has to work with the overlay hidden (show/hide, ask, screenshot, settings, mouse passthrough...).
 */
const OVERLAY_SCOPED_ACTIONS = new Set([
  'hideOverlay',
  'moveUp',
  'moveDown',
  'moveLeft',
  'moveRight',
  'scrollUp',
  'scrollDown',
  'scrollCodeLeft',
  'scrollCodeRight',
])

const handlers = {}
/** True while the overlay is on screen; main keeps it in step (lib/hotkeys.setOverlayActive). */
let overlayActive = false
/**
 * Keys lent to a short-lived owner (the area selector borrows Escape while it is up). While a key is lent, no action of
 * ours claims it, and no re-sync (registerAll, setOverlayActive) can take it away from the borrower.
 * @type {Map<string, { accelerator: string, handler: () => void }>}
 */
const lent = new Map()
/** accelKey -> timestamp until which a key that was just handed back ignores its first press (see releaseTemporary). */
const holdOff = new Map()
/** @type {Record<string, { accelerator: string, ok: boolean, via: 'electron' | 'win32' | 'none', error?: string }>} */
let lastRegistration = {}
let suspended = false

function restoreOriginalVerticalShortcuts(hotkeys) {
  const source = hotkeys || {}
  const hasTemporarySwappedDefaults =
    source.moveUp === 'CommandOrControl+Shift+Up' &&
    source.moveDown === 'CommandOrControl+Shift+Down' &&
    source.scrollUp === 'CommandOrControl+Up' &&
    source.scrollDown === 'CommandOrControl+Down'
  if (!hasTemporarySwappedDefaults) return hotkeys
  return {
    ...source,
    moveUp: DEFAULT_HOTKEYS.moveUp,
    moveDown: DEFAULT_HOTKEYS.moveDown,
    scrollUp: DEFAULT_HOTKEYS.scrollUp,
    scrollDown: DEFAULT_HOTKEYS.scrollDown,
  }
}

/** Merge stored binds with defaults so missing actions still register. */
function resolveHotkeysMap() {
  const stored = store.get('hotkeys') || {}
  const restored = restoreOriginalVerticalShortcuts(stored) || {}
  const merged = { ...DEFAULT_HOTKEYS, ...restored }
  // Drop retired actions that may still sit in older profiles.
  const hadRetired = Object.prototype.hasOwnProperty.call(merged, 'toggleAutoAnswer')
  delete merged.toggleAutoAnswer
  let needsPersist = hadRetired
  for (const action of Object.keys(DEFAULT_HOTKEYS)) {
    if (!restored[action]) {
      needsPersist = true
      break
    }
  }
  if (needsPersist) {
    try {
      store.set('hotkeys', merged)
    } catch (_) {}
  }
  return merged
}

function register(action, callback) { handlers[action] = callback }

function unregisterAll() {
  try {
    globalShortcut.unregisterAll()
  } catch (_) {}
  try {
    win32Hotkeys.unregisterAll()
  } catch (_) {}
}

/** Run an action's handler, unless this key was only just handed back from a loan (that press ended the loan). */
function fire(action, accelerator) {
  const until = holdOff.get(accelKey(accelerator))
  if (until && Date.now() < until) return undefined
  return handlers[action]?.()
}

function registerOne(action, accelerator, handler) {
  const acc = String(accelerator || '').trim()
  if (!acc || typeof handler !== 'function') {
    return { accelerator: acc, ok: false, via: 'none', error: 'missing accelerator or handler' }
  }

  // Prefer Electron first; Win32 RegisterHotKey is the fallback when Electron
  // returns false (common for Ctrl+Arrow and sometimes Ctrl+Shift+\ on Windows).
  let electronError = ''
  try {
    const ok = globalShortcut.register(acc, handler)
    if (ok) return { accelerator: acc, ok: true, via: 'electron' }
    electronError = 'globalShortcut.register returned false (accelerator taken or unavailable)'
  } catch (e) {
    electronError = e?.message || String(e)
  }

  if (process.platform === 'win32' && win32Hotkeys.isWin32Accelerator(acc)) {
    const ok = win32Hotkeys.registerAccelerator(acc, handler)
    if (ok) return { accelerator: acc, ok: true, via: 'win32' }
  }

  return {
    accelerator: acc,
    ok: false,
    via: 'none',
    error: electronError || 'registration failed',
  }
}

/** Stable form for comparing two accelerators: aliases collapsed, modifier order and case ignored. */
function accelKey(accelerator) {
  const mods = new Set()
  let key = ''
  for (const raw of String(accelerator || '').split('+')) {
    const part = raw.trim().toLowerCase()
    if (!part) continue
    if (['commandorcontrol', 'cmdorctrl', 'control', 'ctrl', 'command', 'cmd', 'meta', 'super'].includes(part)) mods.add('ctrl')
    else if (part === 'alt' || part === 'option') mods.add('alt')
    else if (part === 'shift') mods.add('shift')
    else if (part === 'enter') key = 'return'
    else if (part === 'esc') key = 'escape'
    else if (part.startsWith('arrow')) key = part.slice(5)
    else key = part
  }
  return [...['ctrl', 'alt', 'shift'].filter((m) => mods.has(m)), key].filter(Boolean).join('+')
}

/** Another action that is bound to the same accelerator as `action`, or '' when there is none. */
function otherActionWithSameKey(action, accelerator, hotkeys) {
  const want = accelKey(accelerator)
  if (!want) return ''
  for (const other of Object.keys(DEFAULT_HOTKEYS)) {
    if (other === action) continue
    if (accelKey(hotkeys[other] || DEFAULT_HOTKEYS[other]) === want) return other
  }
  return ''
}

/**
 * Status of an overlay-only shortcut while the overlay is hidden. It is not claimed, so the OS cannot refuse it; that is
 * fine and reported as ok. A clash with another action of ours is still a real problem, though (the second one would fail
 * the moment the overlay shows), so it is reported now instead of at the next show.
 */
function scopedStatus(action, accelerator, hotkeys) {
  const clash = otherActionWithSameKey(action, accelerator, hotkeys)
  if (!clash) return { accelerator, ok: true, via: 'scoped' }
  console.warn(`[hotkeys] ${action}=${accelerator} is also bound to ${clash}`)
  return { accelerator, ok: false, via: 'scoped', error: `same shortcut as ${clash}` }
}

/** Give back one accelerator (both registration routes), e.g. when the overlay is hidden. */
function unregisterOne(accelerator) {
  const acc = String(accelerator || '').trim()
  if (!acc) return
  try {
    globalShortcut.unregister(acc)
  } catch (_) {}
  try {
    win32Hotkeys.unregisterAccelerator?.(acc)
  } catch (_) {}
}

function shortcutsGloballyEnabled() {
  if (suspended) return false
  if (store.get('protectShortcutsEnabled') === false) return false
  return true
}

function registerAll() {
  unregisterAll()
  lastRegistration = {}
  if (!shortcutsGloballyEnabled()) {
    for (const action of Object.keys(DEFAULT_HOTKEYS)) {
      lastRegistration[action] = {
        accelerator: '',
        ok: false,
        via: 'none',
        error: store.get('protectShortcutsEnabled') === false ? 'protect-off' : 'suspended',
      }
    }
    return lastRegistration
  }

  const hotkeys = resolveHotkeysMap()
  for (const action of Object.keys(DEFAULT_HOTKEYS)) {
    const acc = hotkeys[action] || DEFAULT_HOTKEYS[action]
    if (OVERLAY_SCOPED_ACTIONS.has(action) && !overlayActive) {
      // Not claimed right now, so other apps keep these keys. Not a failure either: report it as fine (unless it clashes with another action).
      lastRegistration[action] = scopedStatus(action, acc, hotkeys)
      continue
    }
    if (lent.has(accelKey(acc))) {
      // On loan to the area selector; it is registered below and the action gets the key back when the loan ends.
      lastRegistration[action] = { accelerator: acc, ok: true, via: 'lent' }
      continue
    }
    const result = registerOne(action, acc, () => fire(action, acc))
    lastRegistration[action] = result
    if (!result.ok) {
      console.warn(`[hotkeys] failed to register ${action}=${acc}: ${result.error || 'unknown'}`)
    }
  }
  for (const loan of lent.values()) registerOne('lent', loan.accelerator, loan.handler)
  return lastRegistration
}

function updateHotkey(action, accelerator) {
  if (!Object.prototype.hasOwnProperty.call(DEFAULT_HOTKEYS, action)) return false
  const hotkeys = resolveHotkeysMap()
  hotkeys[action] = accelerator
  store.set('hotkeys', hotkeys)
  registerAll()
  const reg = lastRegistration[action]
  const clash = reg && reg.ok ? otherActionWithSameKey(action, accelerator, hotkeys) : ''
  if (clash) {
    lastRegistration[action] = { accelerator: String(accelerator || '').trim(), ok: false, via: reg.via, error: `same shortcut as ${clash}` }
  }
  return true
}

/**
 * Borrow one key for a short-lived owner (the area selector's Escape). Whatever else holds the key (the overlay's own
 * Escape, through either registration route) is released first, so the borrower is the only owner. The key is returned
 * with releaseTemporary(). Returns whether the OS granted it.
 */
function claimTemporary(accelerator, handler) {
  const acc = String(accelerator || '').trim()
  if (!acc || typeof handler !== 'function') return false
  const key = accelKey(acc)
  if (lent.has(key)) return true
  unregisterOne(acc)
  const result = registerOne('lent', acc, handler)
  if (!result.ok) {
    // Hand the key back to its normal owner rather than leaving nobody on it.
    restoreOwnersOf(key)
    return false
  }
  lent.set(key, { accelerator: acc, handler })
  return true
}

/** Register again every action that is bound to this key and is allowed to hold it right now. */
function restoreOwnersOf(key) {
  if (!shortcutsGloballyEnabled()) return
  const hotkeys = resolveHotkeysMap()
  for (const action of Object.keys(DEFAULT_HOTKEYS)) {
    const acc = hotkeys[action] || DEFAULT_HOTKEYS[action]
    if (accelKey(acc) !== key) continue
    if (OVERLAY_SCOPED_ACTIONS.has(action) && !overlayActive) continue
    const result = registerOne(action, acc, () => fire(action, acc))
    lastRegistration[action] = result
    if (!result.ok) console.warn(`[hotkeys] failed to register ${action}=${acc}: ${result.error || 'unknown'}`)
  }
}

/**
 * End a loan. Only that one key is touched (no registerAll, so no other shortcut blinks), its normal owner gets it back,
 * and the first press that arrives within `holdOffMs` is ignored: it is the press that ended the loan.
 */
function releaseTemporary(accelerator, { holdOffMs = 600 } = {}) {
  const acc = String(accelerator || '').trim()
  const key = accelKey(acc)
  if (!lent.has(key)) return false
  lent.delete(key)
  holdOff.set(key, Date.now() + Math.max(0, holdOffMs))
  unregisterOne(acc)
  restoreOwnersOf(key)
  return true
}

/**
 * Claim the overlay-only shortcuts while the overlay is on screen, release them while it is not.
 * Only those actions are touched: the rest stay registered the whole time (no gap, no re-registering everything).
 */
function setOverlayActive(next) {
  const want = !!next
  if (want === overlayActive) return overlayActive
  overlayActive = want
  if (!shortcutsGloballyEnabled()) return overlayActive // registerAll() applies it when shortcuts resume
  const hotkeys = resolveHotkeysMap()
  for (const action of OVERLAY_SCOPED_ACTIONS) {
    const acc = hotkeys[action] || DEFAULT_HOTKEYS[action]
    if (lent.has(accelKey(acc))) {
      // The selector has this key right now; it gets handed back to the action by releaseTemporary().
      lastRegistration[action] = { accelerator: acc, ok: true, via: 'lent' }
      continue
    }
    if (overlayActive) {
      const result = registerOne(action, acc, () => fire(action, acc))
      lastRegistration[action] = result
      if (!result.ok) console.warn(`[hotkeys] failed to register ${action}=${acc}: ${result.error || 'unknown'}`)
    } else {
      unregisterOne(acc)
      lastRegistration[action] = scopedStatus(action, acc, hotkeys)
    }
  }
  return overlayActive
}

/** Pause global shortcuts while Settings is capturing a new binding. */
function setSuspended(next) {
  const want = !!next
  if (want === suspended) return suspended
  suspended = want
  if (suspended) unregisterAll()
  else registerAll()
  return suspended
}

function isSuspended() {
  return suspended
}

function getStatus() {
  return {
    suspended,
    actions: Object.keys(DEFAULT_HOTKEYS),
    registration: { ...lastRegistration },
    handlers: Object.keys(handlers),
  }
}

/** Fire a registered action by name (for e2e / diagnostics). */
function invoke(action) {
  const fn = handlers[action]
  if (typeof fn !== 'function') return { ok: false, error: `no handler for ${action}` }
  try {
    fn()
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e?.message || String(e) }
  }
}

module.exports = {
  register,
  registerAll,
  unregisterAll,
  updateHotkey,
  setSuspended,
  setOverlayActive,
  claimTemporary,
  releaseTemporary,
  isSuspended,
  getStatus,
  invoke,
  resolveHotkeysMap,
  OVERLAY_SCOPED_ACTIONS,
  DEFAULT_HOTKEYS,
}
