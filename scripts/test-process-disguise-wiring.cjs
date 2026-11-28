#!/usr/bin/env node
// Copyright (c) 2026 VeilAssist. All rights reserved.
// Prove Process Disguise option → apply matches nativelyevidences / Natively extract maths.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const {
  disguiseAppName,
  normalizeDisguiseMode,
  appUserModelIdForDisguise,
  applyProcessDisguise,
  listDisguiseModes,
  disguiseIconRelativePath,
  resolveDisguiseIconPath,
  BRAND_APP_USER_MODEL_ID,
} = require('../lib/processDisguise.cjs')

const EVIDENCE_DISGUISE_APP_NAME = path.join(
  root,
  'nativelyevidences',
  'sources',
  'utils',
  'disguiseAppName.js',
)
const E_DRIVE_DISGUISE = 'E:/RCA/reports/Natively-installed/extracted-app-slim/dist-electron/electron/utils/disguiseAppName.js'

function loadEvidenceDisguiseSource() {
  if (fs.existsSync(EVIDENCE_DISGUISE_APP_NAME)) return fs.readFileSync(EVIDENCE_DISGUISE_APP_NAME, 'utf8')
  if (fs.existsSync(E_DRIVE_DISGUISE)) return fs.readFileSync(E_DRIVE_DISGUISE, 'utf8')
  return null
}

test('disguiseAppName matches evidence names (win32 + darwin)', () => {
  assert.equal(disguiseAppName('terminal', 'win32'), 'Command Prompt ')
  assert.equal(disguiseAppName('settings', 'win32'), 'Settings ')
  assert.equal(disguiseAppName('activity', 'win32'), 'Task Manager ')
  assert.equal(disguiseAppName('off', 'win32', 'VeilAssist'), 'VeilAssist')
  assert.equal(disguiseAppName('none', 'win32', 'VeilAssist'), 'VeilAssist')

  assert.equal(disguiseAppName('terminal', 'darwin'), 'Terminal ')
  assert.equal(disguiseAppName('settings', 'darwin'), 'System Settings ')
  assert.equal(disguiseAppName('activity', 'darwin'), 'Activity Monitor ')
})

test('evidence pack / extract still encodes the same Command Prompt switch', () => {
  const src = loadEvidenceDisguiseSource()
  assert.ok(src, 'expected nativelyevidences or E: extract disguiseAppName.js')
  assert.match(src, /Command Prompt /)
  assert.match(src, /System Settings /)
  assert.match(src, /Activity Monitor /)
  assert.match(src, /case "terminal"/)
  assert.match(src, /case "settings"/)
  assert.match(src, /case "activity"/)
})

test('AUMID: app stays on base id; windows get mode-specific id (evidence maths)', () => {
  assert.equal(
    appUserModelIdForDisguise('off', { packaged: true }),
    BRAND_APP_USER_MODEL_ID,
  )
  assert.equal(
    appUserModelIdForDisguise('terminal', { packaged: true }),
    `${BRAND_APP_USER_MODEL_ID}.terminal`,
  )
  assert.equal(
    appUserModelIdForDisguise('terminal', { packaged: false }),
    `${BRAND_APP_USER_MODEL_ID}.terminal.dev`,
  )

  const processTitles = []
  const appAumids = []
  const winAumids = []
  const winTitles = []
  const win = {
    isDestroyed: () => false,
    setTitle: (t) => winTitles.push(t),
    setAppDetails: ({ appId }) => winAumids.push(appId),
  }

  const applied = applyProcessDisguise('settings', {
    appName: 'VeilAssist',
    platform: 'win32',
    packaged: true,
    windows: [win],
    setProcessTitle: (t) => processTitles.push(t),
    setAppUserModelId: (id) => appAumids.push(id),
  })

  assert.equal(applied.mode, 'settings')
  assert.equal(processTitles[0], 'Settings ')
  assert.equal(winTitles[0], 'Settings')
  assert.equal(appAumids[0], BRAND_APP_USER_MODEL_ID)
  assert.equal(winAumids[0], `${BRAND_APP_USER_MODEL_ID}.settings`)
  assert.equal(applied.appUserModelId, BRAND_APP_USER_MODEL_ID)
  assert.equal(applied.windowAppUserModelId, `${BRAND_APP_USER_MODEL_ID}.settings`)
  assert.equal(applied.windowsTouched, 1)
})

test('selecting each option changes applied title', () => {
  const modes = ['off', 'terminal', 'settings', 'activity']
  const seen = new Set()
  for (const mode of modes) {
    const titles = []
    const applied = applyProcessDisguise(mode, {
      appName: 'VeilAssist',
      platform: 'win32',
      packaged: true,
      windows: [{ isDestroyed: () => false, setTitle: (t) => titles.push(t), setAppDetails: () => {} }],
      setProcessTitle: () => {},
      setAppUserModelId: () => {},
    })
    assert.equal(applied.mode, normalizeDisguiseMode(mode))
    assert.ok(titles[0])
    seen.add(titles[0])
  }
  assert.equal(seen.size, 4, 'each option must produce a distinct window title')
})

test('each disguise mode resolves a distinct icon file (fakeicon assets)', () => {
  assert.equal(disguiseIconRelativePath('off', 'win32'), null)
  assert.equal(disguiseIconRelativePath('terminal', 'win32'), path.join('assets', 'fakeicon', 'win', 'terminal.png'))
  assert.equal(disguiseIconRelativePath('terminal', 'win32', { preferIco: true }), path.join('assets', 'fakeicon', 'win', 'terminal.ico'))
  assert.equal(disguiseIconRelativePath('settings', 'darwin'), path.join('assets', 'fakeicon', 'mac', 'settings.png'))

  const brand = path.join(root, 'logo.png')
  const brandIco = path.join(root, 'build', 'app.ico')
  assert.ok(fs.existsSync(brand), 'logo.png required')
  assert.ok(fs.existsSync(brandIco), 'build/app.ico required for Windows none taskbar')

  const iconPaths = new Set()
  for (const mode of ['off', 'terminal', 'settings', 'activity']) {
    const p = resolveDisguiseIconPath(mode, {
      platform: 'win32',
      brandIconPath: brand,
      brandIcoPath: brandIco,
      projectRoot: root,
    })
    assert.ok(p && fs.existsSync(p), `missing icon for ${mode}: ${p}`)
    if (mode === 'off') assert.match(p, /\.ico$/i, 'none must resolve to brand .ico on Windows')
    iconPaths.add(path.normalize(p))
  }
  assert.equal(iconPaths.size, 4, 'none + 3 disguises must use 4 different icon files')
})

test('applyProcessDisguise calls setIcon with a different image per mode', () => {
  const brand = path.join(root, 'logo.png')
  const iconsByMode = {}
  for (const mode of ['off', 'terminal', 'settings', 'activity']) {
    const setIcons = []
    const details = []
    applyProcessDisguise(mode, {
      appName: 'VeilAssist',
      platform: 'win32',
      packaged: true,
      brandIconPath: brand,
      projectRoot: root,
      windows: [{
        isDestroyed: () => false,
        setTitle: () => {},
        setAppDetails: (d) => details.push(d),
        setIcon: (img) => setIcons.push(img),
      }],
      setProcessTitle: () => {},
      setAppUserModelId: () => {},
      loadNativeImage: (filePath) => ({ __path: filePath, isEmpty: () => false }),
    })
    assert.equal(setIcons.length, 1, `setIcon must run for ${mode}`)
    iconsByMode[mode] = setIcons[0].__path
    if (mode !== 'off') {
      assert.equal(details[0]?.appId, `${BRAND_APP_USER_MODEL_ID}.${mode}`)
      assert.ok(details[0]?.appIconPath && details[0].appIconPath.endsWith('.ico'), 'Windows taskbar needs .ico appIconPath')
    } else {
      assert.ok(details[0]?.appIconPath && details[0].appIconPath.endsWith('.ico'), 'None must use brand .ico, not Electron blank icon')
    }
  }
  const unique = new Set(Object.values(iconsByMode))
  assert.equal(unique.size, 4, 'taskbar/window icon must change per disguise option')
})

test('main + preload + settings UI are wired for disguise set/get', () => {
  const main = read('main', 'index.js')
  assert.match(main, /process-disguise:set/)
  assert.match(main, /process-disguise:get/)
  assert.match(main, /syncProcessDisguise/)
  assert.match(main, /attachDisguiseTitleGuard/)
  assert.match(main, /page-title-updated/)
  assert.match(main, /disguise-changed/)
  assert.match(main, /brandIconPath/)
  assert.match(main, /syncTrayDisguiseIcon/)
  assert.match(main, /fakeicon|iconPath/)
  // Branding refresh must re-apply disguise instead of wiping icons back to logo.png
  assert.match(main, /never clobber an active Process Disguise|disguiseMode !== 'off'/)
  // Must apply after windows exist (not only before createOverlayWindow).
  assert.match(main, /createOverlayWindow\(\)[\s\S]{0,400}syncProcessDisguise/)

  const preload = read('preload.js')
  assert.match(preload, /process-disguise:set/)
  assert.match(preload, /process-disguise:get/)
  assert.match(preload, /disguise-changed/)

  const appJsx = read('renderer', 'settings', 'App.jsx')
  assert.match(appJsx, /process-disguise:set/)
  assert.match(appJsx, /applyProcessDisguiseMode/)

  const display = read('renderer', 'settings', 'DisplaySettingsPanel.jsx')
  assert.match(display, /Show advanced settings/)
  assert.match(display, /onProcessDisguiseModeChange/)
  assert.match(display, /DisguiseTilePicker/)
  assert.match(display, /disguiseLocked/)
  assert.match(display, /Do not save meetings/)
  const picker = read('renderer', 'settings', 'DisguiseTilePicker.jsx')
  assert.match(picker, /disguise-tile/)
  assert.match(picker, /Process Disguise/)
  assert.match(picker, /listProcessDisguiseOptions/)
  assert.match(picker, /Disable Undetectable mode first to change disguise/)

  const privacy = read('renderer', 'settings', 'PrivacySettingsPanel.jsx')
  assert.match(privacy, /DisguiseTilePicker/)

  const opts = read('renderer', 'settings', 'processDisguiseOptions.js')
  for (const id of ['off', 'terminal', 'settings', 'activity']) {
    assert.match(opts, new RegExp(`id: '${id}'`))
  }

  const listed = listDisguiseModes('win32').map((m) => m.id)
  assert.deepEqual(listed, ['off', 'terminal', 'settings', 'activity'])
})

test('General UX map keeps existing VeilAssist features only', () => {
  const display = read('renderer', 'settings', 'DisplaySettingsPanel.jsx')
  // Mapped short General surface (Natively-style): Detectable, login, Theme, Language, Version, advanced disguise.
  for (const needle of [
    'Detectable',
    'Undetectable',
    'when you log in',
    'Theme',
    'Language',
    'Version',
    'Show advanced settings',
    'DisguiseTilePicker',
    'Do not save meetings',
  ]) {
    assert.match(display, new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  }
  const picker = read('renderer', 'settings', 'DisguiseTilePicker.jsx')
  assert.match(picker, /Process Disguise/)
  assert.match(display, /assistAutoTriggerUi/)
})
