#!/usr/bin/env node
/**
 * "What to answer" with a screenshot waiting in the queue must ask about the screenshot ("What should I say about
 * this?"), not about "the most recent question" (which made the model say there was nothing to answer).
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const test = require('node:test')
const { pathToFileURL } = require('url')

const ROOT = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n')

test('the What to answer chip has a screenshot-aware prompt that is used only when a screenshot is queued', async () => {
  const { ACTION_CHIP_PRESETS, promptForChip } = await import(pathToFileURL(path.join(ROOT, 'renderer', 'overlay', 'actionChipPresets.js')).href)
  const chip = ACTION_CHIP_PRESETS.find((c) => c.id === 'whatToSay')
  assert.ok(chip && chip.screenPrompt, 'whatToSay has a screenPrompt')
  assert.match(chip.screenPrompt, /What should I say about this\?/)
  assert.match(chip.screenPrompt, /attached screenshot/)
  assert.equal(promptForChip(chip, true), chip.screenPrompt)
  assert.equal(promptForChip(chip, false), chip.prompt)
  assert.match(chip.prompt, /most recent question/, 'no screenshot: the original prompt is unchanged')
  // chips without a screen version never change
  const clarify = ACTION_CHIP_PRESETS.find((c) => c.id === 'clarify')
  assert.equal(promptForChip(clarify, true), clarify.prompt)
  assert.equal(promptForChip(null, true), '')
})

test('the overlay tracks the queue and sends the screenshot-aware prompt', () => {
  const app = read('renderer', 'overlay', 'App.jsx')
  assert.match(app, /import \{ ACTION_CHIP_PRESETS, promptForChip \} from '\.\/actionChipPresets'/)
  // The queue count comes from the shared queue store (alive while the panel is collapsed), not from the strip's state.
  assert.match(app, /subscribeQueue\(\(\) => \{/)
  assert.match(app, /queuedShotsRef\.current = count/)
  assert.match(app, /snap\.phase === 'capturing' \|\| count > lastCount\)\) openPanel\(\)/, 'a capture opens the panel')
  assert.match(app, /handleAsk\(promptForChip\(chip, queuedShotsRef\.current > 0\)/)
  // the chip still asks queue-first with vision on
  assert.match(app, /screenPolicy: 'queue',\s*visionAsk: true/)
})
