#!/usr/bin/env node
/**
 * Visible-mode Ask capture must NOT hide/opacity-blink the overlay.
 * Stealth and Visible both exclude via contentProtection for the snap.
 */
const fs = require('fs')
const path = require('path')

const main = fs.readFileSync(path.join(__dirname, '..', 'main', 'index.js'), 'utf8')

let failed = 0
function check(name, cond) {
  if (cond) console.log(`  PASS  ${name}`)
  else {
    failed += 1
    console.log(`  FAIL  ${name}`)
  }
}

console.log('\n── Capture no-blink (visible + stealth) ──\n')

const wrapperStart = main.indexOf('async function withOverlayExcludedFromScreenCapture')
check('withOverlayExcludedFromScreenCapture exists', wrapperStart >= 0)
const vanishedStart = main.indexOf('async function withOverlayVanishedForCrop', wrapperStart)
const wrapperEnd =
  vanishedStart > wrapperStart ? vanishedStart : main.indexOf('\nfunction showOverlay()', wrapperStart)
const wrapper = main.slice(wrapperStart, wrapperEnd > wrapperStart ? wrapperEnd : wrapperStart + 1600)

check('stealth path still uses content protection in place', /stealthOn[\s\S]{0,200}applyOverlayContentProtection\(true\)/.test(wrapper))
check('visible path arms setContentProtection(true) temporarily', /setContentProtection\(true\)/.test(wrapper) && /armedTempProtection/.test(wrapper))
check('visible path restores protection to stealth state after snap', /setContentProtection\(want\)/.test(wrapper) || /applyOverlayContentProtection\(true\)/.test(wrapper))
check('visible path does NOT call hideOverlayForCapture', !/hideOverlayForCapture\(/.test(wrapper))
check('visible path does NOT presentOverlayWindow restore flash', !/presentOverlayWindow/.test(wrapper))
check('visible path does NOT setOpacity(0) for capture blink', !/setOpacity\(0\)/.test(wrapper))

// hideOverlayForCapture may still exist for other callers — ensure capture wrapper is the screen path
check('screenCapture uses withOverlayExcludedFromScreenCapture', /setOverlayCaptureWrapper\(withOverlayExcludedFromScreenCapture\)/.test(main))
check(
  'Ctrl+H queue uses no-blink capture wrapper (through the shared capture session)',
  /async function captureFullScreenToQueue[\s\S]{0,700}withOverlayExcludedFromScreenCapture\(async/.test(main) &&
    /hotkeys\.register\('captureScreenshot'[\s\S]{0,300}captureFullScreenToQueue\(\)/.test(main),
)
check('selective capture paths hide overlay (crop UX)', /withOverlayVanishedForCrop/.test(main))
check(
  'Ctrl+Shift+Enter passes a full-screen frame into the ask (not the queue)',
  /askAINoScreen[\s\S]{0,900}captureDirectAskFrame/.test(main) &&
    !/askAINoScreen[\s\S]{0,900}captureSelectiveRegionToQueue/.test(main) &&
    !/askAINoScreen[\s\S]{0,900}emitScreenshotQueuedToOverlay/.test(main),
)
check('Ctrl+Enter process path does not pre-capture', /hotkeys\.register\('askAI'[\s\S]{0,280}sendToOverlay\('trigger-ask-ai'\)/.test(main) && !/hotkeys\.register\('askAI'[\s\S]{0,280}setPendingVision/.test(main))

const comment = main.slice(main.indexOf('Overlay content protection follows stealth'), main.indexOf('Overlay content protection follows stealth') + 500)
check('docs say both modes avoid hide/show blink', /no hide\/show blink/.test(comment) || /both modes exclude/.test(comment))

if (failed) {
  console.log(`\n${failed} check(s) failed\n`)
  process.exit(1)
}
console.log('\nCapture no-blink checks passed.\n')
