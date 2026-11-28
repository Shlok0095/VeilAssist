// Copyright (c) 2026 VeilAssist. All rights reserved.
// "Delete all my data": the folder wipe (lib/dataWipe.cjs) and how the main process uses it.
//
//   node --test scripts/test-data-wipe.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { PERSONAL_FOLDERS, KEPT_FOLDERS, wipePersonalFolders } = require('../lib/dataWipe.cjs')

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8')

function makeUserData() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-wipe-'))
  const userData = path.join(base, 'userData')
  fs.mkdirSync(userData)
  const put = (rel, text = 'x') => {
    const p = path.join(userData, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, text)
  }
  put('skills/interview/SKILL.md', 'my skill')
  put('logs/veilassist.log', 'log line')
  put('screenshots/shot-1.png', 'png')
  put('brand/logo.png', 'png')
  put('brand/overlaylogo.png', 'png')
  put('models/retrieval/model.onnx', 'big model')
  put('transformers-cache/model/weights.bin', 'big model')
  return { base, userData, put, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) }
}

test('removes every personal folder and nothing else; downloaded model files stay', () => {
  const t = makeUserData()
  try {
    const out = wipePersonalFolders({ userDataPath: t.userData, folders: PERSONAL_FOLDERS })
    assert.deepEqual([...out.removed].sort(), ['brand', 'logs', 'screenshots', 'skills'])
    assert.deepEqual(out.failed, [])
    for (const gone of PERSONAL_FOLDERS) assert.ok(!fs.existsSync(path.join(t.userData, gone)), `${gone} removed`)
    assert.ok(fs.existsSync(path.join(t.userData, 'models', 'retrieval', 'model.onnx')), 'models kept')
    assert.ok(fs.existsSync(path.join(t.userData, 'transformers-cache', 'model', 'weights.bin')), 'transformers cache kept')
  } finally {
    t.cleanup()
  }
})

test('the default folder list is the personal folders, and the kept folders never overlap it', () => {
  const t = makeUserData()
  try {
    const out = wipePersonalFolders({ userDataPath: t.userData })
    assert.equal(out.removed.length, PERSONAL_FOLDERS.length)
  } finally {
    t.cleanup()
  }
  for (const kept of KEPT_FOLDERS) assert.ok(!PERSONAL_FOLDERS.includes(kept), `${kept} must not be wiped`)
  assert.ok(KEPT_FOLDERS.includes('models') && KEPT_FOLDERS.includes('transformers-cache'))
})

test('a folder that does not exist is not an error and not reported as removed', () => {
  const t = makeUserData()
  try {
    fs.rmSync(path.join(t.userData, 'logs'), { recursive: true })
    const out = wipePersonalFolders({ userDataPath: t.userData })
    assert.ok(!out.removed.includes('logs'))
    assert.deepEqual(out.failed, [])
    // Running it again on an already-clean directory is also a no-op.
    const again = wipePersonalFolders({ userDataPath: t.userData })
    assert.deepEqual(again, { removed: [], failed: [] })
  } finally {
    t.cleanup()
  }
})

test('path traversal and unlisted names are refused: only fixed direct children of userData are removed', () => {
  const t = makeUserData()
  try {
    // A real folder OUTSIDE userData that a bad name would reach.
    fs.mkdirSync(path.join(t.base, 'outside'))
    fs.writeFileSync(path.join(t.base, 'outside', 'keep.txt'), 'precious')
    fs.writeFileSync(path.join(t.userData, 'config.json'), '{}')
    const bad = [
      '..',
      '.',
      '',
      '../outside',
      '..\\outside',
      'skills/..',
      'skills/../models',
      'a/b',
      'a\\b',
      t.base,
      path.join(t.userData, 'skills'),
      'models',
      'transformers-cache',
      'config.json',
      'SKILLS ',
      null,
      undefined,
      42,
      { toString: () => 'skills' },
    ]
    const out = wipePersonalFolders({ userDataPath: t.userData, folders: bad })
    assert.deepEqual(out.removed, [])
    assert.equal(out.failed.length, bad.length)
    assert.ok(fs.existsSync(path.join(t.base, 'outside', 'keep.txt')), 'outside folder untouched')
    assert.ok(fs.existsSync(path.join(t.userData, 'config.json')))
    assert.ok(fs.existsSync(path.join(t.userData, 'models', 'retrieval', 'model.onnx')))
    assert.ok(fs.existsSync(path.join(t.userData, 'skills', 'interview', 'SKILL.md')))
  } finally {
    t.cleanup()
  }
})

test('an unusable userData path removes nothing and does not throw', () => {
  for (const bad of ['', '   ', 'relative/dir', '.', null, undefined, 7]) {
    const out = wipePersonalFolders({ userDataPath: bad })
    assert.deepEqual(out.removed, [])
    assert.equal(out.failed.length, 1)
  }
  assert.doesNotThrow(() => wipePersonalFolders())
})

test('one folder failing does not stop the others, and nothing throws', () => {
  const t = makeUserData()
  try {
    const calls = []
    const fsImpl = {
      lstatSync: (p) => fs.lstatSync(p),
      rmSync: (p, o) => {
        calls.push(path.basename(p))
        if (path.basename(p) === 'logs') {
          const err = new Error('EBUSY: resource busy or locked')
          err.code = 'EBUSY'
          throw err
        }
        return fs.rmSync(p, o)
      },
    }
    const out = wipePersonalFolders({ userDataPath: t.userData, fsImpl, folders: PERSONAL_FOLDERS })
    assert.deepEqual(calls, ['skills', 'logs', 'screenshots', 'brand'], 'every folder was attempted, in order')
    assert.deepEqual([...out.removed].sort(), ['brand', 'screenshots', 'skills'])
    assert.equal(out.failed.length, 1)
    assert.equal(out.failed[0].name, 'logs')
    assert.match(out.failed[0].error, /EBUSY/)
    assert.ok(fs.existsSync(path.join(t.userData, 'logs', 'veilassist.log')), 'the locked folder is left alone')
  } finally {
    t.cleanup()
  }
})

test('a stat error other than "not found" is reported as a failure for that folder only', () => {
  const t = makeUserData()
  try {
    const fsImpl = {
      lstatSync: (p) => {
        if (path.basename(p) === 'skills') {
          const err = new Error('EACCES: permission denied')
          err.code = 'EACCES'
          throw err
        }
        return fs.lstatSync(p)
      },
      rmSync: (p, o) => fs.rmSync(p, o),
    }
    const out = wipePersonalFolders({ userDataPath: t.userData, fsImpl })
    assert.deepEqual(out.failed.map((f) => f.name), ['skills'])
    assert.deepEqual([...out.removed].sort(), ['brand', 'logs', 'screenshots'])
  } finally {
    t.cleanup()
  }
})

test('a link in place of a folder is removed without following it to what it points at', (t) => {
  const tmp = makeUserData()
  try {
    const outside = path.join(tmp.base, 'outside')
    fs.mkdirSync(outside)
    fs.writeFileSync(path.join(outside, 'keep.txt'), 'precious')
    fs.rmSync(path.join(tmp.userData, 'skills'), { recursive: true })
    try {
      // A junction needs no special privilege on Windows; on other systems it is an ordinary directory link.
      fs.symlinkSync(outside, path.join(tmp.userData, 'skills'), 'junction')
    } catch (e) {
      t.skip(`cannot create a link here: ${e.code}`)
      return
    }
    const out = wipePersonalFolders({ userDataPath: tmp.userData })
    assert.ok(out.removed.includes('skills'))
    assert.ok(!fs.existsSync(path.join(tmp.userData, 'skills')), 'the link is gone')
    assert.ok(fs.existsSync(path.join(outside, 'keep.txt')), 'the target was not followed')
  } finally {
    tmp.cleanup()
  }
})

// ---- the folders really are the ones the app writes (drift guard) -------------------------------------------------

test('the allow-list matches the folders the app creates under userData', () => {
  const main = read('main', 'index.js')
  assert.match(main, /path\.join\(app\.getPath\('userData'\), 'skills'\)/)
  assert.match(read('lib', 'debugLog.js'), /path\.join\(app\.getPath\('userData'\), 'logs'\)/)
  assert.match(read('lib', 'screenshotQueue.js'), /path\.join\(app\.getPath\('userData'\), 'screenshots'\)/)
  assert.match(read('lib', 'branding.js'), /BRAND_ASSETS_DIR = 'brand'/)
  // ...and the two download caches that are deliberately kept.
  assert.match(main, /path\.join\(app\.getPath\('userData'\), 'models', 'retrieval'\)/)
  assert.match(read('lib', 'embedding', 'embeddingClient.js'), /'transformers-cache'/)
  assert.match(read('lib', 'localStt', 'inferenceWorkerClient.js'), /'transformers-cache'/)
})

// ---- the main-process handler --------------------------------------------------------------------------------------

function deleteHandlerSource() {
  const main = read('main', 'index.js')
  const start = main.indexOf("ipcMain.handle('delete-all-data-relaunch'")
  assert.ok(start > 0, 'handler exists')
  const end = main.indexOf("ipcMain.handle('export-user-data'", start)
  assert.ok(end > start)
  return main.slice(start, end)
}

test('the delete handler signs Gmail out BEFORE clearing the store, then wipes folders and memory, then restarts', () => {
  const h = deleteHandlerSource()
  const at = (needle) => {
    const i = h.indexOf(needle)
    assert.ok(i >= 0, `handler contains ${needle}`)
    return i
  }
  assert.ok(at('googleGmail.disconnect()') < at('store.clear()'), 'revoke with Google before the tokens are erased')
  assert.match(h, /Promise\.race\(\[googleGmail\.disconnect\(\), new Promise/, 'the wait on Google is capped')
  assert.ok(at('store.clear()') < at('wipePersonalFolders('))
  assert.ok(at('wipePersonalFolders(') < at('app.relaunch()'))
  assert.ok(at('app.relaunch()') < at('app.exit(0)'))
  for (const memory of ['conversationMemory.clearAll()', 'sessionMemory.wipe()', 'profileContextCache.clear()', 'retrievalService.clearCaches', 'screenshotQueue.clearQueue()']) {
    at(memory)
  }
  assert.match(h, /require\('\.\.\/lib\/dataWipe\.cjs'\)/)
  assert.match(h, /folders: PERSONAL_FOLDERS/)
})

test('the delete handler isolates every step so one failure cannot stop the restart', () => {
  const h = deleteHandlerSource()
  // Gmail, store, each memory step, screenshot queue and hotkeys are each inside their own try/catch.
  assert.ok((h.match(/\btry \{/g) || []).length >= 5)
  assert.ok((h.match(/\bcatch \(e\)/g) || []).length >= 5)
  // Only a failed store wipe stops the restart, and it is reported to the Settings window (not hidden).
  assert.match(h, /if \(!storeCleared\) throw new Error\(/)
  // The model download folders are never named in the handler.
  assert.ok(!/transformers-cache|'models'/.test(h))
})

test('the retrieval service can drop its cached document vectors without touching model files', () => {
  const { createRetrievalService } = require('../lib/retrieval/index.cjs')
  let cleared = 0
  const cache = { get: () => undefined, set: () => {}, clear: () => { cleared += 1 } }
  const svc = createRetrievalService({ getStore: () => undefined, cache })
  assert.equal(typeof svc.clearCaches, 'function')
  svc.buildCorpus({ resume: 'Skills: JavaScript, Node.js and a long list of projects I built.', documents: [] })
  svc.clearCaches()
  assert.equal(cleared, 1)
  assert.equal(svc.getStatus().corpus?.passages ?? 0, 0)
})

// ---- the user-facing copy is honest about what is kept ------------------------------------------------------------

test('the Privacy tab and the guide say the downloaded AI model files are kept', () => {
  const panel = read('renderer', 'settings', 'PrivacySettingsPanel.jsx')
  const guide = read('docs', 'user-guide', '13-privacy-and-data.md')
  assert.match(panel, /downloaded AI model files/i)
  assert.ok(!/everything stored on this device/i.test(panel), 'no blanket promise left in the panel')
  assert.match(guide, /downloaded AI model files/i)
  assert.match(guide, /transformers-cache|models/i)
})
