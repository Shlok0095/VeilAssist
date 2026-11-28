// Copyright (c) 2026 VeilAssist. All rights reserved.
// One JSON POST with a timeout, an abort signal, a single retry on 429/5xx and errors that carry only fixed
// user-safe sentences. Response bodies and thrown messages are never copied into an error, so an API key
// (or anything a provider echoes back) cannot leak through error text.

const { DEFAULT_TIMEOUT_MS, MAX_PASSAGE_CHARS } = require('./constants.cjs')

const USER_MESSAGES = Object.freeze({
  auth: 'The key was rejected',
  model: 'That model is not available',
  timeout: 'The provider took too long',
  network: 'Could not reach the provider',
  'rate-limit': 'The provider is busy right now',
  server: 'The provider had a problem',
  'bad-request': 'The provider could not process the request',
  'bad-response': 'The provider sent an unexpected reply',
  'no-key': 'No key is saved for this provider',
  // on-device models
  download: 'Could not download the model. Check your connection.',
  load: 'Could not load the model on this device.',
  inference: 'The on-device model could not run.',
  warming: 'The on-device model is still getting ready',
  busy: 'That model is being downloaded right now.',
  // custom reranker server
  'bad-config': 'The server address is not set or cannot be used',
  'blocked-address': 'Plain http is only allowed for this computer or your local network. Use https for other servers.',
  redirect: 'The server tried to redirect the request, which is not allowed',
  'bad-scores': 'The server answered but the scores look wrong.',
  unknown: 'Ranking failed unexpectedly',
})

class RetrievalError extends Error {
  /** @param {keyof typeof USER_MESSAGES} code */
  constructor(code, status = 0) {
    const known = Object.prototype.hasOwnProperty.call(USER_MESSAGES, code) ? code : 'unknown'
    super(USER_MESSAGES[known])
    this.name = 'RetrievalError'
    this.code = known
    this.status = Number.isFinite(status) ? status : 0
  }
}

function toRetrievalError(err) {
  return err instanceof RetrievalError ? err : new RetrievalError('unknown')
}

function statusToCode(status) {
  if (status === 401 || status === 403) return 'auth'
  if (status === 404 || status === 410) return 'model'
  if (status === 429) return 'rate-limit'
  if (status >= 500) return 'server'
  return 'bad-request'
}

function isRetryable(err) {
  return err instanceof RetrievalError && (err.code === 'rate-limit' || err.code === 'server')
}

function clipText(value, max = MAX_PASSAGE_CHARS) {
  const text = String(value ?? '')
  const clipped = text.length > max ? text.slice(0, max) : text
  return clipped.trim() ? clipped : ' '
}

function bearerHeaders(apiKey) {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Authorization: `Bearer ${String(apiKey || '').trim()}`,
  }
}

function pause(ms, signal, sleep) {
  if (signal && signal.aborted) return Promise.reject(new RetrievalError('timeout'))
  if (typeof sleep === 'function') return Promise.resolve(sleep(ms))
  return new Promise((resolve, reject) => {
    let onAbort = null
    const timer = setTimeout(() => {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort)
      resolve()
    }, Math.max(0, ms))
    if (signal) {
      onAbort = () => {
        clearTimeout(timer)
        reject(new RetrievalError('timeout'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
  })
}

async function readJson(res) {
  try {
    if (typeof res.json === 'function') return await res.json()
    return JSON.parse(await res.text())
  } catch {
    throw new RetrievalError('bad-response')
  }
}

async function requestOnce({ url, headers, payload, doFetch, signal, timeoutMs }) {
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
      res = await Promise.race([doFetch(url, { method: 'POST', headers, body: payload, signal: ctl.signal }), abortPromise])
    } catch (err) {
      if (err instanceof RetrievalError) throw err
      if (ctl.signal.aborted) throw new RetrievalError('timeout')
      throw new RetrievalError('network')
    }
    const status = Number(res && res.status)
    const ok = Number.isFinite(status) ? status >= 200 && status < 300 : Boolean(res && res.ok)
    if (!ok) throw new RetrievalError(statusToCode(status), status)
    return await Promise.race([readJson(res), abortPromise])
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onParentAbort)
    ctl.abort() // releases the connection and any body still being read
  }
}

/**
 * POST JSON and return the parsed body. Retries once (jittered) on 429 and 5xx, never on 4xx auth/model errors.
 * @returns {Promise<any>}
 * @throws {RetrievalError}
 */
async function postJson({ url, headers, body, fetchImpl, signal, timeoutMs = DEFAULT_TIMEOUT_MS, retries = 1, retryDelayMs, sleep } = {}) {
  const doFetch = fetchImpl || globalThis.fetch
  if (typeof doFetch !== 'function') throw new RetrievalError('network')
  const payload = JSON.stringify(body)
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await requestOnce({ url, headers, payload, doFetch, signal, timeoutMs })
    } catch (err) {
      const e = toRetrievalError(err)
      if (!isRetryable(e) || attempt >= retries || (signal && signal.aborted)) throw e
      const delay =
        typeof retryDelayMs === 'function'
          ? retryDelayMs(attempt)
          : Number.isFinite(retryDelayMs)
            ? retryDelayMs
            : 150 + Math.random() * 250
      await pause(delay, signal, sleep)
    }
  }
}

/** Float32 vectors from an OpenAI-style `{ data: [{ index, embedding }] }` body, in input order. */
function parseEmbeddingData(json, count) {
  const rows = json && Array.isArray(json.data) ? json.data : null
  if (!rows || rows.length !== count) throw new RetrievalError('bad-response')
  const ordered = new Array(count)
  rows.forEach((row, position) => {
    const index = row && Number.isInteger(row.index) ? row.index : position
    if (index < 0 || index >= count || ordered[index]) throw new RetrievalError('bad-response')
    const vector = row && row.embedding
    if (!Array.isArray(vector) || vector.length === 0) throw new RetrievalError('bad-response')
    const out = new Float32Array(vector.length)
    for (let i = 0; i < vector.length; i += 1) {
      const n = vector[i]
      if (typeof n !== 'number' || !Number.isFinite(n)) throw new RetrievalError('bad-response')
      out[i] = n
    }
    ordered[index] = out
  })
  const width = ordered[0].length
  for (const vector of ordered) {
    if (!vector || vector.length !== width) throw new RetrievalError('bad-response')
  }
  return ordered
}

/** Rows like `{ index, <scoreKey> }` as `[{ index, score }]`, best first. Invalid rows are skipped. */
function parseRankedRows(rows, count, scoreKey) {
  if (!Array.isArray(rows)) throw new RetrievalError('bad-response')
  const out = []
  const seen = new Set()
  for (const row of rows) {
    if (!row || !Number.isInteger(row.index) || row.index < 0 || row.index >= count || seen.has(row.index)) continue
    const score = Number(row[scoreKey])
    if (!Number.isFinite(score)) continue
    seen.add(row.index)
    out.push({ index: row.index, score })
  }
  if (!out.length) throw new RetrievalError('bad-response')
  return out.sort((a, b) => b.score - a.score || a.index - b.index)
}

module.exports = {
  USER_MESSAGES,
  RetrievalError,
  toRetrievalError,
  statusToCode,
  clipText,
  bearerHeaders,
  postJson,
  parseEmbeddingData,
  parseRankedRows,
}
