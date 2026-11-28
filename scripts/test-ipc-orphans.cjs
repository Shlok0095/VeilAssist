// Copyright (c) 2026 VeilAssist. All rights reserved.
// No dangling IPC: the retired 'context-index-update' is gone everywhere, every event the page may listen to is really
// sent by the main process, and every event a renderer listens to is allowed by the preload.
//
//   node --test scripts/test-ipc-orphans.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')
const SKIP = new Set(['node_modules', 'out', 'dist', '.cache'])
const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (SKIP.has(e.name) ? [] : walk(path.join(dir, e.name))) : [path.join(dir, e.name)],
  )

const preload = read('preload.js')
const onChannels = [...preload.slice(preload.indexOf('const ON_CHANNELS'), preload.indexOf('let verboseLogging')).matchAll(/'([^']+)'/g)].map((m) => m[1])

test('sanity: the preload listen list is parsed', () => {
  assert.ok(onChannels.length >= 30, `parsed ${onChannels.length} channels`)
  assert.ok(onChannels.includes('ai-token') && onChannels.includes('screenshot:queued'))
  assert.ok(onChannels.includes('screenshot:capture-phase'))
})

test("'context-index-update' is gone: not allowlisted, not sent by main, not listened to by Settings", () => {
  assert.ok(!onChannels.includes('context-index-update'), 'removed from the preload ON_CHANNELS list')
  assert.ok(!preload.includes('context-index-update'), 'not mentioned anywhere in the preload')
  for (const file of [...walk(path.join(root, 'main')), ...walk(path.join(root, 'lib')), ...walk(path.join(root, 'renderer'))].filter((f) => /\.(c?jsx?|mjs)$/.test(f))) {
    assert.ok(!fs.readFileSync(file, 'utf8').includes('context-index-update'), `${path.relative(root, file)} must not use it`)
  }
})

test('Settings still listens for the active-mode push and cleans it up on unmount', () => {
  const app = read('renderer', 'settings', 'App.jsx')
  assert.match(app, /ipc\.on\('context-prompt-update', onPrompt\)/)
  assert.match(app, /ipc\.removeAllListeners\('context-prompt-update'\)/)
  assert.ok(onChannels.includes('context-prompt-update'))
})

test('the indexing spinner in Settings is still cleared by its own request (it never depended on the removed event)', () => {
  const app = read('renderer', 'settings', 'App.jsx')
  assert.match(app, /const withIndexing = async \(fn\) => \{\s*setContextIndexing\(true\)\s*try \{\s*await fn\(\)\s*\} finally \{\s*setContextIndexing\(false\)/)
})

test('every event the page may listen to has a sender in the main process or lib/', () => {
  const sources = [...walk(path.join(root, 'main')), ...walk(path.join(root, 'lib'))]
    .filter((f) => /\.(c?js|mjs)$/.test(f))
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n')
  const orphans = onChannels.filter((c) => !sources.includes(`'${c}'`))
  assert.deepEqual(orphans, [], `allowlisted events nothing ever sends: ${orphans.join(', ')}`)
})

test('every event a renderer listens to is allowed by the preload (a blocked listener would silently never fire)', () => {
  const offenders = []
  for (const file of walk(path.join(root, 'renderer')).filter((f) => /\.(jsx?|mjs)$/.test(f))) {
    const src = fs.readFileSync(file, 'utf8')
    for (const m of src.matchAll(/\b(?:ipc|api|shadowAPI|raw)\??\.(?:on|removeAllListeners)\(\s*'([^']+)'/g)) {
      if (!onChannels.includes(m[1])) offenders.push(`${m[1]} in ${path.relative(root, file)}`)
    }
  }
  assert.deepEqual(offenders, [])
})
