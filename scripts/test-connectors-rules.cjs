// Copyright (c) 2026 VeilAssist. All rights reserved.
// Automatic send rules: validation, matching, de-duplication, the 5-per-meeting cap, retries, failure isolation,
// the log (size, order, no content or secrets), the pause switch, and an end-to-end run against the REAL
// connectors service with a local HTTP server. Offline and fast: fake connectors, a memory store, a fake clock and
// an instant sleep everywhere else.
const test = require('node:test')
const assert = require('node:assert/strict')

const connectors = require('../lib/connectors/index.cjs')
const { createRulesService, createConnectorsService, AUTO_SEND_STORE_KEYS, RULE_LIMITS, CONNECTOR_IDS } = connectors
const { startServer, createMemoryStore, sampleSession, SECRETS, NOON_UTC } = require('./test-connectors-kit.cjs')

const START = 1_800_000_000_000
const ALL = [...CONNECTOR_IDS]
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function fakeConnectors({ configured = ALL, handler } = {}) {
  const calls = []
  const events = []
  const configuredSet = new Set(configured)
  const fake = {
    calls,
    events,
    configured: configuredSet,
    getStatus: () => Object.fromEntries(ALL.map((id) => [id, { configured: configuredSet.has(id), summary: null, lastTest: null, lastSend: null }])),
    send: async (id, args) => {
      calls.push({ id, args })
      events.push(`start:${id}`)
      const out = handler ? await handler(id, args, calls.length) : { ok: true }
      events.push(`end:${id}`)
      return out
    },
  }
  return fake
}

function make({ handler, configured, store = createMemoryStore(), retryDelayMs, connectorsService } = {}) {
  const fake = connectorsService || fakeConnectors({ handler, configured })
  const sleeps = []
  const clock = { t: START, now() { this.t += 1; return this.t } }
  const rules = createRulesService({
    getStore: store.get,
    setStore: store.set,
    connectors: fake,
    now: () => clock.now(),
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    ...(retryDelayMs === undefined ? {} : { retryDelayMs }),
  })
  return { rules, store, fake, sleeps, clock }
}

const rule = (connectorId, extra = {}) => ({ id: `r-${connectorId}`, connectorId, ...(['hubspot', 'affinity'].includes(connectorId) ? { recipients: ['pat@example.com'] } : {}), ...extra })
const sess = (id, extra = {}) => sampleSession({ id, ...extra })

function saved(rules, input) {
  const res = rules.save(input)
  assert.equal(res.ok, true, `${JSON.stringify(input)} -> ${res.error}`)
  return res.rule
}

// ---------------------------------------------------------------------------------------------------------
// validation
// ---------------------------------------------------------------------------------------------------------

test('save: a minimal rule gets the documented defaults and unknown fields are dropped', () => {
  const { rules, store, clock } = make()
  const res = rules.save({ connectorId: 'slack', evil: 'x', token: 'secret', summary: 'hello', recipientEmails: ['a@b.co'] })
  assert.equal(res.ok, true)
  assert.deepEqual(Object.keys(res.rule), ['id', 'connectorId', 'enabled', 'modes', 'minMinutes', 'onlyAiSummary', 'includeTranscript', 'recipients', 'createdAt'])
  assert.match(res.rule.id, UUID_RE)
  assert.deepEqual({ ...res.rule, id: 'x', createdAt: 0 }, { id: 'x', connectorId: 'slack', enabled: true, modes: [], minMinutes: 0, onlyAiSummary: true, includeTranscript: false, recipients: [], createdAt: 0 })
  assert.ok(res.rule.createdAt > START && res.rule.createdAt <= clock.t)
  assert.deepEqual(store.data.connectorRules, [res.rule])
  assert.deepEqual(rules.list().rules, [res.rule])
})

test('save: connector must be one of the six', () => {
  const { rules } = make()
  for (const bad of [undefined, null, '', 'salesforce', 'SLACK', 42, {}, ['slack']]) {
    assert.deepEqual(rules.save({ connectorId: bad }), { ok: false, error: 'Pick a connector.' }, JSON.stringify(bad))
  }
  for (const notRule of [null, undefined, 'slack', 7, []]) assert.equal(rules.save(notRule).error, 'That rule is not valid.')
  for (const id of ALL) {
    const input = ['hubspot', 'affinity'].includes(id) ? { connectorId: id, recipients: ['a@b.co'] } : { connectorId: id }
    assert.equal(rules.save({ ...input, id: `x-${id}` }).ok, true, id)
  }
})

test('save: modes are trimmed, de-duplicated case-insensitively, at most 20, each at most 60 characters', () => {
  const { rules } = make()
  const ok = saved(rules, { connectorId: 'slack', modes: ['  Sales   call ', 'sales call', 'SALES CALL', 'Interview', '', '   ', 42, null] })
  assert.deepEqual(ok.modes, ['Sales call', 'Interview'])
  assert.deepEqual(saved(rules, { connectorId: 'notion', modes: 'Standup' }).modes, ['Standup'])
  assert.deepEqual(saved(rules, { connectorId: 'webhook', modes: undefined }).modes, [])
  assert.equal(rules.save({ connectorId: 'slack', id: 'm1', modes: ['x'.repeat(60)] }).ok, true)
  assert.equal(rules.save({ connectorId: 'slack', id: 'm2', modes: ['x'.repeat(61)] }).error, 'Mode names must be 60 characters or fewer.')
  const twenty = Array.from({ length: 20 }, (_, i) => `mode ${i}`)
  assert.equal(rules.save({ connectorId: 'slack', id: 'm3', modes: twenty }).ok, true)
  assert.equal(rules.save({ connectorId: 'slack', id: 'm4', modes: [...twenty, 'one more'] }).error, 'You can pick up to 20 modes.')
})

test('save: minimum length must be 0 to 240 minutes', () => {
  const { rules } = make()
  const msg = 'Minimum length must be between 0 and 240 minutes.'
  assert.equal(saved(rules, { connectorId: 'slack', id: 'a', minMinutes: 0 }).minMinutes, 0)
  assert.equal(saved(rules, { connectorId: 'slack', id: 'b', minMinutes: 240 }).minMinutes, 240)
  assert.equal(saved(rules, { connectorId: 'slack', id: 'c', minMinutes: '30' }).minMinutes, 30)
  assert.equal(saved(rules, { connectorId: 'notion', id: 'd', minMinutes: 7.5 }).minMinutes, 7.5)
  assert.equal(saved(rules, { connectorId: 'notion', id: 'e', minMinutes: null }).minMinutes, 0)
  assert.equal(saved(rules, { connectorId: 'notion', id: 'f', minMinutes: '' }).minMinutes, 0)
  for (const bad of [-1, 240.01, 241, NaN, Infinity, -Infinity, 'abc', '1e9', true, {}, []]) {
    assert.equal(rules.save({ connectorId: 'webhook', id: 'z', minMinutes: bad }).error, msg, String(bad))
  }
})

test('save: booleans default sensibly and only a real true enables the transcript', () => {
  const { rules } = make()
  const off = saved(rules, { connectorId: 'slack', id: 'a', enabled: false, onlyAiSummary: false, includeTranscript: true })
  assert.equal(off.enabled, false)
  assert.equal(off.onlyAiSummary, false)
  assert.equal(off.includeTranscript, true)
  for (const junk of ['true', 1, 'yes', {}, [], undefined, null, 0, false]) {
    const r = saved(rules, { connectorId: 'notion', id: 'junk-transcript', includeTranscript: junk })
    assert.equal(r.includeTranscript, false, String(junk))
  }
  assert.equal(saved(rules, { connectorId: 'notion', id: 'junk-transcript', includeTranscript: true }).includeTranscript, true)
  for (const junk of ['false', 0, null, 'no']) {
    const r = saved(rules, { connectorId: 'webhook', id: 'junk-flags', enabled: junk, onlyAiSummary: junk })
    assert.equal(r.enabled, true, String(junk))
    assert.equal(r.onlyAiSummary, true, String(junk))
  }
})

test('save: recipients are required for CRMs, optional for Gmail, ignored for the rest', () => {
  const { rules } = make()
  const need = 'Add at least one email address for this connector.'
  for (const id of ['hubspot', 'affinity']) {
    assert.equal(rules.save({ connectorId: id }).error, need, id)
    assert.equal(rules.save({ connectorId: id, recipients: [] }).error, need, id)
    assert.equal(rules.save({ connectorId: id, recipients: ['', '  '] }).error, need, id)
    assert.deepEqual(saved(rules, { connectorId: id, id: `ok-${id}`, recipients: ['Pat@Example.com', 'pat@example.com', 'Lee <lee@example.com>'] }).recipients, ['pat@example.com', 'lee@example.com'])
  }
  assert.deepEqual(saved(rules, { connectorId: 'gmail', id: 'g1' }).recipients, [])
  assert.deepEqual(saved(rules, { connectorId: 'gmail', id: 'g2', recipients: ['me@example.com'] }).recipients, ['me@example.com'])
  for (const id of ['slack', 'notion', 'webhook']) assert.deepEqual(saved(rules, { connectorId: id, id: `i-${id}`, recipients: ['ignored@example.com'] }).recipients, [], id)
  assert.equal(rules.save({ connectorId: 'hubspot', recipients: ['not-an-email'] }).error, 'One of the email addresses is not valid.')
  assert.equal(rules.save({ connectorId: 'gmail', recipients: ['a@b.co', 'x@y.co\r\nBcc: e@x.com'] }).error, 'One of the email addresses is not valid.')
  const twenty = Array.from({ length: 20 }, (_, i) => `p${i}@example.com`)
  assert.equal(saved(rules, { connectorId: 'affinity', id: 'twenty', recipients: twenty }).recipients.length, 20)
  assert.equal(rules.save({ connectorId: 'affinity', id: 'twentyone', recipients: [...twenty, 'p20@example.com'] }).error, 'You can add up to 20 email addresses.')
})

test('save: at most 10 rules and 3 per connector; editing a rule never counts against the limit', () => {
  const { rules } = make()
  assert.deepEqual(RULE_LIMITS.maxRules, 10)
  assert.deepEqual(RULE_LIMITS.maxRulesPerConnector, 3)
  for (let i = 0; i < 3; i += 1) saved(rules, { connectorId: 'slack', id: `s${i}` })
  assert.deepEqual(rules.save({ connectorId: 'slack', id: 's3' }), { ok: false, error: 'This connector already has 3 rules.' })
  assert.equal(rules.save({ connectorId: 'slack', id: 's1', enabled: false }).ok, true) // an update
  for (let i = 0; i < 3; i += 1) saved(rules, { connectorId: 'notion', id: `n${i}` })
  for (let i = 0; i < 3; i += 1) saved(rules, { connectorId: 'webhook', id: `w${i}` })
  saved(rules, { connectorId: 'gmail', id: 'g0' })
  assert.equal(rules.list().rules.length, 10)
  assert.deepEqual(rules.save({ connectorId: 'gmail', id: 'g1' }), { ok: false, error: 'You can have up to 10 rules.' })
  assert.equal(rules.save({ connectorId: 'gmail', id: 'g0', modes: ['x'] }).ok, true)
  // moving a rule onto a connector that is full is refused
  assert.equal(rules.save({ connectorId: 'slack', id: 'n0' }).error, 'This connector already has 3 rules.')
  assert.equal(rules.list().rules.find((r) => r.id === 'n0').connectorId, 'notion')
  // removing one frees a slot
  assert.deepEqual(rules.remove('w2'), { ok: true })
  assert.equal(rules.save({ connectorId: 'gmail', id: 'g1' }).ok, true)
})

test('save: updating by id keeps id and createdAt; ids are validated', () => {
  const { rules, clock } = make()
  const first = saved(rules, { connectorId: 'slack', id: 'keep-me', modes: ['A'] })
  clock.t += 5000
  const second = saved(rules, { connectorId: 'slack', id: 'keep-me', modes: ['B'], createdAt: 5, enabled: false })
  assert.equal(second.id, 'keep-me')
  assert.equal(second.createdAt, first.createdAt)
  assert.deepEqual(rules.list().rules.map((r) => [r.id, r.modes, r.enabled]), [['keep-me', ['B'], false]])
  assert.equal(rules.save({ connectorId: 'slack', id: 'bad id!' }).error, 'The rule id is not valid.')
  assert.equal(rules.save({ connectorId: 'slack', id: 'x'.repeat(65) }).error, 'The rule id is not valid.')
  assert.equal(rules.save({ connectorId: 'slack', id: { a: 1 } }).error, 'The rule id is not valid.')
  assert.equal(rules.list().rules.length, 1)
})

test('save, remove and the switches report a plain error when nothing can be stored', () => {
  const noSet = createRulesService({ getStore: () => undefined, connectors: fakeConnectors() })
  assert.equal(noSet.save({ connectorId: 'slack' }).error, 'Saving is not available right now.')
  assert.equal(noSet.remove('x').ok, false)
  assert.equal(noSet.setPaused(true).ok, false)
  assert.equal(noSet.clearLog().ok, false)
  const throwing = createRulesService({
    getStore: () => {
      throw new Error('locked')
    },
    setStore: () => {
      throw new Error('disk full')
    },
    connectors: fakeConnectors(),
  })
  assert.deepEqual(throwing.list(), { rules: [], paused: false, log: [] })
  assert.equal(throwing.save({ connectorId: 'slack' }).ok, false)
})

test('stored junk is ignored when reading: bad rules, missing ids, duplicates, more than 10', () => {
  const good = { id: 'good', connectorId: 'slack', enabled: true, modes: [], minMinutes: 0, onlyAiSummary: true, includeTranscript: false, recipients: [], createdAt: 7 }
  const store = createMemoryStore({
    connectorRules: [
      good,
      { ...good, id: 'good' },
      { ...good, id: undefined },
      { ...good, id: 'no connector', connectorId: 'x' },
      { ...good, id: 'hub', connectorId: 'hubspot' },
      { ...good, id: 'evil', minMinutes: 9999 },
      'text',
      null,
      ...Array.from({ length: 20 }, (_, i) => ({ ...good, id: `n${i}`, connectorId: 'notion' })),
    ],
  })
  const { rules } = make({ store })
  const list = rules.list().rules
  assert.equal(list.length, 10)
  assert.equal(list[0].id, 'good')
  assert.equal(list[0].createdAt, 7)
  assert.ok(list.every((r) => r.id !== 'hub' && r.id !== 'evil' && r.id !== 'no connector'))
  assert.equal(new Set(list.map((r) => r.id)).size, 10)
  assert.deepEqual(createRulesService({ getStore: () => 'nope', connectors: fakeConnectors() }).list().rules, [])
})

test('the store keys to register are exported', () => {
  assert.deepEqual([...AUTO_SEND_STORE_KEYS], ['connectorRules', 'connectorsAutoSendPaused', 'connectorAutoSendLog'])
  assert.equal(typeof createRulesService, 'function')
})

// ---------------------------------------------------------------------------------------------------------
// matching
// ---------------------------------------------------------------------------------------------------------

function reasons(rules, session) {
  return Object.fromEntries(rules.matchSession(session).map((m) => [m.rule.id, m.fire ? 'fire' : m.reason]))
}

test('matchSession: returns every rule with whether it fires and why not', () => {
  const { rules } = make()
  saved(rules, rule('slack'))
  const [m] = rules.matchSession(sess('s1'))
  assert.deepEqual(Object.keys(m), ['rule', 'fire', 'reason'])
  assert.equal(m.fire, true)
  assert.equal(m.reason, null)
  assert.equal(m.rule.id, 'r-slack')
  assert.deepEqual(rules.matchSession(null).map((x) => x.reason), ['no-session'])
  assert.deepEqual(rules.matchSession({ summary: 'x' }).map((x) => x.reason), ['no-session'])
  assert.deepEqual(make().rules.matchSession(sess('s1')), [])
})

test('matchSession: modes compare case-insensitively and trimmed; empty means any mode', () => {
  const { rules } = make()
  saved(rules, rule('slack', { modes: ['  SALES CALL  '] }))
  saved(rules, rule('notion', { modes: ['Interview', 'Standup'] }))
  saved(rules, rule('webhook', { modes: [] }))
  assert.deepEqual(reasons(rules, sess('s', { modeName: ' sales   call ' })), { 'r-slack': 'fire', 'r-notion': 'mode', 'r-webhook': 'fire' })
  assert.deepEqual(reasons(rules, sess('s', { modeName: 'STANDUP' })), { 'r-slack': 'mode', 'r-notion': 'fire', 'r-webhook': 'fire' })
  assert.deepEqual(reasons(rules, sess('s', { modeName: undefined })), { 'r-slack': 'mode', 'r-notion': 'mode', 'r-webhook': 'fire' })
  assert.deepEqual(reasons(rules, sess('s', { modeName: 'Sales call extra' })), { 'r-slack': 'mode', 'r-notion': 'mode', 'r-webhook': 'fire' })
})

test('matchSession: minimum minutes are compared with durationMs, the boundary itself fires', () => {
  const { rules } = make()
  saved(rules, rule('slack', { minMinutes: 30 }))
  const at = (ms) => reasons(rules, sess('s', { durationMs: ms, startedAt: undefined, endedAt: undefined }))['r-slack']
  assert.equal(at(30 * 60000), 'fire')
  assert.equal(at(30 * 60000 + 1), 'fire')
  assert.equal(at(30 * 60000 - 1), 'too-short')
  assert.equal(at(0), 'too-short')
  assert.equal(at(undefined), 'too-short')
  const fromTimes = sess('s', { durationMs: undefined, startedAt: NOON_UTC, endedAt: NOON_UTC + 31 * 60000 })
  assert.equal(reasons(rules, fromTimes)['r-slack'], 'fire')
  saved(rules, rule('notion', { minMinutes: 0 }))
  assert.equal(reasons(rules, sess('s', { durationMs: 0, startedAt: undefined, endedAt: undefined }))['r-notion'], 'fire')
})

test('matchSession: AI summaries only by default, any summary when switched off', () => {
  const { rules } = make()
  saved(rules, rule('slack'))
  saved(rules, rule('notion', { onlyAiSummary: false }))
  assert.deepEqual(reasons(rules, sess('s', { summarySource: 'fallback' })), { 'r-slack': 'not-ai-summary', 'r-notion': 'fire' })
  assert.deepEqual(reasons(rules, sess('s', { summarySource: undefined })), { 'r-slack': 'not-ai-summary', 'r-notion': 'fire' })
  assert.deepEqual(reasons(rules, sess('s', { summarySource: 'llm' })), { 'r-slack': 'fire', 'r-notion': 'fire' })
})

test('matchSession: disabled, paused and not-configured rules never fire', () => {
  const { rules, fake } = make({ configured: ['slack', 'notion'] })
  saved(rules, rule('slack', { enabled: false }))
  saved(rules, rule('notion'))
  saved(rules, rule('webhook')) // allowed to save, but the connector is not set up
  assert.deepEqual(reasons(rules, sess('s')), { 'r-slack': 'disabled', 'r-notion': 'fire', 'r-webhook': 'not-configured' })
  fake.configured.add('webhook')
  assert.equal(reasons(rules, sess('s'))['r-webhook'], 'fire')
  rules.setPaused(true)
  assert.deepEqual(reasons(rules, sess('s')), { 'r-slack': 'paused', 'r-notion': 'paused', 'r-webhook': 'paused' })
})

test('matchSession: a recap with no content is skipped unless the transcript is part of it', () => {
  const { rules } = make()
  saved(rules, rule('slack'))
  saved(rules, rule('notion', { includeTranscript: true }))
  const noSummary = sess('s', { summary: '   ' })
  assert.deepEqual(reasons(rules, noSummary), { 'r-slack': 'nothing-to-send', 'r-notion': 'fire' })
  const nothing = sess('s', { summary: '', transcriptLines: [] })
  assert.deepEqual(reasons(rules, nothing), { 'r-slack': 'nothing-to-send', 'r-notion': 'nothing-to-send' })
})

// ---------------------------------------------------------------------------------------------------------
// running
// ---------------------------------------------------------------------------------------------------------

test('runForSession: sends through the connector with exactly the rule settings', async () => {
  const { rules, fake } = make()
  saved(rules, rule('slack'))
  saved(rules, rule('webhook', { includeTranscript: true }))
  saved(rules, rule('hubspot', { recipients: ['Pat@Example.com', 'lee@example.com'] }))
  saved(rules, rule('gmail', { recipients: ['me@example.com'] }))
  const session = sess('s1')
  const res = await rules.runForSession(session)
  assert.equal(res.attempted, 4)
  assert.equal(res.sent, 4)
  assert.equal(res.failed, 0)
  assert.equal(res.skipped, 0)
  assert.deepEqual(res.failures, [])
  assert.deepEqual(fake.calls.map((c) => c.id), ['slack', 'webhook', 'hubspot', 'gmail'])
  assert.ok(fake.calls.every((c) => c.args.session === session))
  assert.deepEqual(fake.calls.map((c) => c.args.includeTranscript), [false, true, false, false]) // false unless the rule says true
  assert.ok(fake.calls.every((c) => typeof c.args.includeTranscript === 'boolean'))
  assert.deepEqual(fake.calls[0].args.recipientEmails, [])
  assert.deepEqual(fake.calls[2].args.recipientEmails, ['pat@example.com', 'lee@example.com'])
  assert.deepEqual(fake.calls[3].args.recipientEmails, ['me@example.com'])
  assert.deepEqual(res.results.map((r) => r.status), ['sent', 'sent', 'sent', 'sent'])
})

test('runForSession: nothing happens without rules, with disabled rules, or while paused', async () => {
  const empty = make()
  assert.deepEqual(await empty.rules.runForSession(sess('s1')), { attempted: 0, sent: 0, failed: 0, skipped: 0, failures: [], results: [] })
  assert.equal(empty.fake.calls.length, 0)

  const { rules, fake } = make()
  saved(rules, rule('slack', { enabled: false }))
  const off = await rules.runForSession(sess('s1'))
  assert.equal(off.attempted, 0)
  assert.equal(off.skipped, 0) // a switched-off rule is not evaluated at all
  saved(rules, rule('notion'))
  assert.deepEqual(rules.setPaused(true), { ok: true, paused: true })
  const paused = await rules.runForSession(sess('s1'))
  assert.equal(paused.attempted, 0)
  assert.equal(paused.paused, true)
  assert.equal(rules.list().paused, true)
  assert.equal(fake.calls.length, 0)
  assert.deepEqual(rules.list().log, [])
  rules.setPaused(false)
  assert.equal(rules.list().paused, false)
  assert.equal((await rules.runForSession(sess('s1'))).sent, 1)
  assert.equal(fake.calls.length, 1)
})

test('runForSession: skipped rules are counted and explained, never sent', async () => {
  const { rules, fake } = make({ configured: ['slack', 'notion', 'hubspot'] })
  saved(rules, rule('slack', { modes: ['Interview'] }))
  saved(rules, rule('notion', { minMinutes: 120 }))
  saved(rules, rule('hubspot'))
  saved(rules, rule('webhook')) // not configured
  const res = await rules.runForSession(sess('s1', { summarySource: 'fallback' }))
  assert.equal(res.attempted, 0)
  assert.equal(res.skipped, 4)
  assert.deepEqual(res.results.map((r) => r.reason), ['mode', 'too-short', 'not-ai-summary', 'not-ai-summary'])
  assert.equal(fake.calls.length, 0)
  const log = rules.list().log
  assert.deepEqual(log, [], 'ordinary filters are not logged')
  const second = await rules.runForSession(sess('s2'))
  // interview-only / too-short / ... still skip; the unconfigured webhook is the one skip worth recording
  assert.equal(second.sent, 1)
  assert.deepEqual(rules.list().log.filter((e) => e.skipped).map((e) => [e.connectorId, e.skipped]), [['webhook', 'not-configured']])
})

test('runForSession: the same session and rule is sent once, across calls and across a restart', async () => {
  const store = createMemoryStore()
  const a = make({ store })
  saved(a.rules, rule('slack'))
  const session = sess('s1')
  assert.equal((await a.rules.runForSession(session)).sent, 1)
  const again = await a.rules.runForSession(session)
  assert.equal(again.attempted, 0)
  assert.equal(again.results[0].reason, 'already-sent')
  assert.equal(a.fake.calls.length, 1)
  // a new service instance on the same store (an app restart) still remembers
  const b = make({ store })
  assert.equal(b.rules.list().rules.length, 1)
  assert.equal((await b.rules.runForSession(session)).attempted, 0)
  assert.equal(b.fake.calls.length, 0)
  // a different meeting is a different send
  assert.equal((await b.rules.runForSession(sess('s2'))).sent, 1)
  assert.equal(b.fake.calls.length, 1)
})

test('runForSession: a failed attempt may be tried again by a later call, a new rule fires for an old meeting once', async () => {
  let fail = true
  const { rules, fake } = make({ handler: async () => (fail ? { ok: false, code: 'auth' } : { ok: true }) })
  saved(rules, rule('slack'))
  const session = sess('s1')
  assert.equal((await rules.runForSession(session)).failed, 1)
  fail = false
  assert.equal((await rules.runForSession(session)).sent, 1)
  assert.equal((await rules.runForSession(session)).attempted, 0)
  assert.equal(fake.calls.length, 2)
  saved(rules, rule('notion', { id: 'late' }))
  assert.equal((await rules.runForSession(session)).sent, 1) // only the new rule
  assert.deepEqual(fake.calls.map((c) => c.id), ['slack', 'slack', 'notion'])
})

test('runForSession: two overlapping calls for one meeting send each rule once', async () => {
  const { rules, fake } = make({
    handler: async () => {
      await new Promise((r) => setTimeout(r, 25))
      return { ok: true }
    },
  })
  saved(rules, rule('slack'))
  saved(rules, rule('notion'))
  saved(rules, rule('webhook'))
  const session = sess('s1')
  const [a, b] = await Promise.all([rules.runForSession(session), rules.runForSession(session)])
  assert.equal(fake.calls.length, 3)
  assert.deepEqual(fake.calls.map((c) => c.id).sort(), ['notion', 'slack', 'webhook'])
  assert.equal(a.sent + b.sent, 3)
  assert.equal(rules.list().log.filter((e) => e.ok).length, 3)
})

test('runForSession: at most 5 sends per meeting, even across calls', async () => {
  const { rules, fake } = make()
  for (const id of ['slack', 'notion', 'webhook']) {
    for (let i = 0; i < 3 && !(id === 'webhook' && i === 2); i += 1) saved(rules, { connectorId: id, id: `${id}-${i}` })
  }
  assert.equal(rules.list().rules.length, 8)
  const session = sess('s1')
  const res = await rules.runForSession(session)
  assert.equal(res.attempted, 5)
  assert.equal(res.sent, 5)
  assert.equal(res.skipped, 3)
  assert.deepEqual(res.results.filter((r) => r.status === 'skipped').map((r) => r.reason), ['cap', 'cap', 'cap'])
  assert.equal(fake.calls.length, 5)
  assert.deepEqual(rules.list().log.filter((e) => e.skipped === 'cap').length, 3)
  const second = await rules.runForSession(session)
  assert.equal(second.attempted, 0)
  assert.equal(fake.calls.length, 5)
  assert.equal(rules.list().log.filter((e) => e.skipped === 'cap').length, 3) // the same skip is not logged twice
  assert.equal((await rules.runForSession(sess('s2'))).sent, 5) // the cap is per meeting
})

test('runForSession: rules run one after another, in saved order', async () => {
  const { rules, fake } = make({
    handler: async () => {
      await new Promise((r) => setTimeout(r, 15))
      return { ok: true }
    },
  })
  for (const id of ['webhook', 'slack', 'notion', 'gmail']) saved(rules, rule(id))
  await rules.runForSession(sess('s1'))
  assert.deepEqual(fake.events, ['start:webhook', 'end:webhook', 'start:slack', 'end:slack', 'start:notion', 'end:notion', 'start:gmail', 'end:gmail'])
})

test('runForSession: a retryable failure is tried once more after the delay', async () => {
  for (const code of ['network', 'timeout', 'server', 'rate-limit', 'busy']) {
    let n = 0
    const { rules, fake, sleeps } = make({ handler: async () => (++n === 1 ? { ok: false, code } : { ok: true }) })
    saved(rules, rule('slack'))
    const res = await rules.runForSession(sess('s1'))
    assert.equal(fake.calls.length, 2, code)
    assert.deepEqual(sleeps, [5000], code)
    assert.equal(res.attempted, 1, code)
    assert.equal(res.sent, 1, code)
    assert.equal(res.failed, 0, code)
    assert.equal(rules.list().log.length, 1, code) // one log entry per rule, not per try
    assert.equal(rules.list().log[0].ok, true)
  }
})

test('runForSession: a second failure is final, and the delay is configurable', async () => {
  const { rules, fake, sleeps } = make({ handler: async () => ({ ok: false, code: 'server' }), retryDelayMs: 1234 })
  saved(rules, rule('slack'))
  const res = await rules.runForSession(sess('s1'))
  assert.equal(fake.calls.length, 2)
  assert.deepEqual(sleeps, [1234])
  assert.equal(res.failed, 1)
  assert.deepEqual(res.failures, [{ connectorId: 'slack', title: 'Sales call', error: 'The service had a problem on its side. Try again in a minute.' }])
})

test('runForSession: failures that retrying cannot fix are never retried', async () => {
  const codes = ['auth', 'permission', 'not-found', 'bad-config', 'no-contact', 'bad-request', 'bad-response', 'not-configured', 'no-recipient', 'bad-email', 'unknown', 'nothing-to-send', undefined, 'made-up']
  for (const code of codes) {
    const { rules, fake, sleeps } = make({ handler: async () => ({ ok: false, code }) })
    saved(rules, rule('slack'))
    const res = await rules.runForSession(sess('s1'))
    assert.equal(fake.calls.length, 1, String(code))
    assert.deepEqual(sleeps, [], String(code))
    assert.equal(res.failed, 1, String(code))
    assert.equal(rules.list().log[0].ok, false)
  }
})

test('runForSession: a retry is dropped when the user paused or switched the rule off in the meantime', async () => {
  for (const change of ['pause', 'disable']) {
    let rulesRef
    const store = createMemoryStore()
    const fake = fakeConnectors({ handler: async () => ({ ok: false, code: 'network' }) })
    const rules = createRulesService({
      getStore: store.get,
      setStore: store.set,
      connectors: fake,
      now: () => START,
      sleep: async () => {
        if (change === 'pause') rulesRef.setPaused(true)
        else rulesRef.save({ connectorId: 'slack', id: 'r-slack', enabled: false })
      },
    })
    rulesRef = rules
    saved(rules, rule('slack'))
    const res = await rules.runForSession(sess('s1'))
    assert.equal(fake.calls.length, 1, change)
    assert.equal(res.failed, 1, change)
  }
})

test('runForSession: pausing during a run stops the remaining rules', async () => {
  let rulesRef
  const { rules, fake } = make({
    handler: async () => {
      rulesRef.setPaused(true)
      return { ok: true }
    },
  })
  rulesRef = rules
  saved(rules, rule('slack'))
  saved(rules, rule('notion'))
  const res = await rules.runForSession(sess('s1'))
  assert.equal(fake.calls.length, 1)
  assert.equal(res.sent, 1)
  assert.equal(res.skipped, 1)
  assert.equal(res.results[1].reason, 'paused')
})

test('runForSession: one rule that throws or fails does not stop the others, and nothing is thrown', async () => {
  const { rules, fake } = make({
    handler: async (id) => {
      if (id === 'slack') throw new Error('boom: token sk-SECRET')
      if (id === 'notion') return { ok: false, code: 'auth', error: 'The token was rejected. Check it and try again.' }
      return { ok: true }
    },
  })
  saved(rules, rule('slack'))
  saved(rules, rule('notion'))
  saved(rules, rule('webhook'))
  const res = await rules.runForSession(sess('s1'))
  assert.equal(fake.calls.length, 3)
  assert.equal(res.attempted, 3)
  assert.equal(res.sent, 1)
  assert.equal(res.failed, 2)
  assert.deepEqual(res.failures, [
    { connectorId: 'slack', title: 'Sales call', error: 'Something went wrong. Nothing was sent.' },
    { connectorId: 'notion', title: 'Sales call', error: 'The token was rejected. Check it and try again.' },
  ])
  assert.ok(!JSON.stringify([res, rules.list()]).includes('sk-SECRET'))
  assert.equal(rules.list().log.length, 3)
  await assert.doesNotReject(rules.runForSession(null))
  await assert.doesNotReject(rules.runForSession(undefined))
  await assert.doesNotReject(rules.runForSession('text'))
  await assert.doesNotReject(rules.runForSession({}))
})

test('runForSession: a broken connectors service or store never makes it throw', async () => {
  const brokenStatus = { getStatus: () => { throw new Error('x') }, send: async () => ({ ok: true }) }
  const a = make({ connectorsService: brokenStatus })
  saved(a.rules, rule('slack'))
  const res = await a.rules.runForSession(sess('s1'))
  assert.equal(res.attempted, 0)
  assert.equal(res.results[0].reason, 'not-configured')
  const noSend = make({ connectorsService: { getStatus: () => ({ slack: { configured: true } }) } })
  saved(noSend.rules, rule('slack'))
  const r2 = await noSend.rules.runForSession(sess('s1'))
  assert.equal(r2.failed, 1)
  const throwing = createRulesService({ getStore: () => { throw new Error('locked') }, connectors: fakeConnectors() })
  assert.equal((await throwing.runForSession(sess('s1'))).attempted, 0)
})

// ---------------------------------------------------------------------------------------------------------
// log
// ---------------------------------------------------------------------------------------------------------

test('log: newest first, capped at 30, written for successes and failures', async () => {
  let n = 0
  const { rules } = make({ handler: async () => (++n % 2 ? { ok: true } : { ok: false, code: 'auth' }) })
  saved(rules, rule('slack'))
  for (let i = 0; i < 40; i += 1) await rules.runForSession(sess(`s${i}`, { modeName: `Meeting ${i}` }))
  const log = rules.list().log
  assert.equal(log.length, 30)
  assert.deepEqual(log.slice(0, 3).map((e) => e.sessionId), ['s39', 's38', 's37'])
  assert.equal(log[29].sessionId, 's10')
  assert.ok(log.every((e, i) => i === 0 || log[i - 1].at > e.at))
  assert.deepEqual(Object.keys(log[0]).sort(), ['at', 'connectorId', 'error', 'ok', 'ruleId', 'sessionId', 'title'])
  assert.deepEqual(Object.keys(log[1]).sort(), ['at', 'connectorId', 'ok', 'ruleId', 'sessionId', 'title'])
  assert.equal(log[0].ok, false) // s39 was the 40th call, an even number: a failure
  assert.equal(log[0].error, 'The token was rejected. Check it and try again.')
  assert.equal(log[1].ok, true)
  assert.equal(log[1].error, undefined)
  assert.equal(log[0].title, 'Meeting 39')
  assert.equal(log[0].ruleId, 'r-slack')
  assert.equal(log[0].connectorId, 'slack')
})

test('log: titles fall back to Meeting, are cut to 80 characters and cleaned', async () => {
  const { rules } = make()
  saved(rules, rule('slack'))
  await rules.runForSession(sess('a', { modeName: undefined }))
  await rules.runForSession(sess('b', { modeName: 'x'.repeat(200) }))
  await rules.runForSession(sess('c', { modeName: 'Line one\r\nLine\ttwo\u0000' }))
  const titles = rules.list().log.map((e) => e.title)
  assert.deepEqual(titles, ['Line one Line two', 'x'.repeat(80), 'Meeting'])
})

test('log: never holds recipients, content, transcript or secrets, only fixed sentences', async () => {
  const secretReply = `LEAK sk-SECRET-TOKEN ${SECRETS.slack} priya@example.com CONFIDENTIAL-SUMMARY-TEXT`
  const { rules, store } = make({
    handler: async (id) => (id === 'hubspot' ? { ok: false, code: 'no-contact', error: secretReply, detail: secretReply, unmatched: ['secret.person@example.com'] } : { ok: false, code: 'server', error: secretReply }),
  })
  saved(rules, rule('slack'))
  saved(rules, rule('hubspot', { recipients: ['secret.person@example.com'] }))
  saved(rules, rule('gmail', { recipients: ['gmail.person@example.com'], includeTranscript: true }))
  const session = sess('s1', {
    summary: '## Summary\n- CONFIDENTIAL-SUMMARY-TEXT and more',
    transcriptLines: [{ at: NOON_UTC, speaker: 'me', text: 'CONFIDENTIAL-TRANSCRIPT-TEXT' }],
  })
  const res = await rules.runForSession(session)
  assert.equal(res.failed, 3)
  const dump = JSON.stringify([store.data.connectorAutoSendLog, rules.list().log, res.failures, res.results])
  for (const needle of ['secret.person@example.com', 'gmail.person@example.com', 'priya@example.com', 'CONFIDENTIAL', 'sk-SECRET', SECRETS.slack, 'LEAK', 'Thanks for joining', 'PRIVATE-ASSISTANT-ANSWER']) {
    assert.ok(!dump.includes(needle), `log leaked ${needle}`)
  }
  assert.deepEqual(new Set(rules.list().log.map((e) => e.error)), new Set(['The service had a problem on its side. Try again in a minute.', 'No contact with that email was found.']))
})

test('log: only well-formed entries are read back', () => {
  const store = createMemoryStore({
    connectorAutoSendLog: [
      { at: 5, ruleId: 'r', connectorId: 'slack', sessionId: 's', title: 'T', ok: true },
      { at: 'x', ruleId: 'r', connectorId: 'nope', sessionId: 's', title: 'T', ok: true },
      'junk',
      null,
      { at: 6, ruleId: 'r', connectorId: 'notion', sessionId: 's', ok: 'yes', error: 'e'.repeat(500), extra: 'dropped', recipients: ['a@b.co'] },
      ...Array.from({ length: 60 }, () => ({ at: 1, ruleId: 'r', connectorId: 'slack', sessionId: 's', title: 'T', ok: true })),
    ],
  })
  const log = make({ store }).rules.list().log
  assert.equal(log.length, 30)
  assert.deepEqual(log[0], { at: 5, ruleId: 'r', connectorId: 'slack', sessionId: 's', title: 'T', ok: true })
  assert.deepEqual(log[1], { at: 6, ruleId: 'r', connectorId: 'notion', sessionId: 's', title: 'Meeting', ok: false, error: 'e'.repeat(200) })
})

test('remove, clearLog and setPaused', async () => {
  const { rules } = make()
  saved(rules, rule('slack'))
  saved(rules, rule('notion'))
  await rules.runForSession(sess('s1'))
  assert.equal(rules.list().log.length, 2)
  assert.deepEqual(rules.remove('r-slack'), { ok: true })
  assert.deepEqual(rules.list().rules.map((r) => r.id), ['r-notion'])
  assert.deepEqual(rules.remove('r-slack'), { ok: false, error: 'That rule was not found.' })
  assert.deepEqual(rules.remove(undefined), { ok: false, error: 'That rule was not found.' })
  assert.deepEqual(rules.clearLog(), { ok: true })
  assert.deepEqual(rules.list().log, [])
  assert.deepEqual(rules.setPaused(true), { ok: true, paused: true })
  assert.deepEqual(rules.setPaused('yes'), { ok: true, paused: false }) // only a real true pauses... and only a real true counts
  assert.equal(rules.list().paused, false)
  // clearing the log also clears the memory of what was sent, so the same meeting can be sent again
  assert.equal((await rules.runForSession(sess('s1'))).sent, 1)
})

// ---------------------------------------------------------------------------------------------------------
// the connector results carry a code (used to decide on retries)
// ---------------------------------------------------------------------------------------------------------

test('connectors send() and test() add a code to failures and keep their other fields', async () => {
  const store = createMemoryStore()
  const svc = createConnectorsService({ getStore: store.get, setStore: store.set, now: () => START, fetchImpl: async () => new Response('x') })
  const r1 = await svc.send('nope', { session: sess('s') })
  assert.deepEqual(r1, { ok: false, error: 'That connector does not exist.', code: 'unknown-connector' })
  assert.equal((await svc.send('slack', {})).code, 'no-session')
  assert.equal((await svc.send('slack', { session: sess('s') })).code, 'not-configured')
  assert.equal((await svc.send('gmail', { session: sess('s') })).code, 'google-not-connected')
  assert.deepEqual(await svc.test('slack'), { ok: false, latencyMs: 0, error: 'Set this connector up first.', code: 'not-configured' })
  svc.save('hubspot', { token: SECRETS.hubspot })
  const r2 = await svc.send('hubspot', { session: sess('s'), recipientEmails: [] })
  assert.equal(r2.code, 'no-recipient')
  assert.equal(r2.error, 'Add at least one email address.')
})

// ---------------------------------------------------------------------------------------------------------
// end to end with the REAL connectors service and a local server
// ---------------------------------------------------------------------------------------------------------

function realSetup(server, { retryDelayMs, sleeps = [], extraBase = {} } = {}) {
  const store = createMemoryStore()
  const service = createConnectorsService({ getStore: store.get, setStore: store.set, baseUrls: { slack: server.url, ...extraBase }, timeoutMs: 2000, now: () => START })
  assert.equal(service.save('slack', { webhookUrl: SECRETS.slack }).ok, true)
  const rules = createRulesService({
    getStore: store.get,
    setStore: store.set,
    connectors: service,
    now: () => START,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    ...(retryDelayMs === undefined ? {} : { retryDelayMs }),
  })
  return { store, service, rules, sleeps }
}

test('end to end: a matching meeting posts to Slack exactly once, a second run posts nothing', async () => {
  const server = await startServer(() => ({ status: 200, text: 'ok' }))
  try {
    const { rules, store, service } = realSetup(server)
    saved(rules, { connectorId: 'slack', id: 'to-slack', modes: ['sales call'], minMinutes: 30 })
    const session = sess('real-1')
    const first = await rules.runForSession(session)
    assert.deepEqual({ a: first.attempted, s: first.sent, f: first.failed }, { a: 1, s: 1, f: 0 })
    assert.equal(server.requests.length, 1)
    assert.equal(server.requests[0].path, '/services/T01ABCDEF/B01ABCDEF/SLACKSECRETabcdefgh12345678')
    const body = server.requests[0].json
    assert.ok(body.text.startsWith('Sales call - '))
    const posted = body.blocks.map((b) => b.text.text).join('\n')
    assert.ok(posted.includes('Send the contract to Priya'))
    assert.ok(!posted.includes('Thanks for joining')) // no transcript: the rule did not ask for it
    assert.ok(!server.requests[0].body.includes('PRIVATE-ASSISTANT-ANSWER')) // never the assistant Q&A

    const second = await rules.runForSession(session)
    assert.equal(second.attempted, 0)
    assert.equal(second.sent, 0)
    assert.equal(server.requests.length, 1)

    // after a restart (new rules service on the same store) it is still remembered
    const restarted = createRulesService({ getStore: store.get, setStore: store.set, connectors: service, now: () => START })
    assert.equal((await restarted.runForSession(session)).attempted, 0)
    assert.equal(server.requests.length, 1)
    assert.deepEqual(restarted.list().log.map((e) => [e.sessionId, e.ok]), [['real-1', true]])

    // a meeting that does not match the rule posts nothing
    assert.equal((await rules.runForSession(sess('real-2', { modeName: 'Interview' }))).attempted, 0)
    assert.equal((await rules.runForSession(sess('real-3', { durationMs: 10 * 60000 }))).attempted, 0)
    assert.equal((await rules.runForSession(sess('real-4', { summarySource: 'fallback' }))).attempted, 0)
    assert.equal(server.requests.length, 1)
    // and pausing stops even a matching one
    rules.setPaused(true)
    assert.equal((await rules.runForSession(sess('real-5'))).attempted, 0)
    assert.equal(server.requests.length, 1)
    const logText = JSON.stringify(store.data.connectorAutoSendLog)
    for (const secret of Object.values(SECRETS)) assert.ok(!logText.includes(secret))
    assert.ok(!logText.includes('Send the contract'))
  } finally {
    await server.close()
  }
})

test('end to end: a server error is retried once, an auth error is not', async () => {
  const flaky = await startServer(() => ({ status: 500, text: 'LEAKME' }))
  const rejecting = await startServer(() => ({ status: 403, text: 'invalid_token' }))
  try {
    const a = realSetup(flaky)
    saved(a.rules, { connectorId: 'slack', id: 'x' })
    const res = await a.rules.runForSession(sess('e1'))
    assert.equal(flaky.requests.length, 2)
    assert.deepEqual(a.sleeps, [5000])
    assert.equal(res.failed, 1)
    assert.deepEqual(res.failures, [{ connectorId: 'slack', title: 'Sales call', error: 'The service had a problem on its side. Try again in a minute.' }])
    assert.ok(!JSON.stringify(a.store.data).includes('LEAKME'))

    const b = realSetup(rejecting)
    saved(b.rules, { connectorId: 'slack', id: 'x' })
    const res2 = await b.rules.runForSession(sess('e2'))
    assert.equal(rejecting.requests.length, 1)
    assert.deepEqual(b.sleeps, [])
    assert.equal(res2.failures[0].error, 'The token was rejected. Check it and try again.')
    assert.equal(b.rules.list().log[0].ok, false)
  } finally {
    await flaky.close()
    await rejecting.close()
  }
})

test('end to end: the transcript travels only when that rule includes it; CRM rules pass their recipients', async () => {
  const hook = await startServer(() => ({ status: 200, text: 'ok' }))
  const crm = await startServer((rec) => {
    if (rec.path === '/crm/v3/objects/contacts/search') return { status: 200, json: { results: [{ id: '501' }] } }
    return { status: 201, json: { id: '9' } }
  })
  try {
    const store = createMemoryStore()
    const service = createConnectorsService({ getStore: store.get, setStore: store.set, baseUrls: { hubspot: crm.url }, timeoutMs: 2000, now: () => START })
    assert.equal(service.save('webhook', { url: `${hook.url}/in` }).ok, true)
    assert.equal(service.save('hubspot', { token: SECRETS.hubspot }).ok, true)
    const rules = createRulesService({ getStore: store.get, setStore: store.set, connectors: service, now: () => START, sleep: async () => {} })
    saved(rules, { connectorId: 'webhook', id: 'plain' })
    saved(rules, { connectorId: 'webhook', id: 'full', includeTranscript: true })
    saved(rules, { connectorId: 'hubspot', id: 'crm', recipients: ['known@x.com'] })
    const res = await rules.runForSession(sess('multi'))
    assert.equal(res.sent, 3)
    assert.equal(hook.requests.length, 2)
    assert.equal(hook.requests[0].json.transcript, undefined)
    assert.ok(hook.requests[1].json.transcript.includes('Asha: Thanks for joining.'))
    assert.ok(hook.requests.every((r) => !r.body.includes('PRIVATE-ASSISTANT-ANSWER')))
    assert.deepEqual(crm.requests.map((r) => r.path), ['/crm/v3/objects/contacts/search', '/crm/v3/objects/notes'])
    assert.equal(crm.requests[0].json.filterGroups[0].filters[0].value, 'known@x.com')
    assert.ok(!crm.requests[1].json.properties.hs_note_body.includes('Thanks for joining'))
  } finally {
    await hook.close()
    await crm.close()
  }
})

test('end to end: a rule for a connector that is not set up is saved but never fires', async () => {
  const server = await startServer(() => ({ status: 200, text: 'ok' }))
  try {
    const store = createMemoryStore()
    const service = createConnectorsService({ getStore: store.get, setStore: store.set, baseUrls: { slack: server.url }, now: () => START })
    const rules = createRulesService({ getStore: store.get, setStore: store.set, connectors: service, now: () => START, sleep: async () => {} })
    saved(rules, { connectorId: 'slack', id: 'early' })
    const res = await rules.runForSession(sess('s1'))
    assert.equal(res.attempted, 0)
    assert.equal(res.results[0].reason, 'not-configured')
    assert.equal(server.requests.length, 0)
    assert.equal(service.save('slack', { webhookUrl: SECRETS.slack }).ok, true)
    assert.equal((await rules.runForSession(sess('s2'))).sent, 1)
    assert.equal(server.requests.length, 1)
  } finally {
    await server.close()
  }
})
