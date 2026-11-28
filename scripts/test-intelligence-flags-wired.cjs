#!/usr/bin/env node
/**
 * Every Intelligence flag that Settings shows as a working toggle (implemented: true) must be read by code the app
 * actually loads. "Loads" means reachable from main/index.js through require() calls. A flag that only a library
 * nobody requires reads is a switch that does nothing, so it has to be shown as not available (implemented: false).
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const test = require('node:test')

const ROOT = path.join(__dirname, '..')
const { INTELLIGENCE_FLAGS } = require('../lib/intelligenceFlags.js')

function resolveRequire(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec)
  for (const cand of [base, `${base}.js`, `${base}.cjs`, `${base}.mjs`, path.join(base, 'index.js')]) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand
  }
  return null
}

function reachableFromMain() {
  const seen = new Set()
  const queue = [path.join(ROOT, 'main', 'index.js')]
  while (queue.length) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    if (!/\.(c?js|mjs)$/.test(file)) continue
    const src = fs.readFileSync(file, 'utf8')
    for (const m of src.matchAll(/require\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g)) {
      const next = resolveRequire(file, m[2])
      if (next && !seen.has(next)) queue.push(next)
    }
  }
  return seen
}

test('every implemented Intelligence flag is read by code that is loaded by the app', () => {
  const loaded = [...reachableFromMain()].filter(
    (f) => !/[\\/]lib[\\/](intelligenceFlags|store)\.js$/.test(f) && /\.(c?js|mjs)$/.test(f),
  )
  assert.ok(loaded.length > 20, `reachability walk found only ${loaded.length} files`)
  const sources = loaded.map((f) => fs.readFileSync(f, 'utf8'))

  const unread = []
  for (const flag of INTELLIGENCE_FLAGS.filter((f) => f.implemented)) {
    const reads = new RegExp(`\\bget\\(\\s*['"]${flag.storeKey}['"]`)
    if (!sources.some((src) => reads.test(src))) unread.push(flag.storeKey)
  }
  assert.deepEqual(unread, [], `flags shown as working but never read by loaded code: ${unread.join(', ')}`)
})

test('vector memory and reference-file vectors are implemented and loaded', () => {
  for (const id of ['vectorMemory', 'referenceVectorIndex']) {
    const flag = INTELLIGENCE_FLAGS.find((f) => f.id === id)
    assert.ok(flag, `${id} exists`)
    assert.equal(flag.implemented, true, `${id} is part of the ask path`)
  }
})
