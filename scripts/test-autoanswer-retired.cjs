#!/usr/bin/env node
/**
 * Auto Answer enablement contract (replaces the old "permanently retired" suite).
 * Keeps hotkey retirement + transcript consume checks; asserts Auto Answer is wired again.
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')

let failed = 0
function check(name, cond, detail = '') {
  if (cond) {
    console.log(`  PASS  ${name}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

console.log('\n── Auto Answer enablement ──\n')

const hotkeys = read('lib', 'hotkeys.js')
const store = read('lib', 'store.js')
const settingsConsts = read('renderer', 'settings', 'settingsConstants.js')
const main = read('main', 'index.js')
const overlay = read('renderer', 'overlay', 'App.jsx')
const display = read('renderer', 'settings', 'DisplaySettingsPanel.jsx')
const settingsApp = read('renderer', 'settings', 'App.jsx')
const preload = read('preload.js')

check('hotkeys: no toggleAutoAnswer binding', !/toggleAutoAnswer:\s*'/.test(hotkeys))
check('store defaults: no toggleAutoAnswer default', !/toggleAutoAnswer:\s*'CommandOrControl\+Shift\+X'/.test(store))
check('store: migrateDropToggleAutoAnswerHotkey present', /migrateDropToggleAutoAnswerHotkey/.test(store))
check('store: assistAutoTrigger default false', /assistAutoTrigger:\s*\{\s*type:\s*'boolean',\s*default:\s*false/.test(store))
check('settingsConstants: no toggleAutoAnswer action', !/toggleAutoAnswer/.test(settingsConsts))
check('main: no toggleAutoAnswer register', !/hotkeys\.register\('toggleAutoAnswer'/.test(main))
check('main: set-store persists assistAutoTrigger truthy', /key === 'assistAutoTrigger'[\s\S]{0,220}store\.set\('assistAutoTrigger',\s*v\)/.test(main))
check('main: Simple Auto Answer runtime wired', /createSimpleAutoAnswerRuntime/.test(main))
check('main: auto-answer:ingest handler', /auto-answer:ingest/.test(main))
check('main: auto-answer-dispatch send', /auto-answer-dispatch/.test(main))
check('preload: auto-answer ingest/endpoint allowed', /auto-answer:ingest/.test(preload) && /auto-answer:endpoint/.test(preload))
check('preload: auto-answer-dispatch listen allowed', /auto-answer-dispatch/.test(preload))

check('DisplaySettingsPanel: Auto Answer card', /Auto Answer/.test(display) && /assistAutoTriggerUi/.test(display))
check('DisplaySettingsPanel: Question detection UI', /Question detection/.test(display))
check('settings App: applyAssistAutoTrigger', /applyAssistAutoTrigger/.test(settingsApp))

check('overlay: accepts opts.auto === true', /const isAuto = opts\.auto === true/.test(overlay) && !/if \(opts\.auto === true\) return/.test(overlay))
check('overlay: loads assistAutoTrigger from store', /assistAutoTriggerRef\.current = v === true/.test(overlay))
check('overlay: listens for auto-answer-dispatch', /auto-answer-dispatch/.test(overlay))
check('overlay: forwards interviewer finals to auto-answer:ingest', /auto-answer:ingest/.test(overlay))
check('overlay: SPEECH_STABILITY_MS = 900', /SPEECH_STABILITY_MS = 900/.test(overlay))
check('overlay: consumes the speech the manual ask used after it succeeds', /askResult\?\.ok === true && isManualAsk && consumesTranscriptSnapshot\) \{\s*consumeRollingSpeechIds\(snapshotSegmentIds\)/.test(overlay))

if (failed) {
  console.log(`\n${failed} check(s) failed\n`)
  process.exit(1)
}
console.log('\nAll Auto Answer enablement checks passed.\n')
