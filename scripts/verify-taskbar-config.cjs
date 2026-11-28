// Copyright (c) 2026 VeilAssist. All rights reserved.
// Static guard for the Hide From Taskbar / Dock feature.
// Verifies main/index.js:
//   1. Every BrowserWindow is created with `skipTaskbar` in its options
//      (Windows/Linux create the taskbar button on FIRST show — constructor
//      flags are the only reliable way to suppress it).
//   2. Every window is also covered by a re-assert loop in applyTaskbarVisibility():
//      settings, global chat, launcher, meeting toast and quit-confirm are ALWAYS
//      hidden; consent and onboarding keep a taskbar button only during first-run
//      setup (so minimizing them cannot lose the user) and are hidden afterwards.
//      The overlay is handled on its own (it follows the Hide from taskbar setting).
// Usage: node scripts/verify-taskbar-config.cjs

const fs = require('fs')
const path = require('path')

const src = fs.readFileSync(path.join(__dirname, '..', 'main', 'index.js'), 'utf8')
const problems = []

const alwaysHidden = ['settingsWindow', 'globalChatWindow', 'launcherWindow', 'meetingToastWindow', 'quitConfirmWindow']
const firstRunAware = ['consentWindow', 'onboardingWindow']
const windowVars = ['overlayWindow', ...alwaysHidden, ...firstRunAware]

for (const v of windowVars) {
  const m = src.match(new RegExp(`${v}\\s*=\\s*new\\s+BrowserWindow\\(`))
  if (!m) {
    problems.push(`${v} creation site not found`)
    continue
  }
  const block = src.slice(m.index, m.index + 1800)
  const hasLiteral = /skipTaskbar\s*:/s.test(block)
  const hasWinOptsSpread = /\.\.\.winOpts/.test(block)
  if (!hasLiteral && !hasWinOptsSpread) {
    const line = src.slice(0, m.index).split('\n').length
    problems.push(`${v} (main/index.js:${line}) creation has no skipTaskbar option`)
  }
}

// winOpts shared by the overlay must itself carry skipTaskbar.
const winOpts = src.match(/const winOpts = \{[\s\S]*?\n  \}/)
if (winOpts && !/skipTaskbar\s*:/s.test(winOpts[0])) {
  problems.push('overlay winOpts object has no skipTaskbar option')
}

// applyTaskbarVisibility() has two re-assert loops after the overlay: the always-hidden one and the first-run-aware one.
const fnStart = src.indexOf('function applyTaskbarVisibility')
const loop1Start = src.indexOf('for (const w of [', fnStart)
const loop1End = src.indexOf('])', loop1Start)
const loop1 = src.slice(loop1Start, loop1End)
const loop1Body = src.slice(loop1End, loop1End + 220)
const loop2Start = src.indexOf('for (const w of [', loop1End)
const loop2End = src.indexOf('])', loop2Start)
const loop2 = src.slice(loop2Start, loop2End)
const loop2Body = src.slice(loop2End, loop2End + 220)
for (const v of alwaysHidden) {
  if (!loop1.includes(v)) problems.push(`applyTaskbarVisibility always-hidden loop does not cover ${v}`)
}
if (!/setSkipTaskbar\(true\)/.test(loop1Body)) problems.push('the always-hidden loop must call setSkipTaskbar(true)')
for (const v of firstRunAware) {
  if (!loop2.includes(v)) problems.push(`applyTaskbarVisibility first-run loop does not cover ${v}`)
}
if (!/setSkipTaskbar\(!firstRun\)/.test(loop2Body)) problems.push('the first-run loop must call setSkipTaskbar(!firstRun) so setup windows are hidden once setup is done')
for (const v of [...alwaysHidden, ...firstRunAware]) {
  if (loop1.includes(v) && firstRunAware.includes(v)) problems.push(`${v} must not be in the always-hidden loop`)
}
if (loop1.includes('overlayWindow') || loop2.includes('overlayWindow')) problems.push('applyTaskbarVisibility loops must NOT contain overlayWindow')

if (problems.length) {
  console.error('[verify-taskbar] FAIL')
  for (const p of problems) console.error('  ✗', p)
  process.exit(1)
}
console.log(`[verify-taskbar] OK — ${windowVars.length} windows: constructor skipTaskbar + re-assert loop coverage`)
