// Copyright (c) 2026 VeilAssist. All rights reserved.
// One HTTP call with the safety rules every connector shares:
//   - only the provider's own host(s) are contacted (checked on every request, not just at save time)
//   - redirects are never followed, so a token can not be forwarded to another site (a 3xx is an error)
//   - a hard timeout covers connecting AND reading the body
//   - errors carry only fixed user-safe sentences; response bodies, URLs and secrets are never copied into them
//   - header values are stripped of control characters so nothing can inject extra headers
// Nothing here logs.

const MAX_RESPONSE_BYTES = 1024 * 1024

const MESSAGES = Object.freeze({
  auth: 'The token was rejected. Check it and try again.',
  permission: 'The token is missing a permission this action needs.',
  'not-found': 'Not found. Check the page or contact.',
  'rate-limit': 'The service is rate limiting requests. Try again in a minute.',
  network: 'Could not reach the service. Check your connection.',
  timeout: 'The service took too long to answer. Try again.',
  server: 'The service had a problem on its side. Try again in a minute.',
  'bad-response': 'Unexpected reply from the service.',
  'bad-request': 'The service did not accept this content.',
  'no-contact': 'No contact with that email was found.',
  // local conditions
  'not-configured': 'Set this connector up first.',
  'bad-config': 'The saved details are not valid. Save them again.',
  'no-session': 'Pick a meeting to send first.',
  'no-recipient': 'Add at least one email address.',
  'bad-email': 'One of the email addresses is not valid.',
  'unknown-connector': 'That connector does not exist.',
  'no-store': 'Saving is not available right now.',
  busy: 'A send to this connector is already in progress.',
  unknown: 'Something went wrong. Nothing was sent.',
  // provider specific wording
  'slack-gone': 'That Slack webhook is no longer active. Create a new one in Slack and save it here.',
  'slack-rejected': 'Slack did not accept this message.',
  'notion-not-found': 'Not found. Check the page, and make sure it is shared with your Notion integration.',
  'google-not-connected': 'Connect Google first (Settings, Meetings)',
  'google-permission': 'Google has not allowed drafts yet. Reconnect Google and allow Gmail drafts.',
  'webhook-not-found': 'The webhook address was not found. Check the URL.',
  'webhook-rejected': 'The receiver rejected the message. Check the URL and your signing secret.',
  'nothing-to-send': 'There is nothing to send for this meeting.',
})

class ConnectorError extends Error {
  /** @param {keyof typeof MESSAGES} code */
  constructor(code) {
    const known = Object.prototype.hasOwnProperty.call(MESSAGES, code) ? code : 'unknown'
    super(MESSAGES[known])
    this.name = 'ConnectorError'
    this.code = known
  }
}

/** Any thrown value as a ConnectorError, so its original message can never reach the user. */
function toConnectorError(err) {
  return err instanceof ConnectorError ? err : new ConnectorError('unknown')
}

function statusToCode(status) {
  if (status === 401) return 'auth'
  if (status === 403) return 'permission'
  if (status === 404 || status === 410) return 'not-found'
  if (status === 408) return 'timeout'
  if (status === 429) return 'rate-limit'
  if (status >= 500) return 'server'
  if (status === 409) return 'server'
  if (status >= 300 && status < 400) return 'bad-response'
  if (status >= 400) return 'bad-request'
  return 'bad-response'
}

/** Strip every control character (CR, LF, NUL, ...) from something that will be placed in a header. */
function cleanHeaderValue(value) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
}

function hasControlChars(value) {
  return /[\u0000-\u001f\u007f]/.test(String(value == null ? '' : value))
}

function cleanHeaders(headers) {
  const out = {}
  for (const [name, value] of Object.entries(headers || {})) {
    if (!/^[A-Za-z0-9-]+$/.test(name)) throw new ConnectorError('bad-config')
    if (value == null) continue
    out[name] = cleanHeaderValue(value)
  }
  return out
}

function normalizeHost(host) {
  return String(host || '').toLowerCase()
}

/**
 * Checks a URL before any request is made. HTTPS only, unless `allowHttp` is set (used for a loopback webhook
 * and for the local test servers). Credentials in the URL are never allowed.
 * @returns {URL}
 */
function assertAllowedUrl(rawUrl, { allowedHosts, allowHttp = false }) {
  let url
  try {
    url = new URL(String(rawUrl))
  } catch {
    throw new ConnectorError('bad-config')
  }
  const protocolOk = url.protocol === 'https:' || (allowHttp && url.protocol === 'http:')
  if (!protocolOk) throw new ConnectorError('bad-config')
  if (url.username || url.password) throw new ConnectorError('bad-config')
  const allowed = (allowedHosts || []).map(normalizeHost)
  // `url.host` includes a non-default port, so "api.notion.com:8443" does not match "api.notion.com".
  if (!allowed.includes(normalizeHost(url.host))) throw new ConnectorError('bad-config')
  return url
}

async function readText(res, signal) {
  const body = res && res.body
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader()
    const chunks = []
    let total = 0
    for (;;) {
      if (signal && signal.aborted) {
        try {
          await reader.cancel()
        } catch {
          /* already closed */
        }
        throw new ConnectorError('timeout')
      }
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_RESPONSE_BYTES) {
        try {
          await reader.cancel()
        } catch {
          /* already closed */
        }
        throw new ConnectorError('bad-response')
      }
      chunks.push(Buffer.from(value))
    }
    return Buffer.concat(chunks).toString('utf8')
  }
  const text = typeof res.text === 'function' ? await res.text() : ''
  if (text.length > MAX_RESPONSE_BYTES) throw new ConnectorError('bad-response')
  return text
}

/**
 * Perform one request. Resolves { status, ok, text } for any non-redirect HTTP status (the caller maps the status
 * to a message). Rejects with a ConnectorError for network failure, timeout, redirect, oversize reply or a refused URL.
 * @param {{ fetch: typeof fetch, url: string, method?: string, headers?: Record<string, string>, body?: string,
 *   timeoutMs?: number, allowedHosts: string[], allowHttp?: boolean }} opts
 */
async function request(opts) {
  const { fetch: doFetch, url: rawUrl, method = 'GET', headers, body, timeoutMs = 15000, allowedHosts, allowHttp } = opts
  if (typeof doFetch !== 'function') throw new ConnectorError('network')
  const url = assertAllowedUrl(rawUrl, { allowedHosts, allowHttp })
  const safeHeaders = cleanHeaders(headers)
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), Math.max(1, Number(timeoutMs) || 15000))
  try {
    let res
    try {
      res = await doFetch(url.toString(), { method, headers: safeHeaders, body, redirect: 'manual', signal: ctl.signal })
    } catch (err) {
      if (err instanceof ConnectorError) throw err
      throw new ConnectorError(ctl.signal.aborted ? 'timeout' : 'network')
    }
    const status = Number(res && res.status)
    if (!Number.isFinite(status) || status < 100) {
      // A browser-style "opaque redirect" has status 0; anything unreadable is treated as a bad reply.
      throw new ConnectorError('bad-response')
    }
    if (status >= 300 && status < 400) {
      try {
        if (res.body && typeof res.body.cancel === 'function') await res.body.cancel()
      } catch {
        /* nothing to release */
      }
      throw new ConnectorError('bad-response')
    }
    let text
    try {
      text = await readText(res, ctl.signal)
    } catch (err) {
      if (err instanceof ConnectorError) throw err
      throw new ConnectorError(ctl.signal.aborted ? 'timeout' : 'network')
    }
    return { status, ok: status >= 200 && status < 300, text }
  } finally {
    clearTimeout(timer)
    ctl.abort() // releases the socket; the body has already been read or abandoned
  }
}

/** JSON body of a response, or a fixed "unexpected reply" error. */
function parseJson(text) {
  try {
    const value = JSON.parse(text)
    if (value === null || typeof value !== 'object') throw new Error('shape')
    return value
  } catch {
    throw new ConnectorError('bad-response')
  }
}

/** Throw the fixed sentence for a non-2xx status. `overrides` maps a status to a MESSAGES code. */
function throwForStatus(res, overrides = {}) {
  if (res.ok) return
  const code = overrides[res.status] || statusToCode(res.status)
  throw new ConnectorError(code)
}

/** A request path with each id segment encoded. */
function encodePathSegment(value) {
  return encodeURIComponent(String(value))
}

module.exports = {
  MESSAGES,
  MAX_RESPONSE_BYTES,
  ConnectorError,
  toConnectorError,
  statusToCode,
  cleanHeaderValue,
  hasControlChars,
  assertAllowedUrl,
  request,
  parseJson,
  throwForStatus,
  encodePathSegment,
}
