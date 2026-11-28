// Copyright (c) 2026 VeilAssist. All rights reserved.
// Input checks for connector settings and recipient lists. Each check returns a plain result and never throws.

const { hasControlChars } = require('./http.cjs')

const MAX_RECIPIENTS = 20
const MAX_FIELD_CHARS = 2000

const EMAIL_RE =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{1,59})$/

function str(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** A conservative address check: ASCII, one @, no spaces, quotes, commas, angle brackets or line breaks. */
function isValidEmail(value) {
  const email = typeof value === 'string' ? value.trim() : ''
  if (!email || email.length > 254) return false
  if (!EMAIL_RE.test(email)) return false
  const local = email.slice(0, email.lastIndexOf('@'))
  if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false
  return true
}

/**
 * Turn a list (or a comma, semicolon, space or newline separated string) of addresses into a clean list.
 * Accepts "Name <a@b.com>". Lower-cases, removes duplicates, and keeps at most `max`.
 * @returns {{ emails: string[], invalid: boolean, truncated: boolean }}
 */
function normalizeRecipients(input, { max = MAX_RECIPIENTS } = {}) {
  let parts = []
  if (Array.isArray(input)) parts = input
  else if (typeof input === 'string') parts = input.split(/[,;\s]+/)
  const seen = new Set()
  const emails = []
  let invalid = false
  for (const raw of parts) {
    let text = typeof raw === 'string' ? raw.trim() : ''
    if (!text) continue
    const angle = text.match(/<([^<>]+)>\s*$/)
    if (angle) text = angle[1].trim()
    if (!isValidEmail(text)) {
      invalid = true
      continue
    }
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    emails.push(key)
  }
  const truncated = emails.length > max
  return { emails: truncated ? emails.slice(0, max) : emails, invalid, truncated }
}

/** True for a plain token: no spaces or control characters, url-safe characters only, at least `min` long. */
function looksLikeToken(value, min = 20) {
  const text = typeof value === 'string' ? value : ''
  return text.length >= min && text.length <= 512 && /^[A-Za-z0-9._~+/=-]+$/.test(text)
}

// ---------------------------------------------------------------------------------------------------------
// per connector
// ---------------------------------------------------------------------------------------------------------

function validateSlack(fields) {
  const raw = str(fields && fields.webhookUrl)
  if (!raw) return { ok: false, error: 'Paste your Slack webhook URL.' }
  if (raw.length > MAX_FIELD_CHARS || hasControlChars(raw)) return { ok: false, error: 'That is not a valid Slack webhook URL.' }
  let url
  try {
    url = new URL(raw)
  } catch {
    return { ok: false, error: 'That is not a valid Slack webhook URL.' }
  }
  const segments = url.pathname.split('/').filter(Boolean)
  const good =
    url.protocol === 'https:' &&
    url.hostname === 'hooks.slack.com' &&
    !url.port &&
    !url.username &&
    !url.password &&
    segments.length === 4 &&
    segments[0] === 'services' &&
    segments.slice(1).every((s) => /^[A-Za-z0-9_-]{3,}$/.test(s))
  if (!good) {
    return { ok: false, error: 'A Slack webhook starts with https://hooks.slack.com/services/ and has three parts after it.' }
  }
  return { ok: true, value: { webhookUrl: `https://hooks.slack.com${url.pathname}` } }
}

/**
 * The 32-hex id inside a Notion page link or id. Accepts a bare id (with or without dashes) or a notion.so /
 * notion.site link whose path ends in the id. Returns null when none is found.
 */
function parseNotionPageId(input) {
  let text = str(input)
  if (!text || text.length > MAX_FIELD_CHARS || hasControlChars(text)) return null
  const compact = text.replace(/-/g, '')
  const dashed = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (/^[0-9a-f]{32}$/i.test(text) || dashed.test(text)) return compact.toLowerCase()
  if (/^(www\.)?notion\.so\//i.test(text)) text = `https://${text}`
  let url
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  const host = url.hostname.toLowerCase()
  const hostOk = host === 'notion.so' || host.endsWith('.notion.so') || host.endsWith('.notion.site')
  if (!hostOk) return null
  let path = url.pathname
  try {
    path = decodeURIComponent(path)
  } catch {
    /* keep the raw path */
  }
  path = path.replace(/\/+$/, '')
  const plain = path.match(/([0-9a-f]{32})$/i)
  if (plain) return plain[1].toLowerCase()
  const withDashes = path.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i)
  if (withDashes) return withDashes[1].replace(/-/g, '').toLowerCase()
  return null
}

function validateNotion(fields) {
  const token = str(fields && fields.token)
  if (!token) return { ok: false, error: 'Paste your Notion integration token.' }
  if (!looksLikeToken(token, 20)) return { ok: false, error: 'That does not look like a Notion token. Copy it again from your integration.' }
  const parentRaw = str(fields && fields.parentPage)
  if (!parentRaw) return { ok: false, error: 'Paste the link of the Notion page that should hold your recaps.' }
  const pageId = parseNotionPageId(parentRaw)
  if (!pageId) return { ok: false, error: 'Could not find a page id in that link. Copy the page link from Notion (Share, Copy link).' }
  return { ok: true, value: { token, parentPage: pageId } }
}

function validateHubspot(fields) {
  const token = str(fields && fields.token)
  if (!token) return { ok: false, error: 'Paste your HubSpot private app token.' }
  if (!looksLikeToken(token, 20)) return { ok: false, error: 'That does not look like a HubSpot private app token. It usually starts with pat-.' }
  return { ok: true, value: { token } }
}

function validateAffinity(fields) {
  const apiKey = str(fields && fields.apiKey)
  if (!apiKey) return { ok: false, error: 'Paste your Affinity API key.' }
  if (apiKey.length > 512 || /[\s\u0000-\u001f\u007f]/.test(apiKey)) {
    return { ok: false, error: 'That does not look like an Affinity API key. Copy it again.' }
  }
  return { ok: true, value: { apiKey } }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

function ipv4Parts(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!m) return null
  const parts = m.slice(1).map(Number)
  return parts.every((p) => p <= 255) ? parts : null
}

function isPrivateIpv4([a, b]) {
  return (
    a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
  )
}

/**
 * True for anything that is not on the public internet: loopback, RFC1918, link-local (cloud metadata at
 * 169.254.169.254), CGNAT, multicast, IPv6 unique-local / link-local / IPv4-mapped, single-label names and
 * .local / .internal / .lan / .home.arpa. Same rules as Natively's webhook check, so a saved webhook can never be
 * pointed at the user's own network (SSRF).
 */
function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '')
  if (!host) return true
  if (host.startsWith('[')) {
    const v6 = host.slice(1, -1)
    if (v6 === '::' || v6 === '::1') return true
    if (/^f[cd][0-9a-f]{2}:/.test(v6) || /^fe[89ab][0-9a-f]:/.test(v6)) return true
    const mapped = /^::ffff:(.+)$/.exec(v6)
    if (mapped) {
      const dotted = ipv4Parts(mapped[1])
      if (dotted) return isPrivateIpv4(dotted)
      const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped[1])
      if (hex) return isPrivateIpv4([parseInt(hex[1], 16) >> 8, parseInt(hex[1], 16) & 255])
      return true
    }
    return v6.startsWith('::')
  }
  const v4 = ipv4Parts(host)
  if (v4) return isPrivateIpv4(v4)
  if (host === 'localhost' || !host.includes('.')) return true
  return /\.(?:local|localhost|internal|lan|home\.arpa)$/.test(host)
}

/** Parsed webhook URL: https to the public internet, http only for this computer. */
function checkWebhookUrl(raw) {
  const text = str(raw)
  if (!text || text.length > MAX_FIELD_CHARS || hasControlChars(text)) return null
  let url
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.username || url.password) return null
  if (url.protocol === 'https:') return isPrivateHost(url.hostname) ? null : url
  // The one deliberate difference from Natively: plain http to this computer, for testing against a local n8n / server.
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) return url
  return null
}

function validateWebhook(fields) {
  const raw = str(fields && fields.url)
  if (!raw) return { ok: false, error: 'Paste the webhook URL.' }
  const url = checkWebhookUrl(raw)
  if (!url) {
    return { ok: false, error: 'The webhook URL must start with https:// (http:// is only allowed for localhost) and must not contain a password.' }
  }
  const secret = typeof (fields && fields.secret) === 'string' ? fields.secret.trim() : ''
  if (secret.length > 256 || hasControlChars(secret)) return { ok: false, error: 'The signing secret is too long or has invalid characters.' }
  return { ok: true, value: { url: url.toString(), secret } }
}

function validateGmail() {
  return { ok: true, value: {} }
}

/** `abc...wxyz` style tail used in masked summaries; nothing for short values. */
function maskTail(secret) {
  const text = typeof secret === 'string' ? secret : ''
  return text.length >= 12 ? `…${text.slice(-4)}` : ''
}

module.exports = {
  MAX_RECIPIENTS,
  isValidEmail,
  normalizeRecipients,
  looksLikeToken,
  parseNotionPageId,
  checkWebhookUrl,
  isPrivateHost,
  maskTail,
  validateSlack,
  validateNotion,
  validateHubspot,
  validateAffinity,
  validateWebhook,
  validateGmail,
}
