#!/usr/bin/env node
/**
 * Settings text goes through polishCopy(), which turns a dash into a sentence break. A sentence must then start with a
 * capital letter, or the page shows things like "Android screen mirror. kept on your LAN." (a real bug that shipped).
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const test = require('node:test')
const { pathToFileURL } = require('url')

const DIR = path.join(__dirname, '..', 'renderer', 'settings')

test('polishCopy capitalises the word after a dash', async () => {
  const { polishCopy } = await import(pathToFileURL(path.join(DIR, 'settingsCopy.js')).href)
  assert.equal(polishCopy('Screen mirror — kept on your LAN.'), 'Screen mirror. Kept on your LAN.')
  assert.equal(polishCopy('Local only — no URL needed'), 'Local only. No URL needed')
  assert.equal(polishCopy('One line'), 'One line')
})

test('no description or hint in Settings renders a sentence that starts in lowercase', async () => {
  const { polishCopy } = await import(pathToFileURL(path.join(DIR, 'settingsCopy.js')).href)
  const bad = []
  for (const name of fs.readdirSync(DIR).filter((n) => n.endsWith('.jsx'))) {
    const src = fs.readFileSync(path.join(DIR, name), 'utf8')
    for (const m of src.matchAll(/\b(description|hint|reason)="([^"{}]+)"/g)) {
      const shown = polishCopy(m[2])
      for (const hit of shown.matchAll(/(\b[\w/]+)\.\s+([a-z]\w*)/g)) {
        if (/^(e\.g|i\.e|vs|etc|approx)$/i.test(hit[1])) continue
        bad.push(`${name}: "${shown.slice(0, 90)}"`)
        break
      }
    }
  }
  assert.deepEqual(bad, [], `lowercase sentence starts:\n${bad.join('\n')}`)
})
