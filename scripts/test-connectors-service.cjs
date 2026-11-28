// Copyright (c) 2026 VeilAssist. All rights reserved.
// Connectors service: catalog, save / remove validation, masked status, test() and send() bookkeeping.
const test = require('node:test')
const assert = require('node:assert/strict')

const connectors = require('../lib/connectors/index.cjs')
const { createConnectorsService, CONNECTOR_IDS, CONNECTOR_SECRET_KEYS, CONNECTOR_STORE_KEYS } = connectors
const { startServer, createMemoryStore, sampleSession, SECRETS, fakeGoogle } = require('./test-connectors-kit.cjs')

const NOW = 1_800_000_000_000

function makeService(extra = {}) {
  const store = createMemoryStore(extra.initial || {})
  const svc = createConnectorsService({
    getStore: store.get,
    setStore: extra.noSet ? undefined : store.set,
    now: () => NOW,
    googleGmail: extra.google === undefined ? null : extra.google,
    baseUrls: extra.baseUrls,
    fetchImpl: extra.fetchImpl,
    timeoutMs: extra.timeoutMs || 3000,
  })
  return { svc, store }
}

const VALID = {
  slack: { webhookUrl: SECRETS.slack },
  notion: { token: SECRETS.notionToken, parentPage: SECRETS.notionPage },
  hubspot: { token: SECRETS.hubspot },
  affinity: { apiKey: SECRETS.affinity },
  webhook: { url: 'https://hooks.example.com/catch/abc123', secret: SECRETS.webhookSecret },
}

// ---------------------------------------------------------------------------------------------------------
// catalog
// ---------------------------------------------------------------------------------------------------------

test('catalog: the six connectors, in a stable shape', () => {
  const { svc } = makeService()
  const catalog = svc.getCatalog()
  assert.deepEqual(catalog.map((c) => c.id), ['slack', 'notion', 'gmail', 'hubspot', 'affinity', 'webhook'])
  assert.deepEqual(CONNECTOR_IDS, ['slack', 'notion', 'gmail', 'hubspot', 'affinity', 'webhook'])
  assert.equal(new Set(catalog.map((c) => c.id)).size, 6)
  assert.equal(new Set(catalog.map((c) => c.name)).size, 6)
  assert.ok(!catalog.some((c) => /salesforce/i.test(c.id)))
})

test('catalog: every entry is complete and consistent', () => {
  const { svc } = makeService()
  for (const c of svc.getCatalog()) {
    for (const key of ['id', 'name', 'group', 'summary', 'sends', 'helpUrl', 'recipientHelp', 'testDescription']) assert.equal(typeof c[key], 'string', `${c.id}.${key}`)
    assert.ok(['Email and workspace', 'CRM', 'Automation'].includes(c.group), c.id)
    assert.ok(c.summary.length > 10 && c.sends.length > 10 && c.testDescription.length > 10, c.id)
    assert.ok(Array.isArray(c.setup) && c.setup.length >= 3 && c.setup.length <= 5, `${c.id} setup steps`)
    assert.ok(c.setup.every((s) => typeof s === 'string' && s.length > 10), c.id)
    assert.equal(new Set(c.setup).size, c.setup.length, `${c.id} duplicate steps`)
    assert.match(c.helpUrl, /^https:\/\/[a-z0-9.-]+\//, c.id)
    assert.equal(typeof c.needsRecipient, 'boolean', c.id)
    assert.ok(Array.isArray(c.fields), c.id)
    const keys = c.fields.map((f) => f.key)
    assert.equal(new Set(keys).size, keys.length, `${c.id} duplicate field keys`)
    for (const f of c.fields) {
      assert.ok(['secret', 'text', 'url'].includes(f.kind), `${c.id}.${f.key} kind`)
      assert.equal(typeof f.label, 'string')
      assert.equal(typeof f.required, 'boolean')
      assert.equal(typeof f.placeholder, 'string')
      assert.equal(typeof f.help, 'string')
    }
    assert.ok(c.sends.length < 400, `${c.id} sends should stay short`)
  }
})

test('catalog: CRMs need a recipient, Gmail takes an optional one, the rest none', () => {
  const byId = Object.fromEntries(makeService().svc.getCatalog().map((c) => [c.id, c]))
  assert.equal(byId.hubspot.needsRecipient, true)
  assert.equal(byId.affinity.needsRecipient, true)
  for (const id of ['slack', 'notion', 'gmail', 'webhook']) assert.equal(byId[id].needsRecipient, false, id)
  assert.equal(byId.gmail.recipientOptional, true)
  assert.ok(byId.hubspot.recipientHelp.length > 10)
  assert.equal(byId.gmail.fields.length, 0)
  assert.equal(byId.notion.fields.length, 2)
  assert.equal(byId.webhook.group, 'Automation')
  assert.equal(byId.hubspot.group, 'CRM')
  assert.equal(byId.affinity.group, 'CRM')
  assert.ok(byId.gmail.sends.includes('never sends'))
})

test('catalog: a copy is returned, so callers cannot change it', () => {
  const { svc } = makeService()
  const a = svc.getCatalog()
  a[0].name = 'Changed'
  a[0].setup.push('x')
  assert.equal(svc.getCatalog()[0].name, 'Slack')
})

test('store keys: the documented names, secrets marked, status key not a secret', () => {
  assert.deepEqual([...CONNECTOR_STORE_KEYS].sort(), [
    'connectorAffinityKey',
    'connectorHubspotToken',
    'connectorNotionParentPage',
    'connectorNotionToken',
    'connectorSlackWebhookUrl',
    'connectorStatus',
    'connectorWebhookSecret',
    'connectorWebhookUrl',
  ])
  for (const key of CONNECTOR_SECRET_KEYS) assert.ok(CONNECTOR_STORE_KEYS.includes(key), key)
  assert.ok(!CONNECTOR_SECRET_KEYS.includes('connectorStatus'))
  for (const key of ['connectorSlackWebhookUrl', 'connectorNotionToken', 'connectorHubspotToken', 'connectorAffinityKey', 'connectorWebhookUrl', 'connectorWebhookSecret']) {
    assert.ok(CONNECTOR_SECRET_KEYS.includes(key), key)
  }
  assert.ok(!CONNECTOR_SECRET_KEYS.includes('connectorNotionParentPage'))
})

test('the module exports what the main process needs', () => {
  for (const name of ['createConnectorsService', 'buildRecap', 'providers', 'CONNECTOR_IDS', 'CONNECTOR_SECRET_KEYS', 'CONNECTOR_STORE_KEYS', 'converters', 'markdownToSlackBlocks', 'markdownToNotionBlocks', 'markdownToHtml', 'markdownToPlainText']) {
    assert.ok(connectors[name] !== undefined, name)
  }
  assert.deepEqual(Object.keys(connectors.providers).sort(), ['affinity', 'gmail', 'hubspot', 'notion', 'slack', 'webhook'])
  for (const p of Object.values(connectors.providers)) {
    assert.equal(typeof p.id, 'string')
    for (const fn of ['validate', 'test', 'send']) assert.equal(typeof p[fn], 'function', `${p.id}.${fn}`)
  }
})

// ---------------------------------------------------------------------------------------------------------
// save / remove
// ---------------------------------------------------------------------------------------------------------

test('save: valid fields are stored under the documented keys', () => {
  const { svc, store } = makeService()
  for (const id of Object.keys(VALID)) assert.deepEqual(svc.save(id, VALID[id]), { ok: true }, id)
  assert.equal(store.data.connectorSlackWebhookUrl, SECRETS.slack)
  assert.equal(store.data.connectorNotionToken, SECRETS.notionToken)
  assert.equal(store.data.connectorNotionParentPage, SECRETS.notionPageId) // a link is stored as its 32-hex id
  assert.equal(store.data.connectorHubspotToken, SECRETS.hubspot)
  assert.equal(store.data.connectorAffinityKey, SECRETS.affinity)
  assert.equal(store.data.connectorWebhookUrl, 'https://hooks.example.com/catch/abc123')
  assert.equal(store.data.connectorWebhookSecret, SECRETS.webhookSecret)
})

test('save: bad input is refused with a plain sentence and nothing is stored', () => {
  const { svc, store } = makeService()
  const bad = [
    ['slack', { webhookUrl: 'https://example.com/services/T01ABCDEF/B01ABCDEF/abcdef' }],
    ['slack', { webhookUrl: '' }],
    ['slack', {}],
    ['notion', { token: 'short', parentPage: SECRETS.notionPage }],
    ['notion', { token: SECRETS.notionToken, parentPage: 'https://example.com/page' }],
    ['notion', { token: SECRETS.notionToken }],
    ['hubspot', { token: 'too short' }],
    ['hubspot', { token: '' }],
    ['affinity', { apiKey: '' }],
    ['affinity', { apiKey: 'has space' }],
    ['webhook', { url: 'http://example.com/hook' }],
    ['webhook', { url: 'https://user:pw@example.com/hook' }],
    ['webhook', { url: 'https://example.com/hook', secret: 'a\nb' }],
  ]
  for (const [id, fields] of bad) {
    const res = svc.save(id, fields)
    assert.equal(res.ok, false, `${id} ${JSON.stringify(fields)}`)
    assert.equal(typeof res.error, 'string')
    assert.ok(res.error.length > 10)
  }
  assert.deepEqual(store.data, {})
  assert.equal(svc.save('nope', {}).ok, false)
  assert.equal(svc.save('slack', null).ok, false)
})

test('save: accepts loopback http for the webhook and an IPv6 loopback', () => {
  const { svc } = makeService()
  assert.equal(svc.save('webhook', { url: 'http://localhost:5678/webhook/abc' }).ok, true)
  assert.equal(svc.save('webhook', { url: 'http://[::1]:5678/x' }).ok, true)
  assert.equal(svc.save('webhook', { url: 'http://127.0.0.1/x' }).ok, true)
  assert.equal(svc.save('webhook', { url: 'http://192.168.1.10/x' }).ok, false)
})

test('save: a field that is not mentioned keeps its value, and an empty optional field clears it', () => {
  const { svc, store } = makeService()
  svc.save('notion', VALID.notion)
  assert.equal(svc.save('notion', { parentPage: 'https://www.notion.so/Other-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }).ok, true)
  assert.equal(store.data.connectorNotionToken, SECRETS.notionToken)
  assert.equal(store.data.connectorNotionParentPage, 'a'.repeat(32))
  svc.save('webhook', VALID.webhook)
  assert.equal(svc.save('webhook', { secret: '' }).ok, true)
  assert.equal(store.data.connectorWebhookSecret, '')
  assert.equal(store.data.connectorWebhookUrl, 'https://hooks.example.com/catch/abc123')
})

test('save: needs a way to persist; Gmail has nothing to save', () => {
  const { svc } = makeService({ noSet: true })
  assert.equal(svc.save('slack', VALID.slack).ok, false)
  assert.deepEqual(makeService().svc.save('gmail', {}), { ok: true })
})

test('remove clears the keys and the status of that connector only', () => {
  const { svc, store } = makeService()
  svc.save('slack', VALID.slack)
  svc.save('hubspot', VALID.hubspot)
  store.data.connectorStatus = { slack: { lastTest: { ok: true, at: 1 }, lastSend: null }, hubspot: { lastTest: { ok: true, at: 2 }, lastSend: null } }
  assert.deepEqual(svc.remove('slack'), { ok: true })
  assert.equal(store.data.connectorSlackWebhookUrl, '')
  assert.equal(store.data.connectorStatus.slack, undefined)
  assert.ok(store.data.connectorStatus.hubspot)
  assert.equal(store.data.connectorHubspotToken, SECRETS.hubspot)
  const status = svc.getStatus()
  assert.equal(status.slack.configured, false)
  assert.equal(status.slack.summary, null)
  assert.equal(status.slack.lastTest, null)
  assert.equal(status.hubspot.configured, true)
  assert.equal(svc.remove('nope').ok, false)
})

// ---------------------------------------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------------------------------------

test('status: nothing is configured at first', () => {
  const { svc } = makeService()
  const status = svc.getStatus()
  assert.deepEqual(Object.keys(status), CONNECTOR_IDS)
  for (const id of CONNECTOR_IDS) {
    assert.deepEqual(status[id], { configured: false, summary: null, lastTest: null, lastSend: null }, id)
  }
})

test('status: summaries are masked hints and never hold a secret', () => {
  const { svc, store } = makeService({ google: fakeGoogle({ email: 'someone@gmail.com' }) })
  for (const id of Object.keys(VALID)) svc.save(id, VALID[id])
  const status = svc.getStatus()
  assert.equal(status.slack.summary, 'hooks.slack.com/services/T…/…')
  assert.equal(status.notion.summary, `Token ending …${SECRETS.notionToken.slice(-4)}, page set`)
  assert.equal(status.hubspot.summary, `Token ending …${SECRETS.hubspot.slice(-4)}`)
  assert.equal(status.affinity.summary, `Key ending …${SECRETS.affinity.slice(-4)}`)
  assert.equal(status.webhook.summary, 'Posts to hooks.example.com/… (signed)')
  assert.equal(status.gmail.summary, 'Connected as someone@gmail.com')
  assert.ok(CONNECTOR_IDS.every((id) => status[id].configured === true), 'all configured')
  const dump = JSON.stringify([status, store.data.connectorStatus])
  for (const secret of Object.values(SECRETS)) assert.ok(!dump.includes(secret), secret.slice(0, 10))
  assert.ok(!dump.includes('catch/abc123')) // the webhook path may hold a secret too
  assert.ok(!dump.includes('T01ABCDEF'))
})

test('status: Gmail follows the Google connection', () => {
  assert.equal(makeService().svc.getStatus().gmail.configured, false)
  assert.equal(makeService({ google: fakeGoogle({ connected: false }) }).svc.getStatus().gmail.configured, false)
  const connected = makeService({ google: fakeGoogle({ email: null }) }).svc.getStatus().gmail
  assert.equal(connected.configured, true)
  assert.equal(connected.summary, 'Connected to Google')
  const throwing = { isConnected: () => { throw new Error('x') } }
  assert.equal(makeService({ google: throwing }).svc.getStatus().gmail.configured, false)
})

test('status: a stored value that fails validation counts as not configured', () => {
  const { svc } = makeService({ initial: { connectorSlackWebhookUrl: 'https://evil.example/services/T01ABCDEF/B01ABCDEF/abcdef', connectorHubspotToken: 'short' } })
  const status = svc.getStatus()
  assert.equal(status.slack.configured, false)
  assert.equal(status.hubspot.configured, false)
  assert.equal(status.slack.summary, null)
})

test('status: junk in the stored status object is ignored', () => {
  const { svc } = makeService({ initial: { connectorStatus: { slack: { lastTest: { ok: 'yes', at: 'later', error: 5 }, lastSend: 'x' }, evil: { lastTest: { ok: true, at: 1 } } } } })
  const status = svc.getStatus()
  assert.deepEqual(status.slack.lastTest, { ok: false, at: 0 })
  assert.equal(status.slack.lastSend, null)
  assert.equal(status.evil, undefined)
})

// ---------------------------------------------------------------------------------------------------------
// test() and send() bookkeeping
// ---------------------------------------------------------------------------------------------------------

test('test() and send(): unknown, unconfigured and bad input never reach the network', async () => {
  let calls = 0
  const { svc } = makeService({ fetchImpl: async () => { calls += 1; return new Response('ok') } })
  assert.equal((await svc.test('nope')).ok, false)
  assert.equal((await svc.send('nope', { session: sampleSession() })).error, 'That connector does not exist.')
  const t = await svc.test('slack')
  assert.deepEqual(t, { ok: false, latencyMs: 0, error: 'Set this connector up first.', code: 'not-configured' })
  assert.equal((await svc.send('slack', { session: sampleSession() })).error, 'Set this connector up first.')
  assert.equal((await svc.test('gmail')).error, 'Connect Google first (Settings, Meetings)')
  svc.save('slack', VALID.slack)
  assert.equal((await svc.send('slack', {})).error, 'Pick a meeting to send first.')
  assert.equal((await svc.send('slack', { session: 'text' })).error, 'Pick a meeting to send first.')
  assert.equal((await svc.send('slack', { session: { id: 'x', summary: '   ', transcriptLines: [] } })).error, 'There is nothing to send for this meeting.')
  assert.equal((await svc.send('slack', undefined)).error, 'Pick a meeting to send first.')
  assert.equal(calls, 0)
})

test('test() and send() record the last result with the time, and keep errors fixed', async () => {
  const server = await startServer((rec) => (rec.json && rec.json.text && rec.json.text.startsWith('Test') ? { status: 200, text: 'ok' } : { status: 404, text: 'no_service' }))
  try {
    const { svc, store } = makeService({ baseUrls: { slack: server.url } })
    svc.save('slack', VALID.slack)
    const t = await svc.test('slack')
    assert.equal(t.ok, true)
    assert.equal(typeof t.latencyMs, 'number')
    assert.deepEqual(svc.getStatus().slack.lastTest, { ok: true, at: NOW })
    assert.equal(svc.getStatus().slack.lastSend, null)
    const s = await svc.send('slack', { session: sampleSession() })
    assert.equal(s.ok, false)
    const status = svc.getStatus().slack
    assert.deepEqual(status.lastSend, { ok: false, at: NOW, error: s.error })
    assert.deepEqual(status.lastTest, { ok: true, at: NOW })
    assert.deepEqual(JSON.parse(JSON.stringify(store.data.connectorStatus)), store.data.connectorStatus) // plain JSON
  } finally {
    await server.close()
  }
})

test('saving new settings clears the old test result but keeps the send history', async () => {
  const server = await startServer(() => ({ status: 200, text: 'ok' }))
  try {
    const { svc } = makeService({ baseUrls: { slack: server.url } })
    svc.save('slack', VALID.slack)
    await svc.test('slack')
    await svc.send('slack', { session: sampleSession() })
    svc.save('slack', { webhookUrl: 'https://hooks.slack.com/services/T02ZZZZZZ/B02ZZZZZZ/otherSECRET123456' })
    const status = svc.getStatus().slack
    assert.equal(status.lastTest, null)
    assert.equal(status.lastSend.ok, true)
  } finally {
    await server.close()
  }
})

test('send: a second send to the same connector while one is running is refused (no duplicate posts)', async () => {
  const server = await startServer(() => ({ status: 200, text: 'ok' }))
  try {
    const slowFetch = async (...args) => {
      await new Promise((r) => setTimeout(r, 120))
      return fetch(...args)
    }
    const { svc } = makeService({ baseUrls: { slack: server.url }, fetchImpl: slowFetch })
    svc.save('slack', VALID.slack)
    const [a, b] = await Promise.all([svc.send('slack', { session: sampleSession() }), svc.send('slack', { session: sampleSession() })])
    assert.equal(a.ok, true)
    assert.equal(b.ok, false)
    assert.equal(b.error, 'A send to this connector is already in progress.')
    assert.equal(server.requests.length, 1)
    assert.equal((await svc.send('slack', { session: sampleSession() })).ok, true) // free again afterwards
  } finally {
    await server.close()
  }
})

test('send: recipients are used only by connectors that take them, validated, de-duplicated and capped at 20', async () => {
  const server = await startServer((rec) => {
    if (rec.path.endsWith('/search')) return { status: 200, json: { results: [{ id: '1' }] } }
    if (rec.path.endsWith('/notes')) return { status: 201, json: { id: '2' } }
    return { status: 200, text: 'ok' }
  })
  try {
    const { svc } = makeService({ baseUrls: { hubspot: server.url, slack: server.url } })
    svc.save('hubspot', VALID.hubspot)
    svc.save('slack', VALID.slack)
    const many = Array.from({ length: 25 }, (_, i) => `person${i}@example.com`)
    const res = await svc.send('hubspot', { session: sampleSession(), recipientEmails: [...many, 'PERSON0@example.com'] })
    assert.equal(res.ok, true)
    assert.equal(server.requests.filter((r) => r.path.endsWith('/search')).length, 20)
    assert.equal(server.requests.filter((r) => r.path.endsWith('/notes')).length, 20)
    assert.ok(res.detail.includes('Only the first 20 email addresses were used.'))
    server.requests.length = 0
    await svc.send('slack', { session: sampleSession(), recipientEmails: ['leak@example.com'] })
    assert.ok(!server.requests[0].body.includes('leak@example.com'))
  } finally {
    await server.close()
  }
})

test('send: the transcript flag must be exactly true', async () => {
  const server = await startServer(() => ({ status: 200, text: 'ok' }))
  try {
    const { svc } = makeService({ baseUrls: { slack: server.url } })
    svc.save('slack', VALID.slack)
    for (const flag of ['true', 1, 'yes', undefined, false, null]) {
      await svc.send('slack', { session: sampleSession(), includeTranscript: flag })
    }
    assert.ok(server.requests.every((r) => !r.body.includes('Thanks for joining')))
    await svc.send('slack', { session: sampleSession(), includeTranscript: true })
    assert.ok(server.requests[server.requests.length - 1].body.includes('Thanks for joining'))
  } finally {
    await server.close()
  }
})

test('the service works with a throwing store and never throws itself', async () => {
  const svc = createConnectorsService({
    getStore: () => {
      throw new Error('store is locked')
    },
    setStore: () => {
      throw new Error('disk full')
    },
  })
  assert.equal(svc.getStatus().slack.configured, false)
  assert.equal(svc.save('slack', VALID.slack).ok, false)
  assert.equal(svc.remove('slack').ok, false)
  assert.equal((await svc.send('slack', { session: sampleSession() })).ok, false)
  assert.equal((await svc.test('slack')).ok, false)
})
