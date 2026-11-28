// Copyright (c) 2026 VeilAssist. All rights reserved.
// "Export my data": what the file holds, and the proof that it never holds a secret.
//
//   node --test scripts/test-data-export.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { PROFILE_KEYS, PREFERENCE_KEYS, isSecretKey, buildUserDataExport } = require('../lib/dataExport.cjs')

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8')
const storeSrc = read('lib', 'store.js').replace(/\r\n/g, '\n')

/** The real encrypted-key list and the real setting names, read from lib/store.js (it needs Electron, so not required). */
function encryptedKeysFromStore() {
  const start = storeSrc.indexOf('const ENCRYPTED_KEYS = [')
  const body = storeSrc.slice(start, storeSrc.indexOf('\n]', start))
  return [...body.matchAll(/^\s*'([A-Za-z0-9_]+)',/gm)].map((m) => m[1])
}
function schemaKeysFromStore() {
  const start = storeSrc.indexOf('const schema = {')
  const body = storeSrc.slice(start, storeSrc.indexOf('\nconst store = new Store', start))
  return [...body.matchAll(/^ {2}([A-Za-z0-9_]+): \{/gm)].map((m) => m[1])
}

const ENCRYPTED_KEYS = encryptedKeysFromStore()
const SCHEMA_KEYS = schemaKeysFromStore()

/** A store where every setting holds a recognisable value, so a leak can be searched for by text. */
function seededStore(overrides = {}) {
  const all = {}
  for (const k of SCHEMA_KEYS) all[k] = `VALUE-OF-${k}-7Q2X`
  return { ...all, ...overrides }
}

test('sanity: the real store lists are parsed (guards the tests below against an empty list)', () => {
  assert.ok(ENCRYPTED_KEYS.length >= 25, `encrypted keys parsed: ${ENCRYPTED_KEYS.length}`)
  assert.ok(ENCRYPTED_KEYS.includes('apiKey') && ENCRYPTED_KEYS.includes('connectorNotionToken'))
  assert.ok(SCHEMA_KEYS.length >= 150, `schema keys parsed: ${SCHEMA_KEYS.length}`)
  assert.ok(SCHEMA_KEYS.includes('resumeLibrary') && SCHEMA_KEYS.includes('hotkeys'))
})

test('no secret of any kind appears anywhere in the serialized export', () => {
  const all = seededStore({
    // Extra fake secrets of every shape, on top of the ones seeded for every store key.
    apiKey: 'sk-FAKE-openai-111',
    groqKey: 'gsk_FAKE_groq_222',
    nvidiaKey: 'nvapi-FAKE-333',
    anthropicKey: 'sk-ant-FAKE-444',
    deepgramKey: 'FAKE-deepgram-555',
    elevenLabsKey: 'FAKE-eleven-666',
    voyageKey: 'pa-FAKE-voyage-777',
    googleCalendarClientId: 'FAKE-123.apps.googleusercontent.com',
    googleCalendarClientSecret: 'GOCSPX-FAKE-888',
    googleCalendarAccessToken: 'ya29.FAKE-calendar-access',
    googleCalendarRefreshToken: '1//FAKE-calendar-refresh',
    googleGmailAccessToken: 'ya29.FAKE-gmail-access',
    googleGmailRefreshToken: '1//FAKE-gmail-refresh',
    googleGmailConnectedEmail: 'someone.fake@example.com',
    connectorSlackWebhookUrl: 'https://hooks.slack.com/services/T000/B000/FAKE',
    connectorNotionToken: 'secret_FAKE_notion',
    connectorHubspotToken: 'pat-FAKE-hubspot',
    connectorAffinityKey: 'FAKE-affinity',
    connectorWebhookUrl: 'https://example.invalid/hook?sig=FAKE',
    connectorWebhookSecret: 'FAKE-webhook-secret',
    connectorStatus: { slack: { ok: true, at: 1, note: 'FAKE-status' } },
    connectorRules: [{ id: 'r1', connector: 'slack', to: 'fake@example.com' }],
    connectorAutoSendLog: [{ title: 'FAKE-log' }],
    customRerankerUrl: 'https://user:FAKEPASS@example.invalid/rerank',
    customRerankerKey: 'FAKE-custom-reranker-key',
    customOpenaiBaseUrl: 'https://user:FAKEPASS@example.invalid/v1',
    hindsightApiUrl: 'https://example.invalid/hindsight',
    hindsightApiKey: 'FAKE-hindsight-key',
    phoneLinkPairingToken: 'FAKE-pairing-token',
    preferredMicId: 'FAKE-device-id',
    // Real, ordinary data that MUST come through.
    resumeContext: 'Ten years of Node.js.',
    meetingPrompt: 'Be concise in standups.',
  })
  const out = buildUserDataExport({ getAll: () => all, encryptedKeys: ENCRYPTED_KEYS, appVersion: '1.2.3' })
  const text = JSON.stringify(out)

  // 1. Every encrypted key: neither the key name nor its value may appear.
  for (const k of ENCRYPTED_KEYS) {
    assert.ok(!text.includes(`"${k}"`), `key name ${k} must not be in the export`)
    assert.ok(!text.includes(`VALUE-OF-${k}-7Q2X`), `value of ${k} must not be in the export`)
  }
  // 2. Every setting whose name reads like a secret, a connector or a Google sign-in.
  for (const k of SCHEMA_KEYS.filter((n) => isSecretKey(n, ENCRYPTED_KEYS))) {
    assert.ok(!text.includes(`"${k}"`), `key name ${k} must not be in the export`)
    assert.ok(!text.includes(`VALUE-OF-${k}-7Q2X`), `value of ${k} must not be in the export`)
  }
  // 3. The seeded fake secrets, by their literal text.
  for (const needle of [
    'FAKE-openai', 'FAKE_groq', 'FAKE-333', 'FAKE-444', 'FAKE-deepgram', 'FAKE-eleven', 'FAKE-voyage',
    'googleusercontent', 'GOCSPX', 'FAKE-calendar', 'FAKE-gmail', 'someone.fake@example.com', 'hooks.slack.com',
    'FAKE_notion', 'FAKE-hubspot', 'FAKE-affinity', 'sig=FAKE', 'FAKE-webhook', 'FAKE-status', 'FAKE-log',
    'FAKEPASS', 'example.invalid', 'FAKE-custom-reranker', 'FAKE-hindsight', 'FAKE-pairing', 'FAKE-device-id',
  ]) {
    assert.ok(!text.includes(needle), `${needle} must not be in the export`)
  }
  // 4. And the ordinary data is there.
  assert.equal(out.resumeContext, 'Ten years of Node.js.')
  assert.equal(out.meetingPrompt, 'Be concise in standups.')
})

test('a secret-named key is dropped even if someone adds it to a list by mistake', () => {
  // Exercise the second filter directly: names that look like credentials are refused whatever the lists say.
  for (const bad of [
    'apiKey', 'sonioxKey', 'customRerankerKey', 'some_key', 'googleCalendarClientId', 'googleGmailConnectedEmail',
    'connectorStatus', 'phoneLinkPairingToken', 'hindsightApiKey', 'webhookUrl', 'authToken', 'userPassword', 'oauthState',
  ]) {
    assert.equal(isSecretKey(bad, []), true, `${bad} is secret-looking`)
  }
  // Ordinary names are not caught, in particular `hotkeys`.
  for (const ok of ['hotkeys', 'resumeLibrary', 'meetingPrompt', 'answerStyle', 'stealth_mode', 'overlayBounds']) {
    assert.equal(isSecretKey(ok, []), false, `${ok} is an ordinary setting`)
  }
  assert.equal(isSecretKey('totallyPlainName', ['totallyPlainName']), true, 'anything in the encrypted list is secret')
})

test('the allow-lists hold only real settings and never a secret-looking one', () => {
  for (const k of [...PROFILE_KEYS, ...PREFERENCE_KEYS]) {
    assert.ok(SCHEMA_KEYS.includes(k), `${k} is a real setting in lib/store.js`)
    assert.equal(isSecretKey(k, ENCRYPTED_KEYS), false, `${k} must not be secret-looking`)
  }
  assert.equal(new Set([...PROFILE_KEYS, ...PREFERENCE_KEYS]).size, PROFILE_KEYS.length + PREFERENCE_KEYS.length, 'no key listed twice')
  // Device ids and the user's own server addresses stay out.
  for (const k of ['preferredMicId', 'preferredSpeakerId', 'customOpenaiBaseUrl', 'customRerankerUrl', 'hindsightApiUrl']) {
    assert.ok(!PREFERENCE_KEYS.includes(k), `${k} is not exported`)
  }
})

test('a setting that is not on a list is not exported (new settings never leak by default)', () => {
  const out = buildUserDataExport({ getAll: () => ({ brandNewSetting: 'hello', resumeContext: 'r' }), encryptedKeys: [] })
  assert.ok(!JSON.stringify(out).includes('brandNewSetting'))
  assert.equal(out.resumeContext, 'r')
})

test('the current Profile data is included: resumes, resume profile, meeting prompt and documents, general purposes, modes', () => {
  const profile = {
    resumeLibrary: [{ id: 'r1', name: 'CV.pdf', text: 'resume text' }],
    activeResumeId: 'r1',
    resumeProfile: { name: 'Ada', skills: ['js'] },
    meetingPrompt: 'Summarise action items.',
    meetingDocuments: [{ id: 'd1', name: 'Agenda', text: 'agenda text' }],
    activeMeetingDocumentId: 'd1',
    generalPurposes: [{ id: 'g1', name: 'Sales call', prompt: 'p', documents: [] }],
    activeGeneralPurposeId: 'g1',
    contextPrompts: [{ id: 'c1', name: 'Mode', instructions: 'i' }],
    activeContextPromptId: 'c1',
    contextPromptHistory: [{ id: 'h1' }],
    systemPrompt: 'sp',
    knowledgeBase: 'kb',
    resumeContext: 'rc',
    jdContext: 'jd',
    resumeSourceName: 'CV.pdf',
    interviewTopic: 'Backend Engineer',
    meetingSessions: [{ id: 's1', summary: 'recap' }],
    consentRecord: { at: 1 },
    consent_v1: true,
  }
  const out = buildUserDataExport({ getAll: () => profile, encryptedKeys: ENCRYPTED_KEYS })
  for (const [k, v] of Object.entries(profile)) assert.deepEqual(out[k], v, `${k} exported unchanged`)
  for (const k of ['resumeLibrary', 'resumeProfile', 'meetingPrompt', 'meetingDocuments', 'generalPurposes', 'contextPrompts']) {
    assert.ok(PROFILE_KEYS.includes(k), `${k} is a profile key`)
  }
})

test('non-secret preferences are included under "preferences"', () => {
  const all = seededStore({ hotkeys: { toggleOverlay: 'Ctrl+\\' }, overlayBounds: { width: 480, height: 580 }, answerStyle: 'brief', stealth_mode: true })
  const out = buildUserDataExport({ getAll: () => all, encryptedKeys: ENCRYPTED_KEYS })
  assert.deepEqual(out.preferences.hotkeys, { toggleOverlay: 'Ctrl+\\' })
  assert.deepEqual(out.preferences.overlayBounds, { width: 480, height: 580 })
  assert.equal(out.preferences.answerStyle, 'brief')
  assert.equal(out.preferences.stealth_mode, true)
  assert.equal(out.preferences.provider, 'VALUE-OF-provider-7Q2X')
  assert.ok(Object.keys(out.preferences).length >= 60)
})

test('the file carries exportedAt and appVersion', () => {
  const when = new Date('2026-11-26T10:20:30.000Z')
  const out = buildUserDataExport({ getAll: () => ({}), encryptedKeys: [], appVersion: '1.0.0', now: () => when })
  assert.equal(out.exportedAt, '2026-11-26T10:20:30.000Z')
  assert.equal(out.appVersion, '1.0.0')
  // Defaults: a real ISO date and a string version even when none is given.
  const d = buildUserDataExport({ getAll: () => ({}) })
  assert.ok(!Number.isNaN(Date.parse(d.exportedAt)))
  assert.equal(d.appVersion, '')
})

test('the builder never throws on a missing or odd store, and returns plain JSON data', () => {
  assert.doesNotThrow(() => buildUserDataExport())
  assert.doesNotThrow(() => buildUserDataExport({ getAll: () => null }))
  const circular = {}
  circular.self = circular
  const out = buildUserDataExport({ getAll: () => ({ resumeProfile: circular, resumeContext: 'ok', overlayOpacity: undefined }), encryptedKeys: [] })
  assert.equal(out.resumeContext, 'ok')
  assert.ok(!('resumeProfile' in out), 'a value that cannot be serialised is skipped, not thrown')
  assert.doesNotThrow(() => JSON.stringify(out))
})

test('the main process uses the builder and strips the encrypted keys before it sees them', () => {
  const main = read('main', 'index.js')
  const start = main.indexOf("ipcMain.handle('export-user-data'")
  assert.ok(start > 0)
  const h = main.slice(start, main.indexOf('\n  })', start))
  assert.match(h, /require\('\.\.\/lib\/dataExport\.cjs'\)\.buildUserDataExport\(/)
  assert.match(h, /for \(const k of ENCRYPTED_KEYS\) delete all\[k\]/)
  assert.match(h, /encryptedKeys: ENCRYPTED_KEYS/)
  assert.match(h, /appVersion: app\.getVersion\(\)/)
  assert.ok(!/store\.get\('(apiKey|groqKey|nvidiaKey)'\)/.test(h), 'no direct secret reads in the export handler')
})

test('the Privacy tab and the guide describe what is exported, and say keys are not', () => {
  const panel = read('renderer', 'settings', 'PrivacySettingsPanel.jsx')
  const guide = read('docs', 'user-guide', '13-privacy-and-data.md')
  const hint = panel.match(/label="Export my data"\s*hint="([^"]+)"/)
  assert.ok(hint, 'export row has a hint')
  assert.match(hint[1], /resume/i)
  assert.match(hint[1], /prompts/i)
  assert.match(hint[1], /preferences/i)
  assert.match(hint[1], /recaps/i)
  assert.match(hint[1], /API keys/i)
  assert.match(hint[1], /connected accounts|sign-ins/i)
  assert.match(guide, /Export my data/)
  assert.match(guide, /resumes/i)
  assert.match(guide, /never includes/i)
})
