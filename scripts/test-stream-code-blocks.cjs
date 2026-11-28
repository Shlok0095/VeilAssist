/**
 * Natively react-code reveal: snap through fence blocks (App lY / zu).
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { test } = require('node:test')

const ROOT = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
const load = () => import(pathToFileURL(path.join(ROOT, 'renderer', 'overlay', 'streamCodeBlocks.js')).href)

test('parseStreamBlocks splits prose and fences with offsets', async () => {
  const { parseStreamBlocks, countClosedFences } = await load()
  const text = '## Approach\nGo fast.\n\n```python\nx = 1\n```\n\nDone.'
  const blocks = parseStreamBlocks(text)
  assert.ok(blocks.some((b) => b.kind === 'prose'))
  assert.ok(blocks.some((b) => b.kind === 'fence' && b.closed && b.lang === 'python'))
  assert.equal(countClosedFences(blocks), 1)
})

test('unclosed fence spans to EOF; snap jumps reveal to block end', async () => {
  const { parseStreamBlocks, advanceRevealThroughFenceBlocks, snapRevealForCodeStream } = await load()
  const text = 'Intro\n```js\nconst a = 1\nconst b = 2\n'
  const blocks = parseStreamBlocks(text)
  const fence = blocks.find((b) => b.kind === 'fence')
  assert.equal(fence.closed, false)
  assert.equal(fence.end, text.length)

  // Cursor just inside the fence → snap to current end (all code received so far).
  const inside = fence.start + 3
  assert.equal(advanceRevealThroughFenceBlocks(blocks, inside, text.length), text.length)
  assert.equal(snapRevealForCodeStream(text, inside), text.length)

  // Still in prose → no snap.
  assert.equal(snapRevealForCodeStream(text, 2), 2)
})

test('panel applies snapRevealForCodeStream in the reveal tick', () => {
  const panel = read('renderer', 'overlay', 'components', 'ResponsePanel.jsx')
  assert.match(panel, /snapRevealForCodeStream/)
  assert.match(panel, /useLayoutEffect/)
  assert.doesNotMatch(
    panel,
    /Per-paint follow while a user-started answer streams/,
    'always-on thinking rAF follow removed',
  )
})
