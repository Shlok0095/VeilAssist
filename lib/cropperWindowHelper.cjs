// Copyright (c) 2026 VeilAssist. All rights reserved.
// Area-selection cropper shared CropperWindowHelper:
 // fullscreen transparent window spanning all displays → drag → global bounds.

const { BrowserWindow, screen, ipcMain, globalShortcut, app } = require('electron')
const path = require('path')
const fs = require('fs')

const MIN_SELECTION_SIZE = 5
const DEFAULT_TIMEOUT_MS = 30000

function isRectangle(obj) {
  return (
    !!obj &&
    typeof obj === 'object' &&
    Number.isFinite(obj.x) &&
    Number.isFinite(obj.y) &&
    Number.isFinite(obj.width) &&
    Number.isFinite(obj.height)
  )
}

function combinedBoundsOf(displays) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const display of displays) {
    const { x, y, width, height } = display.bounds
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x + width)
    maxY = Math.max(maxY, y + height)
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

function getCombinedDisplayBounds() {
  const displays = screen.getAllDisplays()
  if (!displays.length) {
    const primary = screen.getPrimaryDisplay()
    return primary.bounds
  }
  return combinedBoundsOf(displays)
}

/** Natively hasMixedScaleFactors: screens with different DPI scaling do not form one clean pixel space. */
function hasMixedScaleFactors(displays) {
  return displays.some((d) => d.scaleFactor !== displays[0]?.scaleFactor)
}

/** Natively displayAtPoint: the screen containing the point, or the nearest one when it is in a gap. */
function displayAtPoint(displays, point) {
  let best
  let bestDistance = Infinity
  for (const d of displays) {
    const { x, y, width, height } = d.bounds
    const dx = Math.max(x - point.x, 0, point.x - (x + width - 1))
    const dy = Math.max(y - point.y, 0, point.y - (y + height - 1))
    const distance = dx * dx + dy * dy
    if (distance < bestDistance) {
      best = d
      bestDistance = distance
    }
  }
  return best
}

/**
 * Natively planCropperCoverage: one window over every screen, except on Windows with mixed-DPI screens, where a single
 * window spanning them is placed by the OS with the wrong size or origin. There it covers the screen under the mouse and
 * follows the mouse to the other screens.
 */
function planCropperCoverage(displays, cursor, platform) {
  if (platform === 'win32' && displays.length > 1 && hasMixedScaleFactors(displays)) {
    const d = displayAtPoint(displays, cursor) || displays[0]
    return { bounds: { ...d.bounds }, displayId: d.id }
  }
  return { bounds: combinedBoundsOf(displays), displayId: null }
}

/** Natively intersectRect: the part of `rect` inside `clip`, or null when they do not overlap. */
function intersectRect(rect, clip) {
  const x = Math.max(rect.x, clip.x)
  const y = Math.max(rect.y, clip.y)
  const right = Math.min(rect.x + rect.width, clip.x + clip.width)
  const bottom = Math.min(rect.y + rect.height, clip.y + clip.height)
  if (right <= x || bottom <= y) return null
  return { x, y, width: right - x, height: bottom - y }
}

/** Natively hudPositionFor: the hint, top centre of the screen under the mouse, in the window's own coordinates. */
function hudPositionFor(displays, cursor, windowBounds) {
  const target = displayAtPoint(displays, cursor)
  const globalPoint = target
    ? { x: target.bounds.x + Math.round(target.bounds.width / 2), y: target.bounds.y + 32 }
    : { x: cursor.x, y: cursor.y }
  return { x: globalPoint.x - windowBounds.x, y: globalPoint.y - windowBounds.y }
}

function boundsMatch(target, actual) {
  return actual.x === target.x && actual.y === target.y && actual.width === target.width && actual.height === target.height
}

const CROPPER_FOLLOW_INTERVAL_MS = 120
/** The Escape key is lent to the selector while it is up (lib/hotkeys.claimTemporary). */
const ESCAPE_ACCELERATOR = 'Escape'

function getCropperHtmlPath() {
  const built = path.join(__dirname, '..', 'out', 'cropper', 'index.html')
  if (fs.existsSync(built)) return built
  return path.join(__dirname, '..', 'renderer', 'cropper', 'index.html')
}

function getCropperPreloadPath() {
  return path.join(__dirname, '..', 'preload-cropper.cjs')
}

/**
 * @param {Electron.Rectangle} combinedBounds
 * @param {NodeJS.Platform} platform
 */
function buildCropperWindowSettings(combinedBounds, platform) {
  /** @type {Electron.BrowserWindowConstructorOptions} */
  const settings = {
    width: combinedBounds.width,
    height: combinedBounds.height,
    x: combinedBounds.x,
    y: combinedBounds.y,
    frame: false,
    transparent: true,
    resizable: false,
    fullscreenable: false,
    hasShadow: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    show: false,
    skipTaskbar: true,
    // Natively attachNoActivate: on Windows the selector never takes keyboard focus, so the app
    // underneath (interview tab, Zoom) sees no blur. Escape comes from a global shortcut instead.
    focusable: platform !== 'win32',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: getCropperPreloadPath(),
    },
  }
  if (platform === 'darwin') settings.type = 'panel'
  else if (platform !== 'win32') settings.type = 'toolbar'
  if (platform === 'darwin' || platform === 'win32') {
    settings.enableLargerThanScreen = true
  }
  return settings
}

class CropperWindowHelper {
  constructor() {
    this.cropperWindow = null
    this.selectionTimeout = null
    this.resolvePromise = null
    this.isWaitingForSelection = false
    this.isDisposed = false
    this.isEscapeRegistered = false
    this.contentProtection = true
    this.revealed = false
    // The one screen the window covers (planCropperCoverage), or null when it spans them all. While it is set the window
    // follows the mouse between screens, except mid-drag (isDragging, reported by the page).
    this.coveredDisplayId = null
    this.followTimer = null
    this.isDragging = false
    this.isQuitting = false

    this.confirmedListener = (_event, bounds) => {
      if (bounds && bounds.fullScreen === true) {
        this.resolveCurrentSelection({ fullScreen: true })
        this.hideOrClose()
        return
      }
      if (!isRectangle(bounds)) {
        this.rejectCurrentSelection()
        this.hideOrClose()
        return
      }
      const cropperBounds = this.cropperWindow?.getBounds()
      if (!cropperBounds) {
        this.rejectCurrentSelection()
        this.hideOrClose()
        return
      }
      let globalBounds = {
        x: Math.round(bounds.x + cropperBounds.x),
        y: Math.round(bounds.y + cropperBounds.y),
        width: Math.round(bounds.width),
        height: Math.round(bounds.height),
      }
      // Covering one screen: keep only the part on that screen (Natively getCoveredDisplay).
      const covered = this.getCoveredDisplay()
      if (covered) {
        const clipped = intersectRect(globalBounds, covered.bounds)
        if (!clipped) {
          this.rejectCurrentSelection()
          this.hideOrClose()
          return
        }
        globalBounds = clipped
      }
      if (!this.validateBounds(globalBounds)) {
        this.rejectCurrentSelection()
        this.hideOrClose()
        return
      }
      this.resolveCurrentSelection(globalBounds)
      this.hideOrClose()
    }

    this.cancelledListener = () => {
      this.rejectCurrentSelection()
      this.hideOrClose()
    }

    this.dragListener = (_event, active) => {
      this.isDragging = active === true
    }

    ipcMain.on('cropper-confirmed', this.confirmedListener)
    ipcMain.on('cropper-cancelled', this.cancelledListener)
    ipcMain.on('cropper-drag', this.dragListener)

    this.beforeQuitHandler = () => {
      this.isQuitting = true
      if (!this.isDisposed) this.dispose()
    }
    app.on('before-quit', this.beforeQuitHandler)
  }

  /** The selector stays capture-protected in every mode; `enable` is accepted for API parity only. */
  setContentProtection(_enable) {
    this.contentProtection = true
    if (this.cropperWindow && !this.cropperWindow.isDestroyed()) {
      try {
        this.cropperWindow.setContentProtection(true)
      } catch (_) {}
    }
  }

  validateBounds(bounds) {
    if (
      !Number.isFinite(bounds.x) ||
      !Number.isFinite(bounds.y) ||
      !Number.isFinite(bounds.width) ||
      !Number.isFinite(bounds.height)
    ) {
      return false
    }
    const width = Math.round(bounds.width)
    const height = Math.round(bounds.height)
    if (width < MIN_SELECTION_SIZE || height < MIN_SELECTION_SIZE) return false
    const combined = getCombinedDisplayBounds()
    const right = bounds.x + width
    const bottom = bounds.y + height
    const edgeTol = 4
    if (
      bounds.x < combined.x - edgeTol ||
      bounds.y < combined.y - edgeTol ||
      right > combined.x + combined.width + edgeTol ||
      bottom > combined.y + combined.height + edgeTol
    ) {
      return false
    }
    return true
  }

  /**
   * Natively registers a global Escape while the selector is up, because on Windows it never takes keyboard focus. Here
   * the key is borrowed through lib/hotkeys: the overlay's own Escape (hide overlay) steps aside for the duration and
   * gets the key back, alone, when the selector closes. Re-registering every shortcut at that point made the same key
   * press also fire "hide overlay".
   */
  registerEscapeShortcut() {
    if (this.isEscapeRegistered) return
    const onEscape = () => this.cancelledListener()
    try {
      this.isEscapeRegistered = !!require('./hotkeys').claimTemporary(ESCAPE_ACCELERATOR, onEscape)
      return
    } catch (_) {
      this.isEscapeRegistered = false
    }
    // Hotkey layer unavailable (a bare helper in a test): plain registration.
    try {
      globalShortcut.unregister(ESCAPE_ACCELERATOR)
      this.isEscapeRegistered = !!globalShortcut.register(ESCAPE_ACCELERATOR, onEscape)
    } catch (_) {
      this.isEscapeRegistered = false
    }
  }

  unregisterEscapeShortcut() {
    if (!this.isEscapeRegistered) return
    this.isEscapeRegistered = false
    try {
      if (require('./hotkeys').releaseTemporary(ESCAPE_ACCELERATOR)) return
    } catch (_) {}
    try {
      globalShortcut.unregister(ESCAPE_ACCELERATOR)
    } catch (_) {}
  }

  resolveCurrentSelection(bounds) {
    this.unregisterEscapeShortcut()
    this.stopFollowingCursor()
    if (!this.isWaitingForSelection) return
    if (this.selectionTimeout) {
      clearTimeout(this.selectionTimeout)
      this.selectionTimeout = null
    }
    const resolve = this.resolvePromise
    this.resolvePromise = null
    this.isWaitingForSelection = false
    resolve?.(bounds)
  }

  rejectCurrentSelection() {
    this.unregisterEscapeShortcut()
    this.stopFollowingCursor()
    if (!this.isWaitingForSelection) return
    if (this.selectionTimeout) {
      clearTimeout(this.selectionTimeout)
      this.selectionTimeout = null
    }
    const resolve = this.resolvePromise
    this.resolvePromise = null
    this.isWaitingForSelection = false
    resolve?.(null)
  }

  applyCombinedBounds(target) {
    if (!this.cropperWindow || this.cropperWindow.isDestroyed()) return false
    this.cropperWindow.setBounds({
      x: target.x,
      y: target.y,
      width: target.width,
      height: target.height,
    })
    // Natively verifyCombinedBounds: read back what the OS actually did. A window the OS placed elsewhere leaves part of
    // the desktop unselectable, so say so instead of carrying on as if it had worked.
    const actual = this.cropperWindow.getBounds()
    const honored = boundsMatch(target, actual)
    if (!honored) {
      console.warn('[CropperWindowHelper] bounds NOT honored; part of the desktop may be unselectable', {
        requested: target,
        actual,
      })
    }
    return honored
  }

  /** Natively planCoverage: where the window should sit right now. */
  planCoverage() {
    const displays = screen.getAllDisplays()
    if (!displays.length) return { bounds: getCombinedDisplayBounds(), displayId: null }
    return planCropperCoverage(displays, screen.getCursorScreenPoint(), process.platform)
  }

  getCoveredDisplay() {
    if (this.coveredDisplayId === null) return undefined
    return screen.getAllDisplays().find((d) => d.id === this.coveredDisplayId)
  }

  /** Put the window where planCoverage says; true when it moved. */
  fitToCoverage() {
    if (!this.cropperWindow || this.cropperWindow.isDestroyed()) return false
    const coverage = this.planCoverage()
    this.coveredDisplayId = coverage.displayId
    if (boundsMatch(coverage.bounds, this.cropperWindow.getBounds())) return false
    this.applyCombinedBounds(coverage.bounds)
    return true
  }

  /**
   * Natively startFollowingCursor: covering one screen, the window moves to whichever screen the mouse goes to, so every
   * screen stays selectable. Not mid-drag: the selection stays on the screen it started on.
   */
  startFollowingCursor() {
    this.stopFollowingCursor()
    this.followTimer = setInterval(() => {
      if (!this.isWaitingForSelection || this.isDragging || this.isDisposed) return
      if (!this.cropperWindow || this.cropperWindow.isDestroyed()) return
      const before = this.coveredDisplayId
      const coverage = this.planCoverage()
      if (coverage.displayId === null || coverage.displayId === before) return
      if (this.fitToCoverage()) this.sendReset()
    }, CROPPER_FOLLOW_INTERVAL_MS)
  }

  stopFollowingCursor() {
    if (this.followTimer) {
      clearInterval(this.followTimer)
      this.followTimer = null
    }
  }

  createWindow() {
    const coverage = this.planCoverage()
    const combinedBounds = coverage.bounds
    this.coveredDisplayId = coverage.displayId
    const settings = buildCropperWindowSettings(combinedBounds, process.platform)
    const win = new BrowserWindow(settings)
    this.cropperWindow = win
    if (process.platform === 'win32') {
      try {
        win.setFocusable(false)
      } catch (_) {}
      this.applyCombinedBounds(combinedBounds)
    }
    // A window that does get keyboard input (macOS and Linux) also hears Escape itself.
    win.webContents.on('before-input-event', (_event, input) => {
      if (input && input.key === 'Escape' && input.type !== 'keyUp') this.cancelledListener()
    })
    // The page died: end the selection (a cancelled screenshot, not a dead full-screen window) and rebuild the window.
    win.webContents.on('render-process-gone', () => this.discardDeadWindow(win))
    if (process.platform === 'darwin') {
      try {
        this.cropperWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
        this.cropperWindow.setAlwaysOnTop(true, 'screen-saver')
      } catch (_) {}
    }
    this.cropperWindow.loadFile(getCropperHtmlPath()).catch((e) => {
      console.error('[CropperWindowHelper] load failed:', e?.message || e)
    })
    this.cropperWindow.on('closed', () => {
      if (this.cropperWindow !== win) return
      this.unregisterEscapeShortcut()
      this.cropperWindow = null
      if (this.isWaitingForSelection) this.rejectCurrentSelection()
    })
  }

  /** The cropper's page is gone: end any selection in progress, drop the window and pre-create its replacement. */
  discardDeadWindow(win) {
    if (this.isDisposed || this.cropperWindow !== win) return
    console.warn('[CropperWindowHelper] renderer gone; replacing the cropper window')
    this.unregisterEscapeShortcut()
    this.revealed = false
    if (this.isWaitingForSelection) this.rejectCurrentSelection()
    this.cropperWindow = null
    try {
      if (!win.isDestroyed()) win.destroy()
    } catch (_) {}
    if (!this.isQuitting) this.preload()
  }

  /**
   * Show the cropper on top and give it focus.
   *
   * Never call setOpacity() on this window. On Windows it turns the transparent window into one that ignores every
   * mouse click (measured with real OS input: Windows hit-tested the window underneath, and the page saw no events), so
   * the area could not be selected while the overlay stayed hidden until the 30 s timeout.
   */
  isRevealed() {
    return this.revealed === true
  }

  revealWindow() {
    if (!this.cropperWindow || this.cropperWindow.isDestroyed()) return
    this.revealed = true
    const win = this.cropperWindow
    // The selector is only ever for the person at the keyboard, so it is always excluded from
    // capture (screen share, recording), whatever the stealth toggle says. DWM can drop the flag
    // when it is set before the window is first composited, so it is applied again after show.
    const protect = () => {
      try {
        win.setContentProtection(true)
      } catch (_) {}
    }
    protect()
    if (process.platform === 'win32') {
      // Never activate: the foreground app keeps focus (no blur event for proctoring pages).
      if (typeof win.showInactive === 'function') win.showInactive()
      else win.show()
    } else {
      win.show()
    }
    protect()
    try {
      win.moveTop()
    } catch (_) {}
    if (process.platform !== 'win32') {
      try {
        win.focus()
      } catch (_) {}
    }
  }

  hideOrClose() {
    this.revealed = false
    if (!this.cropperWindow || this.cropperWindow.isDestroyed()) return
    try {
      this.cropperWindow.hide()
    } catch (_) {}
  }

  preload() {
    if (this.isDisposed) return
    if (!this.cropperWindow || this.cropperWindow.isDestroyed()) {
      this.createWindow()
    }
  }

  /**
   * @param {number} [timeoutMs]
   * @returns {Promise<Electron.Rectangle|null>}
   */
  isWaiting() {
    return this.isWaitingForSelection === true
  }

  async showCropper(timeoutMs = DEFAULT_TIMEOUT_MS) {
    if (this.isDisposed) return null
    // A key-repeat or a second Ctrl+Shift+H must not throw. The first selector stays up.
    if (this.isWaitingForSelection) return null
    this.isWaitingForSelection = true
    this.registerEscapeShortcut()

    return new Promise((resolve) => {
      this.selectionTimeout = setTimeout(() => {
        this.selectionTimeout = null
        this.rejectCurrentSelection()
        this.hideOrClose()
      }, timeoutMs)

      this.resolvePromise = (bounds) => resolve(bounds)

      this.isDragging = false
      if (!this.cropperWindow || this.cropperWindow.isDestroyed()) {
        this.createWindow()
      } else {
        this.fitToCoverage()
      }
      if (this.coveredDisplayId !== null) this.startFollowingCursor()
      const win = this.cropperWindow
      const reveal = () => {
        if (!this.isWaitingForSelection) return
        this.sendResetAndShow()
      }
      if (!win || win.isDestroyed()) {
        this.rejectCurrentSelection()
        return
      }
      // Preload used to call sendReset before did-finish-load, so the page never
      // showed and the lock stayed held until the next keypress threw.
      if (win.webContents.isLoading()) win.webContents.once('did-finish-load', reveal)
      else reveal()
    })
  }

  /** Clear the page's selection and place the hint on the screen under the mouse (window coordinates). */
  sendReset() {
    if (!this.cropperWindow || this.cropperWindow.isDestroyed()) return
    const hudPosition = hudPositionFor(screen.getAllDisplays(), screen.getCursorScreenPoint(), this.cropperWindow.getBounds())
    try {
      this.cropperWindow.webContents.send('reset-cropper', { hudPosition })
    } catch (_) {}
  }

  sendResetAndShow() {
    if (!this.cropperWindow || this.cropperWindow.isDestroyed()) return
    this.sendReset()
    this.revealWindow()
  }

  dispose() {
    if (this.isDisposed) return
    this.isDisposed = true
    this.unregisterEscapeShortcut()
    this.stopFollowingCursor()
    if (this.selectionTimeout) clearTimeout(this.selectionTimeout)
    this.rejectCurrentSelection()
    try {
      ipcMain.removeListener('cropper-confirmed', this.confirmedListener)
      ipcMain.removeListener('cropper-cancelled', this.cancelledListener)
      ipcMain.removeListener('cropper-drag', this.dragListener)
    } catch (_) {}
    if (this.beforeQuitHandler) {
      try {
        app.removeListener('before-quit', this.beforeQuitHandler)
      } catch (_) {}
      this.beforeQuitHandler = null
    }
    if (this.cropperWindow && !this.cropperWindow.isDestroyed()) {
      try {
        this.cropperWindow.destroy()
      } catch (_) {}
    }
    this.cropperWindow = null
  }
}

module.exports = {
  CropperWindowHelper,
  getCombinedDisplayBounds,
  combinedBoundsOf,
  hasMixedScaleFactors,
  displayAtPoint,
  planCropperCoverage,
  intersectRect,
  hudPositionFor,
  buildCropperWindowSettings,
  isRectangle,
  MIN_SELECTION_SIZE,
}
