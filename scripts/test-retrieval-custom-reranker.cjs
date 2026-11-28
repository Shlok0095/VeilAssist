// Copyright (c) 2026 VeilAssist. All rights reserved.
// Custom reranker server: address rules, request/reply shapes (TEI, Cohere/Infinity/Jina style), auto detection,
// safety rules (redirects, size, timeouts, headers, secrets) and how the service degrades. Every server here is a
// real node:http server on 127.0.0.1; nothing leaves this machine.
//   node --test scripts/test-retrieval-custom-reranker.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const util = require('node:util')
const Module = require('node:module')

const retrieval = require('../lib/retrieval/index.cjs')
const custom = require('../lib/retrieval/customReranker.cjs')
const provider = require('../lib/retrieval/providers/customRerank.cjs')
const catalogModule = require('../lib/retrieval/catalog.cjs')
const C = require('../lib/retrieval/constants.cjs')
const { RetrievalError } = require('../lib/retrieval/http.cjs')

const { createRetrievalService, classifyCustomHost } = retrieval
const SECRET = 'sk-SECRET-custom-key-0123456789'

// ---------------------------------------------------------------------------------------------------------
// real local servers
// ---------------------------------------------------------------------------------------------------------

const opened = []

async function startServer(handler) {
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      let body = null
      try {
        body = JSON.parse(raw)
      } catch {
        // not JSON
      }
      const record = { method: req.method, path: req.url, headers: req.headers, raw, body }
      requests.push(record)
      res.on('error', () => {})
      handler(req, res, record)
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const handle = {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    close: () =>
      new Promise((resolve) => {
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
  opened.push(handle)
  return handle
}

test.after(async () => {
  for (const s of opened) await s.close()
})

const send = (res, status, body, headers = {}) => {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  res.end(text)
}

/** How relevant a passage is: shared words, and a big bonus for the marker word "zebra". */
const relevance = (query, doc) => {
  const q = new Set(String(query).toLowerCase().match(/[a-z]+/g) || [])
  const words = String(doc).toLowerCase().match(/[a-z]+/g) || []
  return words.filter((w) => q.has(w)).length / 10 + (words.includes('zebra') ? 5 : 0)
}

/** Hugging Face Text Embeddings Inference: { query, texts } -> [{ index, score }] (422 for any other body). */
function teiServer({ path: route = '/rerank', requireKey = null, reverse = false } = {}) {
  return startServer((req, res, rec) => {
    if (req.url !== route) return send(res, 404, { error: 'not found' })
    if (requireKey && req.headers.authorization !== `Bearer ${requireKey}`) return send(res, 401, { error: `bad key ${req.headers.authorization || ''}` })
    const b = rec.body
    if (!b || !Array.isArray(b.texts)) return send(res, 422, { error: 'Failed to deserialize the JSON body', error_type: 'Validation' })
    const rows = b.texts.map((t, index) => ({ index, score: relevance(b.query, t) * (reverse ? -1 : 1) }))
    rows.sort((x, y) => y.score - x.score)
    send(res, 200, rows)
  })
}

/** Cohere / Infinity / LM Studio style: { query, documents } -> { results: [{ index, relevance_score }] } (400 otherwise). */
function cohereServer({ path: route = '/rerank', requireKey = null, scoreKey = 'relevance_score', extra = false, reverse = false } = {}) {
  return startServer((req, res, rec) => {
    if (req.url !== route) return send(res, 404, { error: 'not found' })
    if (requireKey && req.headers.authorization !== `Bearer ${requireKey}`) return send(res, 401, { error: `bad key ${req.headers.authorization || ''}` })
    const b = rec.body
    if (!b || !Array.isArray(b.documents)) return send(res, 400, { error: 'documents is required' })
    const results = b.documents.map((d, index) => {
      const row = { index, [scoreKey]: relevance(b.query, d) * (reverse ? -1 : 1) }
      if (extra) row.document = { text: d }
      return row
    })
    results.sort((x, y) => y[scoreKey] - x[scoreKey])
    send(res, 200, extra ? { id: 'rr-1', model: b.model || 'default', results, usage: { total_tokens: 12 } } : { results })
  })
}

const docs = (n, mark = 5) => Array.from({ length: n }, (_, i) => `passage number ${i} about the project ${i === mark ? 'zebra' : ''}`.trim())

// ---------------------------------------------------------------------------------------------------------
// address rules
// ---------------------------------------------------------------------------------------------------------

test('host classification: where passages would go, and which addresses may be used at all', () => {
  const table = [
    // [address, ok, scope, host]
    ['http://localhost:8080', true, 'this-computer', 'localhost'],
    ['http://LOCALHOST', true, 'this-computer', 'localhost'],
    ['http://gpu.localhost:9000', true, 'this-computer', 'gpu.localhost'],
    ['http://127.0.0.1', true, 'this-computer', '127.0.0.1'],
    ['http://127.8.9.10:81', true, 'this-computer', '127.8.9.10'],
    ['http://[::1]:8080', true, 'this-computer', '::1'],
    ['http://[::ffff:127.0.0.1]', true, 'this-computer', '::ffff:7f00:1'],
    ['http://2130706433', true, 'this-computer', '127.0.0.1'], // decimal form of 127.0.0.1
    ['http://192.168.1.20:8000', true, 'local-network', '192.168.1.20'],
    ['http://10.0.0.5', true, 'local-network', '10.0.0.5'],
    ['http://10.255.255.255', true, 'local-network', '10.255.255.255'],
    ['http://172.16.0.1', true, 'local-network', '172.16.0.1'],
    ['http://172.31.255.255', true, 'local-network', '172.31.255.255'],
    ['http://169.254.10.10', true, 'local-network', '169.254.10.10'],
    ['http://[fd00::1]', true, 'local-network', 'fd00::1'],
    ['http://[fc12:3456::9]', true, 'local-network', 'fc12:3456::9'],
    ['http://[fe80::1]', true, 'local-network', 'fe80::1'],
    ['http://foo.local', true, 'local-network', 'foo.local'],
    ['http://printer.lan:631', true, 'local-network', 'printer.lan'],
    ['http://gpu.internal', true, 'local-network', 'gpu.internal'],
    ['http://nas', true, 'local-network', 'nas'],
    ['http://gpu-box:9000', true, 'local-network', 'gpu-box'],
    ['https://example.com', true, 'internet', 'example.com'],
    ['https://api.example.com:8443/v1', true, 'internet', 'api.example.com'],
    ['https://8.8.8.8', true, 'internet', '8.8.8.8'],
    ['https://localhost', true, 'this-computer', 'localhost'],
    ['https://192.168.0.2', true, 'local-network', '192.168.0.2'],
    // plain http to the internet is blocked, with the scope still reported
    ['http://example.com', false, 'internet', 'example.com'],
    ['http://8.8.8.8', false, 'internet', '8.8.8.8'],
    ['http://172.32.0.1', false, 'internet', '172.32.0.1'],
    ['http://172.15.255.255', false, 'internet', '172.15.255.255'],
    ['http://192.169.0.1', false, 'internet', '192.169.0.1'],
    ['http://11.0.0.1', false, 'internet', '11.0.0.1'],
    ['http://localhost.example.com', false, 'internet', 'localhost.example.com'], // looks local, is not
    ['http://[2001:db8::1]', false, 'internet', '2001:db8::1'],
    ['http://[::ffff:8.8.8.8]', false, 'internet', '::ffff:808:808'],
    ['http://0.0.0.0', false, 'internet', '0.0.0.0'],
  ]
  for (const [address, ok, scope, host] of table) {
    const r = classifyCustomHost(address)
    assert.equal(r.ok, ok, `${address}: ok`)
    assert.equal(r.scope, scope, `${address}: scope`)
    assert.equal(r.host, host, `${address}: host`)
    if (ok) assert.equal(r.error, undefined)
    else assert.equal(r.code, 'blocked-address', `${address}: blocked, not malformed`)
  }
})

test('host classification: refused addresses give fixed sentences that never echo the address', () => {
  const refused = [
    ['ftp://localhost', /http and https/],
    ['file:///etc/passwd', /http and https/],
    ['javascript:alert(1)', /http and https/],
    ['localhost:8080', /http and https/],
    ['http://user:hunter2@localhost:8080', /user name and password/],
    ['https://admin@example.com', /user name and password/],
    ['https://:pw@example.com', /user name and password/],
    ['', /Enter the server address/],
    ['   ', /Enter the server address/],
    [null, /Enter the server address/],
    [undefined, /Enter the server address/],
    [42, /Enter the server address/],
    ['not a url', /not a valid server address/],
    ['http://', /not a valid server address/],
  ]
  for (const [address, pattern] of refused) {
    const r = classifyCustomHost(address)
    assert.equal(r.ok, false, String(address))
    assert.equal(r.code, 'bad-config')
    assert.match(r.error, pattern)
    assert.equal(r.scope, null)
    assert.equal(r.host, null)
    for (const piece of ['hunter2', 'admin', 'passwd', 'localhost:8080', 'alert']) assert.ok(!r.error.includes(piece), `${address}: error echoes ${piece}`)
  }
})

test('endpoint: /rerank is appended unless the address already ends with /rerank or /v1/rerank', () => {
  const table = [
    ['http://localhost:8080', 'http://localhost:8080/rerank'],
    ['http://localhost:8080/', 'http://localhost:8080/rerank'],
    ['http://localhost:8080///', 'http://localhost:8080/rerank'],
    ['  http://localhost:8080  ', 'http://localhost:8080/rerank'],
    ['http://localhost:8080/rerank', 'http://localhost:8080/rerank'],
    ['http://localhost:8080/rerank/', 'http://localhost:8080/rerank'],
    ['http://localhost:8080/v1/rerank', 'http://localhost:8080/v1/rerank'],
    ['http://localhost:8080/v1/rerank/', 'http://localhost:8080/v1/rerank'],
    ['http://localhost:8080/RERANK', 'http://localhost:8080/RERANK'],
    ['http://localhost:8080/v1', 'http://localhost:8080/v1/rerank'],
    ['http://localhost:8080/api/v2/', 'http://localhost:8080/api/v2/rerank'],
    ['http://localhost:8080/not-rerank', 'http://localhost:8080/not-rerank/rerank'],
    ['https://api.example.com/v1/rerank', 'https://api.example.com/v1/rerank'],
    ['https://api.example.com', 'https://api.example.com/rerank'],
    ['http://[::1]:9000', 'http://[::1]:9000/rerank'],
    ['http://192.168.1.5', 'http://192.168.1.5/rerank'],
  ]
  for (const [saved, endpoint] of table) {
    const r = custom.normalizeRerankEndpoint(saved)
    assert.equal(r.ok, true, saved)
    assert.equal(r.endpoint, endpoint, saved)
  }
})

test('endpoint: addresses with a query string or fragment are refused, and so are blocked or malformed ones', () => {
  for (const saved of ['http://localhost:8080/?key=abc', 'http://localhost:8080/rerank?api-version=1', 'http://localhost:8080?', 'http://localhost:8080/#top', 'https://example.com/rerank#x']) {
    const r = custom.normalizeRerankEndpoint(saved)
    assert.equal(r.ok, false, saved)
    assert.equal(r.code, 'bad-config')
    assert.match(r.error, /\?/)
    assert.ok(!r.error.includes('abc') && !r.error.includes('api-version'))
  }
  assert.equal(custom.normalizeRerankEndpoint('http://example.com').code, 'blocked-address')
  assert.equal(custom.normalizeRerankEndpoint('ftp://localhost').code, 'bad-config')
  assert.equal(custom.normalizeRerankEndpoint('http://u:p@localhost').code, 'bad-config')
  assert.equal(custom.normalizeRerankEndpoint(undefined).ok, false)
})

test('settings: values are cleaned, the key is never an enumerable property, and bad input never throws', () => {
  const cfg = custom.resolveCustomConfig({
    url: 'http://localhost:8080/',
    key: `  abc\r\nX-Injected: 1\u0000\u007f  `,
    model: `m\r\nname\t  with   spaces ${'x'.repeat(400)}`,
    format: ' TEI ',
  })
  assert.equal(cfg.configured, true)
  assert.equal(cfg.endpoint, 'http://localhost:8080/rerank')
  assert.equal(cfg.apiKey, 'abcX-Injected: 1', 'every control character is dropped, so no second header can start')
  assert.equal(cfg.keyPresent, true)
  assert.equal(cfg.format, 'tei')
  assert.equal(cfg.model.startsWith('m name with spaces'), true)
  assert.ok(cfg.model.length <= 200 && !/[\r\n\t]/.test(cfg.model))
  assert.equal(cfg.scope, 'this-computer')
  // the key stays out of serialised and printed output
  assert.ok(!JSON.stringify(cfg).includes('abc'))
  assert.ok(!Object.keys(cfg).includes('apiKey'))
  assert.ok(!util.inspect(cfg, { showHidden: false }).includes('abc'))
  // format falls back to auto
  for (const bad of [undefined, null, '', 'weird', 7]) assert.equal(custom.resolveCustomConfig({ url: 'http://localhost', format: bad }).format, 'auto')
  assert.deepEqual([...custom.FORMATS], ['auto', 'cohere', 'tei'])
  // a key made only of control characters is no key
  assert.equal(custom.resolveCustomConfig({ url: 'http://localhost', key: '\r\n\t' }).keyPresent, false)
  assert.equal(custom.resolveCustomConfig({ url: 'http://localhost', key: '' }).apiKey, '')
  // no address: not configured, and nothing to complain about yet
  const empty = custom.resolveCustomConfig({})
  assert.deepEqual([empty.configured, empty.problem, empty.endpoint, empty.host, empty.scope], [false, null, null, null, null])
  const blocked = custom.resolveCustomConfig({ url: 'http://example.com' })
  assert.deepEqual([blocked.configured, blocked.code, blocked.scope], [false, 'blocked-address', 'internet'])
  assert.match(blocked.problem, /Plain http is only allowed/)
  assert.doesNotThrow(() => custom.resolveCustomConfig(null))
  assert.doesNotThrow(() => custom.resolveCustomConfig({ url: {}, key: {}, model: [], format: () => 1 }))
})

// ---------------------------------------------------------------------------------------------------------
// request and reply shapes
// ---------------------------------------------------------------------------------------------------------

test('requests: cohere and tei bodies have exactly the documented fields; the key goes only in Authorization', () => {
  const base = { endpoint: 'http://localhost:8080/rerank', query: 'who led the team', documents: ['a', 'b'] }
  const cohere = provider.buildRequest({ ...base, format: 'cohere', model: 'bge-reranker', apiKey: SECRET })
  assert.deepEqual(cohere.body, { model: 'bge-reranker', query: 'who led the team', documents: ['a', 'b'], top_n: 2, return_documents: false })
  assert.equal(cohere.headers.Authorization, `Bearer ${SECRET}`)
  assert.equal(cohere.headers['Content-Type'], 'application/json')
  assert.ok(!JSON.stringify(cohere.body).includes(SECRET))
  const noModel = provider.buildRequest({ ...base, format: 'cohere', model: '', apiKey: '' })
  assert.deepEqual(Object.keys(noModel.body), ['query', 'documents', 'top_n', 'return_documents'])
  assert.ok(!('Authorization' in noModel.headers), 'no key, no Authorization header')
  const tei = provider.buildRequest({ ...base, format: 'tei', model: 'ignored-by-tei', apiKey: SECRET })
  assert.deepEqual(tei.body, { query: 'who led the team', texts: ['a', 'b'], raw_scores: false, return_text: false })
  assert.equal(tei.headers.Authorization, `Bearer ${SECRET}`)
  assert.equal(cohere.url, base.endpoint)
})

test('requests: at most 12 documents of at most 1500 characters are sent, and an empty passage is not sent empty', () => {
  const many = Array.from({ length: 30 }, (_, i) => `${i} ${'x'.repeat(4000)}`)
  for (const format of ['cohere', 'tei']) {
    const req = provider.buildRequest({ endpoint: 'http://localhost/rerank', format, query: 'q'.repeat(5000), documents: many })
    const sent = req.body.documents || req.body.texts
    assert.equal(sent.length, 12)
    assert.equal(req.count, 12)
    assert.ok(sent.every((d) => d.length === 1500))
    assert.ok(req.body.query.length <= 1000)
  }
  assert.equal(C.RERANK_CANDIDATES_CUSTOM, 12)
  assert.equal(provider.buildRequest({ endpoint: 'http://localhost/rerank', format: 'cohere', query: 'q', documents: ['', '   '] }).body.documents.every((d) => d.length > 0), true)
  assert.equal(provider.buildRequest({ endpoint: 'http://localhost/rerank', format: 'cohere', query: 'q', documents: null }).count, 0)
})

test('requests: control characters in the key or model name cannot start a new header', () => {
  const req = provider.buildRequest({
    endpoint: 'http://localhost/rerank',
    format: 'cohere',
    model: 'm\r\nX-Evil: 1',
    query: 'q',
    documents: ['a'],
    apiKey: 'abc\r\nX-Evil: 1',
  })
  for (const value of Object.values(req.headers)) assert.ok(!/[\r\n\u0000-\u001f\u007f]/.test(value), `header value has a control character: ${JSON.stringify(value)}`)
  assert.equal(req.headers.Authorization, 'Bearer abcX-Evil: 1')
  assert.equal(Object.keys(req.headers).some((k) => k.toLowerCase() === 'x-evil'), false)
})

test('replies: both shapes and both score fields are accepted in any format, best first', () => {
  const rows = [
    { index: 1, relevance_score: 0.9 },
    { index: 0, relevance_score: 0.1 },
    { index: 2, relevance_score: 0.5 },
  ]
  assert.deepEqual(provider.parseResponse({ results: rows }, 3).map((r) => r.index), [1, 2, 0])
  assert.deepEqual(provider.parseResponse(rows, 3).map((r) => r.index), [1, 2, 0], 'top-level array')
  assert.deepEqual(provider.parseResponse({ results: rows.map(({ index, relevance_score }) => ({ index, score: relevance_score })) }, 3).map((r) => r.index), [1, 2, 0], 'score field')
  assert.deepEqual(provider.parseResponse({ data: rows }, 3).map((r) => r.index), [1, 2, 0], 'data wrapper')
  assert.deepEqual(provider.parseResponse([{ index: 0, score: 2 }, { index: 1, score: 2 }], 2).map((r) => r.index), [0, 1], 'ties keep passage order')
  assert.deepEqual(provider.parseResponse([{ index: 0, score: -3.5 }, { index: 1, score: 7 }], 2).map((r) => r.score), [7, -3.5], 'raw logits are fine')
  assert.deepEqual(provider.parseResponse([{ index: 0, relevance_score: 0.2, score: 99 }, { index: 1, relevance_score: 0.3 }], 2)[0].index, 1, 'relevance_score wins when both exist')
  // extra fields are ignored
  assert.equal(provider.parseResponse({ results: [{ index: 0, score: 1, document: { text: 'x' } }], usage: {} }, 1).length, 1)
})

test('replies: anything that does not score every passage exactly once is rejected', () => {
  const bad = [
    null,
    undefined,
    'text',
    42,
    {},
    { results: 'no' },
    [],
    { results: [] },
    [{ index: 0, score: 1 }], // too few
    [{ index: 0, score: 1 }, { index: 1, score: 1 }, { index: 2, score: 1 }], // too many
    [{ index: 0, score: 1 }, { index: 5, score: 1 }], // out of range
    [{ index: -1, score: 1 }, { index: 1, score: 1 }],
    [{ index: 0.5, score: 1 }, { index: 1, score: 1 }],
    [{ index: '0', score: 1 }, { index: 1, score: 1 }],
    [{ index: 0, score: 1 }, { index: 0, score: 2 }], // duplicate index
    [{ index: 0, score: 1 }, { index: 1 }], // no score
    [{ index: 0, score: 'high' }, { index: 1, score: 1 }],
    [{ index: 0, score: NaN }, { index: 1, score: 1 }],
    [{ index: 0, score: Infinity }, { index: 1, score: 1 }],
    [null, { index: 1, score: 1 }],
    [7, { index: 1, score: 1 }],
  ]
  for (const json of bad) {
    assert.throws(() => provider.parseResponse(json, 2), (e) => e instanceof RetrievalError && e.code === 'bad-response', JSON.stringify(json))
  }
})

// ---------------------------------------------------------------------------------------------------------
// talking to real servers
// ---------------------------------------------------------------------------------------------------------

async function rerankVia(server, over = {}) {
  return provider.rerank({
    endpoint: `${server.url}/rerank`,
    format: 'auto',
    query: 'the zebra project',
    documents: docs(6, 4),
    timeoutMs: 3000,
    ...over,
  })
}

test('cohere format against a Cohere/Infinity-style server: bearer key, exact body, ranked scores', async () => {
  const server = await cohereServer({ requireKey: SECRET })
  const out = await rerankVia(server, { format: 'cohere', apiKey: SECRET, model: 'my-reranker' })
  assert.equal(out.format, 'cohere')
  assert.equal(out.ranked[0].index, 4, 'the zebra passage is first')
  assert.equal(out.ranked.length, 6)
  const [req] = server.requests
  assert.equal(req.method, 'POST')
  assert.equal(req.path, '/rerank')
  assert.equal(req.headers.authorization, `Bearer ${SECRET}`)
  assert.match(req.headers['content-type'], /application\/json/)
  assert.deepEqual(Object.keys(req.body).sort(), ['documents', 'model', 'query', 'return_documents', 'top_n'])
  assert.equal(req.body.top_n, 6)
  assert.equal(req.body.return_documents, false)
  assert.equal(req.body.model, 'my-reranker')
  assert.equal(server.requests.length, 1)
})

test('no key configured: no Authorization header is sent at all', async () => {
  const server = await cohereServer()
  await rerankVia(server, { format: 'cohere', apiKey: '' })
  await rerankVia(server, { format: 'cohere' })
  assert.equal(server.requests.length, 2)
  for (const req of server.requests) assert.ok(!('authorization' in req.headers))
})

test('tei format against a Text Embeddings Inference-style server', async () => {
  const server = await teiServer({ requireKey: SECRET })
  const out = await rerankVia(server, { format: 'tei', apiKey: SECRET, model: 'ignored' })
  assert.equal(out.format, 'tei')
  assert.equal(out.ranked[0].index, 4)
  const [req] = server.requests
  assert.deepEqual(Object.keys(req.body).sort(), ['query', 'raw_scores', 'return_text', 'texts'])
  assert.equal(req.body.raw_scores, false)
  assert.equal(req.body.return_text, false)
  assert.equal(req.headers.authorization, `Bearer ${SECRET}`)
  assert.ok(!('model' in req.body))
})

test('a Jina-style server on /v1/rerank (score field, document objects, usage) works through the saved address rules', async () => {
  const server = await cohereServer({ path: '/v1/rerank', scoreKey: 'score', extra: true })
  const saved = `${server.url}/v1/rerank/`
  const endpoint = custom.normalizeRerankEndpoint(saved)
  assert.equal(endpoint.endpoint, `${server.url}/v1/rerank`)
  const out = await provider.rerank({ endpoint: endpoint.endpoint, format: 'cohere', model: 'jina-reranker-v2', query: 'zebra project', documents: docs(5, 2), timeoutMs: 3000 })
  assert.equal(out.ranked[0].index, 2)
  assert.equal(server.requests[0].body.model, 'jina-reranker-v2')
})

test('liberal replies: a cohere request answered with a plain array, and a tei request answered with { results }, both work', async () => {
  const arrayServer = await startServer((req, res, rec) => {
    send(res, 200, rec.body.documents.map((d, index) => ({ index, score: relevance(rec.body.query, d) })))
  })
  assert.equal((await rerankVia(arrayServer, { format: 'cohere' })).ranked[0].index, 4)
  const objectServer = await startServer((req, res, rec) => {
    send(res, 200, { results: rec.body.texts.map((d, index) => ({ index, relevance_score: relevance(rec.body.query, d) })) })
  })
  assert.equal((await rerankVia(objectServer, { format: 'tei' })).ranked[0].index, 4)
})

test('auto: a cohere-style server is used on the first request', async () => {
  const server = await cohereServer()
  const out = await rerankVia(server)
  assert.equal(out.format, 'cohere')
  assert.equal(server.requests.length, 1)
})

test('auto: a TEI server answers 422 to the cohere shape, then the request is retried once as tei', async () => {
  const server = await teiServer()
  const out = await rerankVia(server)
  assert.equal(out.format, 'tei')
  assert.equal(out.ranked[0].index, 4)
  assert.equal(server.requests.length, 2)
  assert.ok('documents' in server.requests[0].body, 'the first attempt used the cohere shape')
  assert.ok('texts' in server.requests[1].body, 'the second attempt used the tei shape')
  // with the remembered format as a hint the first request is already the right one
  const again = await rerankVia(server, { hint: 'tei' })
  assert.equal(again.format, 'tei')
  assert.equal(server.requests.length, 3)
  assert.ok('texts' in server.requests[2].body)
})

test('auto: 400, 404 and 405 also mean "wrong shape" and trigger the tei retry', async () => {
  for (const status of [400, 404, 405, 422]) {
    const server = await startServer((req, res, rec) => {
      if (Array.isArray(rec.body && rec.body.documents)) return send(res, status, { error: 'nope' })
      send(res, 200, rec.body.texts.map((t, index) => ({ index, score: relevance(rec.body.query, t) })))
    })
    const out = await rerankVia(server)
    assert.equal(out.format, 'tei', `status ${status}`)
    assert.equal(server.requests.length, 2, `status ${status}`)
  }
})

test('auto does NOT retry for a rejected key, a server error or rate limiting (and a set format never retries)', async () => {
  for (const [status, code] of [[401, 'auth'], [403, 'auth'], [429, 'rate-limit'], [500, 'server'], [503, 'server']]) {
    const server = await startServer((req, res) => send(res, status, { error: `echo ${req.headers.authorization}` }))
    await assert.rejects(rerankVia(server, { apiKey: SECRET }), (e) => e.code === code && !e.message.includes(SECRET) && !e.message.includes('echo'), `status ${status}`)
    assert.equal(server.requests.length, 1, `status ${status} must not be retried`)
  }
  const wrongShape = await startServer((req, res) => send(res, 422, { error: 'x' }))
  await assert.rejects(rerankVia(wrongShape, { format: 'cohere' }), (e) => e.code === 'bad-request')
  assert.equal(wrongShape.requests.length, 1, 'format cohere is not retried as tei')
  await assert.rejects(rerankVia(wrongShape, { format: 'tei' }), (e) => e.code === 'bad-request')
  assert.equal(wrongShape.requests.length, 2)
})

test('auto: when both shapes are refused the last error is reported after exactly two requests', async () => {
  const server = await startServer((req, res) => send(res, 404, { error: 'no such route' }))
  await assert.rejects(rerankVia(server), (e) => e.code === 'bad-request' && e.message === 'The provider could not process the request')
  assert.equal(server.requests.length, 2)
})

test('redirects are never followed: every 3xx is an error and the redirect target sees nothing', async () => {
  const target = await cohereServer()
  for (const status of [301, 302, 303, 307, 308]) {
    const before = target.requests.length
    const redirector = await startServer((req, res) => {
      res.writeHead(status, { Location: `${target.url}/rerank` })
      res.end()
    })
    for (const format of ['cohere', 'tei', 'auto']) {
      await assert.rejects(rerankVia(redirector, { format, apiKey: SECRET }), (e) => e.code === 'redirect' && !e.message.includes(SECRET), `${status} ${format}`)
    }
    assert.equal(target.requests.length, before, `a ${status} redirect must not reach the target`)
    assert.equal(redirector.requests.length, 3, 'the redirect itself is not retried')
  }
})

test('mutation check: with the redirect rule removed, the same redirect WOULD be followed (so the tests above guard it)', async () => {
  const file = path.join(__dirname, '..', 'lib', 'retrieval', 'providers', 'customRerank.cjs')
  const source = fs.readFileSync(file, 'utf8')
  assert.match(source, /redirect: 'manual'/)
  assert.match(source, /opaqueredirect/)
  const mutated = source.replace("redirect: 'manual'", "redirect: 'follow'").replace(/[^\n]*opaqueredirect[^\n]*\n/, '')
  assert.notEqual(mutated, source)
  assert.ok(!mutated.includes('opaqueredirect') && mutated.includes("redirect: 'follow'"), 'the mutation really removed both halves of the rule')
  const mod = new Module(file, null)
  mod.filename = file
  mod.paths = Module._nodeModulePaths(path.dirname(file))
  mod._compile(mutated, file)
  const target = await cohereServer()
  const redirector = await startServer((req, res) => {
    res.writeHead(307, { Location: `${target.url}/rerank` })
    res.end()
  })
  const args = { endpoint: `${redirector.url}/rerank`, format: 'cohere', query: 'zebra project', documents: docs(4, 1), timeoutMs: 3000 }
  const followed = await mod.exports.rerank(args)
  assert.equal(followed.ranked[0].index, 1, 'the mutant happily used the redirected server')
  assert.equal(target.requests.length, 1, 'and the target received the request')
  const real = await provider.rerank(args).then(
    () => 'followed',
    (e) => e.code,
  )
  assert.equal(real, 'redirect', 'the real provider refuses the very same redirect')
  assert.equal(target.requests.length, 1, 'and sent nothing further to the target')
})

test('replies larger than 1 MB are refused, declared or streamed', async () => {
  const declared = await startServer((req, res) => {
    const big = Buffer.alloc(2_000_000, 0x20)
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': big.length })
    res.end(big)
  })
  await assert.rejects(rerankVia(declared, { format: 'cohere' }), (e) => e.code === 'bad-response')
  const streamed = await startServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' }) // no Content-Length: chunked
    const chunk = Buffer.alloc(200_000, 0x20)
    let sent = 0
    const timer = setInterval(() => {
      if (res.destroyed || sent >= 12) {
        clearInterval(timer)
        if (!res.destroyed) res.end()
        return
      }
      sent += 1
      res.write(chunk)
    }, 2)
    res.on('close', () => clearInterval(timer))
  })
  await assert.rejects(rerankVia(streamed, { format: 'cohere' }), (e) => e.code === 'bad-response')
  // a normal reply is far below the cap
  assert.equal(provider.MAX_RESPONSE_BYTES, 1_000_000)
})

test('a server that never answers is cut off by the timeout, and an aborted search stops waiting', async () => {
  const silent = await startServer(() => {})
  const started = Date.now()
  await assert.rejects(rerankVia(silent, { timeoutMs: 150 }), (e) => e.code === 'timeout' && e.message === 'The provider took too long')
  assert.ok(Date.now() - started < 1500)
  const ctl = new AbortController()
  setTimeout(() => ctl.abort(), 60)
  const again = Date.now()
  await assert.rejects(rerankVia(silent, { timeoutMs: 5000, signal: ctl.signal }), (e) => e.code === 'timeout')
  assert.ok(Date.now() - again < 1500)
  await assert.rejects(rerankVia(silent, { signal: AbortSignal.abort() }), (e) => e.code === 'timeout')
  // auto shares one budget between its two attempts
  const slowShape = await startServer((req, res, rec) => {
    if (rec.body && rec.body.documents) return setTimeout(() => send(res, 422, { error: 'x' }), 120)
    // the tei attempt never answers
  })
  const t0 = Date.now()
  await assert.rejects(rerankVia(slowShape, { timeoutMs: 300 }), (e) => e.code === 'timeout')
  assert.ok(Date.now() - t0 < 1500, 'the retry does not get a fresh full timeout')
})

test('malformed replies from a real server are rejected: wrong length, bad index, duplicate, no score, not JSON', async () => {
  const replies = [
    '[]',
    '{"results":[{"index":0,"relevance_score":1}]}',
    '[{"index":0,"score":1},{"index":1,"score":1},{"index":2,"score":1},{"index":3,"score":1},{"index":4,"score":1},{"index":99,"score":1}]',
    '[{"index":0,"score":1},{"index":0,"score":1},{"index":2,"score":1},{"index":3,"score":1},{"index":4,"score":1},{"index":5,"score":1}]',
    '[{"index":0},{"index":1},{"index":2},{"index":3},{"index":4},{"index":5}]',
    'not json at all',
    '<html>login</html>',
    '',
    'null',
  ]
  for (const reply of replies) {
    const server = await startServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(reply)
    })
    await assert.rejects(rerankVia(server, { format: 'cohere' }), (e) => e.code === 'bad-response', reply.slice(0, 40))
  }
})

test('an unreachable server gives the fixed network sentence without naming the host or port', async () => {
  const gone = await startServer((req, res) => res.end('x'))
  const dead = `${gone.url}/rerank`
  await gone.close()
  await assert.rejects(provider.rerank({ endpoint: dead, format: 'cohere', query: 'q', documents: ['a', 'b'], apiKey: SECRET, timeoutMs: 2000 }), (e) => {
    assert.equal(e.code, 'network')
    assert.equal(e.message, 'Could not reach the provider')
    assert.ok(!e.message.includes(String(gone.port)) && !e.message.includes('127.0.0.1') && !e.message.includes(SECRET))
    return true
  })
})

test('document cap and truncation reach the server: 12 passages, 1500 characters each, even from a longer list', async () => {
  const server = await cohereServer()
  const many = Array.from({ length: 25 }, (_, i) => `${i} ${'y'.repeat(5000)}${i === 3 ? ' zebra' : ''}`)
  const out = await rerankVia(server, { format: 'cohere', documents: many })
  const [req] = server.requests
  assert.equal(req.body.documents.length, 12)
  assert.ok(req.body.documents.every((d) => d.length === 1500))
  assert.equal(req.body.top_n, 12)
  assert.equal(out.count, 12)
  assert.equal(out.ranked.length, 12)
  const tei = await teiServer()
  await rerankVia(tei, { format: 'tei', documents: many })
  assert.equal(tei.requests[0].body.texts.length, 12)
  assert.ok(tei.requests[0].body.texts.every((d) => d.length === 1500))
})

test('header injection: CR/LF in the key or model name never produce an extra header, and the server sees a clean value', async () => {
  const server = await cohereServer()
  await rerankVia(server, { format: 'cohere', apiKey: 'abc\r\nX-Injected: yes', model: 'm\r\nX-Injected-Model: yes' })
  const [req] = server.requests
  assert.equal('x-injected' in req.headers, false)
  assert.equal('x-injected-model' in req.headers, false)
  assert.equal(req.headers.authorization, 'Bearer abcX-Injected: yes')
  assert.equal(req.body.model, 'm\r\nX-Injected-Model: yes', 'inside the JSON body the model name is just an escaped string')
  // the same through the saved settings
  const cfg = custom.resolveCustomConfig({ url: server.url, key: 'abc\r\nX-Injected: yes', model: 'm\r\nX-Injected-Model: yes' })
  await provider.rerank({ endpoint: cfg.endpoint, apiKey: cfg.apiKey, model: cfg.model, format: 'cohere', query: 'q', documents: ['a', 'b'], timeoutMs: 2000 })
  const second = server.requests[1]
  assert.equal(second.headers.authorization, 'Bearer abcX-Injected: yes')
  assert.equal(second.body.model, 'm X-Injected-Model: yes')
  assert.equal('x-injected' in second.headers, false)
})

// ---------------------------------------------------------------------------------------------------------
// service integration
// ---------------------------------------------------------------------------------------------------------

function storeFor(server, over = {}) {
  return {
    retrievalEnabled: true,
    embeddingProvider: 'local',
    embeddingModel: 'bm25',
    rerankerProvider: 'custom',
    rerankerModel: 'bm25',
    retrievalFallbackLocal: true,
    customRerankerUrl: server ? server.url : '',
    customRerankerKey: '',
    customRerankerModel: '',
    customRerankerFormat: 'auto',
    ...over,
  }
}

function serviceFor(server, over = {}, extra = {}) {
  const values = storeFor(server, over)
  const svc = createRetrievalService({ getStore: (k) => values[k], ...extra })
  svc.values = values
  return svc
}

/** Passages that all match "project update"; the first `boosted` match it twice, so they lead the keyword order. */
const projectCorpus = (n = 30, zebraAt = 25, boosted = 0) =>
  Array.from({ length: n }, (_, i) => ({
    id: `document:doc:sec:${i}`,
    text: `project update ${i} ${i === zebraAt ? 'zebra' : 'filler'} ${i < boosted ? 'project update ' : ''}${'detail '.repeat(10)}`,
    source: 'document',
  }))

/** An on-device embedding stage that is ready and needs no model, so "method" shows what the reranker did. */
function readyRunner() {
  return {
    async embed(model, texts) {
      return texts.map((t) => [t.includes('zebra') ? 0 : 1, 1, 0])
    },
    async rerank() {
      throw new Error('not used')
    },
    prepare: () => Promise.resolve(),
    getState: () => ({ state: 'ready', progress: 100 }),
    dispose() {},
  }
}

test('catalog: the custom server provider, its four fields and its help text', () => {
  const catalog = retrieval.getCatalog()
  const entry = catalog.rerankerProviders.find((p) => p.id === 'custom')
  assert.ok(entry)
  assert.equal(entry.label, 'Custom server (TEI, Infinity, LM Studio...)')
  assert.equal(entry.keyField, 'customRerankerKey')
  assert.equal(entry.hosted, false)
  assert.equal(entry.custom, true)
  assert.deepEqual(entry.models, [])
  assert.deepEqual(entry.fields, [
    { key: 'customRerankerUrl', label: 'Server address', kind: 'url', required: true, placeholder: 'http://localhost:8080' },
    { key: 'customRerankerKey', label: 'API key (optional)', kind: 'secret' },
    { key: 'customRerankerModel', label: 'Model name (optional)', kind: 'text' },
    { key: 'customRerankerFormat', label: 'Request format', kind: 'select', options: ['auto', 'cohere', 'tei'] },
  ])
  assert.ok(entry.help.length >= 2 && entry.help.length <= 3)
  assert.ok(entry.help.every((line) => typeof line === 'string' && line.length > 10 && line.length < 200))
  assert.ok(entry.help.some((line) => line.includes('BAAI/bge-reranker-base') && line.includes('http://localhost:8080')))
  // the other reranker providers are exactly as before and never carry custom fields
  assert.deepEqual(catalog.rerankerProviders.map((p) => p.id), ['onnx', 'voyage', 'custom', 'local'])
  for (const p of catalog.rerankerProviders.filter((x) => x.id !== 'custom')) {
    assert.ok(!('fields' in p) && !('help' in p) && !p.custom)
    assert.ok(p.models.length > 0)
  }
  assert.ok(!catalog.embeddingProviders.some((p) => p.id === 'custom'))
  assert.ok(!JSON.stringify(catalog).includes(SECRET))
})

test('resolution: "custom" needs a usable address, otherwise it is plain local ranking and nothing is sent anywhere', async () => {
  const calls = []
  const spy = async (...a) => {
    calls.push(a)
    throw new Error('no network expected')
  }
  for (const url of ['', '   ', 'not a url', 'ftp://localhost', 'http://example.com', 'http://u:p@localhost', 'http://localhost:1/?a=1']) {
    const svc = serviceFor(null, { customRerankerUrl: url }, { fetchImpl: spy })
    const status = svc.getStatus()
    assert.equal(status.reranker.provider, 'local', url)
    assert.equal(status.custom.configured, false, url)
    assert.equal(status.custom.selected, true)
    assert.equal(status.custom.host, null)
    assert.equal(status.custom.scope, null)
    const result = await svc.search({ query: 'project update', corpus: projectCorpus(8) })
    assert.equal(result.degraded, undefined, `${url}: a half-filled setting is quiet`)
    assert.equal(result.method, 'lexical')
    assert.ok(result.passages.length > 0)
  }
  assert.equal(calls.length, 0)
  assert.equal(catalogModule.resolveReranker('custom', '', true).provider, 'custom')
  assert.equal(catalogModule.resolveReranker('custom', '', false).provider, 'local')
  assert.equal(catalogModule.resolveReranker('CUSTOM', '', true).custom, true)
  assert.equal(catalogModule.resolveReranker('voyage', '', true).provider, 'voyage')
  assert.equal(catalogModule.resolveReranker('bogus', '', true).provider, 'local')
})

test('status.custom: configured, host, scope, format, key presence and last test; never the path, query or key', async () => {
  const server = await cohereServer()
  const svc = serviceFor(server, { customRerankerUrl: `${server.url}/some/secret-path/`, customRerankerKey: SECRET, customRerankerModel: 'my-model' })
  const status = svc.getStatus()
  assert.deepEqual(status.custom, {
    selected: true,
    configured: true,
    host: '127.0.0.1',
    scope: 'this-computer',
    format: 'auto',
    keyPresent: true,
    problem: null,
    lastTest: null,
  })
  assert.equal(status.reranker.provider, 'custom')
  assert.equal(status.reranker.hosted, false)
  assert.equal(status.reranker.keyPresent, true)
  assert.equal(status.reranker.model, 'my-model')
  const text = JSON.stringify(status)
  for (const secret of [SECRET, 'secret-path', '/rerank', 'http://', String(server.port)]) assert.ok(!text.includes(secret), `status leaks ${secret}`)
  // nothing selected, nothing saved: quiet defaults
  const idle = serviceFor(null, { rerankerProvider: 'local' }).getStatus().custom
  assert.deepEqual(idle, { selected: false, configured: false, host: null, scope: null, format: 'auto', keyPresent: false, problem: null, lastTest: null })
  // selected but the address is missing / blocked: a sentence that says what to do
  assert.equal(serviceFor(null).getStatus().custom.problem, 'Enter the server address.')
  const blocked = serviceFor(null, { customRerankerUrl: 'http://example.com' }).getStatus().custom
  assert.match(blocked.problem, /Plain http is only allowed/)
  assert.equal(blocked.scope, null, 'an unusable address reports no destination')
  // other providers see the key presence of their own field only
  assert.equal(serviceFor(null, { rerankerProvider: 'local', customRerankerKey: SECRET }).getStatus().reranker.keyPresent, false)
})

test('search: a custom server reorders the top 12 candidates, the rest keep their order, method is "custom"', async () => {
  const server = await cohereServer()
  const svc = serviceFor(server)
  // 11 passages lead the keyword order; the marker passage is 12th, so it sits at the edge of the shortlist
  const corpus = projectCorpus(30, 11, 11)
  const lexical = await serviceFor(server, { rerankerProvider: 'local' }).search({ query: 'project update', corpus, topK: 20 })
  assert.equal(lexical.passages.findIndex((p) => p.text.includes('zebra')), 11, 'keyword order alone puts it 12th')
  assert.equal(server.requests.length, 0)
  const result = await svc.search({ query: 'project update', corpus, topK: 20 })
  assert.equal(result.method, 'custom')
  assert.equal(result.degraded, undefined)
  assert.equal(result.passages.length, 20)
  assert.equal(result.passages[0].id, 'document:doc:sec:11', 'the server promoted the zebra passage')
  assert.equal(server.requests.length, 1)
  const [sent] = server.requests
  assert.equal(sent.body.documents.length, 12, 'exactly 12 candidates went to the server')
  assert.equal(sent.body.top_n, 12)
  const head = new Set(sent.body.documents)
  assert.ok(result.passages.slice(0, 12).every((p) => head.has(p.text.slice(0, 1500))))
  assert.ok(result.passages.slice(12).every((p) => !head.has(p.text.slice(0, 1500))))
  assert.deepEqual(result.passages.slice(12).map((p) => p.id), lexical.passages.slice(12).map((p) => p.id), 'the rest keep their keyword order')
  assert.equal(new Set(result.passages.map((p) => p.id)).size, 20)
  // a marker passage outside the shortlist is never sent
  const outside = await cohereServer()
  const unseen = await serviceFor(outside).search({ query: 'project update', corpus: projectCorpus(30, 25, 11), topK: 20 })
  assert.ok(outside.requests[0].body.documents.every((d) => !d.includes('zebra')))
  assert.ok(unseen.passages.slice(0, 12).every((p) => !p.text.includes('zebra')) || unseen.passages.findIndex((p) => p.text.includes('zebra')) >= 12)
})

test('search: the format that worked is remembered for the session, per address', async () => {
  const server = await teiServer()
  const svc = serviceFor(server)
  const corpus = projectCorpus(20, 3)
  await svc.search({ query: 'project update', corpus })
  assert.equal(server.requests.length, 2, 'cohere shape first, then tei')
  assert.equal(svc.getStatus().custom.format, 'tei', 'status reports the learned format')
  await svc.search({ query: 'project update', corpus })
  assert.equal(server.requests.length, 3, 'the second search goes straight to tei')
  assert.ok('texts' in server.requests[2].body)
  // a different address forgets it
  const other = await cohereServer()
  svc.values.customRerankerUrl = other.url
  assert.equal(svc.getStatus().custom.format, 'auto')
  await svc.search({ query: 'project update', corpus })
  assert.equal(other.requests.length, 1)
  // a fixed format is used as saved and never retried
  const fixed = serviceFor(server, { customRerankerFormat: 'cohere' })
  const before = server.requests.length
  const result = await fixed.search({ query: 'project update', corpus })
  assert.equal(server.requests.length, before + 1)
  assert.equal(result.degraded, 'bad-request')
  assert.equal(fixed.getStatus().custom.format, 'cohere')
})

test('search: passages are capped at 1500 characters on the way out and the bearer key is sent only when set', async () => {
  const server = await cohereServer({ requireKey: SECRET })
  const longCorpus = projectCorpus(15, 4).map((p) => ({ ...p, text: `${p.text} ${'long '.repeat(900)}` }))
  const ok = await serviceFor(server, { customRerankerKey: SECRET }).search({ query: 'project update', corpus: longCorpus })
  assert.equal(ok.method, 'custom')
  assert.ok(server.requests[0].body.documents.every((d) => d.length <= 1500))
  assert.equal(server.requests[0].headers.authorization, `Bearer ${SECRET}`)
  const rejected = await serviceFor(server, { customRerankerKey: '' }).search({ query: 'project update', corpus: longCorpus })
  assert.equal(rejected.degraded, 'auth')
  assert.equal(rejected.degradedStage, 'reranker')
})

test('search: a custom server that is down, slow, wrong or full of errors only degrades the reranker stage', async () => {
  const corpus = projectCorpus(20, 3)
  const gone = await startServer((req, res) => res.end('x'))
  const deadUrl = gone.url
  await gone.close()
  const scenarios = [
    ['network', serviceFor(null, { customRerankerUrl: deadUrl })],
    ['server', serviceFor(await startServer((req, res) => send(res, 500, { error: 'boom' })))],
    ['rate-limit', serviceFor(await startServer((req, res) => send(res, 429, {})))],
    ['bad-response', serviceFor(await startServer((req, res) => send(res, 200, { results: [{ index: 0, score: 1 }] })))],
    ['redirect', serviceFor(await startServer((req, res) => { res.writeHead(302, { Location: 'http://127.0.0.1:9/' }); res.end() }))],
    ['timeout', serviceFor(await startServer(() => {}), {}, { timeouts: { customReranker: 120 } })],
  ]
  for (const [code, svc] of scenarios) {
    const started = Date.now()
    const result = await svc.search({ query: 'project update', corpus, budgetMs: 1200 })
    assert.equal(result.degraded, code, code)
    assert.equal(result.degradedStage, 'reranker', code)
    assert.equal(result.method, 'lexical', `${code}: keeps the keyword order`)
    assert.ok(result.passages.length > 0)
    assert.ok(Date.now() - started < 2500, `${code}: stays inside the budget`)
    const status = svc.getStatus()
    assert.match(status.lastError, /^Reranker \(Custom server\): .+\.$/, code)
    assert.ok(!status.lastError.includes('127.0.0.1') && !status.lastError.includes('http'))
  }
  // the search budget cuts a stalled server off even when the stage timeout is longer
  const stalled = serviceFor(await startServer(() => {}))
  const t0 = Date.now()
  const cut = await stalled.search({ query: 'project update', corpus, budgetMs: 150 })
  assert.equal(cut.degraded, 'timeout')
  assert.ok(Date.now() - t0 < 1200)
})

test('search: with an embedding stage working, a failed custom reranker still returns the fused order (usable)', async () => {
  const dead = await startServer((req, res) => send(res, 500, {}))
  const svc = serviceFor(dead, { embeddingProvider: 'onnx', embeddingModel: 'Xenova/bge-small-en-v1.5' }, { runner: readyRunner() })
  const result = await svc.search({ query: 'project update', corpus: projectCorpus(12, 3), topK: 6 })
  assert.equal(result.method, 'onnx', 'the embedding stage contributed')
  assert.equal(result.degraded, 'server')
  assert.equal(result.degradedStage, 'reranker')
  assert.equal(result.passages.length, 6)
  // with the local fallback switched off the plain keyword order is returned, still flagged
  const strict = serviceFor(dead, { embeddingProvider: 'onnx', embeddingModel: 'Xenova/bge-small-en-v1.5', retrievalFallbackLocal: false }, { runner: readyRunner() })
  const plain = await strict.search({ query: 'project update', corpus: projectCorpus(12, 3), topK: 6 })
  assert.equal(plain.method, 'lexical')
  assert.equal(plain.degraded, 'server')
})

test('search never throws for a custom server, whatever comes back', async () => {
  const hostile = [
    (req, res) => res.destroy(),
    (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.write('{"results":[')
      res.destroy()
    },
    (req, res) => send(res, 200, 'null'),
    (req, res) => send(res, 200, '{"results":{"index":0}}'),
    (req, res) => send(res, 204, ''),
    (req, res) => send(res, 200, '[1,2,3]'),
    (req, res) => {
      res.writeHead(200, { 'Content-Length': '999999999' })
      res.end('short')
    },
  ]
  for (const handler of hostile) {
    const svc = serviceFor(await startServer(handler))
    const result = await svc.search({ query: 'project update', corpus: projectCorpus(10, 2), budgetMs: 800 })
    assert.ok(Array.isArray(result.passages))
    assert.equal(result.degradedStage, 'reranker')
  }
})

test('test("reranker"): one tiny real call, the format that worked, and a check that the right passage scores higher', async () => {
  const cohere = await cohereServer()
  const ok = await serviceFor(cohere).test('reranker')
  assert.equal(ok.ok, true)
  assert.equal(ok.detail, 'Works (cohere format)')
  assert.ok(ok.latencyMs >= 0)
  assert.equal(cohere.requests.length, 1)
  assert.equal(cohere.requests[0].body.query, 'capital of France')
  assert.equal(cohere.requests[0].body.documents.length, 2)
  const tei = await teiServer()
  const svc = serviceFor(tei)
  const viaAuto = await svc.test('reranker')
  assert.deepEqual([viaAuto.ok, viaAuto.detail], [true, 'Works (tei format)'])
  assert.equal(tei.requests.length, 2, 'cohere shape refused with 422, then tei')
  const status = svc.getStatus().custom
  assert.equal(status.format, 'tei')
  assert.deepEqual(Object.keys(status.lastTest).sort(), ['at', 'format', 'latencyMs', 'ok'])
  assert.deepEqual([status.lastTest.ok, status.lastTest.format], [true, 'tei'])
  // a set format is honoured
  const fixed = await serviceFor(tei, { customRerankerFormat: 'tei' }).test('reranker')
  assert.equal(fixed.detail, 'Works (tei format)')
  assert.equal(tei.requests.length, 3, 'no probing when the format is set')
  // the other stages and providers are untouched
  assert.deepEqual(await serviceFor(cohere, { rerankerProvider: 'local' }).test('reranker'), { ok: true, latencyMs: 0 })
  assert.deepEqual(await serviceFor(cohere, { rerankerProvider: 'local' }).test('embedding'), { ok: true, latencyMs: 0 })
})

test('test("reranker"): scores in the wrong order, broken servers and missing settings give fixed, friendly sentences', async () => {
  const backwards = await cohereServer({ reverse: true })
  const wrong = await serviceFor(backwards).test('reranker')
  assert.deepEqual([wrong.ok, wrong.error], [false, 'The server answered but the scores look wrong.'])
  const flat = await startServer((req, res, rec) => send(res, 200, { results: rec.body.documents.map((d, index) => ({ index, relevance_score: 0.5 })) }))
  assert.equal((await serviceFor(flat).test('reranker')).error, 'The server answered but the scores look wrong.', 'equal scores are not a ranking')
  const down = await startServer((req, res) => send(res, 500, {}))
  const failed = await serviceFor(down).test('reranker')
  assert.deepEqual([failed.ok, failed.error], [false, 'The provider had a problem'])
  const silent = await startServer(() => {})
  const slow = await serviceFor(silent, {}, { timeouts: { customTest: 120 } }).test('reranker')
  assert.deepEqual([slow.ok, slow.error], [false, 'The provider took too long'])
  const keyless = await serviceFor(await cohereServer({ requireKey: SECRET })).test('reranker')
  assert.deepEqual([keyless.ok, keyless.error], [false, 'The key was rejected'])
  const gone = await startServer((req, res) => res.end('x'))
  const deadUrl = gone.url
  await gone.close()
  assert.equal((await serviceFor(null, { customRerankerUrl: deadUrl }).test('reranker')).error, 'Could not reach the provider')
  // selected but not usable: it says what to fix and makes no request
  const none = await serviceFor(null).test('reranker')
  assert.deepEqual([none.ok, none.error, none.latencyMs], [false, 'Enter the server address.', 0])
  const blocked = await serviceFor(null, { customRerankerUrl: 'http://example.com' }).test('reranker')
  assert.equal(blocked.ok, false)
  assert.match(blocked.error, /Plain http is only allowed/)
  const status = serviceFor(down)
  await status.test('reranker')
  assert.deepEqual([status.getStatus().custom.lastTest.ok, status.getStatus().custom.lastTest.format], [false, 'auto'])
  assert.equal(status.getStatus().lastError, null, 'the Test button reports to its caller, not to the search status line')
})

test('blocked addresses never produce a request: not from search, not from test', async () => {
  const calls = []
  const spy = async (...a) => {
    calls.push(a)
    throw new Error('no network expected')
  }
  const svc = serviceFor(null, { customRerankerUrl: 'http://example.com/rerank', customRerankerKey: SECRET }, { fetchImpl: spy })
  await svc.search({ query: 'project update', corpus: projectCorpus(8) })
  await svc.test('reranker')
  await svc.prepare('reranker')
  assert.equal(calls.length, 0)
})

test('the custom settings change nothing for other providers: no request goes to the server unless "custom" is selected', async () => {
  const server = await cohereServer()
  for (const provider of ['local', 'onnx', 'voyage', 'bogus']) {
    const svc = serviceFor(server, { rerankerProvider: provider, customRerankerKey: SECRET, voyageKey: '' }, { runner: readyRunner() })
    const result = await svc.search({ query: 'project update', corpus: projectCorpus(10, 2) })
    assert.ok(Array.isArray(result.passages))
    assert.notEqual(result.method, 'custom')
  }
  assert.equal(server.requests.length, 0)
})

test('the key and the address never appear in any result, status, error or serialised object', async () => {
  const echo = await startServer((req, res) => send(res, 401, { error: `invalid key ${req.headers.authorization}`, url: req.url }))
  const ok = await cohereServer({ requireKey: SECRET })
  const broken = await startServer((req, res) => send(res, 200, `garbage ${req.headers.authorization}`))
  const slow = await startServer(() => {})
  const gone = await startServer((req, res) => res.end('x'))
  const deadUrl = gone.url
  await gone.close()
  const targets = [
    [ok, {}],
    [echo, {}],
    [broken, {}],
    [slow, {}],
    [null, { customRerankerUrl: deadUrl }],
    [null, { customRerankerUrl: `http://${SECRET}@localhost:1` }],
  ]
  const collected = []
  for (const [server, over] of targets) {
    const svc = serviceFor(server, { customRerankerKey: SECRET, ...over }, { timeouts: { customReranker: 100, customTest: 100 } })
    collected.push(await svc.search({ query: 'project update', corpus: projectCorpus(10, 2), budgetMs: 400 }))
    collected.push(await svc.test('reranker'))
    collected.push(svc.getStatus())
    collected.push(svc.getCatalog())
    collected.push(util.inspect(svc.getStatus(), { depth: 8 }))
  }
  for (const err of [
    await provider.rerank({ endpoint: `${echo.url}/rerank`, apiKey: SECRET, format: 'cohere', query: 'q', documents: ['a', 'b'], timeoutMs: 500 }).catch((e) => e),
    await provider.rerank({ endpoint: `${broken.url}/rerank`, apiKey: SECRET, format: 'tei', query: 'q', documents: ['a', 'b'], timeoutMs: 500 }).catch((e) => e),
  ]) {
    assert.ok(err instanceof RetrievalError)
    collected.push(err.message, String(err.stack || '').split('\n')[0], err.code, JSON.stringify(err))
  }
  const text = JSON.stringify(collected) + collected.filter((c) => typeof c === 'string').join('\n')
  for (const server of [ok, echo, broken, slow]) assert.ok(!text.includes(`:${server.port}`), `the address leaked (port ${server.port})`)
  assert.ok(!text.includes(SECRET), 'the key leaked')
  assert.ok(!text.includes('/rerank'), 'an address path leaked')
  assert.ok(!text.includes('garbage'), 'a reply body leaked')
  assert.ok(!text.includes('invalid key'), 'a reply body leaked')
})

test('Authorization is sent only to the saved server: no key in the body, and a second server never sees it', async () => {
  const first = await cohereServer()
  const bystander = await cohereServer()
  await serviceFor(first, { customRerankerKey: SECRET }).search({ query: 'project update', corpus: projectCorpus(10, 2) })
  assert.ok(first.requests.length >= 1)
  for (const req of first.requests) {
    assert.equal(req.headers.authorization, `Bearer ${SECRET}`)
    assert.ok(!req.raw.includes(SECRET), 'the key must not appear in the request body')
    assert.ok(!req.path.includes(SECRET))
    assert.ok(!Object.entries(req.headers).some(([name, value]) => name !== 'authorization' && String(value).includes(SECRET)))
  }
  assert.equal(bystander.requests.length, 0)
})
