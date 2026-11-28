// Copyright (c) 2026 VeilAssist. All rights reserved.
// Settings for a reranker server the user runs themselves (Hugging Face Text Embeddings Inference, Infinity,
// LM Studio / llama.cpp style servers, Cohere or Jina compatible proxies): turning the saved address into a safe
// endpoint, saying where the passages would go (this computer, the local network, the internet), and cleaning every
// value that ends up in a header. Pure functions, no network. Every message is a fixed sentence: the address, host
// and key never appear in one.

const { USER_MESSAGES } = require('./http.cjs')

const FORMATS = Object.freeze(['auto', 'cohere', 'tei'])

const PROBLEMS = Object.freeze({
  missing: 'Enter the server address.',
  invalid: 'That is not a valid server address.',
  scheme: 'Only http and https addresses can be used.',
  credentials: 'Remove the user name and password from the address.',
  query: 'Remove everything after "?" or "#" from the address.',
  blocked: USER_MESSAGES['blocked-address'],
})

const SCOPES = Object.freeze({ computer: 'this-computer', network: 'local-network', internet: 'internet' })

// ---------- address classification ----------

function ipv4Parts(host) {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null
  const parts = host.split('.').map(Number)
  return parts.every((n) => n >= 0 && n <= 255) ? parts : null
}

function scopeOfIpv4([a, b]) {
  if (a === 127) return SCOPES.computer
  if (a === 10) return SCOPES.network
  if (a === 172 && b >= 16 && b <= 31) return SCOPES.network
  if (a === 192 && b === 168) return SCOPES.network
  if (a === 169 && b === 254) return SCOPES.network
  return SCOPES.internet
}

/** The eight 16-bit groups of an IPv6 literal (without brackets, as URL prints it), or null. */
function ipv6Groups(host) {
  if (!/^[0-9a-f:]+$/.test(host)) return null
  const halves = host.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  let groups
  if (halves.length === 1) {
    if (head.length !== 8) return null
    groups = head
  } else {
    const fill = 8 - head.length - tail.length
    if (fill < 1) return null
    groups = [...head, ...new Array(fill).fill('0'), ...tail]
  }
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null
  return groups.map((g) => parseInt(g, 16))
}

function scopeOfIpv6(groups) {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups
  const leadingZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0
  if (leadingZero && g5 === 0 && g6 === 0 && g7 === 1) return SCOPES.computer // ::1
  if (leadingZero && g5 === 0xffff) return scopeOfIpv4([g6 >> 8, g6 & 255, g7 >> 8, g7 & 255]) // ::ffff:a.b.c.d
  if ((g0 & 0xfe00) === 0xfc00) return SCOPES.network // fc00::/7 unique local
  if ((g0 & 0xffc0) === 0xfe80) return SCOPES.network // fe80::/10 link local
  return SCOPES.internet
}

function scopeOfHostname(rawHost) {
  const host = String(rawHost).toLowerCase().replace(/\.$/, '')
  if (host.startsWith('[') && host.endsWith(']')) {
    const groups = ipv6Groups(host.slice(1, -1))
    return groups ? scopeOfIpv6(groups) : SCOPES.internet
  }
  const v4 = ipv4Parts(host)
  if (v4) return scopeOfIpv4(v4)
  if (host === 'localhost' || host.endsWith('.localhost')) return SCOPES.computer
  if (/\.(local|lan|internal)$/.test(host)) return SCOPES.network
  if (!host.includes('.')) return SCOPES.network // a bare name like "nas" or "gpu-box" only resolves on a LAN
  return SCOPES.internet
}

function parseUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    return new URL(raw.trim())
  } catch {
    return null
  }
}

/**
 * Where would passages go if this address were used, and may it be used at all?
 * Only http(s) without credentials; plain http only for this computer or the local network.
 * @returns {{ ok: boolean, error?: string, code?: 'bad-config'|'blocked-address', scope: 'this-computer'|'local-network'|'internet'|null, host: string|null }}
 */
function classifyCustomHost(rawUrl) {
  const refuse = (error, code = 'bad-config', scope = null, host = null) => ({ ok: false, error, code, scope, host })
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return refuse(PROBLEMS.missing)
  const url = parseUrl(rawUrl)
  if (!url) return refuse(PROBLEMS.invalid)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return refuse(PROBLEMS.scheme)
  if (url.username || url.password) return refuse(PROBLEMS.credentials)
  if (!url.hostname) return refuse(PROBLEMS.invalid)
  const scope = scopeOfHostname(url.hostname)
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (url.protocol === 'http:' && scope === SCOPES.internet) return refuse(PROBLEMS.blocked, 'blocked-address', scope, host)
  return { ok: true, scope, host }
}

/**
 * The rerank URL for a saved server address: "/rerank" is appended unless the address already ends with "/rerank" or
 * "/v1/rerank"; trailing slashes are ignored. Addresses with a "?" or "#" part are refused (they could carry secrets
 * and would be sent to the server as is).
 * @returns {{ ok: boolean, endpoint?: string, error?: string, code?: string, scope: string|null, host: string|null }}
 */
function normalizeRerankEndpoint(rawUrl) {
  const checked = classifyCustomHost(rawUrl)
  if (!checked.ok) return checked
  if (/[?#]/.test(rawUrl)) return { ok: false, error: PROBLEMS.query, code: 'bad-config', scope: checked.scope, host: checked.host }
  const url = new URL(rawUrl.trim())
  let pathname = url.pathname.replace(/\/+$/, '')
  if (!/\/(v1\/)?rerank$/i.test(pathname)) pathname = `${pathname}/rerank`
  return { ok: true, endpoint: `${url.protocol}//${url.host}${pathname}`, scope: checked.scope, host: checked.host }
}

// ---------- values that go into headers and bodies ----------

/** Printable ASCII only: a CR, LF or any other control character can never start a new header. */
function sanitizeHeaderValue(value, max = 512) {
  return String(value ?? '')
    .replace(/[^\x20-\x7e]/g, '')
    .trim()
    .slice(0, max)
}

function sanitizeText(value, max = 200) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

function normalizeFormat(value) {
  const f = String(value ?? '').trim().toLowerCase()
  return FORMATS.includes(f) ? f : 'auto'
}

/**
 * Everything the service needs from the five saved settings. `apiKey` is not an enumerable property, so the object
 * can be logged or serialised without the key.
 * @returns {{ configured: boolean, endpoint: string|null, host: string|null, scope: string|null, format: string,
 *   model: string, keyPresent: boolean, problem: string|null, code: string|null }}
 */
function resolveCustomConfig(input) {
  const { url, key, model, format } = input && typeof input === 'object' ? input : {}
  const raw = String(url ?? '').trim()
  const endpoint = normalizeRerankEndpoint(raw)
  const apiKey = sanitizeHeaderValue(String(key ?? '').trim())
  const out = {
    configured: endpoint.ok,
    endpoint: endpoint.ok ? endpoint.endpoint : null,
    host: endpoint.host || null,
    scope: endpoint.scope || null,
    format: normalizeFormat(format),
    model: sanitizeText(model),
    keyPresent: apiKey.length > 0,
    problem: endpoint.ok ? null : raw ? endpoint.error : null,
    code: endpoint.ok ? null : raw ? endpoint.code || 'bad-config' : null,
  }
  Object.defineProperty(out, 'apiKey', { value: apiKey, enumerable: false })
  return out
}

module.exports = {
  FORMATS,
  PROBLEMS,
  SCOPES,
  classifyCustomHost,
  normalizeRerankEndpoint,
  sanitizeHeaderValue,
  sanitizeText,
  normalizeFormat,
  resolveCustomConfig,
}
