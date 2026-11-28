// Copyright (c) 2026 VeilAssist. All rights reserved.
// Process disguise — Task Manager / window title / icon masquerade.
// Mapped from reference _applyDisguise + disguiseAppName + disguiseIcon:
//   modes: none|terminal|settings|activity  (VeilAssist: off ≈ none)
//   process.title + window titles use human names ("Command Prompt ", …)
//   Windows: app AUMID stays on base; each window setAppDetails(mode id)
//   Windows/mac: per-mode fake icons via BrowserWindow.setIcon
// VeilAssist never calls app.setName() here (safeStorage).

const path = require('path')
const fs = require('fs')

const BRAND_APP_USER_MODEL_ID = 'com.local.veilassist.v2'

const DISGUISE_MODE_IDS = ['off', 'none', 'terminal', 'settings', 'activity']

function isWindows(platform = process.platform) {
  return platform === 'win32'
}

/**
 * Display names used for process.title / window titles.
 * Trailing spaces match the reference implementation.
 */
function disguiseAppName(mode, platform = process.platform, brandName = 'VeilAssist') {
  const id = normalizeDisguiseMode(mode)
  const win = isWindows(platform)
  switch (id) {
    case 'terminal':
      return win ? 'Command Prompt ' : 'Terminal '
    case 'settings':
      return win ? 'Settings ' : 'System Settings '
    case 'activity':
      return win ? 'Task Manager ' : 'Activity Monitor '
    case 'off':
    case 'none':
    default:
      return String(brandName || 'VeilAssist')
  }
}

function listDisguiseModes(platform = process.platform) {
  const win = isWindows(platform)
  return [
    { id: 'off', label: 'None (Default)' },
    { id: 'terminal', label: win ? 'Command Prompt' : 'Terminal' },
    { id: 'settings', label: 'Settings' },
    { id: 'activity', label: win ? 'Task Manager' : 'Activity Monitor' },
  ]
}

function normalizeDisguiseMode(value) {
  const id = String(value || 'off').trim().toLowerCase()
  if (id === 'none') return 'off'
  return ['off', 'terminal', 'settings', 'activity'].includes(id) ? id : 'off'
}

function appUserModelIdForDisguise(mode, { packaged = false, brandId = BRAND_APP_USER_MODEL_ID } = {}) {
  const id = normalizeDisguiseMode(mode)
  const base = id === 'off' ? brandId : `${brandId}.${id}`
  return packaged ? base : `${base}.dev`
}

/**
 * Relative icon path (reference: assets/fakeicon/{win|mac}/{mode}.png).
 * For off/none, returns null — caller supplies brand icon via opts.brandIconPath.
 * On Windows, prefer .ico when present (taskbar / AUMID shell needs ICO).
 */
function disguiseIconRelativePath(mode, platform = process.platform, { preferIco = false } = {}) {
  const id = normalizeDisguiseMode(mode)
  if (id === 'off') return null
  const folder = platform === 'darwin' ? 'mac' : 'win'
  const ext = preferIco && platform === 'win32' ? 'ico' : 'png'
  return path.join('assets', 'fakeicon', folder, `${id}.${ext}`)
}

function firstExisting(paths) {
  for (const p of paths) {
    if (p && fs.existsSync(p)) return p
  }
  return null
}

/**
 * Resolve absolute icon path for a disguise mode.
 * Windows "none" prefers build/app.ico so the taskbar is not Electron’s blank icon.
 * @returns {string|null}
 */
function resolveDisguiseIconPath(mode, opts = {}) {
  const id = normalizeDisguiseMode(mode)
  const platform = opts.platform || process.platform
  const root = opts.projectRoot || ''

  if (id === 'off') {
    // None = our brand only. On Windows prefer .ico (PNG often leaves Electron’s blank taskbar icon).
    const preferred = []
    if (platform === 'win32') {
      if (opts.brandIcoPath) preferred.push(opts.brandIcoPath)
      if (root) preferred.push(path.join(root, 'build', 'app.ico'))
      if (opts.resourcesPath) preferred.push(path.join(opts.resourcesPath, 'app.ico'))
    }
    preferred.push(opts.brandIconPath, opts.fallbackBrandIconPath)
    if (root) preferred.push(path.join(root, 'logo.png'))
    return firstExisting(preferred)
  }

  const roots = [opts.appPath, opts.resourcesPath, opts.projectRoot].filter(Boolean)
  // Prefer .ico on Windows for setAppDetails / taskbar, then PNG for setIcon source.
  if (platform === 'win32') {
    const icoRel = disguiseIconRelativePath(id, platform, { preferIco: true })
    const ico = firstExisting(roots.map((r) => path.join(r, icoRel)))
    if (ico) return ico
  }
  const rel = disguiseIconRelativePath(id, platform)
  return firstExisting(roots.map((r) => path.join(r, rel)))
}

/**
 * Apply disguise to process + windows + icons.
 * @param {string} mode
 * @param {{
 *   appName?: string,
 *   platform?: string,
 *   packaged?: boolean,
 *   brandId?: string,
 *   brandIconPath?: string,
 *   brandIcoPath?: string,
 *   fallbackBrandIconPath?: string,
 *   appPath?: string,
 *   resourcesPath?: string,
 *   projectRoot?: string,
 *   windows?: Array<{ isDestroyed?: () => boolean, setTitle?: Function, setAppDetails?: Function, setIcon?: Function }>,
 *   setProcessTitle?: (t: string) => void,
 *   setAppUserModelId?: (id: string) => void,
 *   setDockIcon?: (img: any) => void,
 *   loadNativeImage?: (filePath: string) => any,
 * }} [opts]
 */
function applyProcessDisguise(mode, opts = {}) {
  const id = normalizeDisguiseMode(mode)
  const platform = opts.platform || process.platform
  const brandName = String(opts.appName || 'VeilAssist')
  const title = disguiseAppName(id, platform, brandName).trimEnd()
  const titleWithSpace = disguiseAppName(id, platform, brandName)
  const aumid = appUserModelIdForDisguise(id, {
    packaged: opts.packaged === true,
    brandId: opts.brandId || BRAND_APP_USER_MODEL_ID,
  })

  const setTitle = typeof opts.setProcessTitle === 'function'
    ? opts.setProcessTitle
    : (t) => {
        try {
          process.title = t
        } catch (_) {}
      }
  setTitle(titleWithSpace)

  // Evidence: app-level AUMID stays on the base ("none"/off) id;
  // each BrowserWindow gets the mode-specific id via setAppDetails.
  const baseAumid = appUserModelIdForDisguise('off', {
    packaged: opts.packaged === true,
    brandId: opts.brandId || BRAND_APP_USER_MODEL_ID,
  })
  if (isWindows(platform)) {
    try {
      if (typeof opts.setAppUserModelId === 'function') {
        opts.setAppUserModelId(baseAumid)
      } else {
        const { app } = require('electron')
        if (app?.setAppUserModelId) app.setAppUserModelId(baseAumid)
      }
    } catch (_) {}
  }

  const iconPath = resolveDisguiseIconPath(id, {
    brandIconPath: opts.brandIconPath,
    brandIcoPath: opts.brandIcoPath,
    fallbackBrandIconPath: opts.fallbackBrandIconPath,
    appPath: opts.appPath,
    resourcesPath: opts.resourcesPath,
    projectRoot: opts.projectRoot,
    platform,
  })

  // setIcon prefers a PNG/nativeImage; on Windows keep a separate .ico for shell appIconPath.
  let setIconPath = iconPath
  if (isWindows(platform) && id !== 'off' && iconPath && iconPath.endsWith('.ico')) {
    const pngRel = disguiseIconRelativePath(id, platform, { preferIco: false })
    const png = firstExisting(
      [opts.appPath, opts.resourcesPath, opts.projectRoot]
        .filter(Boolean)
        .map((r) => path.join(r, pngRel)),
    )
    if (png) setIconPath = png
  } else if (isWindows(platform) && id === 'off') {
    // Window chrome can use PNG logo; taskbar shell needs the .ico via appIconPath.
    const pngBrand = firstExisting([
      opts.brandIconPath,
      opts.fallbackBrandIconPath,
      opts.projectRoot && path.join(opts.projectRoot, 'logo.png'),
    ])
    if (pngBrand) setIconPath = pngBrand
  }

  let iconImage = null
  if (setIconPath || iconPath) {
    try {
      const loadPath = setIconPath || iconPath
      if (typeof opts.loadNativeImage === 'function') {
        iconImage = opts.loadNativeImage(loadPath)
      } else {
        const { nativeImage } = require('electron')
        iconImage = nativeImage.createFromPath(loadPath)
        if (iconImage?.isEmpty?.()) iconImage = null
        // Huge PNGs can fail to stick on the Win taskbar — resize for setIcon.
        if (iconImage && !iconImage.isEmpty()) {
          try {
            const { width } = iconImage.getSize()
            if (width > 256) iconImage = iconImage.resize({ width: 256, height: 256 })
          } catch (_) {}
        }
      }
    } catch (_) {
      iconImage = null
    }
  }

  const windows = Array.isArray(opts.windows) ? opts.windows : null
  let winList = windows
  if (!winList) {
    try {
      const { BrowserWindow } = require('electron')
      winList = BrowserWindow.getAllWindows()
    } catch (_) {
      winList = []
    }
  }

  let windowsTouched = 0
  let iconsSet = 0
  for (const win of winList || []) {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) continue
    try {
      if (typeof win.setTitle === 'function') win.setTitle(title)
    } catch (_) {}
    if (isWindows(platform)) {
      try {
        if (typeof win.setAppDetails === 'function') {
          // appId always; appIconPath must be .ico or Windows shows Electron’s blank window icon.
          const details = { appId: aumid }
          if (iconPath && /\.ico$/i.test(iconPath)) details.appIconPath = iconPath
          win.setAppDetails(details)
        }
      } catch (_) {}
    }
    if (iconImage && typeof win.setIcon === 'function') {
      try {
        win.setIcon(iconImage)
        iconsSet++
      } catch (_) {}
    }
    windowsTouched++
  }

  if (platform === 'darwin' && iconImage && typeof opts.setDockIcon === 'function') {
    try {
      opts.setDockIcon(iconImage)
    } catch (_) {}
  } else if (platform === 'darwin' && iconImage && id !== 'off') {
    try {
      const { app } = require('electron')
      if (app?.dock?.setIcon) app.dock.setIcon(iconImage)
    } catch (_) {}
  }

  return {
    mode: id,
    title,
    titleRaw: titleWithSpace,
    appUserModelId: isWindows(platform) ? baseAumid : null,
    windowAppUserModelId: isWindows(platform) ? aumid : null,
    iconPath: iconPath || null,
    windowsTouched,
    iconsSet,
  }
}

module.exports = {
  BRAND_APP_USER_MODEL_ID,
  DISGUISE_MODE_IDS,
  disguiseAppName,
  listDisguiseModes,
  normalizeDisguiseMode,
  appUserModelIdForDisguise,
  disguiseIconRelativePath,
  resolveDisguiseIconPath,
  applyProcessDisguise,
}
