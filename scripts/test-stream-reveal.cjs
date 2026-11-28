/**
 * Natively-aligned stream reveal: pacing, HTML paint, mode switch, panel wiring.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { test } = require('node:test')

const ROOT = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
const load = () => import(pathToFileURL(path.join(ROOT, 'renderer', 'overlay', 'streamReveal.js')).href)

test('reveal buffers briefly then advances ~400 chars/sec with punctuation pauses', async () => {
  const {
    createRevealState,
    stepReveal,
    REVEAL_BUFFER_MS,
    REVEAL_CHARS_PER_SEC,
    REVEAL_SENTENCE_PAUSE_MS,
  } = await load()
  assert.equal(REVEAL_CHARS_PER_SEC, 400)
  assert.equal(REVEAL_BUFFER_MS, 80)

  const short = 'Hi there' // under REVEAL_BUFFER_CHARS so only time opens the buffer
  const st = createRevealState()
  stepReveal(st, short, 0, 16)
  assert.equal(st.revealedLen, 0, 'still buffering')
  stepReveal(st, short, REVEAL_BUFFER_MS, 16)
  assert.ok(st.revealedLen > 0, 'buffer elapsed')
  assert.ok(st.revealedLen <= short.length)

  const text = 'Hello world. More text here to reveal.'

  const reduced = createRevealState()
  stepReveal(reduced, text, 0, 16, { reducedMotion: true })
  assert.equal(reduced.revealedLen, text.length)

  const pause = createRevealState()
  pause.buffering = false
  pause.bufferStartMs = 0
  // Force enough budget to cross the period.
  pause.charBudget = 20
  stepReveal(pause, 'Hi. There', 1000, 0)
  assert.ok(pause.revealedLen >= 3)
  assert.equal(pause.pauseUntilMs, 1000 + REVEAL_SENTENCE_PAUSE_MS)
})

test('clampRevealEnd does not end mid-word or on dangling markdown runs', async () => {
  const { clampRevealEnd } = await load()
  assert.equal(clampRevealEnd('abcdef', 4, 0), 4)
  assert.equal(clampRevealEnd('hello world', 8, 0), 6, 'snap before world')
  assert.equal(clampRevealEnd('say **bold', 6, 0), 4, 'drop dangling **')
  assert.equal(clampRevealEnd('say **bold', 8, 0), 6, 'snap to start of bold')
})

test('formatStreamRevealHtml escapes and light-formats; mode flips on fence', async () => {
  const { formatStreamRevealHtml, streamRevealModeFor } = await load()
  const html = formatStreamRevealHtml('Use **bold** and `code` <script>')
  assert.match(html, /<strong>bold<\/strong>/)
  assert.match(html, /<code>code<\/code>/)
  assert.match(html, /&lt;script&gt;/)
  assert.equal(streamRevealModeFor('plain'), 'imperative')
  assert.equal(streamRevealModeFor('before\n```js\nx'), 'react-code')
  assert.equal(streamRevealModeFor('x', 'react-code'), 'react-code')
})

test('panel wires Thinking + reveal paint + follow-on-paint; react-code for fences', () => {
  const panel = read('renderer', 'overlay', 'components', 'ResponsePanel.jsx')
  const css = read('renderer', 'overlay', 'index.css')
  assert.match(panel, /from '\.\.\/streamReveal\.js'/)
  assert.match(panel, /crystal-thinking-label/)
  assert.match(panel, /Thinking/)
  assert.match(panel, /formatStreamRevealHtml/)
  assert.match(panel, /stepReveal/)
  assert.match(panel, /streamRevealModeFor/)
  assert.match(panel, /paintRef\.current\.innerHTML/)
  assert.match(panel, /onGrow\?\.\(\)/)
  assert.match(panel, /data-stream-mode=\{mode\}/)
  assert.match(panel, /react-code/)
  assert.match(panel, /<MarkdownNodes nodes=\{codeNodes\}/)
  assert.doesNotMatch(panel, /function GeneratingAnswerChip/)
  assert.doesNotMatch(panel, /function ComposingShell/)
  assert.match(css, /\.crystal-thinking-label/)
  assert.match(css, /\.crystal-stream-answer/)
})
