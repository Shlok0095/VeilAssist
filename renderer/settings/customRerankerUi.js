// Copyright (c) 2026 VeilAssist. All rights reserved.
// Pure helpers behind the "Your own rerank server" card on the Retrieval tab (no React, so Node tests can load it).
// classifyServerAddress mirrors lib/retrieval/customReranker.cjs (classifyCustomHost + the "?" and "#" rule of
// normalizeRerankEndpoint) so the card can say, while the user types, where passages would go and whether the address
// is refused. It is only instant feedback: the service re-checks every saved address and stays the authority. A test
// compares this file with the service on a long list of addresses, so the two cannot drift apart unnoticed.

/** The sentences the service answers with for a bad address (same words as lib/retrieval/customReranker.cjs). */
export const ADDRESS_PROBLEMS = Object.freeze({
  missing: 'Enter the server address.',
  invalid: 'That is not a valid server address.',
  scheme: 'Only http and https addresses can be used.',
  credentials: 'Remove the user name and password from the address.',
  query: 'Remove everything after "?" or "#" from the address.',
  blocked: 'Plain http is only allowed for this computer or your local network. Use https for other servers.',
})

export const SCOPES = Object.freeze({ computer: 'this-computer', network: 'local-network', internet: 'internet' })

/** The request formats, in the order of the select. `auto` is what to leave unless the test fails. */
export const FORMAT_OPTIONS = Object.freeze([
  { id: 'auto', label: 'Auto (recommended)' },
  { id: 'cohere', label: 'Cohere style (Jina, Infinity)' },
  { id: 'tei', label: 'TEI (Hugging Face)' },
])

/** The default of each custom setting; mirrors lib/store.js and SETTINGS_DEFAULTS. */
export const CUSTOM_DEFAULTS = Object.freeze({ customRerankerUrl: '', customRerankerModel: '', customRerankerFormat: 'auto' })

export const TEI_DOCS_URL = 'https://github.com/huggingface/text-embeddings-inference'

export function normalizeFormat(value) {
  const f = String(value ?? '').trim().toLowerCase()
  return FORMAT_OPTIONS.some((o) => o.id === f) ? f : 'auto'
}

export function formatLabel(id) {
  return (FORMAT_OPTIONS.find((o) => o.id === normalizeFormat(id)) || FORMAT_OPTIONS[0]).label
}

// ── address classification ────────────────────────────────────────────────────────────────────────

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
 * Where would passages go if this address were saved, and may it be used at all?
 * @returns {{ ok: boolean, error?: string, scope: 'this-computer'|'local-network'|'internet'|null, host: string|null }}
 */
export function classifyServerAddress(rawUrl) {
  const refuse = (error, scope = null, host = null) => ({ ok: false, error, scope, host })
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return refuse(ADDRESS_PROBLEMS.missing)
  const url = parseUrl(rawUrl)
  if (!url) return refuse(ADDRESS_PROBLEMS.invalid)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return refuse(ADDRESS_PROBLEMS.scheme)
  if (url.username || url.password) return refuse(ADDRESS_PROBLEMS.credentials)
  if (!url.hostname) return refuse(ADDRESS_PROBLEMS.invalid)
  const scope = scopeOfHostname(url.hostname)
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (url.protocol === 'http:' && scope === SCOPES.internet) return refuse(ADDRESS_PROBLEMS.blocked, scope, host)
  if (/[?#]/.test(rawUrl)) return refuse(ADDRESS_PROBLEMS.query, scope, host)
  return { ok: true, scope, host }
}

/**
 * The "Where passages go" line for the address as typed:
 * { kind: 'empty' | 'computer' | 'network' | 'internet' | 'refused', text, host, warn }.
 * `warn` is true when the line must stand out (the internet, or a refused address); its words carry the warning, the
 * colour only backs them up.
 */
export function describeWhere(rawUrl) {
  if (!String(rawUrl ?? '').trim()) {
    return { kind: 'empty', text: 'Enter the server address to see where passages would go.', host: '', warn: false }
  }
  const check = classifyServerAddress(rawUrl)
  if (!check.ok) return { kind: 'refused', text: check.error, host: '', warn: true }
  if (check.scope === SCOPES.computer) return { kind: 'computer', text: 'This computer', host: check.host, warn: false }
  if (check.scope === SCOPES.network) return { kind: 'network', text: 'Your local network', host: check.host, warn: false }
  return {
    kind: 'internet',
    text: 'The internet: passages from your resume and documents are sent to this address',
    host: check.host,
    warn: true,
  }
}

// ── the Test button ───────────────────────────────────────────────────────────────────────────────

/**
 * The fixed sentences the retrieval service answers a failed test with (lib/retrieval/http.cjs), in words about the
 * user's own server. Anything else becomes `fallback`, so a raw reply, a status code or an address never reaches the
 * screen.
 */
const SERVER_ERRORS = [
  ['The key was rejected', 'The server did not accept the key. Check it and try again.'],
  ['That model is not available', 'The server does not have that model. Check the model name.'],
  ['The provider took too long', 'The server took too long to answer. Try again.'],
  ['Could not reach the provider', 'Could not reach the server. Check the address and that it is running.'],
  ['The provider is busy right now', 'The server is busy right now. Try again in a moment.'],
  ['The provider had a problem', 'The server had a problem. Try again later.'],
  ['The provider could not process the request', 'The server could not process the request. Try another request format.'],
  ['The provider sent an unexpected reply', 'The server sent a reply that is not a rerank result. Check the address and the request format.'],
  ['The server address is not set or cannot be used', 'Enter a server address that can be used.'],
  ['The server tried to redirect the request, which is not allowed', 'The server tried to redirect the request, which is not allowed. Use its final address.'],
  ['The server answered but the scores look wrong.', 'The server answered but the scores look wrong. Check the model and the request format.'],
  ['Ranking failed unexpectedly', 'The test failed unexpectedly. Try again.'],
]

export function friendlyServerError(message, fallback = 'The test did not pass. Check the address and try again.') {
  const raw = String(message ?? '').trim()
  if (!raw) return fallback
  const known = SERVER_ERRORS.find(([from]) => from === raw)
  if (known) return known[1]
  if (Object.values(ADDRESS_PROBLEMS).includes(raw)) return raw
  return fallback
}

/** "59 ms" / "1.2 s" (the same words as the other Test results on the page). */
function latencyText(ms) {
  const n = Number(ms)
  if (ms == null || ms === '' || !Number.isFinite(n) || n < 0) return ''
  if (n >= 10000) return `${Math.round(n / 1000)} s`
  if (n >= 1000) return `${(n / 1000).toFixed(1)} s`
  return `${Math.round(n)} ms`
}

/**
 * What a finished Test shows: { state: 'ok' | 'error', text }. Success reads "Works (cohere format) · 59 ms"; the
 * service's own detail is used only when it has exactly that shape.
 */
export function describeServerTest(result) {
  if (!result || typeof result !== 'object') return { state: 'error', text: 'Not available right now.' }
  if (result.ok === true) {
    const shaped = /^Works \((auto|cohere|tei) format\)$/.test(String(result.detail || ''))
    const base = shaped ? String(result.detail) : 'Works'
    const ms = latencyText(result.latencyMs)
    return { state: 'ok', text: ms ? `${base} · ${ms}` : base }
  }
  return { state: 'error', text: friendlyServerError(result.error) }
}

/** The line about the last Test the service remembers for the saved address: { ok, text } or null. */
export function describeLastServerTest(lastTest, now = Date.now()) {
  if (!lastTest || typeof lastTest !== 'object' || typeof lastTest.ok !== 'boolean') return null
  const ms = latencyText(lastTest.latencyMs)
  const when = Number(lastTest.at) > 0 ? relativeAgo(lastTest.at, now) : ''
  if (lastTest.ok) {
    const format = /^(cohere|tei)$/.test(String(lastTest.format)) ? ` (${lastTest.format} format)` : ''
    return { ok: true, text: ['Last test passed' + format, ms, when].filter(Boolean).join(' · ') }
  }
  return { ok: false, text: ['Last test did not pass', when].filter(Boolean).join(' · ') }
}

function relativeAgo(at, now) {
  const diff = Math.max(0, now - Number(at))
  const min = Math.floor(diff / 60000)
  if (diff < 45000) return 'just now'
  if (min < 60) return `${Math.max(1, min)} ${min <= 1 ? 'minute' : 'minutes'} ago`
  const hours = Math.floor(min / 60)
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
  return 'earlier'
}

/**
 * The note when the server is chosen but cannot be used. `custom` is status.custom from retrieval:get-status.
 * '' when there is nothing to say.
 */
export function describeSelectedProblem(custom) {
  if (!custom || custom.selected !== true || !custom.problem) return ''
  return `${friendlyServerError(custom.problem, 'The saved address cannot be used.')} Until this works, passages are ranked by keywords on this device.`
}
