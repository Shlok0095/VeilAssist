#!/usr/bin/env node
// Multi-display selective selection detection (Natively isMultiDisplaySelection).

const assert = require('node:assert/strict')
const test = require('node:test')
const path = require('node:path')

const { isMultiDisplaySelection } = require('../lib/selectiveCaptureStitch.cjs')

const DUAL = [
  { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
  { id: 2, bounds: { x: 1920, y: 0, width: 1920, height: 1080 } },
]

test('isMultiDisplaySelection detects span across two monitors', () => {
  assert.equal(
    isMultiDisplaySelection({ x: 1800, y: 100, width: 400, height: 300 }, DUAL),
    true,
  )
})

test('isMultiDisplaySelection is false for single-monitor rect', () => {
  assert.equal(isMultiDisplaySelection({ x: 100, y: 100, width: 400, height: 300 }, DUAL), false)
})

test('isMultiDisplaySelection is false with one display', () => {
  assert.equal(
    isMultiDisplaySelection({ x: 0, y: 0, width: 500, height: 500 }, [DUAL[0]]),
    false,
  )
})

test('takeSelectiveScreenshot wires stitch on win32/darwin', () => {
  const fs = require('fs')
  const main = fs.readFileSync(path.join(__dirname, '..', 'lib', 'screenshotQueue.js'), 'utf8')
  assert.match(main, /isMultiDisplaySelection/)
  assert.match(main, /captureStitchedDesktopArea/)
})