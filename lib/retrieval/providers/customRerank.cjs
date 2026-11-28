// Copyright (c) 2026 VeilAssist. All rights reserved.
// Reranking through a server the user runs (or trusts) themselves. Two request shapes are spoken:
//   cohere  POST <base>/rerank  { model?, query, documents, top_n, return_documents:false }
//                               -> { results: [{ index, relevance_score | score }] }
//           (Cohere, Jina, Infinity, LM Studio / llama.cpp, most proxies)
//   tei     POST <base>/rerank  { query, texts, raw_scores:false, return_text:false }
//                               -> [{ index, score }]
//           (Hugging Face Text Embeddings Inference)
// "auto" starts with cohere and tries tei once when the server answers 400, 404, 405 or 422. Both reply shapes are
// accepted in every format, but a reply that does not score every passage exactly once is rejected.
//
// The request is deliberately boxed in: redirects are never followed (the key must go to the address the user
// typed, nowhere else), the reply is capped, passages are capped in number and length, and the optional bearer key
// is only ever placed in the Authorization header. Errors are the fixed RetrievalError sentences.

const C = require('../constants.cjs')
const { RetrievalError, clipText } = require('../http.cjs')
const { sanitizeHeaderValue } = require('../customReranker.cjs')

const MAX_DOCUMENTS = C.RERANK_CANDIDATES_CUSTOM
const MAX_DOC_CHARS = C.CUSTOM_RERANK_DOC_CHARS
const MAX_QUERY_CHARS = 1000
const MAX_RESPONSE_BYTES = C.CUSTOM_RERANK_MAX_RESPONSE_BYTES
// Statuses that mean "this server does not understand that request shape" rather than "the request failed".
const SHAPE_REJECTED = new Set([400, 404, 405, 422])

const id = 'custom'
const label = 'Custom server'

/** @returns {{ url: string, headers: object, body: object, count: number }} */
function buildRequest({ endpoint, format, model, query, documents, apiKey }) {
  const docs = (Array.isArray(documents) ? documents : []).slice(0, MAX_DOCUMENTS).map((d) => clipText(d, MAX_DOC_CHARS))
  const text = String(query ?? '').slice(0, MAX_QUERY_CHARS)
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' }
  const key = sanitizeHeaderValue(apiKey)
  if (key) headers.Authorization = `Bearer ${key}`
  let body
  if (format === 'tei') {
    body = { query: text, texts: docs, raw_scores: false, return_text: false }
  } else {
    body = {}
    const name = String(model ?? '').trim()
    if (name) body.model = name
    Object.assign(body, { query: text, documents: docs, top_n: docs.length, return_documents: false })
  }
  return { url: endpoint, headers, body, count: docs.length }
}

/**
 * Scores from either reply shape, best first. Accepts a top-level array or an object with `results` (or `data`), and
 * `relevance_score` or `score` per row. Every passage 0..count-1 must be scored exactly once.
 * @returns {{ index: number, score: number }[]}
 */
function parseResponse(json, count) {
  const rows = Array.isArray(json) ? json : json && typeof json === 'object' ? json.results || json.data : null
  if (!Array.isArray(rows) || rows.length !== count) throw new RetrievalError('bad-response')
  const seen = new Set()
  const out = []
  for (const row of rows) {
    if (!row || typeof row !== 'object' || !Number.isInteger(row.index) || row.index < 0 || row.index >= count || seen.has(row.index)) {
      throw new RetrievalError('bad-response')
    }
    const score = typeof row.relevance_score === 'number' ? row.relevance_score : row.score
    if (typeof score !== 'number' || !Number.isFinite(score)) throw new RetrievalError('bad-response')
    seen.add(row.index)
    out.push({ index: row.index, score })
  }
  return out.sort((a, b) => b.score - a.score || a.index - b.index)
}

async function readLimitedJson(res) {
  const declared = Number(res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : NaN)
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw new RetrievalError('bad-response')
  let text
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader()
    const chunks = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > MAX_RESPONSE_BYTES) {
        reader.cancel().catch(() => {})
        throw new RetrievalError('bad-response')
      }
      chunks.push(value)
    }
    text = Buffer.concat(chunks).toString('utf8')
  } else if (typeof res.text === 'function') {
    text = await res.text()
    if (text.length > MAX_RESPONSE_BYTES) throw new RetrievalError('bad-response')
  } else if (typeof res.json === 'function') {
    return res.json()
  } else {
    throw new RetrievalError('bad-response')
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new RetrievalError('bad-response')
  }
}

/** One POST: no redirects, size-capped reply, aborts on timeout or when the caller's signal fires. */
async function post({ request, fetchImpl, signal, timeoutMs }) {
  const doFetch = fetchImpl || globalThis.fetch
  if (typeof doFetch !== 'function') throw new RetrievalError('network')
  if (signal && signal.aborted) throw new RetrievalError('timeout')
  const ctl = new AbortController()
  const abortPromise = new Promise((_, reject) => {
    ctl.signal.addEventListener('abort', () => reject(new RetrievalError('timeout')), { once: true })
  })
  abortPromise.catch(() => {})
  const timer = setTimeout(() => ctl.abort(), Math.max(1, timeoutMs))
  const onParentAbort = () => ctl.abort()
  if (signal) signal.addEventListener('abort', onParentAbort, { once: true })
  try {
    let res
    try {
      res = await Promise.race([
        doFetch(request.url, { method: 'POST', headers: request.headers, body: JSON.stringify(request.body), redirect: 'manual', signal: ctl.signal }),
        abortPromise,
      ])
    } catch (err) {
      if (err instanceof RetrievalError) throw err
      throw new RetrievalError(ctl.signal.aborted ? 'timeout' : 'network')
    }
    const status = Number(res && res.status)
    if (res.type === 'opaqueredirect' || (status >= 300 && status < 400)) throw new RetrievalError('redirect', status) // redirect-rule
    if (!(status >= 200 && status < 300)) {
      // A 404 here means the address (or its /rerank path) is wrong, not that a model is missing.
      const code = status === 401 || status === 403 ? 'auth' : status === 429 ? 'rate-limit' : status >= 500 ? 'server' : 'bad-request'
      throw new RetrievalError(code, status)
    }
    return await Promise.race([readLimitedJson(res), abortPromise])
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onParentAbort)
    ctl.abort() // releases the connection and any body still being read
  }
}

async function attempt(format, { endpoint, apiKey, model, query, documents, fetchImpl, signal, timeoutMs }) {
  const request = buildRequest({ endpoint, format, model, query, documents, apiKey })
  const json = await post({ request, fetchImpl, signal, timeoutMs })
  return { ranked: parseResponse(json, request.count), format, count: request.count }
}

/**
 * Score `documents` (at most 12 are sent, each cut to 1500 characters) against `query`.
 * @param {{ endpoint: string, apiKey?: string, model?: string, format?: 'auto'|'cohere'|'tei', hint?: string|null,
 *   query: string, documents: string[], fetchImpl?: typeof fetch, signal?: AbortSignal, timeoutMs?: number }} args
 *   `hint` is the format that worked last time (used first when format is 'auto').
 * @returns {Promise<{ ranked: { index: number, score: number }[], format: 'cohere'|'tei', count: number }>}
 */
async function rerank(args) {
  const timeoutMs = Number.isFinite(args.timeoutMs) ? args.timeoutMs : C.STAGE_TIMEOUT_MS.customReranker
  const format = args.format === 'cohere' || args.format === 'tei' ? args.format : 'auto'
  if (format !== 'auto') return attempt(format, { ...args, timeoutMs })
  const first = args.hint === 'tei' ? 'tei' : 'cohere'
  const second = first === 'cohere' ? 'tei' : 'cohere'
  const deadline = Date.now() + timeoutMs
  try {
    return await attempt(first, { ...args, timeoutMs })
  } catch (err) {
    if (!(err instanceof RetrievalError) || !SHAPE_REJECTED.has(err.status)) throw err
    return attempt(second, { ...args, timeoutMs: Math.max(1, deadline - Date.now()) })
  }
}

module.exports = {
  id,
  label,
  MAX_DOCUMENTS,
  MAX_DOC_CHARS,
  MAX_RESPONSE_BYTES,
  buildRequest,
  parseResponse,
  rerank,
}
