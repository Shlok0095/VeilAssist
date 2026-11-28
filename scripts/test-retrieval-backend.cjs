// Copyright (c) 2026 VeilAssist. All rights reserved.
// Smart retrieval backend: request shapes, parsing, retry/error rules, BM25, fusion, chunkers, the search
// pipeline and its degrade paths. No network: every call goes through a fake fetch.
const test = require('node:test')
const assert = require('node:assert/strict')

const retrieval = require('../lib/retrieval/index.cjs')
const voyage = require('../lib/retrieval/providers/voyage.cjs')
const nvidia = require('../lib/retrieval/providers/nvidia.cjs')
const { postJson, RetrievalError } = require('../lib/retrieval/http.cjs')
const C = require('../lib/retrieval/constants.cjs')

const { createRetrievalService, bm25Rank, cosine, rrfFuse, tokenize, splitText } = retrieval

const VOYAGE_KEY = 'pa-TESTSECRET-voyage-0123456789abcdef'
const NVIDIA_KEY = 'nvapi-TESTSECRET-nvidia-0123456789abcdef'

// ---------------------------------------------------------------------------------------------------------
// fakes
// ---------------------------------------------------------------------------------------------------------

const CONCEPTS = [
  ['team', 'led', 'lead', 'supervis', 'manag', 'mentor'],
  ['kubernetes', 'aws', 'cloud', 'deploy'],
  ['sql', 'postgres', 'database', 'ledger'],
  ['degree', 'universit', 'school', 'bsc'],
  ['rust', 'python', 'golang'],
  ['salary', 'compensation', 'pay'],
]

/** A tiny "semantic" embedding: one dimension per concept, matching word stems (so "supervise" ~ "led a team"). */
function conceptVec(text) {
  const words = String(text).toLowerCase().match(/[a-z]+/g) || []
  return CONCEPTS.map((stems) => 0.01 + words.filter((w) => stems.some((s) => w.startsWith(s))).length)
}

const NVIDIA_NATIVE_DIMS = { 'nvidia/nemotron-3.5-embed-1b': 2048, 'nvidia/nemotron-3.5-embed-8b': 4096 }

function padToModel(vec, model) {
  const width = NVIDIA_NATIVE_DIMS[model]
  return width ? [...vec, ...new Array(width - vec.length).fill(0)] : vec
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

/**
 * Fake of both providers. Records every call in `.calls` with the parsed JSON body.
 * opts: embedVec(text, inputType, model), rerankScore(query, doc), embedStatus, rerankStatus, scramble
 * By default the NVIDIA nemotron models answer with their real vector sizes (zero padded concept vectors).
 */
function fakeApi(opts = {}) {
  const calls = []
  const embedVec = opts.embedVec || ((text, type, model) => padToModel(conceptVec(text), model))
  const rerankScore =
    opts.rerankScore ||
    ((query, doc) => {
      const q = new Set(String(query).toLowerCase().match(/[a-z]+/g) || [])
      return (String(doc).toLowerCase().match(/[a-z]+/g) || []).filter((w) => q.has(w)).length / 10
    })
  const fn = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    const call = { url: String(url), method: init.method, headers: init.headers || {}, body, signal: init.signal }
    calls.push(call)
    const isVoyage = call.url.startsWith('https://api.voyageai.com/')
    const isEmbed = call.url.endsWith('/embeddings')
    if (isEmbed) {
      if (opts.embedStatus) return response(opts.embedStatus, { error: { message: `bad key ${init.headers.Authorization}` } })
      const type = body.input_type
      const rows = body.input.map((t, index) => ({ index, embedding: embedVec(t, type, body.model), object: 'embedding' }))
      if (opts.scramble) rows.reverse()
      return response(200, { object: 'list', data: rows, model: body.model, usage: { total_tokens: 1 } })
    }
    if (opts.rerankStatus) return response(opts.rerankStatus, { detail: `echo ${init.headers.Authorization}` })
    if (isVoyage) {
      const scored = body.documents.map((d, index) => ({ index, relevance_score: rerankScore(body.query, d) }))
      scored.sort((a, b) => a.relevance_score - b.relevance_score) // deliberately not best-first
      return response(200, { object: 'list', data: scored, usage: { total_tokens: 1 } })
    }
    // Nothing else is served: NVIDIA reranking is end of life, so any other URL is a 404 the tests can detect.
    return response(404, {})
  }
  fn.calls = calls
  fn.embeds = () => calls.filter((c) => c.url.endsWith('/embeddings'))
  fn.reranks = () => calls.filter((c) => !c.url.endsWith('/embeddings'))
  return fn
}

function storeWith(over = {}) {
  return {
    retrievalEnabled: true,
    embeddingProvider: 'voyage',
    embeddingModel: 'voyage-4',
    embeddingDimensions: 1024,
    rerankerProvider: 'voyage',
    rerankerModel: 'rerank-2.5',
    retrievalFallbackLocal: true,
    voyageKey: VOYAGE_KEY,
    nvidiaKey: NVIDIA_KEY,
    ...over,
  }
}

function service(over, fetchImpl, extra = {}) {
  const values = storeWith(over)
  return createRetrievalService({ getStore: (k) => values[k], fetchImpl, retryDelayMs: 0, ...extra })
}

const LOCAL = { embeddingProvider: 'local', rerankerProvider: 'local' }

function never() {
  return new Promise(() => {})
}

function hangUntilAborted(url, init) {
  return new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
  })
}

function assertNoKey(value, ...keys) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  for (const key of keys) assert.ok(!text.includes(key), `leaked a key into: ${text.slice(0, 200)}`)
  assert.ok(!/nvapi-|pa-TESTSECRET/.test(text), 'leaked a key-shaped string')
}

const RESUME = {
  id: 'resume-1',
  name: 'Ada Lovelace',
  summary: 'Senior backend engineer with eight years of experience building payment systems. Strong at distributed systems.',
  suggestedInterviewType: 'Staff Backend Engineer',
  experience: [
    {
      id: 'e1',
      title: 'Staff Engineer',
      company: 'Acme Payments',
      dateRange: 'Jan 2020 - Present',
      bullets: 'Led a team of 6 engineers.\nMigrated the monolith to Kubernetes on AWS.\nReduced p99 latency by 40%.',
    },
    { id: 'e2', title: 'Engineer', company: 'Beta Ledger', dateRange: 'Mar 2015 - Dec 2019', bullets: 'Built Postgres backed ledger services in Go.' },
    {
      id: 'e3',
      title: 'Intern',
      company: 'Gamma Labs',
      dateRange: '2014',
      bullets: Array.from({ length: 30 }, (_, i) => `Shipped internal tool number ${i} and wrote its documentation for the support team.`).join('\n'),
    },
    {},
    null,
  ],
  skills: ['Go', 'Postgres', 'Kubernetes', 'AWS', 'C++', 'Node.js', 'Rust'],
  projects: [
    { id: 'p1', name: 'Tiny DB', tech: 'Rust', description: 'A toy key value store with a write ahead log.' },
    { id: 'p2', name: 'Release Bot', tech: 'Node.js, GitHub Actions', description: '' },
    '',
  ],
  education: [{ id: 'ed1', degree: 'BSc Computer Science', details: 'University of London' }, { degree: '', details: '' }],
  extraContext: 'Open to relocation within Europe.',
}

const sentences = (n, label) => Array.from({ length: n }, (_, i) => `Sentence number ${i} describes ${label} tier ${i} in some detail.`).join(' ')

const DOCUMENT = {
  id: 'doc-1',
  title: 'Q3 Launch Plan',
  summary: sentences(22, 'the launch'),
  keyPoints: Array.from({ length: 24 }, (_, i) => `Key point ${i}: ship the feature flag cleanup before the freeze date.`),
  sections: [
    { id: 's1', heading: 'Pricing', body: sentences(40, 'pricing') },
    { id: 's2', heading: 'Risks', body: 'The vendor contract may slip. Security review is still open.' },
    { id: 's3', heading: 'Timeline', body: 'Kickoff is March 3. Beta ships April 14.' },
    { id: 's4', heading: '', body: '' },
  ],
}

// ---------------------------------------------------------------------------------------------------------
// provider request shapes and parsing
// ---------------------------------------------------------------------------------------------------------

test('voyage embeddings request: URL, auth header and body fields', async () => {
  const api = fakeApi()
  const out = await voyage.embed({
    apiKey: VOYAGE_KEY,
    model: 'voyage-4-lite',
    texts: ['alpha', 'beta'],
    inputType: 'document',
    dimensions: 512,
    fetchImpl: api,
  })
  assert.equal(out.length, 2)
  assert.equal(api.calls.length, 1)
  const call = api.calls[0]
  assert.equal(call.url, 'https://api.voyageai.com/v1/embeddings')
  assert.equal(call.method, 'POST')
  assert.equal(call.headers.Authorization, `Bearer ${VOYAGE_KEY}`)
  assert.equal(call.headers['Content-Type'], 'application/json')
  assert.deepEqual(call.body, {
    input: ['alpha', 'beta'],
    model: 'voyage-4-lite',
    input_type: 'document',
    output_dimension: 512,
    truncation: true,
  })
})

test('voyage query embeddings use input_type query', async () => {
  const api = fakeApi()
  await voyage.embed({ apiKey: VOYAGE_KEY, model: 'voyage-4', texts: ['what is this'], inputType: 'query', dimensions: 1024, fetchImpl: api })
  assert.equal(api.calls[0].body.input_type, 'query')
  assert.equal(api.calls[0].body.output_dimension, 1024)
})

test('voyage embeddings are returned in input order even when the response is scrambled', async () => {
  const api = fakeApi({ scramble: true, embedVec: (t) => [t.length, 1] })
  const out = await voyage.embed({ apiKey: VOYAGE_KEY, model: 'voyage-4', texts: ['a', 'bb', 'ccc'], inputType: 'document', dimensions: 256, fetchImpl: api })
  assert.deepEqual(out.map((v) => v[0]), [1, 2, 3])
})

test('voyage rerank request shape and best-first parsing', async () => {
  const api = fakeApi()
  const ranked = await voyage.rerank({
    apiKey: VOYAGE_KEY,
    model: 'rerank-2.5',
    query: 'kubernetes migration',
    documents: ['bananas', 'kubernetes migration done', 'migration'],
    topK: 2,
    fetchImpl: api,
  })
  const call = api.calls[0]
  assert.equal(call.url, 'https://api.voyageai.com/v1/rerank')
  assert.equal(call.headers.Authorization, `Bearer ${VOYAGE_KEY}`)
  assert.deepEqual(call.body, {
    query: 'kubernetes migration',
    documents: ['bananas', 'kubernetes migration done', 'migration'],
    model: 'rerank-2.5',
    top_k: 2,
    truncation: true,
  })
  // the fake answers worst-first; the parser must hand back best-first
  assert.deepEqual(ranked.map((r) => r.index), [1, 2, 0])
  assert.ok(ranked[0].score >= ranked[1].score && ranked[1].score >= ranked[2].score)
})

test('nvidia embeddings request: nvidiaKey bearer, passage/query input types, no output_dimension', async () => {
  const api = fakeApi()
  await nvidia.embed({ apiKey: NVIDIA_KEY, model: C.NVIDIA_EMBED_MODEL, texts: ['doc text'], inputType: 'document', fetchImpl: api })
  await nvidia.embed({ apiKey: NVIDIA_KEY, model: C.NVIDIA_EMBED_MODEL, texts: ['question'], inputType: 'query', fetchImpl: api })
  const [docCall, queryCall] = api.calls
  assert.equal(docCall.url, 'https://integrate.api.nvidia.com/v1/embeddings')
  assert.equal(docCall.headers.Authorization, `Bearer ${NVIDIA_KEY}`)
  assert.deepEqual(docCall.body, {
    input: ['doc text'],
    model: 'nvidia/nemotron-3.5-embed-1b',
    input_type: 'passage',
    encoding_format: 'float',
    truncate: 'END',
  })
  assert.equal(queryCall.body.input_type, 'query')
  assert.ok(!('output_dimension' in docCall.body))
})

test('nvidia embeddings return the native vector size of each model (1b = 2048, 8b = 4096)', async () => {
  const api = fakeApi()
  const [small] = await nvidia.embed({ apiKey: NVIDIA_KEY, model: 'nvidia/nemotron-3.5-embed-1b', texts: ['x'], inputType: 'query', fetchImpl: api })
  const [big] = await nvidia.embed({ apiKey: NVIDIA_KEY, model: 'nvidia/nemotron-3.5-embed-8b', texts: ['x'], inputType: 'query', fetchImpl: api })
  assert.equal(small.length, 2048)
  assert.equal(big.length, 4096)
  assert.equal(api.calls[1].body.model, 'nvidia/nemotron-3.5-embed-8b')
})

test('NVIDIA constants: working nemotron embed models only, no reranker, no retired ids', () => {
  assert.equal(C.NVIDIA_EMBED_MODEL, 'nvidia/nemotron-3.5-embed-1b')
  assert.equal(C.NVIDIA_EMBED_DIMENSIONS, 2048)
  assert.deepEqual(C.NVIDIA_EMBED_MODELS.map((m) => [m.id, m.dimensions]), [
    ['nvidia/nemotron-3.5-embed-1b', 2048],
    ['nvidia/nemotron-3.5-embed-8b', 4096],
  ])
  assert.equal(typeof nvidia.rerank, 'undefined')
  assert.equal(C.NVIDIA_RERANK_MODEL, undefined)
  const everything = JSON.stringify([C, retrieval.getCatalog()])
  assert.ok(!/nv-embedqa|rerankqa|nv-embed-v1|baai\/bge-m3/i.test(everything), 'a retired NVIDIA model is still referenced')
})

test('every passage sent to a provider is truncated to 2000 characters', async () => {
  const api = fakeApi()
  const long = 'x'.repeat(5000)
  await voyage.embed({ apiKey: VOYAGE_KEY, model: 'voyage-4', texts: [long], inputType: 'document', dimensions: 256, fetchImpl: api })
  await nvidia.embed({ apiKey: NVIDIA_KEY, model: C.NVIDIA_EMBED_MODEL, texts: [long, 'b'], inputType: 'document', fetchImpl: api })
  assert.equal(api.calls[0].body.input[0].length, 2000)
  assert.equal(api.calls[1].body.input[0].length, 2000)
})

test('malformed provider replies become bad-response errors', async () => {
  const short = async () => response(200, { data: [{ index: 0, embedding: [1, 2] }] })
  await assert.rejects(
    voyage.embed({ apiKey: 'k', model: 'voyage-4', texts: ['a', 'b'], inputType: 'document', dimensions: 256, fetchImpl: short }),
    (e) => e instanceof RetrievalError && e.code === 'bad-response',
  )
  const notJson = async () => ({ ok: true, status: 200, json: async () => { throw new Error('Unexpected token') } })
  await assert.rejects(
    voyage.rerank({ apiKey: 'k', model: 'rerank-2.5', query: 'q', documents: ['a'], topK: 1, fetchImpl: notJson }),
    (e) => e.code === 'bad-response',
  )
})

// ---------------------------------------------------------------------------------------------------------
// retry rule and error mapping
// ---------------------------------------------------------------------------------------------------------

async function embedOnce(fetchImpl, extra = {}) {
  return voyage.embed({ apiKey: VOYAGE_KEY, model: 'voyage-4', texts: ['a'], inputType: 'document', dimensions: 256, fetchImpl, retryDelayMs: 0, ...extra })
}

test('429 is retried exactly once and a following 200 succeeds', async () => {
  let n = 0
  const flaky = async (url, init) => {
    n += 1
    return n === 1 ? response(429, { detail: 'slow down' }) : response(200, { data: [{ index: 0, embedding: [1, 0] }] })
  }
  const out = await embedOnce(flaky)
  assert.equal(n, 2)
  assert.equal(out.length, 1)
})

test('5xx is retried once, then reported as a provider problem (two calls total)', async () => {
  let n = 0
  const broken = async () => {
    n += 1
    return response(503, { error: 'down' })
  }
  await assert.rejects(embedOnce(broken), (e) => e.code === 'server' && e.message === 'The provider had a problem')
  assert.equal(n, 2)
})

test('401 and 403 are not retried and read "The key was rejected"', async () => {
  for (const status of [401, 403]) {
    let n = 0
    const denied = async () => {
      n += 1
      return response(status, { error: `rejected ${VOYAGE_KEY}` })
    }
    await assert.rejects(embedOnce(denied), (e) => e.code === 'auth' && e.message === 'The key was rejected')
    assert.equal(n, 1)
  }
})

test('404 and 410 are model problems and are not retried', async () => {
  for (const status of [404, 410]) {
    let n = 0
    const gone = async () => {
      n += 1
      return response(status, {})
    }
    await assert.rejects(embedOnce(gone), (e) => e.code === 'model' && e.message === 'That model is not available')
    assert.equal(n, 1)
  }
})

test('other 4xx (for example 400) are not retried', async () => {
  let n = 0
  const bad = async () => {
    n += 1
    return response(400, {})
  }
  await assert.rejects(embedOnce(bad), (e) => e.code === 'bad-request')
  assert.equal(n, 1)
})

test('network failures read "Could not reach the provider" and never echo the thrown text', async () => {
  const down = async () => {
    throw new Error(`connect ECONNREFUSED while sending ${VOYAGE_KEY}`)
  }
  await assert.rejects(embedOnce(down), (e) => {
    assert.equal(e.message, 'Could not reach the provider')
    assertNoKey(e.message + String(e.stack || '').split('\n')[0], VOYAGE_KEY)
    return e.code === 'network'
  })
})

test('a fetch that never answers (and ignores abort) times out cleanly', async () => {
  const started = Date.now()
  await assert.rejects(embedOnce(never, { timeoutMs: 40 }), (e) => e.code === 'timeout' && e.message === 'The provider took too long')
  assert.ok(Date.now() - started < 1000)
})

test('postJson stops waiting when the caller aborts', async () => {
  const ctl = new AbortController()
  setTimeout(() => ctl.abort(), 30)
  await assert.rejects(
    postJson({ url: 'https://example.test/', headers: {}, body: {}, fetchImpl: hangUntilAborted, signal: ctl.signal, timeoutMs: 5000 }),
    (e) => e.code === 'timeout',
  )
})

// ---------------------------------------------------------------------------------------------------------
// pure pieces: tokenizer, BM25, cosine, RRF, LRU
// ---------------------------------------------------------------------------------------------------------

test('tokenizer lowercases, strips punctuation and stopwords, and keeps C++ / C# / Node.js intact', () => {
  assert.deepEqual(tokenize('What is your experience, with C++ and C#?', { stem: false }), ['experience', 'cpp', 'csharp'])
  assert.deepEqual(tokenize('Built it in Node.js (and .NET)!', { stem: false }), ['built', 'nodejs', 'dotnet'])
  assert.deepEqual(tokenize('   ...   '), [])
  assert.equal(tokenize('Managed')[0], tokenize('managing')[0])
  assert.equal(tokenize('Services')[0], tokenize('service')[0])
})

test('BM25 ranks the obviously relevant passage first and omits passages with no overlap', () => {
  const passages = [
    { id: 'edu', text: 'BSc in Computer Science from the University of London.' },
    { id: 'k8s', text: 'Migrated the monolith to Kubernetes on AWS and cut deployment time. Kubernetes operators for rollout.' },
    { id: 'skills', text: 'Skills: Go, Postgres, Rust, Python.' },
    { id: 'misc', text: 'Enjoys climbing and photography.' },
  ]
  const ranked = bm25Rank('How did you migrate to Kubernetes?', passages)
  assert.equal(ranked[0].id, 'k8s')
  assert.equal(ranked[0].index, 1)
  assert.ok(ranked.every((r) => r.score > 0))
  assert.ok(!ranked.some((r) => r.id === 'misc'))
  for (let i = 1; i < ranked.length; i += 1) assert.ok(ranked[i - 1].score >= ranked[i].score)
})

test('BM25 uses titles, honours limit, and returns nothing for an empty query', () => {
  const passages = [
    { id: 'a', title: 'Payments platform', text: 'We processed invoices.' },
    { id: 'b', text: 'We processed invoices.' },
    { id: 'c', text: 'Unrelated.' },
  ]
  assert.equal(bm25Rank('payments platform', passages)[0].id, 'a')
  assert.equal(bm25Rank('invoices', passages, { limit: 1 }).length, 1)
  assert.deepEqual(bm25Rank('the and of', passages), [])
  assert.deepEqual(bm25Rank('invoices', []), [])
})

test('cosine: identical, orthogonal, opposite, zero, mismatched and typed arrays', () => {
  assert.ok(Math.abs(cosine([1, 2, 3], [1, 2, 3]) - 1) < 1e-9)
  assert.equal(cosine([1, 0], [0, 1]), 0)
  assert.ok(Math.abs(cosine([1, 0], [-1, 0]) + 1) < 1e-9)
  assert.equal(cosine([0, 0], [1, 1]), 0)
  assert.equal(cosine([1, 2], [1, 2, 3]), 0)
  assert.equal(cosine(null, [1]), 0)
  assert.ok(cosine(new Float32Array([1, 1]), new Float32Array([2, 2])) > 0.999)
})

test('RRF: documents ranked well by both lists win, scores follow 1/(k+rank), weights apply', () => {
  const fused = rrfFuse([['x', 'a', 'z'], ['y', 'a', 'w']])
  assert.equal(fused[0].id, 'a')
  assert.ok(Math.abs(fused[0].score - (1 / 62 + 1 / 62)) < 1e-12)
  assert.ok(Math.abs(rrfFuse([['q'], ['q']])[0].score - 2 / 61) < 1e-12)
  // ties keep the order of first appearance
  assert.deepEqual(rrfFuse([['p', 'q'], ['q', 'p']]).map((r) => r.id), ['p', 'q'])
  // a heavier list can overrule the other
  assert.equal(rrfFuse([['m'], ['n']], { weights: [1, 3] })[0].id, 'n')
  assert.equal(rrfFuse([['a', 'b', 'c']], { limit: 2 }).length, 2)
  assert.deepEqual(rrfFuse(null), [])
  assert.deepEqual(rrfFuse([[{ id: 1 }, { id: 2 }]]).map((r) => r.id), [1, 2])
})

test('LRU cache evicts the least recently used entry', () => {
  const lru = retrieval.createLruCache(2)
  lru.set('a', 1)
  lru.set('b', 2)
  assert.equal(lru.get('a'), 1) // refresh a
  lru.set('c', 3) // evicts b
  assert.equal(lru.get('b'), undefined)
  assert.equal(lru.get('a'), 1)
  assert.equal(lru.get('c'), 3)
  assert.equal(lru.size, 2)
})

// ---------------------------------------------------------------------------------------------------------
// chunkers
// ---------------------------------------------------------------------------------------------------------

test('splitText: short text is untouched, long text packs sentences with one sentence of overlap', () => {
  assert.deepEqual(splitText(''), [])
  assert.deepEqual(splitText('One short sentence.'), ['One short sentence.'])
  const text = sentences(60, 'overlap')
  const parts = splitText(text, { max: 400 })
  assert.ok(parts.length > 3)
  for (const p of parts) assert.ok(p.length <= 400, `chunk too long: ${p.length}`)
  for (let i = 1; i < parts.length; i += 1) {
    const prevLast = parts[i - 1].match(/Sentence number \d+/g).pop()
    assert.ok(parts[i].startsWith(prevLast), `chunk ${i} should start with the last sentence of chunk ${i - 1}`)
  }
  for (let i = 0; i < 60; i += 1) assert.ok(parts.some((p) => p.includes(`Sentence number ${i} `)), `lost sentence ${i}`)
})

test('splitText hard-splits an unbroken string and always makes progress', () => {
  const parts = splitText('y'.repeat(2500), { max: 900 })
  assert.equal(parts.join('').length, 2500)
  assert.ok(parts.every((p) => p.length <= 900))
  const words = splitText(Array.from({ length: 400 }, (_, i) => `word${i}`).join(' '), { max: 300 })
  assert.ok(words.every((p) => p.length <= 300))
})

test('chunkResume on a realistic resume: one passage per entry, skills line, header repeated on splits', () => {
  const passages = retrieval.chunkResume(RESUME)
  assert.ok(passages.every((p) => p.source === 'resume' && p.text.trim() && p.id))
  const ids = passages.map((p) => p.id)
  assert.equal(new Set(ids).size, ids.length, 'ids must be unique')
  assert.ok(passages.find((p) => p.id === 'resume:resume-1:summary:0').text.includes('Ada Lovelace'))
  const exp0 = passages.find((p) => p.id === 'resume:resume-1:exp:0')
  assert.match(exp0.text, /Role: Staff Engineer, Company: Acme Payments, Duration: Jan 2020 - Present/)
  assert.match(exp0.text, /Kubernetes on AWS/)
  assert.equal(exp0.title, 'Staff Engineer at Acme Payments')
  // the long internship is split; every part keeps the role header
  const intern = passages.filter((p) => p.id.startsWith('resume:resume-1:exp:2'))
  assert.ok(intern.length >= 2)
  for (const p of intern) {
    assert.ok(p.text.startsWith('Role: Intern, Company: Gamma Labs'))
    assert.ok(p.text.length <= 950)
  }
  const skills = passages.find((p) => p.id === 'resume:resume-1:skills:0')
  assert.match(skills.text, /^Skills: Go, Postgres, Kubernetes, AWS, C\+\+, Node\.js, Rust$/)
  assert.equal(passages.filter((p) => p.id.includes(':proj:')).length, 2)
  assert.ok(passages.find((p) => p.id === 'resume:resume-1:proj:1').text.includes('GitHub Actions'))
  assert.equal(passages.filter((p) => p.id.includes(':edu:')).length, 1)
  assert.ok(passages.some((p) => p.text.startsWith('Additional Context:')))
  // nothing empty slipped through ({} and null experience entries, '' project, empty education)
  assert.ok(!passages.some((p) => /^Role: ?(,|$)/.test(p.text)))
})

test('chunkResume ids are stable across calls and empty input gives no passages', () => {
  const a = retrieval.chunkResume(RESUME).map((p) => p.id)
  const b = retrieval.chunkResume(JSON.parse(JSON.stringify(RESUME))).map((p) => p.id)
  assert.deepEqual(a, b)
  assert.deepEqual(retrieval.chunkResume(null), [])
  assert.deepEqual(retrieval.chunkResume({}), [])
})

test('chunkDocument on a multi-section document: summary, key point groups, one passage per section, splits <= ~900', () => {
  const passages = retrieval.chunkDocument(DOCUMENT)
  assert.ok(passages.every((p) => p.source === 'document'))
  assert.ok(passages.every((p) => p.text.length <= 950), 'passage over the size cap')
  assert.equal(new Set(passages.map((p) => p.id)).size, passages.length)
  const summary = passages.filter((p) => p.id.startsWith('document:doc-1:summary'))
  assert.ok(summary.length >= 2, 'long summary should be split')
  assert.ok(summary[0].text.startsWith('Document: Q3 Launch Plan'))
  const points = passages.filter((p) => p.id.startsWith('document:doc-1:points'))
  assert.ok(points.length >= 2, 'key points are grouped, not one giant passage')
  assert.equal(points.map((p) => p.text.match(/^- /gm).length).reduce((a, b) => a + b, 0), 24)
  const pricing = passages.filter((p) => p.id.startsWith('document:doc-1:sec:0'))
  assert.ok(pricing.length >= 3)
  assert.ok(pricing.every((p) => p.text.startsWith('## Pricing')))
  assert.equal(pricing[0].title, 'Q3 Launch Plan: Pricing')
  // sentence overlap between consecutive parts of one section
  const lastOfFirst = pricing[0].text.match(/Sentence number \d+/g).pop()
  assert.ok(pricing[1].text.includes(lastOfFirst))
  assert.equal(passages.filter((p) => p.id.startsWith('document:doc-1:sec:1')).length, 1)
  assert.ok(!passages.some((p) => p.id.includes(':sec:3'))) // the empty section is skipped
})

test('chunkJd splits by paragraph and attaches short headings to the paragraph that follows', () => {
  const jd = [
    'About the role',
    'We are hiring a backend engineer to own our payments ledger. You will design services and mentor others.',
    'Requirements\n\n5+ years of Go or Rust. Strong Postgres skills. Experience running Kubernetes in production.',
    'Benefits: remote first, equity, and a learning budget.',
  ].join('\n\n')
  const passages = retrieval.chunkJd(jd)
  assert.equal(passages.length, 3)
  assert.ok(passages.every((p) => p.source === 'jd' && p.title === 'Job description'))
  assert.ok(passages[0].text.startsWith('About the role'))
  assert.ok(passages[0].text.includes('payments ledger'))
  assert.ok(passages[1].text.startsWith('Requirements'))
  assert.deepEqual(retrieval.chunkJd('   \n\n  '), [])
  assert.deepEqual(retrieval.chunkJd(undefined), [])
  const wall = retrieval.chunkJd(sentences(50, 'wall'))
  assert.ok(wall.length > 2 && wall.every((p) => p.text.length <= 900))
})

test('buildCorpus combines every source with unique ids and skips empty text', () => {
  const corpus = retrieval.buildCorpus({
    documents: [DOCUMENT, { id: 'doc-2', title: '', summary: '', keyPoints: [], sections: [] }],
    resume: RESUME,
    jd: 'Senior Backend Engineer\n\nOwn the payments ledger and mentor the team.',
    referenceFiles: [
      { name: 'handbook.txt', text: 'Vacation policy.\n\nExpenses must be filed within 30 days.' },
      { id: 'f2', name: 'notes.md', chunks: ['First chunk about onboarding.', { text: 'Second chunk about security training.' }, ''] },
      'A bare string reference about the office wifi.',
      null,
    ],
  })
  const bySource = (s) => corpus.filter((p) => p.source === s)
  assert.ok(bySource('document').length >= 6)
  assert.ok(bySource('resume').length >= 8)
  assert.equal(bySource('jd').length, 1)
  assert.equal(bySource('reference').length, 5)
  assert.equal(new Set(corpus.map((p) => p.id)).size, corpus.length)
  assert.ok(corpus.every((p) => typeof p.text === 'string' && p.text.trim()))
  assert.ok(bySource('reference').some((p) => p.title === 'handbook.txt'))
  assert.deepEqual(retrieval.buildCorpus({}), [])
  assert.deepEqual(retrieval.buildCorpus(), [])
})

// ---------------------------------------------------------------------------------------------------------
// service: catalog and status
// ---------------------------------------------------------------------------------------------------------

test('getCatalog lists the providers, models and dimensions the settings UI needs', () => {
  const svc = service({}, fakeApi())
  const catalog = svc.getCatalog()
  const v = catalog.embeddingProviders.find((p) => p.id === 'voyage')
  assert.deepEqual(v.models.map((m) => m.id), ['voyage-4', 'voyage-4-lite', 'voyage-4-large'])
  assert.deepEqual(v.models[0].dimensions, [256, 512, 1024, 2048])
  assert.equal(v.models[0].defaultDimensions, 1024)
  assert.equal(v.keyField, 'voyageKey')
  assert.equal(v.hosted, true)
  const n = catalog.embeddingProviders.find((p) => p.id === 'nvidia')
  assert.equal(n.keyField, 'nvidiaKey')
  assert.deepEqual(n.models.map((m) => m.id), ['nvidia/nemotron-3.5-embed-1b', 'nvidia/nemotron-3.5-embed-8b'])
  assert.deepEqual(n.models.map((m) => m.dimensions), [[2048], [4096]])
  assert.deepEqual(n.models.map((m) => m.defaultDimensions), [2048, 4096])
  assert.ok(n.models.every((m) => m.note === 'Uses your NVIDIA key.'))
  assert.equal(n.hosted, true)
  const local = catalog.embeddingProviders.find((p) => p.id === 'local')
  assert.equal(local.hosted, false)
  assert.equal(local.keyField, null)
  assert.equal(local.models[0].id, 'bm25')
  assert.match(local.models[0].label, /device/i)
  assert.deepEqual(catalog.rerankerProviders.find((p) => p.id === 'voyage').models.map((m) => m.id), ['rerank-2.5', 'rerank-2.5-lite'])
  assert.deepEqual(catalog.rerankerProviders.map((p) => p.id), ['onnx', 'voyage', 'custom', 'local'], 'NVIDIA has no working reranker; the custom server sits before plain local ranking')
  assert.ok(catalog.rerankerProviders.every((p) => p.models.every((m) => !('dimensions' in m))))
  // callers cannot corrupt the shared catalog
  catalog.embeddingProviders.length = 0
  assert.equal(svc.getCatalog().embeddingProviders.length, 4)
})

test('getStatus reflects the store, key presence and an empty corpus, without exposing any key', () => {
  const svc = service({}, fakeApi())
  const status = svc.getStatus()
  assert.equal(status.enabled, true)
  assert.deepEqual(status.embedding, { provider: 'voyage', model: 'voyage-4', dimensions: 1024, keyPresent: true, hosted: true })
  assert.deepEqual(status.reranker, { provider: 'voyage', model: 'rerank-2.5', keyPresent: true, hosted: true })
  assert.equal(status.fallbackLocal, true)
  assert.deepEqual(status.corpus, { documents: 0, passages: 0, indexed: 0 })
  assert.equal(status.lastError, null)
  assert.equal(status.lastLatencyMs, null)
  assert.equal(status.lastMethod, null)
  assertNoKey(status, VOYAGE_KEY, NVIDIA_KEY)
  const keyless = service({ voyageKey: '   ' }, fakeApi()).getStatus()
  assert.equal(keyless.embedding.keyPresent, false)
  assert.equal(keyless.reranker.keyPresent, false)
})

test('stored values that do not belong together resolve to safe defaults', () => {
  const crossed = service({ embeddingProvider: 'nvidia', embeddingModel: 'voyage-4', embeddingDimensions: 256 }, fakeApi()).getStatus()
  assert.deepEqual(crossed.embedding, { provider: 'nvidia', model: 'nvidia/nemotron-3.5-embed-1b', dimensions: 2048, keyPresent: true, hosted: true })
  // a model id saved by an earlier build (now end of life) never reaches the network
  const retired = service({ embeddingProvider: 'nvidia', embeddingModel: 'nvidia/nv-embedqa-e5-v5', embeddingDimensions: 1024 }, fakeApi()).getStatus()
  assert.equal(retired.embedding.model, 'nvidia/nemotron-3.5-embed-1b')
  assert.equal(retired.embedding.dimensions, 2048)
  const garbage = service({ embeddingProvider: 'mystery', rerankerProvider: '' }, fakeApi()).getStatus()
  assert.equal(garbage.embedding.provider, 'local')
  assert.equal(garbage.embedding.hosted, false)
  assert.equal(garbage.reranker.provider, 'local')
  const custom = service({ embeddingModel: 'voyage-4.5', embeddingDimensions: 300, rerankerModel: 'rerank-3' }, fakeApi()).getStatus()
  assert.equal(custom.embedding.model, 'voyage-4.5')
  assert.equal(custom.embedding.dimensions, 1024)
  assert.equal(custom.reranker.model, 'rerank-3')
  const local = service(LOCAL, fakeApi()).getStatus()
  assert.deepEqual(local.embedding, { provider: 'local', model: 'bm25', dimensions: null, keyPresent: false, hosted: false })
})

test('the 8b NVIDIA model reports 4096 dimensions and requests its own model id (no output_dimension)', async () => {
  const api = fakeApi()
  const svc = service({ embeddingProvider: 'nvidia', embeddingModel: 'nvidia/nemotron-3.5-embed-8b', embeddingDimensions: 256, rerankerProvider: 'local' }, api)
  assert.deepEqual(svc.getStatus().embedding, { provider: 'nvidia', model: 'nvidia/nemotron-3.5-embed-8b', dimensions: 4096, keyPresent: true, hosted: true })
  assert.equal((await svc.test('embedding')).ok, true)
  assert.equal(api.calls[0].url, 'https://integrate.api.nvidia.com/v1/embeddings')
  assert.equal(api.calls[0].body.model, 'nvidia/nemotron-3.5-embed-8b')
  assert.equal(api.calls[0].body.input_type, 'query')
  assert.ok(!('output_dimension' in api.calls[0].body))
})

test('a reranker "nvidia" stored by an earlier build resolves to local: no error, no network call', async () => {
  const stored = { rerankerProvider: 'nvidia', rerankerModel: 'nvidia/llama-3.2-nv-rerankqa-1b-v2' }
  const api = fakeApi()
  const localEmb = service({ ...stored, embeddingProvider: 'local' }, api)
  assert.deepEqual(localEmb.getStatus().reranker, { provider: 'local', model: 'bm25', keyPresent: false, hosted: false })
  const lexical = await localEmb.search({ query: 'Kubernetes on AWS', corpus: RESUME_CORPUS })
  assert.equal(lexical.method, 'lexical')
  assert.equal(lexical.degraded, undefined)
  assert.equal(localEmb.getStatus().lastError, null)
  assert.deepEqual(await localEmb.test('reranker'), { ok: true, latencyMs: 0 })
  assert.equal(api.calls.length, 0)
  // with NVIDIA embeddings the only traffic is the embeddings endpoint, and nothing is degraded
  const nv = service({ ...stored, embeddingProvider: 'nvidia', embeddingModel: C.NVIDIA_EMBED_MODEL }, api)
  const hybrid = await nv.search({ query: 'Who did you supervise?', corpus: RESUME_CORPUS })
  assert.equal(hybrid.method, 'nvidia')
  assert.equal(hybrid.degraded, undefined)
  assert.ok(api.calls.length >= 2)
  assert.ok(api.calls.every((c) => c.url === 'https://integrate.api.nvidia.com/v1/embeddings'))
  assert.equal(nv.getStatus().lastError, null)
  assert.deepEqual(await nv.test('reranker'), { ok: true, latencyMs: 0 })
})

test('switching the embedding model between searches never mixes vectors of different sizes', async () => {
  const store = new Map()
  const cache = { get: (k) => store.get(k), set: (k, v) => store.set(k, v) }
  const values = storeWith({ embeddingProvider: 'nvidia', embeddingModel: 'nvidia/nemotron-3.5-embed-1b', rerankerProvider: 'local' })
  const api = fakeApi()
  const svc = createRetrievalService({ getStore: (k) => values[k], fetchImpl: api, retryDelayMs: 0, cache })
  const corpus = [
    { id: 'a', text: 'Led a team of six engineers and mentored the juniors.', source: 'resume' },
    { id: 'b', text: 'Built Postgres ledger services in Go.', source: 'resume' },
    { id: 'c', text: 'BSc Computer Science at the University of London.', source: 'resume' },
  ]
  const first = await svc.search({ query: 'Who did you supervise?', corpus })
  assert.equal(first.passages[0].id, 'a')
  assert.equal(api.embeds().length, 2, 'query + documents with the 1b model')
  values.embeddingModel = 'nvidia/nemotron-3.5-embed-8b'
  const second = await svc.search({ query: 'Who did you supervise?', corpus })
  assert.equal(second.passages[0].id, 'a')
  assert.equal(second.degraded, undefined)
  assert.equal(api.embeds().length, 4, 'the 8b model re-embeds everything instead of reusing 1b vectors')
  assert.deepEqual(api.embeds().map((c) => c.body.model), [
    'nvidia/nemotron-3.5-embed-1b',
    'nvidia/nemotron-3.5-embed-1b',
    'nvidia/nemotron-3.5-embed-8b',
    'nvidia/nemotron-3.5-embed-8b',
  ])
  // every cached vector sits under a key that names its own model and size
  const sizes = [...store.entries()].map(([key, vec]) => [key.split('|').slice(1, 3).join('|'), vec.length])
  assert.ok(sizes.length >= 8)
  for (const [identity, length] of sizes) {
    assert.ok(
      (identity === 'nvidia/nemotron-3.5-embed-1b|2048' && length === 2048) || (identity === 'nvidia/nemotron-3.5-embed-8b|4096' && length === 4096),
      `vector of ${length} dims stored under ${identity}`,
    )
  }
})

test('vectors whose size differs from the query vector are ignored, never compared', async () => {
  const wrongSize = new Float32Array(3).fill(1)
  const cache = { get: (k) => (k.includes('|document|') ? wrongSize : undefined), set() {} }
  const api = fakeApi()
  const svc = service({ rerankerProvider: 'local' }, api, { cache })
  const lexical = await service(LOCAL, fakeApi()).search({ query: 'Kubernetes on AWS', corpus: RESUME_CORPUS })
  const result = await svc.search({ query: 'Kubernetes on AWS', corpus: RESUME_CORPUS })
  assert.deepEqual(result.passages.map((p) => p.id), lexical.passages.map((p) => p.id))
  assert.ok(result.passages.every((p) => Number.isFinite(p.score)))
})

// ---------------------------------------------------------------------------------------------------------
// service: indexing and cache
// ---------------------------------------------------------------------------------------------------------

function numbered(n) {
  return Array.from({ length: n }, (_, i) => ({ id: `document:big:sec:${i}`, text: `Passage number ${i} about topic ${i} and subject ${i * 7}.`, source: 'document' }))
}

test('indexCorpus embeds in batches of 64 as documents with the configured dimensions', async () => {
  const api = fakeApi()
  const svc = service({ embeddingDimensions: 512 }, api)
  const result = await svc.indexCorpus(numbered(130))
  assert.deepEqual(result, { passages: 130, indexed: 130 })
  const embeds = api.embeds()
  assert.deepEqual(embeds.map((c) => c.body.input.length), [64, 64, 2])
  assert.ok(embeds.every((c) => c.body.input_type === 'document' && c.body.output_dimension === 512 && c.body.model === 'voyage-4'))
  assert.deepEqual(svc.getStatus().corpus, { documents: 1, passages: 130, indexed: 130 })
})

test('the embedding cache means a second index (and a repeated query) never fetches again', async () => {
  const api = fakeApi()
  const svc = service(LOCAL_RERANK(), api)
  const corpus = numbered(10)
  await svc.indexCorpus(corpus)
  assert.equal(api.calls.length, 1)
  await svc.indexCorpus(corpus)
  assert.equal(api.calls.length, 1, 'second index should be served from cache')
  await svc.search({ query: 'topic 3', corpus })
  assert.equal(api.calls.length, 2, 'first search only embeds the query')
  assert.equal(api.calls[1].body.input_type, 'query')
  await svc.search({ query: 'topic 3', corpus })
  assert.equal(api.calls.length, 2, 'the same query is cached too')
  // a changed dimension setting is a different cache entry
})

function LOCAL_RERANK() {
  return { rerankerProvider: 'local' }
}

test('cache key includes provider, model and dimensions, so changing them re-embeds', async () => {
  const api = fakeApi()
  const values = storeWith({ rerankerProvider: 'local' })
  const svc = createRetrievalService({ getStore: (k) => values[k], fetchImpl: api, retryDelayMs: 0 })
  const corpus = numbered(3)
  await svc.indexCorpus(corpus)
  values.embeddingDimensions = 256
  await svc.indexCorpus(corpus)
  values.embeddingModel = 'voyage-4-lite'
  await svc.indexCorpus(corpus)
  assert.equal(api.embeds().length, 3)
  assert.deepEqual(api.embeds().map((c) => c.body.output_dimension), [1024, 256, 256])
})

test('an injected cache is used for vectors', async () => {
  const store = new Map()
  const cache = { get: (k) => store.get(k), set: (k, v) => store.set(k, v) }
  const api = fakeApi()
  const svc = service(LOCAL_RERANK(), api, { cache })
  await svc.indexCorpus(numbered(4))
  assert.equal(store.size, 4)
  const [key] = [...store.keys()]
  assert.match(key, /^voyage\|voyage-4\|1024\|document\|[0-9a-f]{40}$/)
  const again = service(LOCAL_RERANK(), api, { cache })
  await again.indexCorpus(numbered(4))
  assert.equal(api.calls.length, 1)
})

test('NVIDIA embeddings are batched at the provider limit and use the passage input type', async () => {
  const api = fakeApi()
  const svc = service({ embeddingProvider: 'nvidia', embeddingModel: C.NVIDIA_EMBED_MODEL, rerankerProvider: 'local' }, api)
  const result = await svc.indexCorpus(numbered(120))
  assert.equal(result.indexed, 120)
  assert.deepEqual(api.embeds().map((c) => c.body.input.length), [50, 50, 20])
  assert.ok(api.embeds().every((c) => c.body.input_type === 'passage' && c.headers.Authorization === `Bearer ${NVIDIA_KEY}`))
})

test('indexCorpus without a key, with local ranking, or on a provider error never throws', async () => {
  const api = fakeApi()
  const noKey = await service({ voyageKey: '' }, api).indexCorpus(numbered(5))
  assert.deepEqual(noKey, { passages: 5, indexed: 0, degraded: 'no-key' })
  const local = await service(LOCAL, api).indexCorpus(numbered(5))
  assert.deepEqual(local, { passages: 5, indexed: 0 })
  assert.equal(api.calls.length, 0)
  const failing = service({}, fakeApi({ embedStatus: 500 }))
  const res = await failing.indexCorpus(numbered(5))
  assert.equal(res.degraded, 'server')
  assert.equal(res.indexed, 0)
  assert.match(failing.getStatus().lastError, /^Embeddings \(Voyage AI\): The provider had a problem\.$/)
  assert.deepEqual(await service({}, api).indexCorpus(null), { passages: 0, indexed: 0 })
})

// ---------------------------------------------------------------------------------------------------------
// service: search pipeline
// ---------------------------------------------------------------------------------------------------------

const RESUME_CORPUS = retrieval.buildCorpus({ resume: RESUME })

test('full hosted pipeline (voyage): embed query, fuse, rerank; reranker order wins and top_k is sent', async () => {
  const corpus = [
    ...numbered(8).map((p, i) => ({ ...p, text: `${p.text} project notes ${i === 6 ? 'zebra' : ''}` })),
  ]
  const api = fakeApi({ rerankScore: (q, d) => (d.includes('zebra') ? 0.99 : 0.1) })
  const svc = service({}, api)
  const result = await svc.search({ query: 'tell me about the project', corpus, topK: 3 })
  assert.equal(result.method, 'voyage')
  assert.equal(result.degraded, undefined)
  assert.equal(result.passages.length, 3)
  assert.ok(result.passages[0].text.includes('zebra'), 'reranker should put the zebra passage first')
  assert.equal(result.passages[0].id, 'document:big:sec:6')
  assert.ok(result.passages[0].score > result.passages[1].score)
  assert.deepEqual(Object.keys(result.passages[0]).sort(), ['id', 'score', 'source', 'text'])
  assert.ok(Number.isFinite(result.latencyMs))
  const rerank = api.reranks()[0]
  assert.equal(rerank.url, 'https://api.voyageai.com/v1/rerank')
  assert.equal(rerank.body.top_k, 3)
  assert.equal(rerank.body.model, 'rerank-2.5')
  assert.equal(rerank.body.query, 'tell me about the project')
  // embeddings: one query call + one document call, both with the configured dimension
  const embeds = api.embeds()
  assert.deepEqual(embeds.map((c) => c.body.input_type).sort(), ['document', 'query'])
  assert.ok(embeds.every((c) => c.body.output_dimension === 1024))
})

test('titles are returned when a passage has one', async () => {
  const svc = service(LOCAL, fakeApi())
  const result = await svc.search({ query: 'Migrated the monolith and reduced latency', corpus: RESUME_CORPUS, topK: 1 })
  assert.equal(result.passages[0].title, 'Staff Engineer at Acme Payments')
})

test('embeddings rescue a paraphrased question that shares no keywords with the answer', async () => {
  const corpus = [
    { id: 'resume:r:exp:0', text: 'Led a team of six engineers and mentored the juniors.', source: 'resume' },
    { id: 'resume:r:exp:1', text: 'Built Postgres ledger services in Go.', source: 'resume' },
    { id: 'resume:r:edu:0', text: 'BSc Computer Science at the University of London.', source: 'resume' },
  ]
  const question = 'Who did you supervise?'
  const lexical = await service(LOCAL, fakeApi()).search({ query: question, corpus })
  assert.equal(lexical.method, 'lexical')
  assert.equal(lexical.passages.length, 0, 'BM25 alone finds nothing')
  assert.equal(lexical.degraded, 'no-match')
  const hybrid = await service({ rerankerProvider: 'local' }, fakeApi()).search({ query: question, corpus })
  assert.equal(hybrid.method, 'voyage')
  assert.equal(hybrid.passages[0].id, 'resume:r:exp:0')
})

test('RRF can change the lexical order when the embeddings disagree with BM25', async () => {
  const corpus = [
    { id: 'c1', text: 'project project project alpha', source: 'document' },
    { id: 'c2', text: 'project beta gamma delta epsilon', source: 'document' },
    { id: 'c3', text: 'project zeta eta theta iota kappa lambda', source: 'document' },
  ]
  const lexical = await service(LOCAL, fakeApi()).search({ query: 'project', corpus })
  assert.deepEqual(lexical.passages.map((p) => p.id), ['c1', 'c2', 'c3'])
  const vec = (text) => (text === 'project' ? [0, 1, 0] : text.includes('alpha') ? [1, 0, 0] : text.includes('beta') ? [0, 1, 0] : [0.5, 0.5, 0])
  const fused = await service({ rerankerProvider: 'local' }, fakeApi({ embedVec: vec })).search({ query: 'project', corpus })
  assert.equal(fused.method, 'voyage')
  assert.deepEqual(fused.passages.map((p) => p.id), ['c2', 'c1', 'c3'])
})

test('NVIDIA pipeline is embeddings + RRF only: nvidiaKey is used, query/passage input types, method nvidia', async () => {
  const api = fakeApi()
  const svc = service({ embeddingProvider: 'nvidia', embeddingModel: C.NVIDIA_EMBED_MODEL, rerankerProvider: 'local', voyageKey: '' }, api)
  const result = await svc.search({ query: 'How did you move to Kubernetes?', corpus: RESUME_CORPUS, topK: 2 })
  assert.equal(result.method, 'nvidia')
  assert.equal(result.degraded, undefined)
  assert.match(result.passages[0].text, /Kubernetes/)
  assert.ok(api.calls.every((c) => c.headers.Authorization === `Bearer ${NVIDIA_KEY}`))
  assert.ok(api.calls.every((c) => c.url === 'https://integrate.api.nvidia.com/v1/embeddings'))
  assert.equal(api.reranks().length, 0)
  assert.ok(api.embeds().every((c) => c.body.model === 'nvidia/nemotron-3.5-embed-1b'))
  const types = api.embeds().map((c) => c.body.input_type).sort()
  assert.deepEqual(types, ['passage', 'query'])
  assert.equal(svc.getStatus().lastMethod, 'nvidia')
})

test('NVIDIA embeddings can be combined with the Voyage reranker (each stage uses its own key)', async () => {
  const api = fakeApi({ rerankScore: (q, d) => (d.includes('Kubernetes') ? 1 : 0) })
  const svc = service({ embeddingProvider: 'nvidia', rerankerProvider: 'voyage' }, api)
  const result = await svc.search({ query: 'How did you move to Kubernetes?', corpus: RESUME_CORPUS, topK: 2 })
  assert.equal(result.method, 'voyage')
  assert.equal(result.degraded, undefined)
  assert.ok(api.embeds().every((c) => c.headers.Authorization === `Bearer ${NVIDIA_KEY}`))
  assert.ok(api.reranks().every((c) => c.headers.Authorization === `Bearer ${VOYAGE_KEY}` && c.url === 'https://api.voyageai.com/v1/rerank'))
})

test('local-only configuration never touches the network and is not degraded', async () => {
  const api = fakeApi()
  const svc = service(LOCAL, api)
  const result = await svc.search({ query: 'Postgres ledger in Go', corpus: RESUME_CORPUS })
  assert.equal(api.calls.length, 0)
  assert.equal(result.method, 'lexical')
  assert.equal(result.degraded, undefined)
  assert.match(result.passages[0].text, /Postgres backed ledger/)
  const status = svc.getStatus()
  assert.equal(status.lastMethod, 'lexical')
  assert.equal(status.lastError, null)
  assert.ok(status.lastLatencyMs >= 0)
})

test('topK is honoured and clamped', async () => {
  const svc = service(LOCAL, fakeApi())
  const corpus = numbered(30)
  assert.equal((await svc.search({ query: 'passage topic', corpus, topK: 4 })).passages.length, 4)
  assert.equal((await svc.search({ query: 'passage topic', corpus })).passages.length, C.DEFAULT_TOP_K)
  assert.equal((await svc.search({ query: 'passage topic', corpus, topK: 0 })).passages.length, 1)
})

// ---------------------------------------------------------------------------------------------------------
// service: degrade paths
// ---------------------------------------------------------------------------------------------------------

test('a missing key degrades to lexical with reason no-key and makes no network call', async () => {
  const api = fakeApi()
  const svc = service({ voyageKey: '' }, api)
  const result = await svc.search({ query: 'Kubernetes on AWS', corpus: RESUME_CORPUS })
  assert.equal(api.calls.length, 0)
  assert.equal(result.method, 'lexical')
  assert.equal(result.degraded, 'no-key')
  assert.match(result.passages[0].text, /Kubernetes/)
  assert.match(svc.getStatus().lastError, /No key is saved/)
  const nv = service({ embeddingProvider: 'nvidia', rerankerProvider: 'nvidia', nvidiaKey: '' }, api)
  assert.equal((await nv.search({ query: 'Kubernetes', corpus: RESUME_CORPUS })).degraded, 'no-key')
})

test('embedding 500 degrades to the lexical order with a short, key-free status message', async () => {
  const api = fakeApi({ embedStatus: 500 })
  const svc = service({ rerankerProvider: 'local' }, api)
  const lexical = await service(LOCAL, fakeApi()).search({ query: 'Kubernetes on AWS', corpus: RESUME_CORPUS })
  const result = await svc.search({ query: 'Kubernetes on AWS', corpus: RESUME_CORPUS })
  assert.equal(result.degraded, 'server')
  assert.equal(result.method, 'lexical')
  assert.deepEqual(result.passages.map((p) => p.id), lexical.passages.map((p) => p.id))
  assert.ok(api.embeds().length >= 2, 'query and document requests were both attempted (a retry may be cut short by the abort)')
  const { lastError } = svc.getStatus()
  assert.equal(lastError, 'Embeddings (Voyage AI): The provider had a problem.')
  assertNoKey(lastError, VOYAGE_KEY)
})

test('rejected key (401) is reported as such and is not retried', async () => {
  const api = fakeApi({ embedStatus: 401 })
  const svc = service({ rerankerProvider: 'local' }, api)
  const result = await svc.search({ query: 'Kubernetes', corpus: RESUME_CORPUS })
  assert.equal(result.degraded, 'auth')
  assert.equal(api.embeds().length, 2, 'one query call and one document call, no retries')
  assert.match(svc.getStatus().lastError, /The key was rejected/)
})

test('reranker failure with fallbackLocal=true keeps the fused (hybrid) order and flags degraded', async () => {
  const query = 'Who did you supervise?'
  const corpus = [
    { id: 'a', text: 'Led a team of six engineers and mentored the juniors.', source: 'resume' },
    { id: 'b', text: 'Built Postgres ledger services in Go.', source: 'resume' },
  ]
  const fusedOnly = await service({ rerankerProvider: 'local' }, fakeApi()).search({ query, corpus })
  const api = fakeApi({ rerankStatus: 500 })
  const svc = service({ retrievalFallbackLocal: true }, api)
  const result = await svc.search({ query, corpus })
  assert.equal(result.degraded, 'server')
  assert.equal(result.degradedStage, 'reranker')
  assert.equal(result.method, 'voyage')
  assert.deepEqual(result.passages.map((p) => p.id), fusedOnly.passages.map((p) => p.id))
  assert.equal(api.reranks().length, 2, 'rerank retried once')
  assert.equal(svc.getStatus().lastError, 'Reranker (Voyage AI): The provider had a problem.')
})

test('reranker failure with fallbackLocal=false returns the plain lexical order, still flagged degraded', async () => {
  const corpus = [
    { id: 'c1', text: 'project project project alpha', source: 'document' },
    { id: 'c2', text: 'project beta gamma delta epsilon', source: 'document' },
    { id: 'c3', text: 'project zeta eta theta iota kappa lambda', source: 'document' },
  ]
  const vec = (text) => (text === 'project' ? [0, 1, 0] : text.includes('alpha') ? [1, 0, 0] : text.includes('beta') ? [0, 1, 0] : [0.5, 0.5, 0])
  const api = fakeApi({ embedVec: vec, rerankStatus: 500 })
  const strict = await service({ retrievalFallbackLocal: false }, api).search({ query: 'project', corpus })
  assert.equal(strict.degraded, 'server')
  assert.equal(strict.method, 'lexical')
  assert.deepEqual(strict.passages.map((p) => p.id), ['c1', 'c2', 'c3'])
  const lenient = await service({ retrievalFallbackLocal: true }, fakeApi({ embedVec: vec, rerankStatus: 500 })).search({ query: 'project', corpus })
  assert.deepEqual(lenient.passages.map((p) => p.id), ['c2', 'c1', 'c3'])
  assert.equal(lenient.method, 'voyage')
})

test('embedding failure with fallbackLocal=false skips the reranker and returns lexical order', async () => {
  const api = fakeApi({ embedStatus: 500 })
  const svc = service({ retrievalFallbackLocal: false }, api)
  const result = await svc.search({ query: 'Kubernetes on AWS', corpus: RESUME_CORPUS })
  assert.equal(result.degraded, 'server')
  assert.equal(result.method, 'lexical')
  assert.equal(api.reranks().length, 0)
  assert.ok(result.passages.length > 0)
})

test('embedding failure with fallbackLocal=true still lets a keyed reranker work on the lexical shortlist', async () => {
  const api = fakeApi({ embedStatus: 503, rerankScore: (q, d) => (d.includes('AWS') ? 1 : 0) })
  const result = await service({}, api).search({ query: 'cloud migration', corpus: RESUME_CORPUS, topK: 1 })
  assert.equal(result.degraded, 'server')
  assert.equal(result.method, 'voyage')
  assert.equal(api.reranks().length, 1)
})

test('budgetMs is honoured: a provider that never answers cannot hold the search past its budget', async () => {
  const calls = []
  const hang = (url, init) => {
    calls.push(init.signal)
    return hangUntilAborted(url, init)
  }
  const svc = service({}, hang)
  const started = Date.now()
  const result = await svc.search({ query: 'Kubernetes on AWS', corpus: RESUME_CORPUS, budgetMs: 80 })
  const elapsed = Date.now() - started
  assert.ok(elapsed < 900, `search took ${elapsed}ms for an 80ms budget`)
  assert.equal(result.degraded, 'timeout')
  assert.equal(result.method, 'lexical')
  assert.match(result.passages[0].text, /Kubernetes/)
  assert.ok(calls.length >= 1 && calls.every((s) => s.aborted), 'in-flight requests are aborted')
  assert.equal(svc.getStatus().lastError, 'Embeddings (Voyage AI): The provider took too long.')
})

test('budgetMs also covers a fetch that ignores the abort signal completely', async () => {
  const svc = service({}, never)
  const started = Date.now()
  const result = await svc.search({ query: 'Kubernetes', corpus: RESUME_CORPUS, budgetMs: 60 })
  assert.ok(Date.now() - started < 900)
  assert.equal(result.degraded, 'timeout')
  assert.ok(result.passages.length > 0)
})

test('search never throws, whatever it is given', async () => {
  const api = fakeApi()
  const svc = service({}, api)
  const weird = [
    undefined,
    null,
    {},
    { query: 'x' },
    { query: 'x', corpus: 'not a list' },
    { query: 5, corpus: [null, 3, {}, { text: 7 }, { text: '  ' }] },
    { query: 'x', corpus: [{ id: 1, text: 'x marks the spot' }], topK: 'many', budgetMs: 'soon' },
    { query: 'x', corpus: [{ text: 'x' }], topK: -5, budgetMs: -1 },
  ]
  for (const args of weird) {
    const result = await svc.search(args)
    assert.ok(Array.isArray(result.passages))
    assert.ok(['voyage', 'nvidia', 'lexical'].includes(result.method))
    assert.ok(Number.isFinite(result.latencyMs))
  }
  const empty = await svc.search({ query: '   ', corpus: RESUME_CORPUS })
  assert.equal(empty.degraded, 'empty-query')
  assert.deepEqual((await svc.search({ query: 'x', corpus: [] })).passages, [])
})

test('search survives a throwing store and a throwing fetch', async () => {
  const brokenStore = createRetrievalService({
    getStore: () => {
      throw new Error('store is locked')
    },
    fetchImpl: fakeApi(),
  })
  const a = await brokenStore.search({ query: 'Kubernetes', corpus: RESUME_CORPUS })
  assert.ok(Array.isArray(a.passages))
  assert.doesNotThrow(() => brokenStore.getStatus())
  const syncThrow = () => {
    throw new TypeError(`fetch failed for ${VOYAGE_KEY}`)
  }
  const b = await service({}, syncThrow).search({ query: 'Kubernetes', corpus: RESUME_CORPUS })
  assert.equal(b.degraded, 'network')
  assert.ok(b.passages.length > 0)
  const c = await createRetrievalService({ getStore: () => undefined }).search({ query: 'Kubernetes', corpus: RESUME_CORPUS })
  assert.ok(Array.isArray(c.passages))
})

test('a malformed provider reply degrades instead of throwing', async () => {
  const garbage = async () => response(200, { data: 'nope' })
  const result = await service({ rerankerProvider: 'local' }, garbage).search({ query: 'Kubernetes', corpus: RESUME_CORPUS })
  assert.equal(result.degraded, 'bad-response')
  assert.ok(result.passages.length > 0)
})

test('a large corpus embeds only the lexical shortlist during search, not every passage', async () => {
  const corpus = numbered(300).map((p, i) => ({ ...p, text: `${p.text} ${i % 10 === 0 ? 'quasar' : ''}` }))
  const api = fakeApi()
  await service({ rerankerProvider: 'local' }, api).search({ query: 'quasar', corpus })
  const docCalls = api.embeds().filter((c) => c.body.input_type === 'document')
  const sent = docCalls.reduce((n, c) => n + c.body.input.length, 0)
  assert.ok(sent <= C.BM25_TOP, `embedded ${sent} passages for one query`)
})

// ---------------------------------------------------------------------------------------------------------
// service: test(stage)
// ---------------------------------------------------------------------------------------------------------

test('test("embedding") makes one tiny real call with the configured provider, model, dimensions and key', async () => {
  const api = fakeApi()
  const out = await service({ embeddingModel: 'voyage-4-large', embeddingDimensions: 2048 }, api).test('embedding')
  assert.equal(out.ok, true)
  assert.ok(out.latencyMs >= 0)
  assert.equal(out.error, undefined)
  assert.equal(api.calls.length, 1)
  assert.equal(api.calls[0].body.model, 'voyage-4-large')
  assert.equal(api.calls[0].body.output_dimension, 2048)
  assert.equal(api.calls[0].headers.Authorization, `Bearer ${VOYAGE_KEY}`)
})

test('test("reranker") calls the configured Voyage reranker; NVIDIA embeddings are tested through "embedding"', async () => {
  const api = fakeApi()
  assert.equal((await service({}, api).test('reranker')).ok, true)
  assert.equal(api.calls[0].url, 'https://api.voyageai.com/v1/rerank')
  assert.equal(api.calls[0].body.model, 'rerank-2.5')
  const nvApi = fakeApi()
  const out = await service({ embeddingProvider: 'nvidia', rerankerProvider: 'local' }, nvApi).test('embedding')
  assert.equal(out.ok, true)
  assert.equal(nvApi.calls[0].url, 'https://integrate.api.nvidia.com/v1/embeddings')
  assert.equal(nvApi.calls[0].body.model, 'nvidia/nemotron-3.5-embed-1b')
})

test('test() explains a missing key, a rejected key and a retired model without leaking secrets', async () => {
  const noKey = await service({ voyageKey: '' }, fakeApi()).test('embedding')
  assert.deepEqual(noKey, { ok: false, latencyMs: 0, error: 'Add your Voyage AI key first' })
  const noNvidia = await service({ embeddingProvider: 'nvidia', nvidiaKey: '' }, fakeApi()).test('embedding')
  assert.equal(noNvidia.error, 'Add your NVIDIA NIM key first')
  const rejected = await service({}, fakeApi({ embedStatus: 401 })).test('embedding')
  assert.equal(rejected.ok, false)
  assert.equal(rejected.error, 'The key was rejected')
  const retired = await service({ embeddingProvider: 'nvidia' }, fakeApi({ embedStatus: 404 })).test('embedding')
  assert.equal(retired.error, 'That model is not available')
  const slow = await service({}, never, { timeouts: { test: 40 } }).test('embedding')
  assert.equal(slow.error, 'The provider took too long')
  assertNoKey([noKey, noNvidia, rejected, retired, slow], VOYAGE_KEY, NVIDIA_KEY)
  assert.equal((await service({}, fakeApi()).test('nonsense')).ok, false)
  assert.deepEqual(await service(LOCAL, fakeApi()).test('embedding'), { ok: true, latencyMs: 0 })
})

// ---------------------------------------------------------------------------------------------------------
// secrets
// ---------------------------------------------------------------------------------------------------------

test('no key ever appears in results, status, test output or index output, whatever the provider echoes back', async () => {
  const scenarios = [
    fakeApi({ embedStatus: 401 }),
    fakeApi({ embedStatus: 500 }),
    fakeApi({ rerankStatus: 403 }),
    fakeApi({ rerankStatus: 429 }),
    async () => {
      throw new Error(`socket hang up ${VOYAGE_KEY} ${NVIDIA_KEY}`)
    },
    async () => response(200, { data: [{ embedding: 'x', index: VOYAGE_KEY }] }),
    never,
  ]
  const configs = [
    {},
    { embeddingProvider: 'nvidia', rerankerProvider: 'nvidia' }, // reranker 'nvidia' (earlier build) resolves to local
    { embeddingProvider: 'nvidia', embeddingModel: 'nvidia/nemotron-3.5-embed-8b', rerankerProvider: 'voyage' },
  ]
  for (const fetchImpl of scenarios) {
    for (const over of configs) {
      const svc = service({ ...over }, fetchImpl, { timeouts: { embedding: 30, reranker: 30, test: 30, index: 30 } })
      const collected = [
        await svc.search({ query: 'Kubernetes on AWS', corpus: RESUME_CORPUS, budgetMs: 150 }),
        await svc.indexCorpus(RESUME_CORPUS),
        await svc.test('embedding'),
        await svc.test('reranker'),
        svc.getStatus(),
        svc.getCatalog(),
      ]
      assertNoKey(collected, VOYAGE_KEY, NVIDIA_KEY)
    }
  }
})

// ---------------------------------------------------------------------------------------------------------
// on-device models (provider 'onnx'): fake runner, no worker, no network, no model
// ---------------------------------------------------------------------------------------------------------

const ONNX_BGE = 'Xenova/bge-small-en-v1.5'
const ONNX_MINILM = 'Xenova/all-MiniLM-L6-v2'
const ONNX_GEMMA = 'onnx-community/embeddinggemma-300m-ONNX'
const ONNX_RERANK_MINILM = 'Xenova/ms-marco-MiniLM-L-6-v2'
const ONNX_RERANK_DEFAULT = 'mixedbread-ai/mxbai-rerank-xsmall-v1'
const ONNX_DIMS = { [ONNX_BGE]: 384, [ONNX_MINILM]: 384, [ONNX_GEMMA]: 768 }
const BGE_QUERY_PREFIX = 'Represent this sentence for searching relevant passages: '

const ONNX_STORE = {
  embeddingProvider: 'onnx',
  embeddingModel: ONNX_BGE,
  embeddingDimensions: 384,
  rerankerProvider: 'local',
  rerankerModel: 'bm25',
  voyageKey: '',
  nvidiaKey: '',
}

/** Stand-in for lib/retrieval/onnxRunner.cjs: records every call and lets a test decide when "downloads" finish. */
function fakeRunner(opts = {}) {
  const states = new Map()
  const releases = []
  const key = (stage, model) => `${stage}|${model}`
  const initial = opts.ready ? { state: 'ready', progress: 100 } : { state: 'missing', progress: 0 }
  const runner = {
    calls: { embed: [], rerank: [], prepare: [], prepareOpts: [], embedOpts: [], rerankOpts: [], remove: [] },
    disposed: 0,
    setState(stage, model, patch) {
      states.set(key(stage, model), { ...initial, ...states.get(key(stage, model)), ...patch })
    },
    async embed(model, texts, type, callOpts) {
      runner.calls.embed.push({ model, texts: [...texts], type })
      runner.calls.embedOpts.push(callOpts)
      if (opts.embedError) throw new Error(`boom ${VOYAGE_KEY} ${NVIDIA_KEY}`)
      if (opts.embedHang) return never()
      const width = ONNX_DIMS[model] || 384
      return texts.map((t) => {
        const v = conceptVec(t)
        return [...v, ...new Array(width - v.length).fill(0)]
      })
    },
    async rerank(model, query, passages, callOpts) {
      runner.calls.rerank.push({ model, query, passages: [...passages] })
      runner.calls.rerankOpts.push(callOpts)
      if (opts.rerankError) throw new Error(`boom ${VOYAGE_KEY}`)
      return passages.map((p) => (p.includes('zebra') ? 5 : 0))
    },
    async remove(stage, model) {
      runner.calls.remove.push({ stage, model })
      if (opts.removeError) throw new RetrievalError('busy')
      states.delete(key(stage, model))
      runner.removed = [...(runner.removed || []), key(stage, model)]
    },
    prepare(stage, model, onProgress, prepareOpts) {
      runner.calls.prepare.push({ stage, model })
      runner.calls.prepareOpts.push(prepareOpts)
      if (opts.prepareError) return Promise.reject(new Error(`boom ${VOYAGE_KEY}`))
      if (runner.getState(stage, model).state === 'ready') return Promise.resolve()
      runner.setState(stage, model, { state: 'downloading', progress: 0 })
      if (onProgress) onProgress({ state: 'downloading', progress: 0 })
      return new Promise((resolve) => {
        releases.push(() => {
          runner.setState(stage, model, { state: 'ready', progress: 100 })
          if (onProgress) onProgress({ state: 'ready', progress: 100 })
          resolve()
        })
      })
    },
    getState(stage, model) {
      return { ...(states.get(key(stage, model)) || initial), ...(opts.disk && opts.disk[key(stage, model)] ? opts.disk[key(stage, model)] : {}) }
    },
    finishPrepare() {
      while (releases.length) releases.shift()()
    },
    dispose() {
      runner.disposed += 1
    },
  }
  return runner
}

function onnxService(over, runner, extra = {}) {
  const api = fakeApi()
  const svc = service({ ...ONNX_STORE, ...over }, api, { runner, ...extra })
  svc.api = api
  return svc
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

const PARAPHRASE_CORPUS = [
  { id: 'resume:r:exp:0', text: 'Led a team of six engineers and mentored the juniors.', source: 'resume' },
  { id: 'resume:r:exp:1', text: 'Built Postgres ledger services in Go.', source: 'resume' },
  { id: 'resume:r:edu:0', text: 'BSc Computer Science at the University of London.', source: 'resume' },
]

test('onnx catalog: the provider, its default models and the fields the UI gets (internals stay hidden)', () => {
  const catalog = service({}, fakeApi()).getCatalog()
  const emb = catalog.embeddingProviders.find((p) => p.id === 'onnx')
  assert.equal(emb.label, 'On this device (AI model)')
  assert.equal(emb.keyField, null)
  assert.equal(emb.hosted, false)
  assert.equal(emb.local, true)
  const bge = emb.models[0]
  assert.equal(bge.id, ONNX_BGE, 'the recommended embedder is listed first')
  assert.equal(bge.sizeMb, 35)
  assert.deepEqual(bge.dimensions, [384])
  assert.equal(bge.defaultDimensions, 384)
  assert.equal(bge.note, 'MIT license. Recommended.')
  const gemma = emb.models.find((m) => m.id === ONNX_GEMMA)
  assert.deepEqual([gemma.sizeMb, gemma.dimensions, gemma.license], [219, [768], 'gemma'])
  assert.equal(emb.models.find((m) => m.id === ONNX_MINILM).sizeMb, 24)
  const rer = catalog.rerankerProviders.find((p) => p.id === 'onnx')
  assert.equal(rer.local, true)
  assert.equal(rer.keyField, null)
  assert.equal(rer.models[0].id, ONNX_RERANK_DEFAULT, 'the recommended reranker is listed first')
  assert.equal(rer.models.find((m) => m.id === ONNX_RERANK_MINILM).sizeMb, 24)
  assert.ok(rer.models.every((m) => !('dimensions' in m)))
  // internals never reach the UI
  for (const m of [...emb.models, ...rer.models]) {
    for (const hidden of ['dtype', 'pooling', 'queryPrefix', 'docPrefix', 'externalData']) assert.ok(!(hidden in m), `${m.id} exposes ${hidden}`)
  }
  // existing providers are untouched
  assert.deepEqual(catalog.embeddingProviders.map((p) => p.id), ['onnx', 'voyage', 'nvidia', 'local'])
  assert.equal(catalog.embeddingProviders.find((p) => p.id === 'local').models[0].id, 'bm25')
  assert.ok(!JSON.stringify(catalog).includes('queryPrefix'))
})

test('onnx defaults resolve: the store defaults give the bge-small embedder and no model reranker', () => {
  const status = createRetrievalService({
    getStore: (k) => ({ embeddingProvider: 'onnx', embeddingModel: ONNX_BGE, embeddingDimensions: 384, rerankerProvider: 'local', rerankerModel: 'bm25' })[k],
    runner: fakeRunner(),
  }).getStatus()
  assert.deepEqual(status.embedding, { provider: 'onnx', model: ONNX_BGE, dimensions: 384, keyPresent: false, hosted: false })
  assert.deepEqual(status.reranker, { provider: 'local', model: 'bm25', keyPresent: false, hosted: false })
  assert.equal(status.local.reranker.state, 'not-needed')
})

test('onnx resolution is safe for unknown or retired values', () => {
  const status = (over) => onnxService(over, fakeRunner()).getStatus()
  // a Voyage / NVIDIA model id or dimension on the onnx provider falls back to the onnx default
  assert.deepEqual(status({ embeddingModel: 'voyage-4', embeddingDimensions: 1024 }).embedding, {
    provider: 'onnx',
    model: ONNX_BGE,
    dimensions: 384,
    keyPresent: false,
    hosted: false,
  })
  assert.equal(status({ embeddingModel: 'nvidia/nemotron-3.5-embed-8b' }).embedding.model, ONNX_BGE)
  assert.equal(status({ embeddingModel: ONNX_RERANK_MINILM }).embedding.model, ONNX_BGE)
  assert.equal(status({ embeddingModel: 'some/unlisted-model' }).embedding.model, ONNX_BGE)
  // dimensions are fixed per model
  const gemma = status({ embeddingModel: ONNX_GEMMA, embeddingDimensions: 384 }).embedding
  assert.deepEqual([gemma.model, gemma.dimensions], [ONNX_GEMMA, 768])
  assert.equal(status({ embeddingModel: ONNX_MINILM }).embedding.dimensions, 384)
  // reranker 'onnx' with a stored hosted model id -> the onnx default; 'local' keeps bm25
  assert.equal(status({ rerankerProvider: 'onnx', rerankerModel: 'rerank-2.5' }).reranker.model, ONNX_RERANK_DEFAULT)
  assert.equal(status({ rerankerProvider: 'onnx', rerankerModel: 'mixedbread-ai/mxbai-rerank-xsmall-v1' }).reranker.model, 'mixedbread-ai/mxbai-rerank-xsmall-v1')
  assert.equal(status({ rerankerProvider: 'local', rerankerModel: ONNX_RERANK_MINILM }).reranker.model, 'bm25')
  // and the other direction: hosted providers still reject on-device ids
  assert.equal(service({ embeddingProvider: 'voyage', embeddingModel: ONNX_BGE }, fakeApi()).getStatus().embedding.model, 'voyage-4')
})

test('status.local reports not-needed, missing, downloading (with progress), loading, ready and error', () => {
  const hosted = service({}, fakeApi()).getStatus()
  assert.deepEqual(hosted.local, { embedding: { state: 'not-needed' }, reranker: { state: 'not-needed' } })
  const runner = fakeRunner()
  const svc = onnxService({ rerankerProvider: 'onnx', rerankerModel: ONNX_RERANK_MINILM }, runner)
  assert.deepEqual(svc.getStatus().local.embedding, { state: 'missing', sizeMb: 35 })
  assert.deepEqual(svc.getStatus().local.reranker, { state: 'missing', sizeMb: 24 })
  runner.setState('embedding', ONNX_BGE, { state: 'downloading', progress: 42 })
  assert.deepEqual(svc.getStatus().local.embedding, { state: 'downloading', progress: 42, sizeMb: 35 })
  runner.setState('embedding', ONNX_BGE, { state: 'loading', progress: 100 })
  assert.deepEqual(svc.getStatus().local.embedding, { state: 'loading', sizeMb: 35 })
  runner.setState('embedding', ONNX_BGE, { state: 'ready', progress: 100 })
  assert.deepEqual(svc.getStatus().local.embedding, { state: 'ready', sizeMb: 35 })
  runner.setState('reranker', ONNX_RERANK_MINILM, { state: 'error', error: 'Could not download the model. Check your connection.' })
  assert.deepEqual(svc.getStatus().local.reranker, { state: 'error', sizeMb: 24, error: 'Could not download the model. Check your connection.' })
  // an unknown state from a runner never leaks into the status
  runner.setState('embedding', ONNX_BGE, { state: 'weird' })
  assert.equal(svc.getStatus().local.embedding.state, 'missing')
})

test('on-device ranking needs no key and never touches the network', async () => {
  const runner = fakeRunner({ ready: true })
  const svc = onnxService({}, runner)
  const status = svc.getStatus()
  assert.equal(status.embedding.keyPresent, false)
  assert.equal(status.embedding.hosted, false)
  const result = await svc.search({ query: 'Who did you supervise?', corpus: PARAPHRASE_CORPUS })
  assert.equal(svc.api.calls.length, 0)
  assert.equal(result.method, 'onnx')
  assert.equal(result.degraded, undefined)
  assertNoKey([result, status], VOYAGE_KEY, NVIDIA_KEY)
})

test('a model that is not ready never blocks search: lexical result at once, degraded warming, one background prepare', async () => {
  const runner = fakeRunner()
  const svc = onnxService({}, runner)
  const started = Date.now()
  const first = await svc.search({ query: 'Built Postgres ledger services', corpus: PARAPHRASE_CORPUS })
  assert.ok(Date.now() - started < 500)
  assert.equal(first.degraded, 'warming')
  assert.equal(first.degradedStage, 'embedding')
  assert.equal(first.method, 'lexical')
  assert.equal(first.passages[0].id, 'resume:r:exp:1')
  assert.equal(svc.getStatus().lastError, null, 'warming is not an error')
  assert.deepEqual(runner.calls.prepare, [{ stage: 'embedding', model: ONNX_BGE }])
  assert.equal(runner.calls.embed.length, 0, 'no inference on a model that is not loaded')
  // asking again while it is still downloading does not start a second prepare
  const second = await svc.search({ query: 'Built Postgres ledger services', corpus: PARAPHRASE_CORPUS })
  assert.equal(second.degraded, 'warming')
  assert.equal(runner.calls.prepare.length, 1)
  assert.equal(svc.getStatus().local.embedding.state, 'downloading')
  // once the model is ready the same search uses it
  runner.finishPrepare()
  await tick()
  const third = await svc.search({ query: 'Who did you supervise?', corpus: PARAPHRASE_CORPUS })
  assert.equal(third.degraded, undefined)
  assert.equal(third.method, 'onnx')
  assert.equal(third.passages[0].id, 'resume:r:exp:0')
  assert.equal(runner.calls.prepare.length, 1)
})

test('a prepare that never finishes cannot hold a search back', async () => {
  const runner = fakeRunner()
  const original = runner.prepare
  runner.prepare = (...args) => {
    original(...args)
    return never()
  }
  const svc = onnxService({}, runner)
  const started = Date.now()
  const results = await Promise.all([1, 2, 3].map(() => svc.search({ query: 'ledger', corpus: PARAPHRASE_CORPUS })))
  assert.ok(Date.now() - started < 500)
  assert.ok(results.every((r) => r.degraded === 'warming' && r.passages.length > 0))
})

test('a model in the error state degrades with its own message and retries only after the cool-down', async () => {
  let clock = 1_000_000
  const runner = fakeRunner({ prepareError: true })
  const svc = onnxService({}, runner, { now: () => clock })
  const first = await svc.search({ query: 'ledger', corpus: PARAPHRASE_CORPUS })
  assert.equal(first.degraded, 'warming')
  await tick() // the background prepare fails
  assert.equal(svc.getStatus().lastError, 'Embeddings (On this device): Could not load the model on this device.')
  runner.setState('embedding', ONNX_BGE, { state: 'error', error: 'Could not download the model. Check your connection.' })
  const second = await svc.search({ query: 'ledger', corpus: PARAPHRASE_CORPUS })
  assert.equal(second.degraded, 'download')
  assert.equal(second.method, 'lexical')
  assert.equal(runner.calls.prepare.length, 1, 'no retry inside the cool-down')
  clock += 31_000
  await svc.search({ query: 'ledger', corpus: PARAPHRASE_CORPUS })
  assert.equal(runner.calls.prepare.length, 2, 'retried after 30 s')
  assertNoKey(svc.getStatus(), VOYAGE_KEY)
})

test('query and document prefixes and input types are applied per model', async () => {
  const corpus = [{ id: 'd:1', text: 'Built Postgres ledger services in Go.', source: 'resume' }]
  const bge = fakeRunner({ ready: true })
  await onnxService({ embeddingModel: ONNX_BGE }, bge).search({ query: 'ledger work', corpus })
  const bgeQuery = bge.calls.embed.find((c) => c.type === 'query')
  const bgeDoc = bge.calls.embed.find((c) => c.type === 'document')
  assert.deepEqual(bgeQuery.texts, [`${BGE_QUERY_PREFIX}ledger work`])
  assert.deepEqual(bgeDoc.texts, ['Built Postgres ledger services in Go.'])
  assert.equal(bgeQuery.model, ONNX_BGE)

  const gemma = fakeRunner({ ready: true })
  await onnxService({ embeddingModel: ONNX_GEMMA }, gemma).search({ query: 'ledger work', corpus })
  assert.deepEqual(gemma.calls.embed.find((c) => c.type === 'query').texts, ['task: search result | query: ledger work'])
  assert.deepEqual(gemma.calls.embed.find((c) => c.type === 'document').texts, ['title: none | text: Built Postgres ledger services in Go.'])

  const mini = fakeRunner({ ready: true })
  await onnxService({ embeddingModel: ONNX_MINILM }, mini).search({ query: 'ledger work', corpus })
  assert.deepEqual(mini.calls.embed.find((c) => c.type === 'query').texts, ['ledger work'])
  assert.deepEqual(mini.calls.embed.find((c) => c.type === 'document').texts, ['Built Postgres ledger services in Go.'])
  // passages are clipped like every other provider
  const long = fakeRunner({ ready: true })
  await onnxService({ embeddingModel: ONNX_MINILM }, long).search({ query: 'x', corpus: [{ id: 'd:2', text: 'x'.repeat(5000), source: 'document' }] })
  assert.equal(long.calls.embed.find((c) => c.type === 'document').texts[0].length, 2000)
})

test('on-device embeddings rescue a paraphrased question that BM25 misses', async () => {
  const runner = fakeRunner({ ready: true })
  const svc = onnxService({}, runner)
  const result = await svc.search({ query: 'Who did you supervise?', corpus: PARAPHRASE_CORPUS })
  assert.equal(result.method, 'onnx')
  assert.equal(result.passages[0].id, 'resume:r:exp:0')
  const bm25Only = await onnxService({ embeddingProvider: 'local' }, fakeRunner()).search({ query: 'Who did you supervise?', corpus: PARAPHRASE_CORPUS })
  assert.equal(bm25Only.passages.length, 0)
})

test('on-device vectors are cached by model + dimensions and never mixed across models', async () => {
  const store = new Map()
  const cache = { get: (k) => store.get(k), set: (k, v) => store.set(k, v) }
  const values = storeWith({ ...ONNX_STORE })
  const runner = fakeRunner({ ready: true })
  const svc = createRetrievalService({ getStore: (k) => values[k], fetchImpl: fakeApi(), retryDelayMs: 0, cache, runner })
  const first = await svc.search({ query: 'Who did you supervise?', corpus: PARAPHRASE_CORPUS })
  assert.equal(first.passages[0].id, 'resume:r:exp:0')
  assert.equal(runner.calls.embed.length, 2)
  await svc.search({ query: 'Who did you supervise?', corpus: PARAPHRASE_CORPUS })
  assert.equal(runner.calls.embed.length, 2, 'repeat search: everything cached')
  values.embeddingModel = ONNX_GEMMA
  values.embeddingDimensions = 768
  const second = await svc.search({ query: 'Who did you supervise?', corpus: PARAPHRASE_CORPUS })
  assert.equal(second.passages[0].id, 'resume:r:exp:0')
  assert.equal(second.degraded, undefined)
  assert.equal(runner.calls.embed.length, 4, 'a different model re-embeds')
  assert.deepEqual(runner.calls.embed.map((c) => c.model), [ONNX_BGE, ONNX_BGE, ONNX_GEMMA, ONNX_GEMMA])
  const sizes = [...store.entries()].map(([key, vec]) => [key.split('|').slice(0, 3).join('|'), vec.length])
  assert.equal(sizes.length, 8)
  for (const [identity, length] of sizes) {
    assert.ok(
      (identity === `onnx|${ONNX_BGE}|384` && length === 384) || (identity === `onnx|${ONNX_GEMMA}|768` && length === 768),
      `${length}-dim vector stored under ${identity}`,
    )
  }
})

test('on-device reranker: only the top 12 fused candidates are reranked, the rest keep their order after them', async () => {
  const corpus = Array.from({ length: 30 }, (_, i) => ({
    id: `document:doc:sec:${i}`,
    text: `project update ${i} ${i === 9 ? 'zebra' : ''} details`,
    source: 'document',
  }))
  const runner = fakeRunner({ ready: true })
  const svc = onnxService({ rerankerProvider: 'onnx', rerankerModel: ONNX_RERANK_MINILM }, runner)
  const result = await svc.search({ query: 'project update', corpus, topK: 20 })
  assert.equal(runner.calls.rerank.length, 1)
  assert.equal(runner.calls.rerank[0].passages.length, 12)
  assert.equal(runner.calls.rerank[0].model, ONNX_RERANK_MINILM)
  assert.equal(runner.calls.rerank[0].query, 'project update')
  assert.equal(result.method, 'onnx')
  assert.equal(result.degraded, undefined)
  assert.equal(result.passages.length, 20)
  const sent = new Set(runner.calls.rerank[0].passages)
  // the first 12 results are exactly the reranked shortlist; everything after keeps its fused position
  assert.ok(result.passages.slice(0, 12).every((p) => sent.has(p.text)))
  assert.ok(result.passages.slice(12).every((p) => !sent.has(p.text)))
  assert.equal(new Set(result.passages.map((p) => p.id)).size, 20)
  if (sent.has('project update 9 zebra details')) assert.equal(result.passages[0].id, 'document:doc:sec:9')
})

test('on-device reranker can promote a candidate that BM25 ranked low', async () => {
  const corpus = [
    { id: 'a', text: 'project project project plan', source: 'document' },
    { id: 'b', text: 'project plan with zebra', source: 'document' },
    { id: 'c', text: 'project notes', source: 'document' },
  ]
  const svc = onnxService({ embeddingProvider: 'local', rerankerProvider: 'onnx' }, fakeRunner({ ready: true }))
  const result = await svc.search({ query: 'project', corpus, topK: 2 })
  assert.equal(result.passages[0].id, 'b')
  assert.equal(result.method, 'onnx')
})

test('on-device reranker that is not ready keeps the fused order and reports warming for the reranker stage', async () => {
  const runner = fakeRunner()
  runner.setState('embedding', ONNX_BGE, { state: 'ready' })
  const svc = onnxService({ rerankerProvider: 'onnx' }, runner)
  const result = await svc.search({ query: 'Who did you supervise?', corpus: PARAPHRASE_CORPUS })
  assert.equal(result.degraded, 'warming')
  assert.equal(result.degradedStage, 'reranker')
  assert.equal(result.method, 'onnx', 'the embedding stage still contributed')
  assert.equal(result.passages[0].id, 'resume:r:exp:0')
  assert.deepEqual(runner.calls.prepare, [{ stage: 'reranker', model: ONNX_RERANK_DEFAULT }])
  assert.equal(runner.calls.rerank.length, 0)
})

test('a runner failure degrades like any other stage (fallbackLocal true keeps lexical, false still flags it)', async () => {
  const lexical = await service(LOCAL, fakeApi()).search({ query: 'Built Postgres ledger services', corpus: PARAPHRASE_CORPUS })
  const lenient = onnxService({}, fakeRunner({ ready: true, embedError: true }))
  const a = await lenient.search({ query: 'Built Postgres ledger services', corpus: PARAPHRASE_CORPUS })
  assert.equal(a.degraded, 'inference')
  assert.equal(a.degradedStage, 'embedding')
  assert.equal(a.method, 'lexical')
  assert.deepEqual(a.passages.map((p) => p.id), lexical.passages.map((p) => p.id))
  assert.equal(lenient.getStatus().lastError, 'Embeddings (On this device): The on-device model could not run.')
  const strict = onnxService({ retrievalFallbackLocal: false, rerankerProvider: 'onnx' }, fakeRunner({ ready: true, embedError: true }))
  const b = await strict.search({ query: 'Built Postgres ledger services', corpus: PARAPHRASE_CORPUS })
  assert.equal(b.degraded, 'inference')
  assert.equal(b.method, 'lexical')
  assert.deepEqual(b.passages.map((p) => p.id), lexical.passages.map((p) => p.id))
  const rerankFail = onnxService({ rerankerProvider: 'onnx' }, fakeRunner({ ready: true, rerankError: true }))
  const c = await rerankFail.search({ query: 'Who did you supervise?', corpus: PARAPHRASE_CORPUS })
  assert.equal(c.degraded, 'inference')
  assert.equal(c.degradedStage, 'reranker')
  assert.equal(c.method, 'onnx', 'fused order is kept when the rerank stage fails')
  assert.equal(c.passages[0].id, 'resume:r:exp:0')
  assertNoKey([a, b, c, lenient.getStatus(), strict.getStatus(), rerankFail.getStatus()], VOYAGE_KEY, NVIDIA_KEY)
})

test('a loaded on-device model that stalls is cut off by the budget', async () => {
  const svc = onnxService({}, fakeRunner({ ready: true, embedHang: true }))
  const started = Date.now()
  const result = await svc.search({ query: 'ledger', corpus: PARAPHRASE_CORPUS, budgetMs: 60 })
  assert.ok(Date.now() - started < 900)
  assert.equal(result.degraded, 'timeout')
  assert.ok(result.passages.length > 0)
})

test('prepare(stage): immediate ok for other providers, deduped for on-device, never throws', async () => {
  const runner = fakeRunner()
  const hosted = service({}, fakeApi(), { runner })
  assert.deepEqual(await hosted.prepare('embedding'), { ok: true })
  assert.deepEqual(await hosted.prepare('reranker'), { ok: true })
  assert.equal(runner.calls.prepare.length, 0)
  assert.equal((await hosted.prepare('nonsense')).ok, false)
  const svc = onnxService({}, runner)
  const a = svc.prepare('embedding')
  const b = svc.prepare('embedding')
  await tick()
  assert.equal(runner.calls.prepare.length, 1, 'concurrent calls share one prepare')
  runner.finishPrepare()
  assert.deepEqual(await Promise.all([a, b]), [{ ok: true }, { ok: true }])
  assert.deepEqual(await svc.prepare('embedding'), { ok: true }, 'already ready')
  assert.deepEqual(await onnxService({}, fakeRunner()).prepare('reranker'), { ok: true }, 'reranker provider is local: nothing to prepare')
  const failing = onnxService({}, fakeRunner({ prepareError: true }))
  const out = await failing.prepare('embedding')
  assert.deepEqual(out, { ok: false, error: 'Could not load the model on this device.' })
  assertNoKey(out, VOYAGE_KEY)
  const synchronousThrow = fakeRunner()
  synchronousThrow.prepare = () => {
    throw new TypeError(`bad ${VOYAGE_KEY}`)
  }
  assert.equal((await onnxService({}, synchronousThrow).prepare('embedding')).ok, false)
})

test('prepare reports progress through the onProgress option, and a throwing listener changes nothing', async () => {
  const events = []
  const runner = fakeRunner()
  const svc = onnxService({}, runner, { onProgress: (e) => events.push(e) })
  const done = svc.prepare('embedding')
  await tick()
  runner.finishPrepare()
  await done
  assert.deepEqual(events, [
    { stage: 'embedding', model: ONNX_BGE, state: 'downloading', progress: 0 },
    { stage: 'embedding', model: ONNX_BGE, state: 'ready', progress: 100 },
  ])
  const noisy = fakeRunner()
  const throwing = onnxService({}, noisy, {
    onProgress: () => {
      throw new Error('listener bug')
    },
  })
  const pending = throwing.prepare('embedding')
  await tick()
  noisy.finishPrepare()
  assert.deepEqual(await pending, { ok: true })
})

test('test(stage) on-device: prepares the model, runs one tiny call and reports its latency', async () => {
  const runner = fakeRunner()
  const svc = onnxService({ rerankerProvider: 'onnx' }, runner)
  const pending = svc.test('embedding')
  await tick()
  assert.equal(runner.calls.embed.length, 0, 'waits for the model before running')
  runner.finishPrepare()
  const out = await pending
  assert.equal(out.ok, true)
  assert.ok(out.latencyMs >= 0)
  assert.equal(runner.calls.embed.length, 1)
  assert.equal(runner.calls.embed[0].type, 'query')
  const reranked = svc.test('reranker')
  await tick()
  runner.finishPrepare()
  assert.equal((await reranked).ok, true)
  assert.equal(runner.calls.rerank.length, 1)
  assert.deepEqual(await onnxService({}, fakeRunner()).test('reranker'), { ok: true, latencyMs: 0 }, 'local reranker has nothing to test')
  const failed = await onnxService({}, fakeRunner({ prepareError: true })).test('embedding')
  assert.equal(failed.ok, false)
  assert.equal(failed.error, 'Could not load the model on this device.')
  const broken = await onnxService({}, fakeRunner({ ready: true, embedError: true })).test('embedding')
  assert.equal(broken.ok, false)
  assert.equal(broken.error, 'The on-device model could not run.')
  assertNoKey([failed, broken], VOYAGE_KEY, NVIDIA_KEY)
})

test('indexCorpus on-device waits for the model, then embeds everything as documents', async () => {
  const runner = fakeRunner()
  const svc = onnxService({}, runner)
  const pending = svc.indexCorpus(numbered(40))
  await tick()
  assert.equal(runner.calls.embed.length, 0)
  runner.finishPrepare()
  const out = await pending
  assert.deepEqual(out, { passages: 40, indexed: 40 })
  assert.deepEqual(runner.calls.embed.map((c) => c.texts.length), [16, 16, 8])
  assert.ok(runner.calls.embed.every((c) => c.type === 'document' && c.model === ONNX_BGE))
  assert.deepEqual(svc.getStatus().corpus, { documents: 1, passages: 40, indexed: 40 })
  const failed = await onnxService({}, fakeRunner({ prepareError: true })).indexCorpus(numbered(3))
  assert.deepEqual(failed, { passages: 3, indexed: 0, degraded: 'load' })
})

test('dispose stops the runner, is idempotent, and search still works afterwards', async () => {
  const runner = fakeRunner({ ready: true })
  const svc = onnxService({}, runner)
  svc.dispose()
  svc.dispose()
  assert.equal(runner.disposed, 2)
  const result = await svc.search({ query: 'ledger', corpus: PARAPHRASE_CORPUS })
  assert.ok(Array.isArray(result.passages))
  assert.doesNotThrow(() => service({}, fakeApi()).dispose(), 'nothing started, nothing to stop')
})

test('a service that never uses an on-device model never creates a runner or a worker', async () => {
  const svc = createRetrievalService({ getStore: (k) => storeWith({ embeddingProvider: 'local', rerankerProvider: 'local' })[k], fetchImpl: fakeApi() })
  assert.equal((await svc.search({ query: 'ledger', corpus: PARAPHRASE_CORPUS })).method, 'lexical')
  svc.dispose()
})

// ---- the runner itself, with a scripted fake worker (no model, no thread) ----

const { createOnnxRunner, toUnpackedPath, defaultWorkerPath } = require('../lib/retrieval/onnxRunner.cjs')
const { EventEmitter } = require('node:events')
const fsNode = require('node:fs')

function fakeWorkerFactory(script = {}) {
  const workers = []
  const create = (file, data) => {
    const w = new EventEmitter()
    Object.assign(w, { file, data, terminated: false, messages: [], refs: 0 })
    w.ref = () => {
      w.refs += 1
    }
    w.unref = () => {}
    w.postMessage = (msg) => {
      w.messages.push(msg)
      setImmediate(() => {
        if (script.handle && script.handle(w, msg, workers.indexOf(w)) !== 'default') return
        if (msg.op === 'prepare') {
          w.emit('message', { type: 'progress', stage: msg.stage, model: msg.model, progress: 40 })
          w.emit('message', { type: 'progress', stage: msg.stage, model: msg.model, progress: 100 })
          w.emit('message', { id: msg.id, ok: true, result: true })
        } else if (msg.op === 'embed') {
          w.emit('message', { id: msg.id, ok: true, result: msg.texts.map(() => [1, 0, 0]) })
        } else if (msg.op === 'rerank') {
          w.emit('message', { id: msg.id, ok: true, result: msg.passages.map((_, i) => i) })
        } else if (msg.op === 'release') {
          w.emit('message', { id: msg.id, ok: true, result: true })
        }
      })
    }
    w.terminate = async () => {
      w.terminated = true
      w.emit('exit', 1)
    }
    workers.push(w)
    return w
  }
  create.workers = workers
  return create
}

test('runner: nothing is spawned until first use; the worker path is the unpacked one in a packaged app', () => {
  const create = fakeWorkerFactory()
  const runner = createOnnxRunner({ modelDir: 'C:/models-that-do-not-exist', createWorker: create })
  assert.equal(create.workers.length, 0)
  assert.deepEqual(runner.getState('embedding', ONNX_BGE), { state: 'missing', progress: 0, downloaded: false, onDiskMb: 0 })
  assert.equal(toUnpackedPath('C:\\app\\resources\\app.asar\\lib\\retrieval\\onnxWorker.mjs'), 'C:\\app\\resources\\app.asar.unpacked\\lib\\retrieval\\onnxWorker.mjs')
  assert.equal(
    toUnpackedPath('C:\\app\\resources\\app.asar.unpacked\\lib\\retrieval\\onnxWorker.mjs'),
    'C:\\app\\resources\\app.asar.unpacked\\lib\\retrieval\\onnxWorker.mjs',
  )
  assert.ok(defaultWorkerPath().endsWith('onnxWorker.mjs'))
  assert.ok(fsNode.existsSync(defaultWorkerPath()), 'the worker file ships next to the runner')
  runner.dispose()
})

test('runner: prepare goes downloading -> ready, passes progress through, and concurrent calls share one request', async () => {
  const create = fakeWorkerFactory()
  const runner = createOnnxRunner({ modelDir: 'C:/models-that-do-not-exist', createWorker: create })
  const seen = []
  const a = runner.prepare('embedding', ONNX_BGE, (e) => seen.push(`${e.state}:${e.progress}`))
  const b = runner.prepare('embedding', ONNX_BGE)
  assert.equal(runner.getState('embedding', ONNX_BGE).state, 'downloading')
  await Promise.all([a, b])
  assert.equal(create.workers.length, 1)
  assert.equal(create.workers[0].messages.filter((m) => m.op === 'prepare').length, 1)
  assert.equal(create.workers[0].data.modelDir, 'C:/models-that-do-not-exist')
  assert.deepEqual(create.workers[0].messages[0].spec, { dtype: 'q8', pooling: 'cls' })
  assert.deepEqual(seen, ['downloading:0', 'downloading:40', 'downloading:99', 'ready:100'], 'progress is monotonic and stays below 100 until ready')
  assert.equal(runner.getState('embedding', ONNX_BGE).state, 'ready')
  assert.equal(runner.getState('embedding', ONNX_MINILM).state, 'missing', 'readiness is per model')
  const vectors = await runner.embed(ONNX_BGE, ['a', 'b'], 'document')
  assert.deepEqual(vectors, [[1, 0, 0], [1, 0, 0]])
  assert.deepEqual(await runner.rerank(ONNX_RERANK_MINILM, 'q', ['x', 'y', 'z']), [0, 1, 2])
  await runner.prepare('embedding', ONNX_BGE)
  assert.equal(create.workers[0].messages.filter((m) => m.op === 'prepare').length, 1, 'already ready: no new request')
  runner.dispose()
})

test('runner: the worker only keeps the process alive while a request is in flight', async () => {
  const create = fakeWorkerFactory()
  const calls = []
  const runner = createOnnxRunner({ modelDir: 'C:/models-that-do-not-exist', createWorker: create })
  const pending = runner.embed(ONNX_BGE, ['a'], 'query')
  const w = create.workers[0]
  w.ref = () => calls.push('ref')
  w.unref = () => calls.push('unref')
  await pending
  assert.equal(calls.at(-1), 'unref')
  runner.dispose()
})

test('runner: a crash mid-request restarts the worker once and retries; a second crash fails', async () => {
  const crashing = fakeWorkerFactory({
    handle(w, msg, index) {
      if (msg.op === 'embed' && index === 0) {
        w.emit('exit', 1)
        return 'handled'
      }
      return 'default'
    },
  })
  const runner = createOnnxRunner({ modelDir: 'C:/models-that-do-not-exist', createWorker: crashing })
  assert.deepEqual(await runner.embed(ONNX_BGE, ['a'], 'query'), [[1, 0, 0]])
  assert.equal(crashing.workers.length, 2)
  runner.dispose()

  const alwaysCrash = fakeWorkerFactory({
    handle(w, msg) {
      if (msg.op === 'embed') {
        w.emit('error', new Error(`native crash ${VOYAGE_KEY}`))
        return 'handled'
      }
      return 'default'
    },
  })
  const doomed = createOnnxRunner({ modelDir: 'C:/models-that-do-not-exist', createWorker: alwaysCrash })
  await assert.rejects(doomed.embed(ONNX_BGE, ['a'], 'query'), (e) => e instanceof RetrievalError && e.code === 'inference' && !e.message.includes(VOYAGE_KEY))
  assert.equal(alwaysCrash.workers.length, 2, 'one restart, then give up')
  assert.equal(doomed.getState('embedding', ONNX_BGE).state, 'missing')
  doomed.dispose()
})

test('runner: a crash resets models that were ready, so the service warms them up again', async () => {
  const create = fakeWorkerFactory()
  const runner = createOnnxRunner({ modelDir: 'C:/models-that-do-not-exist', createWorker: create })
  await runner.prepare('embedding', ONNX_BGE)
  assert.equal(runner.getState('embedding', ONNX_BGE).state, 'ready')
  create.workers[0].emit('exit', 1)
  assert.equal(runner.getState('embedding', ONNX_BGE).state, 'missing')
  await runner.prepare('embedding', ONNX_BGE)
  assert.equal(create.workers.length, 2)
  assert.equal(runner.getState('embedding', ONNX_BGE).state, 'ready')
  runner.dispose()
})

test('runner: worker errors become fixed sentences and the error state, never raw text', async () => {
  const failing = fakeWorkerFactory({
    handle(w, msg) {
      if (msg.op === 'prepare') {
        w.emit('message', { id: msg.id, ok: false, error: msg.model === ONNX_BGE ? 'download' : 'load', detail: VOYAGE_KEY })
        return 'handled'
      }
      return 'default'
    },
  })
  const runner = createOnnxRunner({ modelDir: 'C:/models-that-do-not-exist', createWorker: failing })
  await assert.rejects(runner.prepare('embedding', ONNX_BGE), (e) => e.code === 'download' && e.message === 'Could not download the model. Check your connection.')
  assert.deepEqual(runner.getState('embedding', ONNX_BGE), {
    state: 'error',
    progress: 0,
    downloaded: false,
    onDiskMb: 0,
    error: 'Could not download the model. Check your connection.',
  })
  await assert.rejects(runner.prepare('embedding', ONNX_MINILM), (e) => e.code === 'load' && e.message === 'Could not load the model on this device.')
  await assert.rejects(runner.prepare('embedding', 'not/a-registered-model'), (e) => e.code === 'load')
  await assert.rejects(runner.prepare('embedding', ONNX_BGE)) // a failed prepare can be tried again
  assert.equal(failing.workers[0].messages.filter((m) => m.op === 'prepare').length, 3)
  assertNoKey(JSON.stringify([runner.getState('embedding', ONNX_BGE), runner.getState('embedding', ONNX_MINILM)]), VOYAGE_KEY)
  runner.dispose()
})

test('runner: dispose terminates the worker, rejects what is in flight and resets every state', async () => {
  const quiet = fakeWorkerFactory({ handle: () => 'handled' })
  const runner = createOnnxRunner({ modelDir: 'C:/models-that-do-not-exist', createWorker: quiet })
  const inFlight = runner.embed(ONNX_BGE, ['a'], 'query')
  await tick()
  runner.dispose()
  await assert.rejects(inFlight, (e) => e instanceof RetrievalError)
  assert.equal(quiet.workers.length, 1, 'a disposed worker is not restarted for the request it was killed under')
  assert.equal(quiet.workers[0].terminated, true)
  assert.equal(runner.getState('embedding', ONNX_BGE).state, 'missing')
  runner.dispose() // idempotent
})

test('onnx provider helpers validate runner output and order rerank scores', async () => {
  const onnxProvider = retrieval.providers.onnx
  const good = { embed: async (m, texts) => texts.map(() => [0.5, 0.5]), rerank: async (m, q, p) => p.map((_, i) => (i === 1 ? 9 : 1)) }
  const vecs = await onnxProvider.embed({ runner: good, model: ONNX_BGE, texts: ['a', 'b'], inputType: 'document' })
  assert.ok(vecs.every((v) => v instanceof Float32Array && v.length === 2))
  assert.deepEqual((await onnxProvider.rerank({ runner: good, model: 'x', query: 'q', documents: ['a', 'b', 'c'] })).map((r) => r.index), [1, 0, 2])
  const bad = [
    { embed: async () => [[1, 2]] },
    { embed: async (m, t) => t.map(() => [1, NaN]) },
    { embed: async (m, t) => t.map((_, i) => (i ? [1] : [1, 2])) },
    { embed: async () => 'nope' },
  ]
  for (const runner of bad) {
    await assert.rejects(onnxProvider.embed({ runner, model: ONNX_BGE, texts: ['a', 'b'], inputType: 'query' }), (e) => e.code === 'bad-response')
  }
  const throwing = {
    embed: async () => {
      throw new Error(`x ${VOYAGE_KEY}`)
    },
  }
  await assert.rejects(onnxProvider.embed({ runner: throwing, model: ONNX_BGE, texts: ['a'], inputType: 'query' }), (e) => e.code === 'inference' && !e.message.includes(VOYAGE_KEY))
  await assert.rejects(onnxProvider.rerank({ runner: { rerank: async () => [1] }, model: 'x', query: 'q', documents: ['a', 'b'] }), (e) => e.code === 'bad-response')
  assert.equal(C.RERANK_CANDIDATES_ONNX, 12)
})

// ---------------------------------------------------------------------------------------------------------
// on-device model catalog: facts, licences, bench merge, best-fit rules, manage models (prepare/test/remove)
// ---------------------------------------------------------------------------------------------------------

const os = require('node:os')
const path = require('node:path')
const catalogModule = require('../lib/retrieval/catalog.cjs')
const modelFiles = require('../lib/retrieval/modelFiles.cjs')
const registry = require('../lib/retrieval/modelRegistry.cjs')

const onnxModels = () => {
  const catalog = retrieval.getCatalog()
  return {
    embedding: catalog.embeddingProviders.find((p) => p.id === 'onnx').models,
    reranker: catalog.rerankerProviders.find((p) => p.id === 'onnx').models,
  }
}
const TAGS = new Set(['Smallest', 'Fastest', 'Most accurate', 'Multilingual', 'Long context', 'Large download'])
const tierFor = (mb) => (mb < 40 ? 'tiny' : mb < 150 ? 'small' : mb < 350 ? 'medium' : 'large')
const PERMISSIVE = new Set(['mit', 'apache-2.0', 'bsd-2-clause', 'bsd-3-clause'])
const NOT_IN_LIST = 'That model is not in the list.'

test('catalog: every on-device model carries the full set of facts', () => {
  const lists = onnxModels()
  const required = ['id', 'label', 'summary', 'family', 'params', 'sizeMb', 'tier', 'languages', 'contextTokens', 'license', 'licenseNote', 'commercialUse', 'tags', 'recommended', 'note', 'bench']
  for (const [stage, list] of Object.entries(lists)) {
    assert.ok(list.length >= 8, `${stage}: a real choice of models`)
    for (const m of list) {
      for (const key of required) assert.ok(key in m, `${m.id} is missing ${key}`)
      for (const key of ['id', 'label', 'summary', 'family', 'params', 'languages', 'license', 'licenseNote', 'note']) {
        assert.ok(typeof m[key] === 'string' && m[key].trim(), `${m.id}.${key} must be a non-empty string`)
      }
      assert.ok(Number.isInteger(m.sizeMb) && m.sizeMb > 0, `${m.id} size`)
      assert.equal(m.tier, tierFor(m.sizeMb), `${m.id} tier follows its size`)
      assert.match(m.params, /^\d+M$/)
      assert.ok(Number.isInteger(m.contextTokens) && m.contextTokens > 0)
      assert.equal(typeof m.commercialUse, 'boolean')
      assert.equal(typeof m.recommended, 'boolean')
      assert.ok(Array.isArray(m.tags) && m.tags.every((t) => TAGS.has(t)), `${m.id} tags`)
      assert.equal(m.tags.includes('Large download'), m.tier === 'large', `${m.id}: "Large download" tag matches the tier`)
      assert.ok(m.summary.length <= 280 && (m.summary.match(/[.!?](\s|$)/g) || []).length <= 2, `${m.id} summary is one or two plain sentences`)
      assert.ok(m.bench === null || typeof m.bench === 'object')
      if (stage === 'embedding') {
        assert.ok(Array.isArray(m.dimensions) && m.dimensions.every((d) => d > 0) && m.dimensions.includes(m.defaultDimensions), `${m.id} dimensions`)
      } else {
        assert.ok(!('dimensions' in m))
      }
    }
  }
})

test('catalog: ids are unique, one recommended model per stage and it is listed first, the rest by size', () => {
  for (const list of Object.values(onnxModels())) {
    const ids = list.map((m) => m.id)
    assert.equal(new Set(ids).size, ids.length)
    assert.equal(list.filter((m) => m.recommended).length, 1)
    assert.equal(list[0].recommended, true)
    const rest = list.slice(1).map((m) => m.sizeMb)
    assert.deepEqual(rest, [...rest].sort((a, b) => a - b))
  }
  assert.equal(onnxModels().embedding[0].id, C.ONNX_DEFAULT_EMBED_MODEL)
  assert.equal(onnxModels().embedding[0].id, ONNX_BGE)
})

test('catalog: licences are recorded, every shipped model is usable commercially, Gemma keeps its own terms, nothing non-commercial ships', () => {
  const all = [...onnxModels().embedding, ...onnxModels().reranker]
  for (const m of all) {
    assert.ok(PERMISSIVE.has(m.license) || m.license === 'gemma', `${m.id}: unexpected licence ${m.license}`)
    assert.equal(m.commercialUse, true, `${m.id}: every shipped model must allow commercial use`)
    assert.ok(!/(^|-)nc(-|$)/.test(m.license), `${m.id}: non-commercial licence`)
    assert.ok(!/jina-reranker-v2/.test(m.id), 'jina-reranker-v2 is CC-BY-NC and must stay out')
  }
  assert.deepEqual(all.filter((m) => m.license === 'gemma').map((m) => m.id), [ONNX_GEMMA])
  assert.match(all.find((m) => m.id === ONNX_GEMMA).licenseNote, /Gemma/)
  assert.match(all.find((m) => m.id === ONNX_GEMMA).licenseNote, /terms/i, 'Gemma is allowed commercially but the terms add rules, and the note says to read them')
  assert.equal(all.find((m) => m.id === ONNX_BGE).license, 'mit')
  assert.equal(all.find((m) => m.id === ONNX_MINILM).license, 'apache-2.0')
  const source = fsNode.readFileSync(path.join(__dirname, '..', 'lib', 'retrieval', 'modelRegistry.cjs'), 'utf8')
  assert.match(source, /jina-reranker-v2-base-multilingual/, 'the exclusion is documented in the registry')
})

test('catalog internals: dtype, pooling and prefixes are defined for every model and map to a real weights file', () => {
  for (const spec of registry.ONNX_EMBED_MODELS) {
    const internal = catalogModule.getOnnxModelSpec('embedding', spec.id)
    assert.ok(Object.keys(modelFiles.DTYPE_SUFFIX).includes(internal.dtype), `${spec.id} dtype`)
    assert.ok(['cls', 'mean'].includes(internal.pooling), `${spec.id} pooling`)
    assert.equal(typeof internal.queryPrefix, 'string')
    assert.equal(typeof internal.docPrefix, 'string')
    assert.match(modelFiles.weightsFile(internal.dtype), /^onnx\/model(_[a-z0-9]+)?\.onnx$/)
  }
  for (const spec of registry.ONNX_RERANK_MODELS) {
    assert.ok(Object.keys(modelFiles.DTYPE_SUFFIX).includes(spec.dtype), `${spec.id} dtype`)
  }
  const prefixes = (id) => {
    const m = catalogModule.getOnnxModelSpec('embedding', id)
    return [m.queryPrefix, m.docPrefix]
  }
  assert.deepEqual(prefixes('Xenova/e5-small-v2'), ['query: ', 'passage: '])
  assert.deepEqual(prefixes('Xenova/multilingual-e5-small'), ['query: ', 'passage: '])
  assert.deepEqual(prefixes('nomic-ai/nomic-embed-text-v1.5'), ['search_query: ', 'search_document: '])
  assert.deepEqual(prefixes(ONNX_MINILM), ['', ''])
  assert.equal(catalogModule.getOnnxModelSpec('embedding', ONNX_GEMMA).externalData, true)
  assert.equal(modelFiles.weightsFile('q8'), 'onnx/model_quantized.onnx')
  assert.equal(modelFiles.weightsFile('int8'), 'onnx/model_int8.onnx')
  assert.equal(modelFiles.weightsFile('fp32'), 'onnx/model.onnx')
  assert.equal(modelFiles.weightsFile('q4'), 'onnx/model_q4.onnx')
  assert.equal(catalogModule.getOnnxModelSpec('embedding', 'nobody/none'), null)
  assert.equal(catalogModule.getOnnxModelSpec('reranker', ONNX_BGE), null, 'ids do not cross stages')
})

test('bench: every shipped model has a measurement merged in by id, and unmeasured ids get null', () => {
  const doc = JSON.parse(fsNode.readFileSync(path.join(__dirname, '..', 'lib', 'retrieval', 'modelBench.json'), 'utf8'))
  assert.equal(typeof doc.measuredOn, 'string')
  assert.equal(doc.set, '30 authored questions, 34 passages')
  for (const [stage, list] of Object.entries(onnxModels())) {
    for (const m of list) {
      assert.ok(m.bench, `${m.id} has no benchmark result`)
      assert.equal(m.bench.ok, true)
      const raw = doc.models[m.id]
      assert.equal(m.bench.top6, raw.top6)
      assert.equal(m.bench.queryMs, raw.queryMs)
      assert.equal(m.bench.loadMs, raw.loadMs)
      assert.ok(m.bench.top6 >= 0 && m.bench.top6 <= 100 && m.bench.mrr >= 0 && m.bench.mrr <= 1)
      assert.ok(m.bench.queryMs > 0 && m.bench.loadMs > 0)
      assert.ok(m.bench.multilingualTop6 >= 0 && m.bench.multilingualTop6 <= 100)
      if (stage === 'embedding') assert.ok(m.bench.hybridTop6 >= 0 && m.bench.hybridTop6 <= 100)
      else assert.ok(m.bench.baselineTop6 >= 0)
      assert.ok(!('reason' in m.bench) && !('stage' in m.bench), 'only measurements are merged')
    }
  }
  assert.equal(catalogModule.benchFor('nobody/none'), null)
  assert.equal(catalogModule.benchFor('nobody/none', { 'nobody/none': { ok: false, error: 'load' } }), null, 'a failed run is not a measurement')
  assert.deepEqual(catalogModule.benchFor('a/b', { 'a/b': { ok: true, top6: 90, secret: 'x' } }), { top6: 90, ok: true })
})

test('bestFor: the best measured model whose download tier fits the RAM; scores within 5 points tie, ties go to the smaller then faster', () => {
  const m = (id, tier, sizeMb, hybridTop6, queryMs) => ({ id, tier, sizeMb, bench: hybridTop6 == null ? null : { hybridTop6, top6: hybridTop6, queryMs } })
  // Each bigger tier is more than 5 points better, so the RAM limit decides.
  const lists = {
    embedding: [
      m('tiny-a', 'tiny', 20, 70, 2),
      m('small-b', 'small', 100, 80, 10),
      m('medium-c', 'medium', 250, 90, 30),
      m('large-d', 'large', 600, 100, 80),
      m('unmeasured', 'tiny', 10, null, 1),
    ],
    reranker: [m('r-tiny', 'tiny', 18, 60, 5), m('r-small', 'small', 90, 80, 40), m('r-large', 'large', 588, 100, 900)],
  }
  const pick = (ramGb) => catalogModule.bestFor({ ramGb, cpus: 8 }, lists)
  assert.deepEqual(pick(4), { embedding: 'small-b', reranker: 'r-small' }, 'under 8 GB: up to small')
  assert.deepEqual(pick(7.9), { embedding: 'small-b', reranker: 'r-small' })
  assert.deepEqual(pick(8), { embedding: 'medium-c', reranker: 'r-small' }, 'under 16 GB: up to medium')
  assert.deepEqual(pick(15.9), { embedding: 'medium-c', reranker: 'r-small' })
  assert.deepEqual(pick(16), { embedding: 'large-d', reranker: 'r-large' }, '16 GB and up: everything')
  assert.deepEqual(pick(64), { embedding: 'large-d', reranker: 'r-large' })
  assert.deepEqual(catalogModule.bestFor({ ramGb: NaN }, lists), { embedding: 'small-b', reranker: 'r-small' }, 'unknown RAM is treated cautiously')
  assert.deepEqual(catalogModule.bestFor(undefined, lists), { embedding: 'small-b', reranker: 'r-small' })

  // Within 5 points counts as equal (one question of a 30-question set is about 3 points): the smaller model wins.
  const close = { embedding: [m('big-best', 'small', 100, 97, 1), m('small-close', 'small', 35, 93, 5), m('tiny-too-far', 'tiny', 20, 91, 2)], reranker: [] }
  assert.deepEqual(catalogModule.bestFor({ ramGb: 32 }, close), { embedding: 'small-close', reranker: null }, '93 is within 5 of 97 so the smaller one wins; 91 is 6 behind and is out')
  const edge = { embedding: [m('top', 'small', 100, 95, 1), m('edge', 'small', 30, 90, 1)], reranker: [] }
  assert.equal(catalogModule.bestFor({ ramGb: 32 }, edge).embedding, 'edge', 'exactly 5 points behind still counts as a tie')

  // a recommended model that is within the tolerance wins the tie, even against a smaller or faster one
  const withRec = (id, tier, sizeMb, score, queryMs) => ({ ...m(id, tier, sizeMb, score, queryMs), recommended: id === 'the-default' })
  const rec = { embedding: [withRec('the-default', 'small', 35, 93, 5), withRec('smaller', 'tiny', 24, 94, 2), withRec('best', 'small', 100, 97, 9)], reranker: [] }
  assert.equal(catalogModule.bestFor({ ramGb: 32 }, rec).embedding, 'the-default', 'recommended wins a statistical tie')
  const recOut = { embedding: [withRec('the-default', 'small', 35, 80, 5), withRec('best', 'small', 100, 97, 9)], reranker: [] }
  assert.equal(catalogModule.bestFor({ ramGb: 32 }, recOut).embedding, 'best', 'but not when it is clearly behind')

  // ties: smaller wins, then faster
  const ties = {
    embedding: [m('big-fast', 'small', 100, 95, 1), m('small-slow', 'small', 40, 95, 20), m('small-fast', 'small', 40, 95, 5)],
    reranker: [],
  }
  assert.deepEqual(catalogModule.bestFor({ ramGb: 32 }, ties), { embedding: 'small-fast', reranker: null })
  assert.equal(catalogModule.maxTierFor(7), 'small')
  assert.equal(catalogModule.maxTierFor(8), 'medium')
  assert.equal(catalogModule.maxTierFor(16), 'large')
})

test('bestFor on the shipped catalog only recommends models that fit and are measured', () => {
  const lists = onnxModels()
  const rank = { tiny: 0, small: 1, medium: 2, large: 3 }
  const limit = { 4: 1, 12: 2, 32: 3 }
  for (const ramGb of [4, 12, 32]) {
    const best = catalogModule.bestFor({ ramGb, cpus: 8 })
    for (const [stage, id] of Object.entries(best)) {
      const model = lists[stage].find((x) => x.id === id)
      assert.ok(model && model.bench, `${stage} pick ${id} is measured`)
      assert.ok(rank[model.tier] <= limit[ramGb], `${id} (${model.tier}) fits ${ramGb} GB`)
    }
  }
  // On a roomy machine the pick is within 5 points of the best score and is the smallest model that is.
  const roomy = catalogModule.bestFor({ ramGb: 64 })
  for (const [stage, scoreOf] of [['embedding', (b) => b.hybridTop6], ['reranker', (b) => b.top6]]) {
    const top = Math.max(...lists[stage].map((x) => scoreOf(x.bench)))
    const picked = lists[stage].find((x) => x.id === roomy[stage])
    assert.ok(scoreOf(picked.bench) >= top - 5, `${stage}: ${picked.id} is within 5 points of the best`)
    for (const other of lists[stage].filter((x) => scoreOf(x.bench) >= top - 5)) {
      assert.ok(picked.sizeMb <= other.sizeMb, `${stage}: ${picked.id} is not larger than ${other.id}, which is just as accurate`)
    }
  }
})

test('status.models lists every on-device model with state, progress, downloaded and size on disk', () => {
  const runner = fakeRunner({
    disk: {
      'embedding|Xenova/gte-small': { downloaded: true, onDiskMb: 34.7 },
      'reranker|Xenova/bge-reranker-base': { downloaded: true, onDiskMb: 296.1, state: 'downloading', progress: 41 },
      'embedding|Xenova/e5-small-v2': { state: 'bogus', progress: 900, onDiskMb: 'lots' },
    },
  })
  const svc = onnxService({}, runner, { system: { ramGb: 6, cpus: 4 } })
  const { models, system, bestFor } = svc.getStatus()
  assert.deepEqual(Object.keys(models.embedding).sort(), registry.ONNX_EMBED_MODELS.map((x) => x.id).sort())
  assert.deepEqual(Object.keys(models.reranker).sort(), registry.ONNX_RERANK_MODELS.map((x) => x.id).sort())
  for (const group of Object.values(models)) {
    for (const entry of Object.values(group)) {
      assert.deepEqual(Object.keys(entry).sort(), ['downloaded', 'onDiskMb', 'progress', 'state'])
      assert.ok(['missing', 'downloading', 'loading', 'ready', 'error'].includes(entry.state))
      assert.ok(entry.progress >= 0 && entry.progress <= 100 && typeof entry.downloaded === 'boolean' && entry.onDiskMb >= 0)
    }
  }
  assert.deepEqual(models.embedding['Xenova/gte-small'], { state: 'missing', progress: 0, downloaded: true, onDiskMb: 34.7 })
  assert.deepEqual(models.reranker['Xenova/bge-reranker-base'], { state: 'downloading', progress: 41, downloaded: true, onDiskMb: 296.1 })
  assert.deepEqual(models.embedding['Xenova/e5-small-v2'], { state: 'missing', progress: 100, downloaded: false, onDiskMb: 0 }, 'garbage from a runner is sanitised')
  assert.deepEqual(system, { ramGb: 6, cpus: 4 })
  assert.ok(bestFor.embedding && bestFor.reranker)
  assert.ok(['tiny', 'small'].includes(onnxModels().embedding.find((x) => x.id === bestFor.embedding).tier), 'a 6 GB machine is not sent a medium model')
  // real machine values when nothing is injected
  const real = onnxService({}, fakeRunner()).getStatus().system
  assert.ok(real.ramGb > 0 && real.cpus > 0)
  const viaFunction = onnxService({}, fakeRunner(), { system: () => ({ ramGb: 32, cpus: 16 }) }).getStatus()
  assert.deepEqual(viaFunction.system, { ramGb: 32, cpus: 16 })
  assertNoKey(viaFunction, VOYAGE_KEY, NVIDIA_KEY)
})

test('prepare(stage, modelId) downloads a specific model without changing the active one', async () => {
  const runner = fakeRunner()
  const svc = onnxService({}, runner)
  const other = svc.prepare('embedding', ONNX_MINILM)
  await tick()
  runner.finishPrepare()
  assert.deepEqual(await other, { ok: true })
  assert.deepEqual(runner.calls.prepare, [{ stage: 'embedding', model: ONNX_MINILM }])
  assert.deepEqual(runner.calls.prepareOpts, [{ keep: false }], 'a model that is not in use is not kept loaded')
  assert.equal(svc.getStatus().embedding.model, ONNX_BGE, 'the active model did not change')
  // the active model is prepared the normal way
  const active = svc.prepare('embedding', ONNX_BGE)
  await tick()
  runner.finishPrepare()
  assert.deepEqual(await active, { ok: true })
  assert.deepEqual(runner.calls.prepareOpts.at(-1), undefined)
  // a reranker from the catalog while the reranker provider is "local"
  const rerank = svc.prepare('reranker', ONNX_RERANK_MINILM)
  await tick()
  runner.finishPrepare()
  assert.deepEqual(await rerank, { ok: true })
  assert.deepEqual(runner.calls.prepare.at(-1), { stage: 'reranker', model: ONNX_RERANK_MINILM })
  // two different models download at the same time, each tracked on its own
  const before = runner.calls.prepare.length
  const a = svc.prepare('embedding', 'Xenova/gte-small')
  const b = svc.prepare('embedding', 'Xenova/e5-small-v2')
  await tick()
  assert.equal(runner.calls.prepare.length, before + 2)
  runner.setState('embedding', 'Xenova/gte-small', { state: 'downloading', progress: 30 })
  runner.setState('embedding', 'Xenova/e5-small-v2', { state: 'downloading', progress: 70 })
  const { embedding } = svc.getStatus().models
  assert.deepEqual([embedding['Xenova/gte-small'].progress, embedding['Xenova/e5-small-v2'].progress], [30, 70])
  runner.finishPrepare()
  assert.deepEqual(await Promise.all([a, b]), [{ ok: true }, { ok: true }])
  // the same model asked twice shares one download
  const again = runner.calls.prepare.length
  const c = svc.prepare('embedding', ONNX_GEMMA)
  const d = svc.prepare('embedding', ONNX_GEMMA)
  await tick()
  assert.equal(runner.calls.prepare.length, again + 1)
  runner.finishPrepare()
  await Promise.all([c, d])
})

test('prepare(stage, modelId) refuses ids that are not catalog models and never reaches the runner with them', async () => {
  const runner = fakeRunner()
  const svc = onnxService({}, runner)
  const refused = ['nobody/none', '../x', '/etc/passwd', 'C:\\Windows', '', ' ', 42, {}, ['a'], ONNX_RERANK_MINILM, `${ONNX_BGE}/../..`]
  for (const id of refused) {
    const out = await svc.prepare('embedding', id === '' ? 'nobody/none' : id)
    assert.deepEqual(out, { ok: false, error: NOT_IN_LIST }, `id ${JSON.stringify(id)}`)
  }
  assert.deepEqual(await svc.prepare('reranker', ONNX_BGE), { ok: false, error: NOT_IN_LIST }, 'an embedder is not a reranker')
  assert.deepEqual(await svc.prepare('nonsense', ONNX_BGE), { ok: false, error: 'Unknown stage' })
  assert.equal(runner.calls.prepare.length, 0)
  const failing = onnxService({}, fakeRunner({ prepareError: true }))
  assert.deepEqual(await failing.prepare('embedding', ONNX_MINILM), { ok: false, error: 'Could not load the model on this device.' })
  assert.equal(failing.getStatus().lastError, null, 'a failed download of a model nobody uses is reported to the caller, not the status line')
})

test('test(stage, modelId) runs one tiny call on a specific model, loading a non-active one for that call only', async () => {
  const runner = fakeRunner()
  const svc = onnxService({ rerankerProvider: 'onnx', rerankerModel: ONNX_RERANK_DEFAULT }, runner)
  const probe = svc.test('embedding', ONNX_MINILM)
  await tick()
  assert.equal(runner.calls.embed.length, 0, 'waits for the download')
  runner.finishPrepare()
  const out = await probe
  assert.equal(out.ok, true)
  assert.ok(out.latencyMs >= 0)
  assert.deepEqual(runner.calls.prepareOpts, [{ keep: false }])
  assert.equal(runner.calls.embed[0].model, ONNX_MINILM)
  assert.deepEqual(runner.calls.embedOpts[0], { ephemeral: true })
  assert.equal(svc.getStatus().embedding.model, ONNX_BGE, 'testing does not switch models')
  // the active model is tested without the transient flag
  const activeProbe = svc.test('embedding', ONNX_BGE)
  await tick()
  runner.finishPrepare()
  assert.equal((await activeProbe).ok, true)
  assert.equal(runner.calls.embed.at(-1).model, ONNX_BGE)
  assert.equal(runner.calls.embedOpts.at(-1), undefined)
  // rerankers
  const rerankProbe = svc.test('reranker', ONNX_RERANK_MINILM)
  await tick()
  runner.finishPrepare()
  assert.equal((await rerankProbe).ok, true)
  assert.deepEqual(runner.calls.rerankOpts.at(-1), { ephemeral: true })
  // errors
  assert.deepEqual(await svc.test('embedding', 'nobody/none'), { ok: false, latencyMs: 0, error: NOT_IN_LIST })
  assert.deepEqual(await svc.test('embedding', '../x'), { ok: false, latencyMs: 0, error: NOT_IN_LIST })
  const broken = await onnxService({}, fakeRunner({ prepareError: true })).test('embedding', ONNX_MINILM)
  assert.deepEqual([broken.ok, broken.error], [false, 'Could not load the model on this device.'])
  assertNoKey(broken, VOYAGE_KEY)
  // no id: the old behaviour
  const plain = svc.test('embedding')
  await tick()
  runner.finishPrepare()
  assert.equal((await plain).ok, true)
})

test('removeModel refuses the model in use and ids outside the catalog, and never calls the runner for them', async () => {
  const runner = fakeRunner({ ready: true })
  const svc = onnxService({ rerankerProvider: 'onnx', rerankerModel: ONNX_RERANK_DEFAULT }, runner)
  assert.deepEqual(await svc.removeModel('embedding', ONNX_BGE), { ok: false, error: 'This model is in use. Choose another one first.', code: 'in-use' })
  assert.deepEqual(await svc.removeModel('reranker', ONNX_RERANK_DEFAULT), { ok: false, error: 'This model is in use. Choose another one first.', code: 'in-use' })
  const attempts = ['../x', '..', '../../Windows', '/etc/passwd', 'C:\\Windows\\System32', 'Xenova/../../x', `${ONNX_BGE}/..`, `${ONNX_BGE}/../..`, 'Xenova/not-in-catalog', 'nobody/none', '', null, undefined, 7, {}, [ONNX_MINILM], ONNX_RERANK_MINILM]
  for (const id of attempts) {
    const out = await svc.removeModel('embedding', id)
    assert.equal(out.ok, false, `id ${JSON.stringify(id)} must be refused`)
    assert.equal(out.code, 'unknown-model')
    assert.equal(out.error, NOT_IN_LIST)
  }
  assert.deepEqual(await svc.removeModel('nonsense', ONNX_BGE), { ok: false, error: 'Unknown stage' })
  assert.deepEqual(await svc.removeModel('reranker', ONNX_BGE), { ok: false, error: NOT_IN_LIST, code: 'unknown-model' }, 'ids do not cross stages')
  assert.equal(runner.calls.remove.length, 0)
  // a reranker model is not "in use" while the reranker provider is something else
  const idle = onnxService({ rerankerProvider: 'local', rerankerModel: 'bm25' }, fakeRunner({ ready: true }))
  assert.equal((await idle.removeModel('reranker', ONNX_RERANK_DEFAULT)).ok, true)
})

test('removeModel deletes through the runner, resets the model state and forgets its cached vectors', async () => {
  const store = new Map()
  const cache = { get: (k) => store.get(k), set: (k, v) => store.set(k, v), delete: (k) => store.delete(k), keys: () => store.keys() }
  const values = storeWith({ ...ONNX_STORE })
  const runner = fakeRunner()
  runner.setState('embedding', ONNX_BGE, { state: 'ready', progress: 100 })
  runner.setState('embedding', ONNX_MINILM, { state: 'ready', progress: 100 })
  const svc = createRetrievalService({ getStore: (k) => values[k], fetchImpl: fakeApi(), retryDelayMs: 0, cache, runner })
  await svc.search({ query: 'Who did you supervise?', corpus: PARAPHRASE_CORPUS })
  values.embeddingModel = ONNX_MINILM
  await svc.search({ query: 'Who did you supervise?', corpus: PARAPHRASE_CORPUS })
  const bgeKeys = () => [...store.keys()].filter((k) => k.startsWith(`onnx|${ONNX_BGE}|`))
  const miniKeys = () => [...store.keys()].filter((k) => k.startsWith(`onnx|${ONNX_MINILM}|`))
  assert.equal(bgeKeys().length, 4)
  assert.equal(miniKeys().length, 4)
  runner.setState('embedding', ONNX_BGE, { state: 'ready', progress: 100 })
  const out = await svc.removeModel('embedding', ONNX_BGE)
  assert.deepEqual(out, { ok: true })
  assert.deepEqual(runner.calls.remove, [{ stage: 'embedding', model: ONNX_BGE }])
  assert.equal(bgeKeys().length, 0, 'vectors of the removed model are gone')
  assert.equal(miniKeys().length, 4, 'vectors of other models stay')
  assert.equal(svc.getStatus().models.embedding[ONNX_BGE].state, 'missing')
  // a runner that refuses (model still downloading) gives a fixed sentence, nothing else changes
  const busyRunner = fakeRunner({ ready: true, removeError: true })
  const busy = onnxService({}, busyRunner)
  assert.deepEqual(await busy.removeModel('embedding', ONNX_MINILM), { ok: false, error: 'That model is being downloaded right now.' })
})

// ---- the real runner against a real (temporary) model folder, with a scripted fake worker ----

function makeModelDir() {
  const root = fsNode.mkdtempSync(path.join(os.tmpdir(), 'veilassist-runner-test-'))
  const modelDir = path.join(root, 'models')
  fsNode.mkdirSync(modelDir)
  fsNode.writeFileSync(path.join(root, 'sentinel.txt'), 'must survive')
  fsNode.mkdirSync(path.join(root, 'victim'))
  fsNode.writeFileSync(path.join(root, 'victim', 'keep.txt'), 'must survive')
  const put = (id, relative, bytes = 10) => {
    const target = path.join(modelDir, ...id.split('/'), ...relative.split('/'))
    fsNode.mkdirSync(path.dirname(target), { recursive: true })
    fsNode.writeFileSync(target, Buffer.alloc(bytes, 1))
  }
  return { root, modelDir, put, cleanup: () => fsNode.rmSync(root, { recursive: true, force: true }) }
}

test('model files: only a verified, complete model counts as downloaded (marker + exact size + config)', () => {
  const dir = makeModelDir()
  try {
    const minilm = catalogModule.getOnnxModelSpec('embedding', ONNX_MINILM)
    const weights = 'onnx/model_quantized.onnx'
    const marker = (id, body) => {
      const target = path.join(dir.modelDir, ...id.split('/'), modelFiles.MARKER_NAME)
      fsNode.mkdirSync(path.dirname(target), { recursive: true })
      fsNode.writeFileSync(target, typeof body === 'string' ? body : JSON.stringify(body))
    }
    assert.equal(modelFiles.MARKER_NAME, '.veilassist-complete')
    assert.equal(modelFiles.isDownloaded(dir.modelDir, minilm), false, 'nothing on disk')
    // weights + config but no marker: could be a truncated download, so it is not "downloaded"
    dir.put(ONNX_MINILM, 'config.json', 100)
    dir.put(ONNX_MINILM, weights, 2000)
    assert.equal(modelFiles.hasWeights(dir.modelDir, minilm), true)
    assert.equal(modelFiles.isDownloaded(dir.modelDir, minilm), false, 'a finished-looking folder without a marker is not trusted')
    assert.equal(modelFiles.diskMbIfComplete(dir.modelDir, minilm), 0)
    // a valid marker makes it count
    marker(ONNX_MINILM, { id: ONNX_MINILM, dtype: 'q8', bytes: 2000, at: 'now' })
    assert.equal(modelFiles.isDownloaded(dir.modelDir, minilm), true)
    assert.equal(modelFiles.diskMbIfComplete(dir.modelDir, minilm), modelFiles.diskMb(dir.modelDir, ONNX_MINILM), "a complete model reports its real size")
    // partial weights file (smaller than the recorded size), and a file that is too large
    dir.put(ONNX_MINILM, weights, 1000)
    assert.equal(modelFiles.isDownloaded(dir.modelDir, minilm), false, 'truncated weights')
    assert.equal(modelFiles.diskMbIfComplete(dir.modelDir, minilm), 0, 'a partial model reports no size on disk')
    dir.put(ONNX_MINILM, weights, 3000)
    assert.equal(modelFiles.isDownloaded(dir.modelDir, minilm), false, 'wrong size')
    dir.put(ONNX_MINILM, weights, 2000)
    assert.equal(modelFiles.isDownloaded(dir.modelDir, minilm), true)
    // config.json missing
    fsNode.rmSync(path.join(dir.modelDir, 'Xenova', 'all-MiniLM-L6-v2', 'config.json'))
    assert.equal(modelFiles.isDownloaded(dir.modelDir, minilm), false, 'no config')
    dir.put(ONNX_MINILM, 'config.json', 100)
    // markers that do not describe this model, are unreadable or are nonsense
    marker(ONNX_MINILM, { id: ONNX_BGE, dtype: 'q8', bytes: 2000 })
    assert.equal(modelFiles.isDownloaded(dir.modelDir, minilm), false, 'marker of another model')
    marker(ONNX_MINILM, { id: ONNX_MINILM, dtype: 'int8', bytes: 2000 })
    assert.equal(modelFiles.isDownloaded(dir.modelDir, minilm), false, 'marker for another dtype')
    for (const bad of ['{not json', '[]', 'null', JSON.stringify({ id: ONNX_MINILM, dtype: 'q8', bytes: 0 }), JSON.stringify({ id: ONNX_MINILM, dtype: 'q8', bytes: '2000' }), JSON.stringify({ id: ONNX_MINILM, dtype: 'q8' })]) {
      marker(ONNX_MINILM, bad)
      assert.equal(modelFiles.isDownloaded(dir.modelDir, minilm), false, `marker ${bad}`)
    }
    // models with an external data file need that file to match as well
    const gemma = catalogModule.getOnnxModelSpec('embedding', ONNX_GEMMA)
    dir.put(ONNX_GEMMA, 'config.json')
    dir.put(ONNX_GEMMA, 'onnx/model_q4.onnx', 50)
    dir.put(ONNX_GEMMA, 'onnx/model_q4.onnx_data', 500)
    marker(ONNX_GEMMA, { id: ONNX_GEMMA, dtype: 'q4', bytes: 50, dataBytes: 500 })
    assert.equal(modelFiles.isDownloaded(dir.modelDir, gemma), true)
    dir.put(ONNX_GEMMA, 'onnx/model_q4.onnx_data', 400)
    assert.equal(modelFiles.isDownloaded(dir.modelDir, gemma), false, 'truncated data file')
    fsNode.rmSync(path.join(dir.modelDir, 'onnx-community', 'embeddinggemma-300m-ONNX', 'onnx', 'model_q4.onnx_data'))
    assert.equal(modelFiles.isDownloaded(dir.modelDir, gemma), false, 'data file missing')
    assert.equal(modelFiles.hasWeights(dir.modelDir, gemma), false)
    // the weights file name follows the dtype
    const tiny = catalogModule.getOnnxModelSpec('reranker', 'cross-encoder/ms-marco-TinyBERT-L2-v2')
    dir.put(tiny.id, 'config.json')
    dir.put(tiny.id, 'onnx/model.onnx', 60)
    assert.equal(modelFiles.isDownloaded(dir.modelDir, tiny), false, 'no marker yet')
    assert.equal(modelFiles.writeMarker(dir.modelDir, tiny), true)
    assert.equal(modelFiles.isDownloaded(dir.modelDir, tiny), true)
    assert.equal(modelFiles.isDownloaded(dir.modelDir, null), false)
    assert.equal(modelFiles.isDownloaded(dir.modelDir, { id: '../x', dtype: 'q8' }), false)
  } finally {
    dir.cleanup()
  }
})

test('model files: writeMarker records the weights size and refuses to mark an incomplete folder', () => {
  const dir = makeModelDir()
  try {
    const minilm = catalogModule.getOnnxModelSpec('embedding', ONNX_MINILM)
    assert.equal(modelFiles.writeMarker(dir.modelDir, minilm), false, 'no folder')
    dir.put(ONNX_MINILM, 'config.json', 10)
    assert.equal(modelFiles.writeMarker(dir.modelDir, minilm), false, 'config but no weights')
    assert.equal(modelFiles.readMarker(dir.modelDir, ONNX_MINILM), null)
    dir.put(ONNX_MINILM, 'onnx/model_quantized.onnx', 1234)
    assert.equal(modelFiles.writeMarker(dir.modelDir, minilm), true)
    const marker = modelFiles.readMarker(dir.modelDir, ONNX_MINILM)
    assert.deepEqual(Object.keys(marker).sort(), ['at', 'bytes', 'dtype', 'id'])
    assert.deepEqual([marker.id, marker.dtype, marker.bytes], [ONNX_MINILM, 'q8', 1234])
    assert.ok(!Number.isNaN(Date.parse(marker.at)))
    assert.equal(fsNode.existsSync(path.join(dir.modelDir, 'Xenova', 'all-MiniLM-L6-v2', '.veilassist-complete.tmp')), false, 'no temp file left behind')
    // external data models record both sizes
    const gemma = catalogModule.getOnnxModelSpec('embedding', ONNX_GEMMA)
    dir.put(ONNX_GEMMA, 'config.json')
    dir.put(ONNX_GEMMA, 'onnx/model_q4.onnx', 40)
    assert.equal(modelFiles.writeMarker(dir.modelDir, gemma), false, 'weights without their data file')
    dir.put(ONNX_GEMMA, 'onnx/model_q4.onnx_data', 400)
    assert.equal(modelFiles.writeMarker(dir.modelDir, gemma), true)
    assert.deepEqual([modelFiles.readMarker(dir.modelDir, ONNX_GEMMA).bytes, modelFiles.readMarker(dir.modelDir, ONNX_GEMMA).dataBytes], [40, 400])
    assert.equal(modelFiles.writeMarker(dir.modelDir, { id: '../x', dtype: 'q8' }), false)
    assert.equal(modelFiles.writeMarker(dir.modelDir, null), false)
  } finally {
    dir.cleanup()
  }
})

test('model files: modelPath only ever returns a folder strictly inside the model directory', () => {
  const root = path.join(os.tmpdir(), 'veilassist-modelpath-test')
  const inside = modelFiles.modelPath(root, 'Xenova/bge-small-en-v1.5')
  assert.equal(inside, path.join(path.resolve(root), 'Xenova', 'bge-small-en-v1.5'))
  assert.equal(modelFiles.modelPath(root, 'single-name'), path.join(path.resolve(root), 'single-name'))
  const hostile = ['..', '../x', 'x/..', 'x/../..', '../../etc/passwd', '/abs/path', 'C:\\Windows', '\\\\server\\share', 'a/b/c', 'a//b', '.hidden/x', 'x/.hidden', 'x/./y', '', ' ', 'a b/c', 'a%2f..%2fb', 'x\\y', 'x/y/', '/x', null, undefined, 5, {}, ['x']]
  for (const id of hostile) assert.equal(modelFiles.modelPath(root, id), null, `id ${JSON.stringify(id)}`)
  assert.equal(modelFiles.modelPath('', 'a/b'), null)
  assert.equal(modelFiles.modelPath(undefined, 'a/b'), null)
})

test('runner.remove deletes exactly one model folder, leaves everything else alone and resets state', async () => {
  const dir = makeModelDir()
  const create = fakeWorkerFactory()
  const runner = createOnnxRunner({ modelDir: dir.modelDir, createWorker: create })
  try {
    for (const id of [ONNX_MINILM, ONNX_BGE]) {
      dir.put(id, 'config.json')
      dir.put(id, 'tokenizer.json', 1000)
      dir.put(id, `onnx/model_quantized.onnx`, 3_000_000)
      assert.equal(modelFiles.writeMarker(dir.modelDir, catalogModule.getOnnxModelSpec('embedding', id)), true)
    }
    assert.deepEqual(
      [runner.getState('embedding', ONNX_MINILM).downloaded, runner.getState('embedding', ONNX_MINILM).onDiskMb],
      [true, 3],
      'a finished download is detected and measured before anything is loaded',
    )
    await runner.prepare('embedding', ONNX_MINILM)
    assert.equal(runner.getState('embedding', ONNX_MINILM).state, 'ready')
    await runner.remove('embedding', ONNX_MINILM)
    assert.equal(fsNode.existsSync(path.join(dir.modelDir, 'Xenova', 'all-MiniLM-L6-v2')), false, 'the model folder is gone')
    assert.equal(fsNode.existsSync(path.join(dir.modelDir, 'Xenova', 'bge-small-en-v1.5', 'config.json')), true, 'a sibling model is untouched')
    assert.equal(fsNode.readFileSync(path.join(dir.root, 'sentinel.txt'), 'utf8'), 'must survive')
    assert.equal(fsNode.readFileSync(path.join(dir.root, 'victim', 'keep.txt'), 'utf8'), 'must survive')
    assert.ok(create.workers[0].messages.some((m) => m.op === 'release' && m.model === ONNX_MINILM), 'the model was unloaded from the worker first')
    assert.deepEqual(runner.getState('embedding', ONNX_MINILM), { state: 'missing', progress: 0, downloaded: false, onDiskMb: 0 })
    // removing the last model of an organisation removes the empty organisation folder
    await runner.remove('embedding', ONNX_BGE)
    assert.equal(fsNode.existsSync(path.join(dir.modelDir, 'Xenova')), false)
    assert.equal(fsNode.existsSync(dir.modelDir), true, 'modelDir itself stays')
    // removing something that is not there is fine
    await runner.remove('embedding', ONNX_BGE)
    // hostile or unknown ids are refused before anything is touched
    for (const id of ['../victim', '..', '../sentinel.txt', '/', 'Xenova/../../victim', 'nobody/none', '']) {
      await assert.rejects(runner.remove('embedding', id), (e) => e instanceof RetrievalError, `id ${JSON.stringify(id)}`)
    }
    assert.equal(fsNode.readFileSync(path.join(dir.root, 'victim', 'keep.txt'), 'utf8'), 'must survive')
    assert.equal(fsNode.readFileSync(path.join(dir.root, 'sentinel.txt'), 'utf8'), 'must survive')
  } finally {
    runner.dispose()
    dir.cleanup()
  }
})

test('runner.remove refuses while the same model is still downloading', async () => {
  const dir = makeModelDir()
  const create = fakeWorkerFactory({ handle: (w, msg) => (msg.op === 'prepare' ? 'handled' : 'default') })
  const runner = createOnnxRunner({ modelDir: dir.modelDir, createWorker: create })
  try {
    dir.put(ONNX_MINILM, 'config.json')
    dir.put(ONNX_MINILM, 'onnx/model_quantized.onnx', 100)
    const downloading = runner.prepare('embedding', ONNX_MINILM)
    downloading.catch(() => {})
    await tick()
    await assert.rejects(runner.remove('embedding', ONNX_MINILM), (e) => e.code === 'busy' && e.message === 'That model is being downloaded right now.')
    assert.equal(fsNode.existsSync(path.join(dir.modelDir, 'Xenova', 'all-MiniLM-L6-v2', 'config.json')), true)
  } finally {
    runner.dispose()
    dir.cleanup()
  }
})

test('runner: one model stays loaded per stage; verifying or testing another one never evicts it', async () => {
  const create = fakeWorkerFactory()
  const runner = createOnnxRunner({ modelDir: 'C:/models-that-do-not-exist', createWorker: create })
  await runner.prepare('embedding', ONNX_BGE)
  assert.equal(runner.getState('embedding', ONNX_BGE).state, 'ready')
  // download-and-check only: the loaded model stays, the checked one is left unloaded
  await runner.prepare('embedding', ONNX_MINILM, undefined, { keep: false })
  const prepares = create.workers[0].messages.filter((m) => m.op === 'prepare')
  assert.deepEqual(prepares.map((m) => [m.model, m.keep]), [[ONNX_BGE, true], [ONNX_MINILM, false]])
  assert.equal(runner.getState('embedding', ONNX_BGE).state, 'ready')
  assert.equal(runner.getState('embedding', ONNX_MINILM).state, 'missing')
  // a one-off embed leaves every state alone
  await runner.embed(ONNX_MINILM, ['x'], 'query', { ephemeral: true })
  assert.equal(create.workers[0].messages.at(-1).ephemeral, true)
  assert.equal(runner.getState('embedding', ONNX_MINILM).state, 'missing')
  assert.equal(runner.getState('embedding', ONNX_BGE).state, 'ready')
  // using the other model for real replaces the first one in memory
  await runner.prepare('embedding', ONNX_MINILM)
  assert.equal(runner.getState('embedding', ONNX_MINILM).state, 'ready')
  assert.equal(runner.getState('embedding', ONNX_BGE).state, 'missing', 'only one embedding model is resident')
  // the stages are independent
  await runner.prepare('reranker', ONNX_RERANK_DEFAULT)
  assert.equal(runner.getState('embedding', ONNX_MINILM).state, 'ready')
  assert.equal(runner.getState('reranker', ONNX_RERANK_DEFAULT).state, 'ready')
  await runner.rerank(ONNX_RERANK_MINILM, 'q', ['a', 'b'], { ephemeral: true })
  assert.equal(runner.getState('reranker', ONNX_RERANK_DEFAULT).state, 'ready')
  assert.equal(runner.getState('reranker', ONNX_RERANK_MINILM).state, 'missing')
  runner.dispose()
})

test('runner.release unloads one model without touching files, and does not start a worker just to release', async () => {
  const create = fakeWorkerFactory()
  const runner = createOnnxRunner({ modelDir: 'C:/models-that-do-not-exist', createWorker: create })
  await runner.release('embedding', ONNX_BGE)
  assert.equal(create.workers.length, 0)
  await runner.prepare('embedding', ONNX_BGE)
  await runner.release('embedding', ONNX_BGE)
  assert.ok(create.workers[0].messages.some((m) => m.op === 'release' && m.stage === 'embedding' && m.model === ONNX_BGE))
  assert.equal(runner.getState('embedding', ONNX_BGE).state, 'missing')
  await assert.rejects(runner.release('embedding', 'nobody/none'), (e) => e instanceof RetrievalError)
  runner.dispose()
})

// ---------------------------------------------------------------------------------------------------------
// partial downloads: completion marker, "downloaded" only for verified models, self-healing
// ---------------------------------------------------------------------------------------------------------

const MINILM_WEIGHTS = 'onnx/model_quantized.onnx'
const modelFolder = (dir, id) => path.join(dir.modelDir, ...id.split('/'))
const spec = (stage, id) => catalogModule.getOnnxModelSpec(stage, id)

/** A complete, verified model on disk (what a finished download leaves behind). */
function installModel(dir, stage, id, bytes = 4000) {
  const s = spec(stage, id)
  dir.put(id, 'config.json', 20)
  dir.put(id, modelFiles.weightsFile(s.dtype), bytes)
  assert.equal(modelFiles.writeMarker(dir.modelDir, s), true)
}

/**
 * Fake worker that behaves like a download: every prepare attempt first records whether the model folder was still
 * there, leaves files behind (a failed attempt leaves a truncated weights file), then answers with the next outcome
 * ('ok' | 'load' | 'inference' | 'download').
 */
function downloadingWorkers(dir, id, outcomes, { write = true } = {}) {
  const log = { attempts: 0, folderExisted: [] }
  const create = fakeWorkerFactory({
    handle(w, msg) {
      if (msg.op !== 'prepare') return 'default'
      const outcome = outcomes[Math.min(log.attempts, outcomes.length - 1)]
      log.attempts += 1
      log.folderExisted.push(fsNode.existsSync(modelFolder(dir, id)))
      if (write) {
        dir.put(id, 'config.json', 20)
        dir.put(id, MINILM_WEIGHTS, outcome === 'ok' ? 4000 : 1500)
      }
      if (outcome === 'ok') w.emit('message', { id: msg.id, ok: true, result: true })
      else w.emit('message', { id: msg.id, ok: false, error: outcome })
      return 'handled'
    },
  })
  create.log = log
  return create
}

function healService(dir, create, over = {}) {
  const runner = createOnnxRunner({ modelDir: dir.modelDir, createWorker: create })
  const svc = onnxService({ ...over }, runner, { modelDir: dir.modelDir })
  return { svc, runner }
}

test('runner state: a model is never "downloaded" while it is downloading or loading, whatever is on disk', async () => {
  const dir = makeModelDir()
  const waiting = []
  const create = fakeWorkerFactory({
    handle(w, msg) {
      if (msg.op !== 'prepare') return 'default'
      waiting.push(() => w.emit('message', { id: msg.id, ok: true, result: true }))
      return 'handled'
    },
  })
  const runner = createOnnxRunner({ modelDir: dir.modelDir, createWorker: create })
  try {
    installModel(dir, 'embedding', ONNX_MINILM, 3_000_000)
    assert.deepEqual(
      [runner.getState('embedding', ONNX_MINILM).downloaded, runner.getState('embedding', ONNX_MINILM).onDiskMb],
      [true, 3],
      'verified and idle: installed',
    )
    const loading = runner.prepare('embedding', ONNX_MINILM)
    await tick()
    const mid = runner.getState('embedding', ONNX_MINILM)
    assert.equal(mid.state, 'loading')
    assert.deepEqual([mid.downloaded, mid.onDiskMb], [false, 0], 'a model that is loading is not shown as installed')
    waiting.shift()()
    await loading
    assert.deepEqual([runner.getState('embedding', ONNX_MINILM).state, runner.getState('embedding', ONNX_MINILM).downloaded], ['ready', true])
    // a download in progress, with a growing weights file on disk
    dir.put(ONNX_BGE, 'config.json')
    dir.put(ONNX_BGE, 'onnx/model_quantized.onnx', 11_400_000)
    const downloading = runner.prepare('embedding', ONNX_BGE)
    await tick()
    const partial = runner.getState('embedding', ONNX_BGE)
    assert.equal(partial.state, 'loading', 'weights already present: it only needs loading')
    assert.deepEqual([partial.downloaded, partial.onDiskMb], [false, 0])
    waiting.shift()()
    await downloading
    // ready, but with no marker (never verified by the service): still not "installed"
    assert.equal(runner.getState('embedding', ONNX_BGE).state, 'ready')
    assert.equal(runner.getState('embedding', ONNX_BGE).downloaded, false)
  } finally {
    runner.dispose()
    dir.cleanup()
  }
})

test('runner state: a truncated file or a missing marker means not downloaded, and 0 bytes are reported', () => {
  const dir = makeModelDir()
  const runner = createOnnxRunner({ modelDir: dir.modelDir, createWorker: fakeWorkerFactory() })
  try {
    installModel(dir, 'embedding', ONNX_MINILM, 2_000_000)
    assert.equal(runner.getState('embedding', ONNX_MINILM).downloaded, true)
    dir.put(ONNX_MINILM, MINILM_WEIGHTS, 1_000_000) // truncated after the marker was written
    assert.deepEqual(
      [runner.getState('embedding', ONNX_MINILM).downloaded, runner.getState('embedding', ONNX_MINILM).onDiskMb],
      [false, 0],
    )
    dir.put(ONNX_MINILM, MINILM_WEIGHTS, 2_000_000)
    fsNode.rmSync(path.join(modelFolder(dir, ONNX_MINILM), modelFiles.MARKER_NAME))
    assert.equal(runner.getState('embedding', ONNX_MINILM).downloaded, false, 'an older folder without a marker is not trusted')
  } finally {
    runner.dispose()
    dir.cleanup()
  }
})

test('self-heal: a model that fails to load without a marker is deleted and downloaded again once', async () => {
  const dir = makeModelDir()
  const create = downloadingWorkers(dir, ONNX_MINILM, ['load', 'ok'])
  const { svc, runner } = healService(dir, create, { embeddingModel: ONNX_MINILM })
  try {
    const out = await svc.prepare('embedding')
    assert.deepEqual(out, { ok: true })
    assert.equal(create.log.attempts, 2)
    assert.deepEqual(create.log.folderExisted, [false, false], 'the truncated folder was deleted before the retry')
    assert.equal(create.workers.length, 2, 'the retry runs in a fresh worker thread')
    assert.equal(create.workers[0].terminated, true)
    assert.equal(modelFiles.isDownloaded(dir.modelDir, spec('embedding', ONNX_MINILM)), true, 'marker written after the retry succeeded')
    assert.equal(fsNode.statSync(path.join(modelFolder(dir, ONNX_MINILM), MINILM_WEIGHTS)).size, 4000)
    const status = svc.getStatus().models.embedding[ONNX_MINILM]
    assert.deepEqual([status.state, status.downloaded], ['ready', true])
    assert.equal(svc.getStatus().lastError, null)
  } finally {
    runner.dispose()
    dir.cleanup()
  }
})

test('self-heal: an inference failure on an unverified model is handled the same way', async () => {
  const dir = makeModelDir()
  const create = downloadingWorkers(dir, ONNX_MINILM, ['inference', 'ok'])
  const { svc, runner } = healService(dir, create, { embeddingModel: ONNX_MINILM })
  try {
    assert.deepEqual(await svc.prepare('embedding'), { ok: true })
    assert.equal(create.log.attempts, 2)
    assert.equal(modelFiles.isDownloaded(dir.modelDir, spec('embedding', ONNX_MINILM)), true)
  } finally {
    runner.dispose()
    dir.cleanup()
  }
})

test('self-heal: when the retry fails too, the friendly error comes back and no half folder is left', async () => {
  const dir = makeModelDir()
  const create = downloadingWorkers(dir, ONNX_MINILM, ['load', 'load'])
  const { svc, runner } = healService(dir, create, { embeddingModel: ONNX_MINILM })
  try {
    const out = await svc.prepare('embedding')
    assert.deepEqual(out, { ok: false, error: 'Could not load the model on this device.' })
    assert.equal(create.log.attempts, 2, 'exactly one retry')
    assert.equal(fsNode.existsSync(modelFolder(dir, ONNX_MINILM)), false, 'nothing is left behind')
    assert.equal(svc.getStatus().models.embedding[ONNX_MINILM].downloaded, false)
    assert.equal(svc.getStatus().models.embedding[ONNX_MINILM].state, 'error')
    assert.equal(svc.getStatus().lastError, 'Embeddings (On this device): Could not load the model on this device.')
    assertNoKey(svc.getStatus(), VOYAGE_KEY, NVIDIA_KEY)
  } finally {
    runner.dispose()
    dir.cleanup()
  }
})

test('self-heal: a network failure removes the partial download and is not retried by itself', async () => {
  const dir = makeModelDir()
  const create = downloadingWorkers(dir, ONNX_MINILM, ['download'])
  const { svc, runner } = healService(dir, create, { embeddingModel: ONNX_MINILM })
  try {
    const out = await svc.prepare('embedding')
    assert.deepEqual(out, { ok: false, error: 'Could not download the model. Check your connection.' })
    assert.equal(create.log.attempts, 1)
    assert.equal(fsNode.existsSync(modelFolder(dir, ONNX_MINILM)), false, 'the partial file is gone, so a retry starts clean')
    assert.equal(svc.getStatus().models.embedding[ONNX_MINILM].downloaded, false)
    // try again later: a clean download succeeds
    const retry = downloadingWorkers(dir, ONNX_MINILM, ['ok'])
    const second = healService(dir, retry, { embeddingModel: ONNX_MINILM })
    assert.deepEqual(await second.svc.prepare('embedding'), { ok: true })
    second.runner.dispose()
  } finally {
    runner.dispose()
    dir.cleanup()
  }
})

test('self-heal: a model with a valid marker that fails keeps its files (it is not a bad download)', async () => {
  const dir = makeModelDir()
  installModel(dir, 'embedding', ONNX_MINILM, 4000)
  const create = downloadingWorkers(dir, ONNX_MINILM, ['load'], { write: false })
  const { svc, runner } = healService(dir, create, { embeddingModel: ONNX_MINILM })
  try {
    const out = await svc.prepare('embedding')
    assert.deepEqual(out, { ok: false, error: 'Could not load the model on this device.' })
    assert.equal(create.log.attempts, 1, 'no automatic retry')
    assert.equal(fsNode.statSync(path.join(modelFolder(dir, ONNX_MINILM), MINILM_WEIGHTS)).size, 4000)
    assert.equal(modelFiles.isDownloaded(dir.modelDir, spec('embedding', ONNX_MINILM)), true, 'marker and files untouched')
    assert.equal(svc.getStatus().models.embedding[ONNX_MINILM].state, 'error')
  } finally {
    runner.dispose()
    dir.cleanup()
  }
})

test('existing folders from before the marker: not downloaded until a successful prepare writes the marker', async () => {
  const dir = makeModelDir()
  dir.put(ONNX_MINILM, 'config.json', 20)
  dir.put(ONNX_MINILM, MINILM_WEIGHTS, 4000)
  const create = downloadingWorkers(dir, ONNX_MINILM, ['ok'], { write: false })
  const { svc, runner } = healService(dir, create, { embeddingModel: ONNX_MINILM })
  try {
    assert.deepEqual(
      [svc.getStatus().models.embedding[ONNX_MINILM].downloaded, svc.getStatus().models.embedding[ONNX_MINILM].onDiskMb],
      [false, 0],
    )
    assert.deepEqual(await svc.prepare('embedding'), { ok: true })
    assert.equal(create.log.attempts, 1, 'loaded straight from disk, nothing deleted or re-downloaded')
    assert.equal(fsNode.statSync(path.join(modelFolder(dir, ONNX_MINILM), MINILM_WEIGHTS)).size, 4000)
    const status = svc.getStatus().models.embedding[ONNX_MINILM]
    assert.equal(status.downloaded, true)
    assert.equal(modelFiles.readMarker(dir.modelDir, ONNX_MINILM).bytes, 4000)
  } finally {
    runner.dispose()
    dir.cleanup()
  }
})

test('self-heal also covers truncated old folders without a marker, and probes of models that are not active', async () => {
  const dir = makeModelDir()
  dir.put(ONNX_MINILM, 'config.json', 20)
  dir.put(ONNX_MINILM, MINILM_WEIGHTS, 800) // a truncated download from before the marker existed
  const existed = []
  const create = fakeWorkerFactory({
    handle(w, msg) {
      if (msg.op !== 'prepare') return 'default'
      existed.push(fsNode.existsSync(modelFolder(dir, ONNX_MINILM)))
      if (existed.length === 1) {
        w.emit('message', { id: msg.id, ok: false, error: 'load' })
      } else {
        dir.put(ONNX_MINILM, 'config.json', 20)
        dir.put(ONNX_MINILM, MINILM_WEIGHTS, 4000)
        w.emit('message', { id: msg.id, ok: true, result: true })
      }
      return 'handled'
    },
  })
  const { svc, runner } = healService(dir, create, { embeddingModel: ONNX_BGE })
  try {
    const out = await svc.prepare('embedding', ONNX_MINILM) // not the active model: verified without keeping it loaded
    assert.deepEqual(out, { ok: true })
    assert.deepEqual(existed, [true, false], 'the truncated folder was removed before the second attempt')
    assert.equal(create.workers[0].messages.filter((m) => m.op === 'prepare').every((m) => m.keep === false), true)
    assert.equal(modelFiles.isDownloaded(dir.modelDir, spec('embedding', ONNX_MINILM)), true)
    assert.equal(svc.getStatus().embedding.model, ONNX_BGE, 'the active model did not change')
    assert.equal(svc.getStatus().lastError, null, 'a probe reports to its caller, not to the status line')
  } finally {
    runner.dispose()
    dir.cleanup()
  }
})

test('self-heal never touches anything outside the one model folder', async () => {
  const dir = makeModelDir()
  dir.put(ONNX_BGE, 'config.json', 20)
  dir.put(ONNX_BGE, 'onnx/model_quantized.onnx', 4000)
  const create = downloadingWorkers(dir, ONNX_MINILM, ['load', 'load'])
  const { svc, runner } = healService(dir, create, { embeddingModel: ONNX_MINILM })
  try {
    await svc.prepare('embedding')
    assert.equal(fsNode.existsSync(modelFolder(dir, ONNX_MINILM)), false)
    assert.equal(fsNode.existsSync(path.join(modelFolder(dir, ONNX_BGE), 'config.json')), true, 'a sibling model is untouched')
    assert.equal(fsNode.readFileSync(path.join(dir.root, 'sentinel.txt'), 'utf8'), 'must survive')
    assert.equal(fsNode.readFileSync(path.join(dir.root, 'victim', 'keep.txt'), 'utf8'), 'must survive')
    assert.equal(fsNode.existsSync(dir.modelDir), true)
  } finally {
    runner.dispose()
    dir.cleanup()
  }
})

test('removeModel takes the completion marker with the folder', async () => {
  const dir = makeModelDir()
  installModel(dir, 'embedding', ONNX_MINILM, 4000)
  const runner = createOnnxRunner({ modelDir: dir.modelDir, createWorker: fakeWorkerFactory() })
  const svc = onnxService({ embeddingModel: ONNX_BGE }, runner, { modelDir: dir.modelDir })
  try {
    assert.equal(svc.getStatus().models.embedding[ONNX_MINILM].downloaded, true)
    assert.deepEqual(await svc.removeModel('embedding', ONNX_MINILM), { ok: true })
    assert.equal(fsNode.existsSync(modelFolder(dir, ONNX_MINILM)), false)
    assert.equal(modelFiles.readMarker(dir.modelDir, ONNX_MINILM), null)
    assert.equal(svc.getStatus().models.embedding[ONNX_MINILM].downloaded, false)
  } finally {
    runner.dispose()
    dir.cleanup()
  }
})

test('runner.restart replaces the worker thread: loaded models read as missing, in-flight work runs again, no worker is started for nothing', async () => {
  const create = fakeWorkerFactory()
  const runner = createOnnxRunner({ modelDir: 'C:/models-that-do-not-exist', createWorker: create })
  await runner.restart()
  assert.equal(create.workers.length, 0, 'nothing to restart')
  await runner.prepare('embedding', ONNX_BGE)
  assert.equal(runner.getState('embedding', ONNX_BGE).state, 'ready')
  await runner.restart()
  assert.equal(create.workers[0].terminated, true)
  assert.equal(runner.getState('embedding', ONNX_BGE).state, 'missing')
  assert.deepEqual(await runner.embed(ONNX_BGE, ['a'], 'query'), [[1, 0, 0]], 'the next call starts a fresh worker')
  assert.equal(create.workers.length, 2)
  runner.dispose()
})
