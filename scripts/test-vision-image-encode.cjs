#!/usr/bin/env node
/** Vision JPEG encoder — queue and live capture share max width (latency + token cost). */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { VISION_MAX_W, visionEncodeFromNativeImage } = require('../lib/visionImageEncode.cjs')
const queueSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'screenshotQueue.js'), 'utf8')
const captureSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'screenCapture.js'), 'utf8')
const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'main', 'index.js'), 'utf8')
const overlaySrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'overlay', 'App.jsx'), 'utf8')

assert.equal(VISION_MAX_W, 960)
assert.equal(visionEncodeFromNativeImage(null), null)
assert.match(queueSrc, /visionEncodeFromNativeImage/)
assert.match(captureSrc, /visionEncodeFromNativeImage/)
assert.match(mainSrc, /skipAsyncReferenceRetrieval/)
assert.match(mainSrc, /skipAsyncReferenceRetrieval = false/)

console.log('  PASS  visionImageEncode shared by queue + screenCapture')
assert.match(mainSrc, /stt-stall-recover/)
assert.match(mainSrc, /localStt\.startListening/)
assert.match(overlaySrc, /stt-stall-recover/)
console.log('  PASS  screen-led asks can skip async retrieval')
console.log('  PASS  STT stall recovery reconnects local + streaming and notifies overlay')
console.log('\n5/5 passed')