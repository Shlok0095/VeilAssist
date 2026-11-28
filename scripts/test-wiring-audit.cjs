// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * Wiring audit: every `thing.member` that main/index.js uses on a lib module (or on an object a lib factory returns)
 * must actually be defined in that module's source. A member that is called but not defined throws at runtime, and most
 * call sites sit in try/catch, so the feature just silently does nothing (this is how a missing `takePendingPreview`
 * made Ctrl+Shift+Enter drop its screenshot while every unit test stayed green).
 *
 * Also checks the IPC contract: every channel the overlay / settings / aux renderers `invoke` or `send` has a handler in
 * main, and every named hotkey action has a registered handler.
 *
 *   node scripts/test-wiring-audit.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const ROOT = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
const main = read('main', 'index.js')

function test(name, fn) {
  try {
    fn()
    console.log(`  PASS  ${name}`)
  } catch (e) {
    console.log(`  FAIL  ${name}\n        ${String(e.message).split('\n').join('\n        ')}`)
    process.exitCode = 1
  }
}

function resolveLib(rel) {
  const base = path.resolve(ROOT, 'main', rel)
  for (const ext of ['', '.js', '.cjs', '.mjs', '/index.js']) {
    const p = base + ext
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p
  }
  return null
}

// binding -> source file
const moduleBindings = new Map() // `const X = require('../lib/x')`
const factoryNames = new Map() // `const { createX } = require('../lib/x')` : createX -> file
for (const m of main.matchAll(/const\s+(\w+)\s*=\s*require\('(\.\.?\/[^']+)'\)/g)) {
  const file = resolveLib(m[2])
  if (file) moduleBindings.set(m[1], file)
}
for (const m of main.matchAll(/const\s*\{([^}]+)\}\s*=\s*require\('(\.\.?\/[^']+)'\)/g)) {
  const file = resolveLib(m[2])
  if (!file) continue
  for (const part of m[1].split(',')) {
    const name = part.split(':').pop().trim()
    if (name) factoryNames.set(name, file)
  }
}
const objectBindings = new Map() // `const X = createX(...)` : X -> file
for (const m of main.matchAll(/^(?:const|let)\s+(\w+)\s*=\s*(?:await\s+)?(\w+)\(/gm)) {
  if (factoryNames.has(m[2]) && /^create|^make|^build|^init/.test(m[2])) objectBindings.set(m[1], factoryNames.get(m[2]))
}

const isWord = (src, name) => new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(src)

function membersUsed(binding) {
  const out = new Set()
  // Not after a quote or slash (a file name like 'overlayGeometry.cjs'), not a file extension.
  for (const m of main.matchAll(new RegExp(`(?<![\\w$.'"/\`-])${binding}\\??\\.(\\w+)`, 'g'))) {
    if (!/^(?:c?js|mjs|json|png|ico)$/.test(m[1])) out.add(m[1])
  }
  return out
}

/** A facade like lib/localStt/index.js re-exports its siblings: look at every file in that folder. */
function sourceFor(file) {
  let src = fs.readFileSync(file, 'utf8')
  if (/^index\.c?js$/.test(path.basename(file))) {
    for (const sib of fs.readdirSync(path.dirname(file))) {
      if (/\.(c?js)$/.test(sib)) src += `\n${fs.readFileSync(path.join(path.dirname(file), sib), 'utf8')}`
    }
  }
  return src
}

const SKIP_BINDING = new Set(['payload']) // a local variable elsewhere in main, not the factory result
const SKIP_MEMBER = new Set(['length', 'prototype', 'then', 'catch', 'finally', 'default', 'call', 'apply', 'bind', 'constructor'])

test('every member main/index.js uses on a lib module is defined in that module', () => {
  const missing = []
  for (const [binding, file] of [...moduleBindings, ...objectBindings]) {
    if (/node_modules/.test(file) || SKIP_BINDING.has(binding)) continue
    const src = sourceFor(file)
    for (const member of membersUsed(binding)) {
      if (SKIP_MEMBER.has(member)) continue
      if (!isWord(src, member)) missing.push(`${binding}.${member}  (${path.relative(ROOT, file)})`)
    }
  }
  assert.deepEqual(missing, [], `used in main/index.js but not defined in the module:\n${missing.join('\n')}`)
})

test('every module-level binding a lib module exports under a name main destructures really exists', () => {
  const missing = []
  for (const m of main.matchAll(/const\s*\{([^}]+)\}\s*=\s*require\('(\.\.?\/[^']+)'\)/g)) {
    const file = resolveLib(m[2])
    if (!file || /node_modules/.test(file)) continue
    const src = fs.readFileSync(file, 'utf8')
    for (const part of m[1].split(',')) {
      const name = part.split(':')[0].trim()
      if (name && !isWord(src, name)) missing.push(`${name}  (${path.relative(ROOT, file)})`)
    }
  }
  assert.deepEqual(missing, [], `destructured from a module that does not define it:\n${missing.join('\n')}`)
})

// ── IPC contract ──────────────────────────────────────────────────────────────────────────────────
const handled = new Set()
for (const m of main.matchAll(/ipcMain\.(?:handle|on|once)\(\s*'([^']+)'/g)) handled.add(m[1])
for (const m of main.matchAll(/ipcMain\.(?:handle|on|once)\(\s*`([^`$]+)`/g)) handled.add(m[1])

function rendererChannels(dir) {
  const out = new Map()
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.(jsx?|cjs|mjs)$/.test(e.name)) {
        const src = fs.readFileSync(p, 'utf8')
        for (const m of src.matchAll(/\b(?:ipc|ipcRenderer|window\.electron(?:API)?)\??\.(?:invoke|send)\(\s*'([^']+)'/g)) {
          if (!out.has(m[1])) out.set(m[1], path.relative(ROOT, p))
        }
      }
    }
  }
  walk(path.join(ROOT, dir))
  return out
}

test('every IPC channel the overlay, aux window and settings call has a handler in main', () => {
  const missing = []
  for (const dir of ['renderer/overlay', 'renderer/overlay-aux', 'renderer/settings']) {
    for (const [channel, file] of rendererChannels(dir)) {
      if (!handled.has(channel)) missing.push(`${channel}  (${file})`)
    }
  }
  assert.deepEqual(missing, [], `no ipcMain handler for:\n${missing.join('\n')}`)
})

test('every hotkey action has a handler registered in setupHotkeys', () => {
  const hk = read('lib', 'hotkeys.js')
  const defaults = hk.slice(hk.indexOf('const DEFAULT_HOTKEYS = {'), hk.indexOf('}', hk.indexOf('const DEFAULT_HOTKEYS = {')))
  const actions = [...defaults.matchAll(/^\s{2}(\w+):\s*'/gm)].map((m) => m[1])
  assert.ok(actions.length > 15, 'parsed the default hotkeys')
  const registered = new Set([...main.matchAll(/hotkeys\.register\('(\w+)'/g)].map((m) => m[1]))
  assert.deepEqual(actions.filter((a) => !registered.has(a)), [], 'actions with no handler')
})

