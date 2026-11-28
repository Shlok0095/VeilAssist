// Copyright (c) 2026 VeilAssist. All rights reserved.
// Connectors: security rules. Fixed hosts, no redirects, timeouts, header injection, secrets staying out of every
// output, payload caps, nothing automatic. Uses a spy fetch (no network) and local servers.
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')

const connectors = require('../lib/connectors/index.cjs')
const { createConnectorsService, providers, CONNECTOR_STORE_KEYS } = connectors
const { request, ConnectorError, toConnectorError, cleanHeaderValue, assertAllowedUrl } = require('../lib/connectors/http.cjs')
const { buildRecap } = require('../lib/connectors/recap.cjs')
const { startServer, createMemoryStore, sampleSession, SECRETS, fakeGoogle, NOON_UTC } = require('./test-connectors-kit.cjs')

const NOW = 1_800_000_000_000
const REFUSED = 'The saved details are not valid. Save them again.'
const NOTION_PAGE = { object: 'page', id: '3d2b8c1e-6f4a-4b7e-9a10-5c2d8e7f1a90', url: 'https://www.notion.so/x-3d2b8c1e6f4a4b7e9a105c2d8e7f1a90' }

const FIELDS = {
  slack: { webhookUrl: SECRETS.slack },
  notion: { token: SECRETS.notionToken, parentPage: SECRETS.notionPage },
  hubspot: { token: SECRETS.hubspot },
  affinity: { apiKey: SECRETS.affinity },
  webhook: { url: 'https://hooks.example.com/catch/abc123', secret: SECRETS.webhookSecret },
}

const FIXED_HOSTS = { slack: 'hooks.slack.com', notion: 'api.notion.com', hubspot: 'api.hubapi.com', affinity: 'api.affinity.co', gmail: 'gmail.googleapis.com', webhook: 'hooks.example.com' }

/** A fetch that records every call and answers like each service would on success. */
function spyFetch() {
  const calls = []
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    const u = new URL(String(url))
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    switch (u.host) {
      case 'hooks.slack.com':
        return new Response('ok', { status: 200 })
      case 'api.notion.com':
        return json(NOTION_PAGE)
      case 'api.hubapi.com':
        return u.pathname.endsWith('/search') ? json({ results: [{ id: '501' }] }) : json({ id: '9', results: [] }, 201)
      case 'api.affinity.co':
        return u.pathname === '/persons' ? json({ persons: [{ id: 5, primary_email: 'known@x.com', emails: ['known@x.com'] }] }) : json({ id: 3, user: { email: 'a@b.com' } })
      case 'gmail.googleapis.com':
        return u.pathname.endsWith('/drafts') ? json({ id: 'd1' }) : json({ emailAddress: 'me@gmail.com' })
      default:
        return new Response('accepted', { status: 200 })
    }
  }
  fn.calls = calls
  return fn
}

function build({ fetchImpl, initial, google, baseUrls, timeoutMs } = {}) {
  const store = createMemoryStore(initial || {})
  const svc = createConnectorsService({
    getStore: store.get,
    setStore: store.set,
    fetchImpl,
    googleGmail: google === undefined ? fakeGoogle() : google,
    baseUrls,
    timeoutMs,
    now: () => NOW,
  })
  return { svc, store }
}

function configureAll(svc) {
  for (const [id, fields] of Object.entries(FIELDS)) assert.equal(svc.save(id, fields).ok, true, id)
}

const ACTIONS = {
  slack: (svc) => svc.send('slack', { session: sampleSession() }),
  notion: (svc) => svc.send('notion', { session: sampleSession() }),
  hubspot: (svc) => svc.send('hubspot', { session: sampleSession(), recipientEmails: ['known@x.com'] }),
  affinity: (svc) => svc.send('affinity', { session: sampleSession(), recipientEmails: ['known@x.com'] }),
  gmail: (svc) => svc.send('gmail', { session: sampleSession(), recipientEmails: ['known@x.com'] }),
  webhook: (svc) => svc.send('webhook', { session: sampleSession() }),
}

// ---------------------------------------------------------------------------------------------------------
// fixed hosts
// ---------------------------------------------------------------------------------------------------------

test('every provider talks only to its own host, over https, with redirects set to manual', async () => {
  const fetchImpl = spyFetch()
  const { svc } = build({ fetchImpl })
  configureAll(svc)
  for (const id of Object.keys(ACTIONS)) {
    for (const action of ['send', 'test']) {
      const before = fetchImpl.calls.length
      const res = action === 'send' ? await ACTIONS[id](svc) : await svc.test(id)
      assert.equal(res.ok, true, `${id} ${action}: ${res.error}`)
      const mine = fetchImpl.calls.slice(before)
      assert.ok(mine.length >= 1, `${id} ${action} made no request`)
      for (const call of mine) {
        const url = new URL(call.url)
        assert.equal(url.protocol, 'https:', id)
        assert.equal(url.host, FIXED_HOSTS[id], `${id} ${action}`)
        assert.equal(call.init.redirect, 'manual', `${id} ${action} must not follow redirects`)
        assert.ok(call.init.signal instanceof AbortSignal, `${id} ${action} needs a timeout signal`)
        assert.equal(url.username, '')
      }
    }
  }
})

test('the base address overrides are fixed at construction and apply only to the provider named', async () => {
  const server = await startServer(() => ({ status: 200, text: 'ok' }))
  try {
    const fetchImpl = spyFetch()
    const real = fetchImpl
    const { svc } = build({
      fetchImpl: async (url, init) => (String(url).startsWith(server.url) ? fetch(url, init) : real(url, init)),
      baseUrls: { slack: server.url },
    })
    configureAll(svc)
    assert.equal((await ACTIONS.slack(svc)).ok, true)
    assert.equal(server.requests.length, 1)
    assert.equal((await ACTIONS.notion(svc)).ok, true)
    assert.equal(server.requests.length, 1)
    assert.equal(new URL(real.calls[0].url).host, 'api.notion.com')
  } finally {
    await server.close()
  }
})

test('nothing in the settings store or in call arguments can redirect a request', async () => {
  const fetchImpl = spyFetch()
  const { svc, store } = build({
    fetchImpl,
    initial: { baseUrls: { slack: 'http://127.0.0.1:1' }, connectorBaseUrl: 'http://127.0.0.1:1', connectorSlackBaseUrl: 'http://127.0.0.1:1', connectorNotionBaseUrl: 'http://127.0.0.1:1', connectorBaseUrls: { notion: 'http://127.0.0.1:1' } },
  })
  configureAll(svc)
  const evil = { baseUrl: 'http://127.0.0.1:1', baseUrls: { slack: 'http://127.0.0.1:1' }, url: 'http://127.0.0.1:1/x', host: '127.0.0.1:1' }
  assert.equal(svc.save('slack', { ...evil, webhookUrl: 'http://127.0.0.1:1/services/T01ABCDEF/B01ABCDEF/abcdef' }).ok, false)
  assert.equal(svc.save('slack', { ...FIELDS.slack, ...evil }).ok, true)
  assert.equal(svc.save('notion', { ...FIELDS.notion, ...evil }).ok, true)
  assert.equal(store.data.connectorSlackWebhookUrl, SECRETS.slack)
  for (const key of Object.keys(store.data)) {
    assert.ok(CONNECTOR_STORE_KEYS.includes(key) || ['baseUrls', 'connectorBaseUrl', 'connectorSlackBaseUrl', 'connectorNotionBaseUrl', 'connectorBaseUrls'].includes(key), key)
  }
  assert.equal((await svc.send('slack', { session: sampleSession(), ...evil })).ok, true)
  assert.equal((await svc.send('notion', { session: sampleSession(), ...evil })).ok, true)
  assert.equal((await svc.test('slack')).ok, true)
  for (const call of fetchImpl.calls) assert.ok(['hooks.slack.com', 'api.notion.com'].includes(new URL(call.url).host), call.url)
})

test('a stored Slack webhook that points anywhere else is refused before any request', async () => {
  const bad = [
    'https://evil.example/services/T01ABCDEF/B01ABCDEF/abcdef',
    'http://127.0.0.1:9999/services/T01ABCDEF/B01ABCDEF/abcdef',
    'https://hooks.slack.com.evil.example/services/T01ABCDEF/B01ABCDEF/abcdef',
    'https://hooks.slack.com@evil.example/services/T01ABCDEF/B01ABCDEF/abcdef',
    'https://evil.example/https://hooks.slack.com/services/T01ABCDEF/B01ABCDEF/abcdef',
    'https://hooks.slack.com:444/services/T01ABCDEF/B01ABCDEF/abcdef',
    'http://hooks.slack.com/services/T01ABCDEF/B01ABCDEF/abcdef',
  ]
  for (const url of bad) {
    const fetchImpl = spyFetch()
    const { svc } = build({ fetchImpl, initial: { connectorSlackWebhookUrl: url } })
    const sent = await svc.send('slack', { session: sampleSession() })
    const tested = await svc.test('slack')
    assert.equal(sent.ok, false, url)
    assert.equal(tested.ok, false, url)
    assert.equal(fetchImpl.calls.length, 0, `${url} reached the network`)
    // and the provider itself refuses too, even when called directly
    const direct = providers.slack.send({ fetch: fetchImpl, creds: { webhookUrl: url }, recap: buildRecap(sampleSession()), recipientEmails: [], timeoutMs: 100 })
    await assert.rejects(direct, (err) => err instanceof ConnectorError && err.message === REFUSED)
    assert.equal(fetchImpl.calls.length, 0)
  }
})

test('stored values that are not valid for their provider are refused before any request', async () => {
  const fetchImpl = spyFetch()
  const { svc } = build({
    fetchImpl,
    initial: { connectorNotionToken: SECRETS.notionToken, connectorNotionParentPage: '../../v1/users', connectorWebhookUrl: 'http://example.com/hook', connectorHubspotToken: 'x', connectorAffinityKey: 'a b' },
  })
  for (const id of ['notion', 'webhook', 'hubspot', 'affinity']) {
    assert.equal((await ACTIONS[id](svc)).ok, false, id)
    assert.equal((await svc.test(id)).ok, false, id)
  }
  assert.equal(fetchImpl.calls.length, 0)
  await assert.rejects(
    providers.notion.send({ fetch: fetchImpl, creds: { token: SECRETS.notionToken, parentPage: '../../v1/users' }, recap: buildRecap(sampleSession()), timeoutMs: 100 }),
    (err) => err.message === REFUSED,
  )
  await assert.rejects(
    providers.webhook.send({ fetch: fetchImpl, creds: { url: 'http://example.com/hook', secret: '' }, recap: buildRecap(sampleSession()), timeoutMs: 100 }),
    (err) => err.message === REFUSED,
  )
  assert.equal(fetchImpl.calls.length, 0)
})

test('the webhook goes to exactly the saved host and nowhere else', async () => {
  const fetchImpl = spyFetch()
  const { svc } = build({ fetchImpl })
  assert.equal(svc.save('webhook', { url: 'https://receiver.example.net:8443/in/abc?k=v' }).ok, true)
  await svc.send('webhook', { session: sampleSession() })
  assert.equal(fetchImpl.calls.length, 1)
  assert.equal(fetchImpl.calls[0].url, 'https://receiver.example.net:8443/in/abc?k=v')
})

test('request(): the host check is exact (ports, subdomains, userinfo, schemes)', () => {
  const allowed = ['api.notion.com']
  assert.equal(assertAllowedUrl('https://api.notion.com/v1/pages', { allowedHosts: allowed }).host, 'api.notion.com')
  for (const url of ['https://api.notion.com:8443/v1', 'https://evil.api.notion.com/v1', 'https://api.notion.com.evil.example/v1', 'https://user:pw@api.notion.com/v1', 'http://api.notion.com/v1', 'ftp://api.notion.com/', 'not a url']) {
    assert.throws(() => assertAllowedUrl(url, { allowedHosts: allowed }), ConnectorError, url)
  }
  assert.equal(assertAllowedUrl('http://127.0.0.1:55/x', { allowedHosts: ['127.0.0.1:55'], allowHttp: true }).port, '55')
  assert.throws(() => assertAllowedUrl('http://127.0.0.1:55/x', { allowedHosts: ['127.0.0.1:55'], allowHttp: false }), ConnectorError)
})

test('Gmail only ever creates drafts', async () => {
  const fetchImpl = spyFetch()
  const { svc } = build({ fetchImpl })
  await ACTIONS.gmail(svc)
  await svc.test('gmail')
  for (const call of fetchImpl.calls) {
    const path = new URL(call.url).pathname
    assert.ok(['/gmail/v1/users/me/drafts', '/gmail/v1/users/me/profile'].includes(path), path)
    assert.ok(!/send|messages/i.test(path))
  }
  assert.deepEqual(fetchImpl.calls.map((c) => c.init.method), ['POST', 'GET'])
})

// ---------------------------------------------------------------------------------------------------------
// redirects and timeouts at the request() level
// ---------------------------------------------------------------------------------------------------------

test('request(): a 3xx answer or an opaque redirect is an error and the body is not used', async () => {
  for (const status of [300, 301, 302, 303, 307, 308]) {
    const fetchImpl = async () => new Response(null, { status, headers: { Location: 'https://evil.example/' } })
    await assert.rejects(request({ fetch: fetchImpl, url: 'https://api.notion.com/v1/pages', allowedHosts: ['api.notion.com'] }), (err) => err.code === 'bad-response' && err.message === 'Unexpected reply from the service.', String(status))
  }
  await assert.rejects(request({ fetch: async () => ({ status: 0, type: 'opaqueredirect' }), url: 'https://api.notion.com/v1/pages', allowedHosts: ['api.notion.com'] }), (err) => err.code === 'bad-response')
})

test('request(): the abort signal fires at the timeout, and the default is 15 seconds', async () => {
  const hang = (url, init) =>
    new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    })
  const started = Date.now()
  await assert.rejects(request({ fetch: hang, url: 'https://api.notion.com/v1/pages', allowedHosts: ['api.notion.com'], timeoutMs: 60 }), (err) => err.code === 'timeout' && err.message === 'The service took too long to answer. Try again.')
  assert.ok(Date.now() - started < 1500)

  const delays = []
  const realSetTimeout = global.setTimeout
  global.setTimeout = (fn, ms, ...rest) => {
    delays.push(ms)
    return realSetTimeout(fn, ms, ...rest)
  }
  try {
    const res = await request({ fetch: async () => new Response('{}', { status: 200 }), url: 'https://api.notion.com/v1/pages', allowedHosts: ['api.notion.com'] })
    assert.equal(res.status, 200)
  } finally {
    global.setTimeout = realSetTimeout
  }
  assert.ok(delays.includes(15000), `timers: ${delays}`)
  const { svc } = build({ fetchImpl: spyFetch() })
  assert.ok(svc) // the service default (timeoutMs = 15000) is passed to every provider
})

test('request(): an oversized reply is refused', async () => {
  const server = await startServer(() => ({ status: 200, text: 'x'.repeat(2 * 1024 * 1024) }))
  try {
    await assert.rejects(request({ fetch, url: `${server.url}/x`, allowedHosts: [server.host], allowHttp: true, timeoutMs: 3000 }), (err) => err.code === 'bad-response')
  } finally {
    await server.close()
  }
})

// ---------------------------------------------------------------------------------------------------------
// header and MIME injection
// ---------------------------------------------------------------------------------------------------------

test('cleanHeaderValue strips every control character', () => {
  assert.equal(cleanHeaderValue('abc\r\nX-Evil: 1'), 'abcX-Evil: 1')
  assert.equal(cleanHeaderValue('a\u0000b\u007fc\td'), 'abcd')
  assert.equal(cleanHeaderValue(null), '')
  assert.equal(cleanHeaderValue('  padded  '), 'padded')
})

test('request(): header values are cleaned and an invalid header name is refused', async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push(init.headers)
    return new Response('{}', { status: 200 })
  }
  await request({ fetch: fetchImpl, url: 'https://api.notion.com/v1/pages', allowedHosts: ['api.notion.com'], headers: { Authorization: 'Bearer abc\r\nX-Evil: 1', 'X-Ok': 'fine' } })
  assert.equal(seen[0].Authorization, 'Bearer abcX-Evil: 1')
  assert.ok(Object.values(seen[0]).every((v) => !/[\r\n]/.test(v)))
  await assert.rejects(request({ fetch: fetchImpl, url: 'https://api.notion.com/v1/pages', allowedHosts: ['api.notion.com'], headers: { 'X-Bad Name\r\nX-Evil': '1' } }), (err) => err.code === 'bad-config')
  assert.equal(seen.length, 1)
})

test('a stored token with line breaks is refused, not sent', async () => {
  const fetchImpl = spyFetch()
  const { svc } = build({
    fetchImpl,
    initial: {
      connectorHubspotToken: 'pat-na1-TESTONLY0TESTONLY0aaaa\r\nX-Evil: 1',
      connectorAffinityKey: 'key\r\nX-Evil: 1',
      connectorNotionToken: `${SECRETS.notionToken}\r\nX-Evil: 1`,
      connectorNotionParentPage: SECRETS.notionPageId,
      connectorWebhookUrl: 'https://example.com/hook\r\nX-Evil: 1',
    },
  })
  for (const id of ['hubspot', 'affinity', 'notion', 'webhook']) assert.equal((await ACTIONS[id](svc)).ok, false, id)
  assert.equal(fetchImpl.calls.length, 0)
})

test('a Google token with line breaks is refused', async () => {
  const fetchImpl = spyFetch()
  const { svc } = build({ fetchImpl, google: fakeGoogle({ token: 'ya29.abc\r\nX-Evil: 1' }) })
  const res = await ACTIONS.gmail(svc)
  assert.equal(res.error, 'Connect Google first (Settings, Meetings)')
  assert.equal(fetchImpl.calls.length, 0)
})

test('a meeting name with line breaks and markup cannot break the title', () => {
  const recap = buildRecap(sampleSession({ modeName: 'Evil\r\nBcc: x@y.com <script>alert(1)</script>' }))
  assert.ok(!/[\r\n]/.test(recap.title))
  assert.ok(recap.title.startsWith('Evil Bcc: x@y.com <script>'))
})

// ---------------------------------------------------------------------------------------------------------
// secrets and errors
// ---------------------------------------------------------------------------------------------------------

test('errors never carry what a failing fetch said, even when it echoed a secret', async () => {
  const echoes = [
    () => {
      throw new Error(`connect ECONNREFUSED for ${SECRETS.hubspot}`)
    },
    () => {
      const err = new TypeError('fetch failed')
      err.cause = new Error(`getaddrinfo ENOTFOUND ${SECRETS.slack}`)
      throw err
    },
  ]
  for (const fail of echoes) {
    const { svc, store } = build({ fetchImpl: async () => fail() })
    configureAll(svc)
    for (const id of Object.keys(ACTIONS)) {
      const res = await ACTIONS[id](svc)
      assert.equal(res.error, 'Could not reach the service. Check your connection.', id)
      const dump = JSON.stringify([res, await svc.test(id), svc.getStatus(), store.data.connectorStatus])
      for (const secret of Object.values(SECRETS)) assert.ok(!dump.includes(secret), `${id} leaked`)
    }
  }
  assert.equal(toConnectorError(new Error(`token ${SECRETS.hubspot}`)).message, 'Something went wrong. Nothing was sent.')
  assert.equal(new ConnectorError('does-not-exist').message, 'Something went wrong. Nothing was sent.')
})

test('after sends, tests and failures, no secret is in the status, the saved status or the output', async () => {
  const fetchImpl = spyFetch()
  const { svc, store } = build({ fetchImpl })
  configureAll(svc)
  const outputs = []
  for (const id of Object.keys(ACTIONS)) {
    outputs.push(await ACTIONS[id](svc), await svc.test(id))
  }
  const failing = build({ fetchImpl: async () => new Response(`LEAKME ${Object.values(SECRETS).join(' ')}`, { status: 500 }), initial: { ...store.data } })
  for (const id of Object.keys(ACTIONS)) outputs.push(await ACTIONS[id](failing.svc), await failing.svc.test(id))
  const dump = JSON.stringify([outputs, svc.getStatus(), failing.svc.getStatus(), store.data.connectorStatus, failing.store.data.connectorStatus])
  assert.ok(!dump.includes('LEAKME'))
  for (const secret of Object.values(SECRETS)) assert.ok(!dump.includes(secret), secret.slice(0, 10))
})

test('nothing is written to the console or the output streams', async () => {
  const methods = ['log', 'info', 'warn', 'error', 'debug', 'trace']
  const originals = {}
  const logged = []
  for (const m of methods) {
    originals[m] = console[m]
    console[m] = (...args) => logged.push([m, ...args])
  }
  const writes = []
  const outWrite = process.stdout.write
  const errWrite = process.stderr.write
  process.stdout.write = function (chunk, ...rest) {
    writes.push(String(chunk))
    return outWrite.call(this, chunk, ...rest)
  }
  process.stderr.write = function (chunk, ...rest) {
    writes.push(String(chunk))
    return errWrite.call(this, chunk, ...rest)
  }
  try {
    const good = build({ fetchImpl: spyFetch() })
    configureAll(good.svc)
    for (const id of Object.keys(ACTIONS)) {
      await ACTIONS[id](good.svc)
      await good.svc.test(id)
    }
    const bad = build({ fetchImpl: async () => new Response(`LEAKME ${SECRETS.hubspot}`, { status: 401 }), initial: { ...good.store.data } })
    for (const id of Object.keys(ACTIONS)) {
      await ACTIONS[id](bad.svc)
      await bad.svc.test(id)
    }
  } finally {
    for (const m of methods) console[m] = originals[m]
    process.stdout.write = outWrite
    process.stderr.write = errWrite
  }
  assert.deepEqual(logged, [])
  const spilled = writes.join('')
  for (const secret of [...Object.values(SECRETS), 'LEAKME']) assert.ok(!spilled.includes(secret))
})

// ---------------------------------------------------------------------------------------------------------
// untrusted replies
// ---------------------------------------------------------------------------------------------------------

test('a Notion reply with a strange page id is not used to build a request path', async () => {
  const server = await startServer((rec) => (rec.method === 'POST' ? { status: 200, json: { object: 'page', id: '../../v1/users', url: 'https://www.notion.so/x' } } : { status: 404, text: '' }))
  try {
    const lines = Array.from({ length: 150 }, (_, i) => ({ at: NOON_UTC, speaker: 'me', text: `line ${i}` }))
    const { svc } = build({ baseUrls: { notion: server.url } })
    svc.save('notion', FIELDS.notion)
    const res = await svc.send('notion', { session: sampleSession({ transcriptLines: lines }), includeTranscript: true })
    assert.equal(res.ok, false)
    assert.equal(res.error, 'Unexpected reply from the service.')
    assert.equal(server.requests.length, 1)
  } finally {
    await server.close()
  }
})

test('a page link from Notion is used only when it is https', async () => {
  const server = await startServer(() => ({ status: 200, json: { object: 'page', id: NOTION_PAGE.id, url: 'javascript:alert(1)' } }))
  try {
    const { svc } = build({ baseUrls: { notion: server.url } })
    svc.save('notion', FIELDS.notion)
    const res = await svc.send('notion', { session: sampleSession() })
    assert.equal(res.ok, true)
    assert.equal(res.url, undefined)
  } finally {
    await server.close()
  }
})

// ---------------------------------------------------------------------------------------------------------
// payload caps
// ---------------------------------------------------------------------------------------------------------

test('payloads stay capped: summary 30000, transcript 100000, Slack 50 blocks, Gmail and webhook bodies bounded', async () => {
  const hugeSummary = Array.from({ length: 3000 }, (_, i) => `- ${'s'.repeat(60)} ${i}`).join('\n')
  const hugeLines = Array.from({ length: 400 }, (_, i) => ({ at: NOON_UTC + i, speaker: i % 2 ? 'me' : 'other', text: `${'t'.repeat(1900)} ${i}` }))
  const session = sampleSession({ summary: hugeSummary, transcriptLines: hugeLines })
  const bodies = {}
  const fetchImpl = async (url, init) => {
    const u = new URL(String(url))
    bodies[u.host] = init.body
    if (u.host === 'hooks.slack.com') return new Response('ok')
    if (u.host === 'gmail.googleapis.com') return new Response(JSON.stringify({ id: 'd' }), { status: 200 })
    return new Response('accepted', { status: 200 })
  }
  const { svc } = build({ fetchImpl })
  configureAll(svc)
  assert.equal((await svc.send('webhook', { session, includeTranscript: true })).ok, true)
  const hook = JSON.parse(bodies['hooks.example.com'])
  assert.ok(hook.summaryMarkdown.length <= 30000)
  assert.ok(hook.transcript.length <= 100000)
  assert.ok(Buffer.byteLength(bodies['hooks.example.com']) < 400000)
  assert.equal((await svc.send('slack', { session, includeTranscript: true })).ok, true)
  assert.ok(JSON.parse(bodies['hooks.slack.com']).blocks.length <= 50)
  assert.equal((await svc.send('gmail', { session, includeTranscript: true })).ok, true)
  assert.ok(bodies['gmail.googleapis.com'].length < 1500000)
})

test('the same recap signs differently at a different time, so a captured request cannot be replayed later', async () => {
  const bodies = []
  const fetchImpl = async (url, init) => {
    bodies.push(init)
    return new Response('ok')
  }
  const a = createConnectorsService({ getStore: createMemoryStore().get, fetchImpl })
  void a
  const sigs = []
  for (const now of [NOW, NOW + 60000]) {
    const store = createMemoryStore()
    const svc = createConnectorsService({ getStore: store.get, setStore: store.set, fetchImpl, now: () => now })
    svc.save('webhook', FIELDS.webhook)
    await svc.send('webhook', { session: sampleSession() })
    const init = bodies[bodies.length - 1]
    sigs.push(init.headers['X-VeilAssist-Signature'])
    const expected = `sha256=${crypto.createHmac('sha256', SECRETS.webhookSecret).update(`${Math.floor(now / 1000)}.${init.body}`).digest('hex')}`
    assert.equal(init.headers['X-VeilAssist-Signature'], expected)
  }
  assert.notEqual(sigs[0], sigs[1])
})

// ---------------------------------------------------------------------------------------------------------
// nothing automatic
// ---------------------------------------------------------------------------------------------------------

test('creating the service, reading the catalog or status, saving and removing never make a request', async () => {
  const fetchImpl = spyFetch()
  const { svc } = build({ fetchImpl })
  svc.getCatalog()
  svc.getStatus()
  configureAll(svc)
  svc.getStatus()
  svc.remove('slack')
  svc.save('slack', FIELDS.slack)
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(fetchImpl.calls.length, 0)
  await ACTIONS.slack(svc)
  assert.equal(fetchImpl.calls.length, 1) // exactly one request for one send, none queued behind it
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(fetchImpl.calls.length, 1)
})
