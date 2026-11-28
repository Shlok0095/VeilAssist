// Copyright (c) 2026 VeilAssist. All rights reserved.
// Overlay answer state and first-run window:
//   1. the "heard question" preview only shows a question that belongs to the answer being generated;
//   2. a stopped (aborted) answer is committed with a visible, accessible "Stopped" marker and its text is untouched;
//   3. onboarding: the Test button never sticks, and a failed key save keeps the window open with an error.
//
//   node --test scripts/test-overlay-answer-state.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const root = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')
const esm = (...p) => import(pathToFileURL(path.join(root, ...p)).href)

const panel = read('renderer', 'overlay', 'components', 'ResponsePanel.jsx')
const app = read('renderer', 'overlay', 'App.jsx')
const onboarding = read('renderer', 'onboarding', 'App.jsx')

// ---- 1. heard-question preview ---------------------------------------------------------------------------

test('pickActiveHeard: a spoken question that is still unanswered is previewed', async () => {
  const { pickActiveHeard } = await esm('renderer', 'overlay', 'heardPreview.js')
  const heard = { role: 'heard', text: 'Tell me about yourself', id: 1 }
  assert.equal(pickActiveHeard([heard]), heard)
  // a typed note and the echoed speech for the same ask: user bubble first, then the heard message
  const user = { role: 'user', text: 'be brief', id: 2 }
  const heard2 = { role: 'heard', text: 'Why this team', id: 3 }
  assert.equal(pickActiveHeard([heard, { role: 'ai', text: 'a', id: 9 }, user, heard2]), heard2)
})

test('pickActiveHeard: a typed or screen-only ask never shows the previous exchange\'s heard question', async () => {
  const { pickActiveHeard } = await esm('renderer', 'overlay', 'heardPreview.js')
  const heard = { role: 'heard', text: 'Tell me about yourself', id: 1 }
  const reply = { role: 'ai', text: 'I am...', id: 2 }
  // screen-only ask after an answered spoken question: nothing new was added to the list
  assert.equal(pickActiveHeard([heard, reply]), null)
  // typed ask: only the user bubble was added
  assert.equal(pickActiveHeard([heard, reply, { role: 'user', text: 'and the gap year?', id: 3 }]), null)
  // an error ended the previous exchange
  assert.equal(pickActiveHeard([heard, { role: 'error', text: 'x', id: 4 }]), null)
  // a heard question whose answer was stopped before any text arrived, then a typed ask
  assert.equal(pickActiveHeard([heard, { role: 'user', text: 'try again', id: 5 }]), null)
})

test('pickActiveHeard: empty and odd input is safe', async () => {
  const { pickActiveHeard } = await esm('renderer', 'overlay', 'heardPreview.js')
  assert.equal(pickActiveHeard([]), null)
  assert.equal(pickActiveHeard(undefined), null)
  assert.equal(pickActiveHeard(null), null)
  assert.equal(pickActiveHeard([null, undefined]), null)
  const heard = { role: 'heard', text: 'q', id: 1 }
  assert.equal(pickActiveHeard([heard, null]), heard)
})

test('ResponsePanel: a heard question is its own card in the thread (no separate "last heard" preview), and hints are not exchanges', () => {
  // Natively puts every question in the thread as a card before its answer, so there is no floating preview to go stale.
  assert.doesNotMatch(panel, /pickActiveHeard/, 'the floating heard preview is gone')
  assert.doesNotMatch(panel, /if \(m\?\.role === 'heard'\) return m/, 'the old "last heard anywhere" scan is gone')
  assert.match(panel, /else if \(m\.role === 'heard'\)/, 'a heard message starts its own exchange')
  assert.match(panel, /if \(m\.role === 'hint'\) continue/, 'a hint line never becomes an exchange')
})

// ---- 2. stopped answers ----------------------------------------------------------------------------------

test('Stop commits the partial text as a bubble flagged aborted; a normal finish is not flagged', () => {
  assert.match(app, /const commit = \(\{ aborted = false, superseded = false \} = \{\}\) => \{/)
  assert.match(app, /\.\.\.\(aborted \? \{ aborted: true \} : \{\}\),/)
  assert.match(app, /\.\.\.\(aborted && superseded \? \{ superseded: true \} : \{\}\),/)
  const onAborted = app.slice(app.indexOf('const onAborted = () => {'), app.indexOf('const onError = (_, msg) => {'))
  assert.match(onAborted, /commit\(\{ aborted: true, superseded: supersedeNextAbortRef\.current \}\)/)
  const onThinking = app.slice(app.indexOf('const onThinking = (_, v) => {'), app.indexOf('const onAborted = () => {'))
  assert.match(onThinking, /\n\s*commit\(\)\n/, 'the normal end of a reply commits without the flag')
  assert.doesNotMatch(onThinking, /aborted: true/)
})

test('the committed text is still the streamed text, so Copy has the partial answer', () => {
  const at = app.indexOf("role: 'ai',\n                text: full,")
  assert.ok(at > 0, 'the bubble keeps text: full')
  // main\'s conversation memory is not touched by this change
  assert.doesNotMatch(app.slice(app.indexOf('const onAborted = () => {'), app.indexOf('const onError = (_, msg) => {')), /conversation|clearSession/i)
})

test('the bubble shows an accessible Stopped label outside the answer text', () => {
  // `aborted` defaults to false and is a plain prop of the bubble (other props, such as sourceBadges, may sit beside it).
  assert.match(panel, /aborted = false,(?:\n\s*[A-Za-z]+(?: = [^,\n]+)?,)*?\n\s*onRetry,/)
  assert.match(panel, /aborted=\{m\.aborted === true\}/)
  // A reply replaced by the next typed question shows a quiet footnote instead; Stop shows the label.
  assert.match(panel, /aborted && superseded \? \(/)
  const at = panel.indexOf(') : aborted ? (')
  assert.ok(at > 0)
  const label = panel.slice(at, panel.indexOf(') : null}', at))
  assert.match(label, /Stopped<span className="sr-only"> before the answer finished<\/span>/)
  // It is rendered after the answer content and is not part of the text passed to the markdown / Copy buttons.
  assert.ok(panel.indexOf('<MarkdownNodes nodes={allowCode') < at)
  assert.doesNotMatch(label, /\btext=\{|clipboard|onClick/)
})

// ---- 3. onboarding ---------------------------------------------------------------------------------------

test('onboarding Test: the button always comes back, even when the call itself fails', () => {
  const body = onboarding.slice(onboarding.indexOf('const testApi = async () => {'), onboarding.indexOf('const save = (k, v)'))
  assert.match(body, /try \{[\s\S]*ipc\.invoke\('test-api'[\s\S]*\} catch \(e\) \{[\s\S]*\} finally \{\s*setTesting\(false\)\s*\}/)
  assert.match(body, /setTestResult\(\{ success: false, error: ONBOARDING_TEST_FAILED \}\)/)
})

test('onboarding Start: a failed save keeps the window open and shows an error', () => {
  const body = onboarding.slice(onboarding.indexOf('const saveAndLaunch = async () => {'), onboarding.indexOf('const skipOnboarding'))
  assert.match(body, /const result = await saveOnboardingChoice\(save, provider, apiKey\)/)
  const fail = body.indexOf('if (!result.ok) {')
  const send = body.indexOf("ipc.send('complete-onboarding')")
  assert.ok(fail > 0 && send > fail, 'the window is only completed after the failure branch returned')
  assert.match(body.slice(fail, send), /setSaveError\(result\.error\)\s*\n\s*return/)
  assert.match(body, /\} finally \{\s*setSaving\(false\)\s*\}/)
  assert.match(onboarding, /\{saveError \? \(\s*<p role="alert"/)
  assert.match(onboarding, /disabled=\{!canStart \|\| saving\}/)
})

test('saveOnboardingChoice: stores provider then key, and only reports ok when both were stored', async () => {
  const { saveOnboardingChoice, onboardingKeyName, ONBOARDING_SAVE_FAILED } = await esm('renderer', 'onboarding', 'onboardingFlow.js')
  assert.equal(onboardingKeyName('nvidia'), 'nvidiaKey')
  assert.equal(onboardingKeyName('groq'), 'groqKey')
  assert.equal(onboardingKeyName('openai'), 'apiKey')

  const calls = []
  const good = async (k, v) => (calls.push([k, v]), true)
  assert.deepEqual(await saveOnboardingChoice(good, 'nvidia', '  nvapi-abc  '), { ok: true })
  assert.deepEqual(calls, [['provider', 'nvidia'], ['nvidiaKey', 'nvapi-abc'], ['hasCompletedOnboarding', true]])

  // the key write rejects
  const keyFails = async (k) => {
    if (k === 'nvidiaKey') throw new Error('disk full')
    return true
  }
  assert.deepEqual(await saveOnboardingChoice(keyFails, 'nvidia', 'nvapi-abc'), { ok: false, error: ONBOARDING_SAVE_FAILED })
  // the key write answers false
  const keyFalse = async (k) => k !== 'apiKey'
  assert.equal((await saveOnboardingChoice(keyFalse, 'openai', 'sk-1')).ok, false)
  // the key write answers { ok: false }
  const keyObj = async (k) => (k === 'apiKey' ? { ok: false } : true)
  assert.equal((await saveOnboardingChoice(keyObj, 'openai', 'sk-1')).ok, false)
  // the provider write fails: the key is never attempted
  const seen = []
  const providerFails = async (k) => {
    seen.push(k)
    if (k === 'provider') throw new Error('no')
    return true
  }
  assert.equal((await saveOnboardingChoice(providerFails, 'nvidia', 'nvapi-abc')).ok, false)
  assert.deepEqual(seen, ['provider'])
  // a synchronous throw is also a failure, not an unhandled error
  assert.equal((await saveOnboardingChoice(() => { throw new Error('bridge missing') }, 'nvidia', 'k')).ok, false)
  // an empty key is refused before anything is written
  const none = []
  assert.equal((await saveOnboardingChoice(async (k) => (none.push(k), true), 'nvidia', '   ')).ok, false)
  assert.deepEqual(none, [])
})

test('saveOnboardingChoice: failing to record "setup done" does not block (main records it on completion too)', async () => {
  const { saveOnboardingChoice } = await esm('renderer', 'onboarding', 'onboardingFlow.js')
  const flagFails = async (k) => {
    if (k === 'hasCompletedOnboarding') throw new Error('x')
    return true
  }
  assert.deepEqual(await saveOnboardingChoice(flagFails, 'nvidia', 'nvapi-abc'), { ok: true })
  const main = read('main', 'index.js')
  const handler = main.slice(main.indexOf("ipcMain.on('complete-onboarding'"), main.indexOf("ipcMain.on('complete-onboarding'") + 300)
  assert.match(handler, /store\.set\('hasCompletedOnboarding', true\)/)
})
