#!/usr/bin/env node
/**
 * Files the app loads by path from the project root must be listed in package.json "build.files" (or extraResources),
 * or they are missing from the installed app. A dev run cannot see this: the file is on disk next to the code.
 * Found by launching a packaged build: preload-cropper.cjs was not packaged, so Ctrl+Shift+H could not open its window.
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const test = require('node:test')

const ROOT = path.join(__dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const files = pkg.build.files || []

function sourceFiles(dir, out = []) {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name)
    if (e.isDirectory()) sourceFiles(rel, out)
    else if (/\.(c?js|mjs)$/.test(e.name)) out.push(rel)
  }
  return out
}

test('every root-level file the app loads by path is packaged', () => {
  const rootFiles = new Set()
  for (const rel of [...sourceFiles('main'), ...sourceFiles('lib')]) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
    // path.join(__dirname, '..', 'file.ext')  (one level up from main/ or lib/ is the project root)
    for (const m of src.matchAll(/path\.join\(__dirname,\s*'\.\.',\s*'([^'/\\]+\.[A-Za-z0-9]+)'\)/g)) rootFiles.add(m[1])
  }
  assert.ok(rootFiles.has('preload.js') && rootFiles.has('preload-cropper.cjs'), `scan found ${[...rootFiles].join(', ')}`)
  const extra = JSON.stringify(pkg.build.extraResources || [])
  const missing = [...rootFiles].filter((f) => !files.includes(f) && !extra.includes(f))
  assert.deepEqual(missing, [], `loaded by path but not packaged: ${missing.join(', ')}`)
})

test('every preload script in the project root is packaged', () => {
  const preloads = fs.readdirSync(ROOT).filter((n) => /^preload.*\.(c?js)$/.test(n))
  assert.ok(preloads.length >= 3, `found ${preloads.join(', ')}`)
  const missing = preloads.filter((n) => !files.includes(n))
  assert.deepEqual(missing, [], `preload scripts not in build.files: ${missing.join(', ')}`)
})
