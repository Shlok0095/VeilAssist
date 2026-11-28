// Copyright (c) 2026 VeilAssist. All rights reserved.
// Connectors + Gmail wiring: IPC contract, what the window may and may not send, store registration of every
// credential, and that nothing logs a secret.
//
//   node --test scripts/test-connectors-wiring.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8')
const main = read('main', 'index.js')
const preload = read('preload.js')
const store = read('lib', 'store.js')
const connectors = require('../lib/connectors/index.cjs')
const gmail = require('../lib/googleGmail.js')

const CHANNELS = [
  'connectors:get-catalog',
  'connectors:get-status',
  'connectors:save',
  'connectors:remove',
  'connectors:test',
  'connectors:send',
  'gmail:get-status',
  'gmail:connect',
  'gmail:cancel-connect',
  'gmail:disconnect',
]

test('every connector / Gmail channel is allowed by the preload and handled in main', () => {
  for (const ch of CHANNELS) {
    assert.ok(preload.includes(`'${ch}'`), `${ch} in the preload allowlist`)
    assert.match(main, new RegExp(`ipcMain\\.handle\\('${ch}'`), `${ch} handled in main`)
  }
})

test('a send names a saved meeting by id: the recap is built from the stored copy, never from window input', () => {
  const handler = main.slice(main.indexOf("ipcMain.handle('connectors:send'"), main.indexOf("ipcMain.handle('gmail:get-status'"))
  assert.match(handler, /meetingSessions\.get\(typeof p\?\.sessionId === 'string' \? p\.sessionId : ''\)/)
  assert.match(handler, /if \(!session\) return \{ ok: false/)
  assert.doesNotMatch(handler, /p\?\.session\b|payload\.session\b|session: p\b/, 'the session object is never taken from the payload')
  assert.match(handler, /includeTranscript: p\?\.includeTranscript === true/, 'the transcript is opt-in, strictly true')
  assert.match(handler, /\.slice\(0, 50\)/, 'recipient list is capped before it reaches the service')
})

test('save/remove/test only pass checked, size-limited input', () => {
  assert.match(main, /const connectorIdOf = \(v\) => \(typeof v === 'string' && v\.length <= 32 \? v : ''\)/)
  assert.match(main, /val\.length <= 4096/)
  assert.match(main, /Object\.entries\(v\)\.slice\(0, 10\)/)
  assert.match(main, /ipcMain\.handle\('connectors:save', \(_, p\) => connectorsService\.save\(connectorIdOf\(p\?\.id\), connectorFieldsOf\(p\?\.fields\)\)\)/)
})

test('connector status never carries a secret: get-status returns only the service status and the Gmail sign-in status', () => {
  assert.match(main, /ipcMain\.handle\('connectors:get-status', \(\) => \(\{ connectors: connectorsService\.getStatus\(\), gmail: googleGmail\.getStatus\(\) \}\)\)/)
})

test('Gmail sign-in errors shown to the user are only the fixed sentences', () => {
  assert.match(main, /e instanceof GmailAuthError \? e\.message : 'Google sign-in failed\. Try again\.'/)
})

test('the connectors read credentials only through the store getter and the Gmail bridge', () => {
  assert.match(main, /createConnectorsService\(\{\s*getStore: \(k\) => store\.get\(k\),\s*setStore: \(k, v\) => store\.set\(k, v\),\s*googleGmail: googleGmail\.bridge,\s*\}\)/)
  assert.match(main, /createGoogleGmail\(\{\s*storeGet: \(k\) => store\.get\(k\),\s*storeSet: \(k, v\) => store\.set\(k, v\),\s*openExternal: \(url\) => shell\.openExternal\(url\),\s*\}\)/)
  assert.doesNotMatch(main, /baseUrls/, 'the test-only base URL override is not reachable from main')
})

test('store: every connector and Gmail key exists in the schema; every credential is encrypted at rest and so hidden from the window', () => {
  const encrypted = store.slice(store.indexOf('const ENCRYPTED_KEYS = ['), store.indexOf(']', store.indexOf('const ENCRYPTED_KEYS = [')))
  for (const key of [...connectors.CONNECTOR_STORE_KEYS, ...gmail.GMAIL_STORE_KEYS]) {
    assert.match(store, new RegExp(`\\n  ${key}: \\{ type: '(string|number|object)'`), `${key} in the schema`)
  }
  for (const key of [...connectors.CONNECTOR_SECRET_KEYS, ...gmail.GMAIL_SECRET_KEYS]) {
    assert.ok(encrypted.includes(`'${key}'`), `${key} is encrypted`)
  }
  // the generic window handlers hide every encrypted key
  assert.match(main, /if \(ENCRYPTED_KEYS\.includes\(String\(key \|\| ''\)\)\) return ''/)
  assert.match(main, /for \(const k of store\.ENCRYPTED_KEYS\) \{\s*if \(all\[k\]\) all\[k\] = '••••configured'/)
  // none of the secrets is something the Settings window is asked to read back
  assert.ok(connectors.CONNECTOR_SECRET_KEYS.length >= 6)
})

test('no log line mentions a connector credential', () => {
  const lines = main.match(/console\.(?:log|warn|error)\([^\n]*(?:connector|gmail|webhook)[^\n]*/gi) || []
  for (const line of lines) assert.doesNotMatch(line, /token|secret|webhook|apiKey|Key\b/i, line)
  for (const file of ['lib/connectors/index.cjs', 'lib/googleGmail.js']) assert.doesNotMatch(read(...file.split('/')), /console\./, `${file} never logs`)
})

test('the service modules do not depend on Electron, so they run (and are tested) in plain Node', () => {
  for (const f of ['lib/googleGmail.js', 'lib/googleOAuthClient.cjs', 'lib/connectors/index.cjs']) {
    assert.doesNotMatch(read(...f.split('/')), /require\(['"]electron['"]\)/, f)
  }
})

test('Google Calendar still reads its client through the shared lookup (the Gmail sign-in uses the same client)', () => {
  assert.match(read('lib', 'googleCalendar.js'), /const \{ resolveOAuthClientConfig \} = require\('\.\/googleOAuthClient\.cjs'\)/)
})

// ---------- automatic sending ----------

const RULE_CHANNELS = ['connectors:rules:list', 'connectors:rules:save', 'connectors:rules:remove', 'connectors:rules:set-paused', 'connectors:rules:clear-log']

test('automatic-sending channels are allowed by the preload and handled in main; the result event reaches the Settings window', () => {
  for (const ch of RULE_CHANNELS) {
    assert.ok(preload.includes(`'${ch}'`), `${ch} in the preload allowlist`)
    assert.ok(main.includes(`ipcMain.handle('${ch}'`), `${ch} handled in main`)
  }
  assert.ok(preload.includes("'connectors:auto-send-result'"), 'event allowed for the renderer')
  assert.match(main, /sendToSettingsWindow\('connectors:auto-send-result'/)
})

test('rule input is shape-checked before it reaches the rules service (which validates the rest)', () => {
  assert.match(main, /connectorRules\.save\(p && typeof p\.rule === 'object' && p\.rule && !Array\.isArray\(p\.rule\) \? p\.rule : \{\}\)/)
  assert.match(main, /connectorRules\.remove\(typeof p\?\.id === 'string' && p\.id\.length <= 80 \? p\.id : ''\)/)
  assert.match(main, /connectorRules\.setPaused\(p\?\.paused === true\)/, 'paused is strictly boolean true')
})

test('auto-send runs only for a recap that was just saved: after meetingSessions.save, never when meetings are not saved', () => {
  const fn = main.slice(main.indexOf('async function finalizeMeetingSession(snapshot) {'), main.indexOf('async function stopSession() {'))
  const retention = fn.indexOf("store.get('doNotSaveMeetingsEnabled') === true")
  const save = fn.indexOf('meetingSessions.save(snapshot, summaryResult)')
  const hook = fn.indexOf('void runConnectorAutoSend(record)')
  assert.ok(retention > -1 && save > retention, 'the retention switch is checked before anything is saved')
  assert.ok(hook > save, 'the hook runs after the recap is saved, with the saved record')
  assert.match(fn, /state: 'skipped', reason: 'retention'\s*\}\)\s*return/, 'a skipped (not saved) meeting returns before any send')
  assert.equal(main.split('runConnectorAutoSend(').length - 1, 2, 'one definition and one call')
})

test('an automatic send can never break the recap pipeline and its notification carries no recap content', () => {
  const fn = main.slice(main.indexOf('async function runConnectorAutoSend(record) {'), main.indexOf('async function finalizeMeetingSession(snapshot) {'))
  assert.match(fn, /try \{[\s\S]*connectorRules\.runForSession\(record\)[\s\S]*\} catch/)
  assert.match(fn, /Could not send your recap to \$\{name\}\./)
  assert.doesNotMatch(fn, /record\.(summary|transcriptLines|transcriptPreview|exchanges)/, 'no recap text in the notification')
  assert.doesNotMatch(fn, /console\.warn\([^)]*(e\?\.message|e\.message|err)/, 'the failure log line never prints an error object')
})

test('store: the rules, pause switch, log and custom reranker keys exist; the reranker key is encrypted', () => {
  for (const key of ['connectorRules', 'connectorsAutoSendPaused', 'connectorAutoSendLog', 'customRerankerUrl', 'customRerankerKey', 'customRerankerModel', 'customRerankerFormat']) {
    assert.match(store, new RegExp(`\n  ${key}: \{ type: '(string|boolean|array)'`), `${key} in the schema`)
  }
  assert.match(store, /connectorRules: \{ type: 'array', default: \[\] \}/, 'no rules by default')
  assert.match(store, /connectorsAutoSendPaused: \{ type: 'boolean', default: false \}/)
  const encrypted = store.slice(store.indexOf('const ENCRYPTED_KEYS = ['), store.indexOf(']', store.indexOf('const ENCRYPTED_KEYS = [')))
  assert.ok(encrypted.includes("'customRerankerKey'"), 'customRerankerKey encrypted at rest')
})

test('changing a custom reranker setting clears the cached profile block like any retrieval setting', () => {
  const set = main.slice(main.indexOf('const RETRIEVAL_SETTING_KEYS = new Set(['), main.indexOf('])', main.indexOf('const RETRIEVAL_SETTING_KEYS = new Set([')))
  for (const key of ['customRerankerUrl', 'customRerankerKey', 'customRerankerModel', 'customRerankerFormat']) assert.ok(set.includes(`'${key}'`), key)
})
