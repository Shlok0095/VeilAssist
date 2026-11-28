// Copyright (c) 2026 VeilAssist. All rights reserved.
// Connectors: send ONE saved meeting recap to another tool, only when the user presses Send.
// Nothing here runs on a timer or reacts to meeting events; send() is the only path that delivers a recap.
//
// Safety rules (see docs/CONNECTORS.md): each provider talks only to its own fixed host(s); redirects are never
// followed; every request has a timeout; errors are fixed sentences that never contain a reply body, URL or
// secret; secrets are never returned by getStatus() or written to logs (nothing in this folder logs).

const { CATALOG, STORE_KEYS, STATUS_KEY, CONNECTOR_IDS, CONNECTOR_SECRET_KEYS, CONNECTOR_STORE_KEYS } = require('./catalog.cjs')
const { ConnectorError, toConnectorError } = require('./http.cjs')
const { buildRecap } = require('./recap.cjs')
const converters = require('./converters.cjs')
const providers = require('./providers/index.cjs')
const { normalizeRecipients, maskTail, MAX_RECIPIENTS } = require('./validators.cjs')
const { createRulesService, AUTO_SEND_STORE_KEYS, RULES_KEY, PAUSED_KEY, LOG_KEY, LIMITS: RULE_LIMITS } = require('./rules.cjs')

function isKnown(id) {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(providers, id)
}

/** A failed result: the fixed sentence plus its `code` (a ConnectorError code such as 'network' or 'auth'). */
function errorResult(code, extra = {}) {
  const err = new ConnectorError(code)
  return { ok: false, error: err.message, code: err.code, ...extra }
}

function cleanStatusEntry(entry) {
  if (!entry || typeof entry !== 'object') return null
  const out = { ok: entry.ok === true, at: Number.isFinite(Number(entry.at)) ? Number(entry.at) : 0 }
  if (typeof entry.error === 'string' && entry.error) out.error = entry.error.slice(0, 300)
  return out
}

/**
 * @param {{
 *   getStore: (key: string) => any,
 *   setStore?: (key: string, value: any) => void,
 *   fetchImpl?: typeof fetch,
 *   now?: () => number,
 *   baseUrls?: Partial<Record<string, string>>,
 *   googleGmail?: { isConnected(): boolean, getAccessToken(): Promise<string>, getEmail(): string | null } | null,
 *   timeoutMs?: number,
 * }} options
 *   `baseUrls` exists for tests (point a provider at a local server). It is read once here and never from the
 *   settings store or from IPC input.
 */
function createConnectorsService({
  getStore,
  setStore,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  baseUrls = {},
  googleGmail = null,
  timeoutMs = 15000,
} = {}) {
  const bases = {}
  for (const [id, url] of Object.entries(baseUrls || {})) {
    if (isKnown(id) && typeof url === 'string' && url) bases[id] = url
  }
  const inFlight = new Set()

  function readKey(key) {
    try {
      const value = typeof getStore === 'function' ? getStore(key) : undefined
      return typeof value === 'string' ? value : ''
    } catch {
      return ''
    }
  }

  function credsFor(id) {
    const creds = {}
    for (const [field, key] of Object.entries(STORE_KEYS[id] || {})) creds[field] = readKey(key)
    return creds
  }

  function gmailConnected() {
    try {
      return Boolean(googleGmail && typeof googleGmail.isConnected === 'function' && googleGmail.isConnected())
    } catch {
      return false
    }
  }

  function isConfigured(id) {
    if (id === 'gmail') return gmailConnected()
    return providers[id].validate(credsFor(id)).ok
  }

  function notConfigured(id) {
    return id === 'gmail' ? 'google-not-connected' : 'not-configured'
  }

  function readStatusMap() {
    let raw = null
    try {
      raw = typeof getStore === 'function' ? getStore(STATUS_KEY) : null
    } catch {
      raw = null
    }
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  }

  function recordStatus(id, kind, result) {
    if (typeof setStore !== 'function') return
    try {
      const all = readStatusMap()
      const next = {}
      for (const known of CONNECTOR_IDS) {
        const cur = all[known]
        if (cur && typeof cur === 'object') {
          next[known] = { lastTest: cleanStatusEntry(cur.lastTest), lastSend: cleanStatusEntry(cur.lastSend) }
        }
      }
      const entry = next[id] || { lastTest: null, lastSend: null }
      entry[kind] = cleanStatusEntry({ ok: result.ok, at: now(), error: result.ok ? undefined : result.error })
      next[id] = entry
      setStore(STATUS_KEY, next)
    } catch {
      /* status is a convenience; a failed write must never break a send */
    }
  }

  function summaryFor(id) {
    const creds = credsFor(id)
    switch (id) {
      case 'slack':
        return creds.webhookUrl ? 'hooks.slack.com/services/T…/…' : null
      case 'notion': {
        if (!creds.token) return null
        const tail = maskTail(creds.token)
        return tail ? `Token ending ${tail}, page set` : 'Token saved, page set'
      }
      case 'hubspot': {
        if (!creds.token) return null
        const tail = maskTail(creds.token)
        return tail ? `Token ending ${tail}` : 'Token saved'
      }
      case 'affinity': {
        if (!creds.apiKey) return null
        const tail = maskTail(creds.apiKey)
        return tail ? `Key ending ${tail}` : 'Key saved'
      }
      case 'webhook': {
        if (!creds.url) return null
        let host = ''
        try {
          host = new URL(creds.url).host
        } catch {
          return null
        }
        return `Posts to ${host}/…${creds.secret ? ' (signed)' : ''}`
      }
      case 'gmail': {
        if (!gmailConnected()) return null
        let email = null
        try {
          email = typeof googleGmail.getEmail === 'function' ? googleGmail.getEmail() : null
        } catch {
          email = null
        }
        return typeof email === 'string' && email ? `Connected as ${email.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120)}` : 'Connected to Google'
      }
      default:
        return null
    }
  }

  function getCatalog() {
    return JSON.parse(JSON.stringify(CATALOG))
  }

  function getStatus() {
    const all = readStatusMap()
    const out = {}
    for (const id of CONNECTOR_IDS) {
      const cur = all[id] && typeof all[id] === 'object' ? all[id] : {}
      const configured = isConfigured(id)
      out[id] = {
        configured,
        summary: configured ? summaryFor(id) : null,
        lastTest: cleanStatusEntry(cur.lastTest),
        lastSend: cleanStatusEntry(cur.lastSend),
      }
    }
    return out
  }

  /**
   * Fields not mentioned keep their saved value; a mentioned field replaces it (an empty optional field clears it).
   * @returns {{ ok: boolean, error?: string }}
   */
  function save(id, fields) {
    if (!isKnown(id)) return errorResult('unknown-connector')
    if (typeof setStore !== 'function') return errorResult('no-store')
    const names = Object.keys(STORE_KEYS[id])
    if (!names.length) return { ok: true }
    const merged = credsFor(id)
    const incoming = fields && typeof fields === 'object' ? fields : {}
    for (const name of names) {
      if (incoming[name] !== undefined) merged[name] = incoming[name]
    }
    const checked = providers[id].validate(merged)
    if (!checked.ok) return { ok: false, error: checked.error }
    try {
      for (const name of names) setStore(STORE_KEYS[id][name], checked.value[name] == null ? '' : checked.value[name])
    } catch {
      return errorResult('no-store')
    }
    // The old test result no longer describes the new settings.
    const all = readStatusMap()
    if (all[id] && all[id].lastTest) {
      try {
        const next = { ...all, [id]: { ...all[id], lastTest: null } }
        setStore(STATUS_KEY, next)
      } catch {
        /* ignore */
      }
    }
    return { ok: true }
  }

  function remove(id) {
    if (!isKnown(id)) return { ok: false, error: new ConnectorError('unknown-connector').message }
    if (typeof setStore !== 'function') return errorResult('no-store')
    try {
      for (const key of Object.values(STORE_KEYS[id])) setStore(key, '')
      const all = { ...readStatusMap() }
      delete all[id]
      setStore(STATUS_KEY, all)
    } catch {
      return errorResult('no-store')
    }
    return { ok: true }
  }

  function contextFor(id, recap, recipientEmails) {
    return {
      fetch: fetchImpl,
      creds: credsFor(id),
      recap,
      recipientEmails,
      baseUrl: bases[id],
      timeoutMs,
      now,
      googleGmail,
    }
  }

  /** @returns {Promise<{ ok: boolean, latencyMs: number, error?: string, detail?: string }>} */
  async function test(id) {
    if (!isKnown(id)) return { ...errorResult('unknown-connector'), latencyMs: 0 }
    if (!isConfigured(id)) return { ...errorResult(notConfigured(id)), latencyMs: 0 }
    const started = now()
    let result
    try {
      const out = await providers[id].test(contextFor(id, null, []))
      result = { ok: true, latencyMs: Math.max(0, now() - started), ...(out && out.detail ? { detail: out.detail } : {}) }
    } catch (err) {
      const e = toConnectorError(err)
      result = { ok: false, latencyMs: Math.max(0, now() - started), error: e.message, code: e.code }
    }
    recordStatus(id, 'lastTest', result)
    return result
  }

  /**
   * Deliver the recap of one saved session. Recipients matter only to connectors that use them (CRMs, Gmail).
   * @returns {Promise<{ ok: boolean, error?: string, url?: string, detail?: string }>}
   */
  async function send(id, { session, recipientEmails = [], includeTranscript = false } = {}) {
    if (!isKnown(id)) return errorResult('unknown-connector')
    if (!session || typeof session !== 'object') return errorResult('no-session')
    if (!isConfigured(id)) return errorResult(notConfigured(id))
    if (inFlight.has(id)) return errorResult('busy')

    const recap = buildRecap(session, { includeTranscript: includeTranscript === true })
    if (!recap.summaryMarkdown && !recap.transcriptText) return errorResult('nothing-to-send')

    const meta = CATALOG.find((c) => c.id === id)
    let recipients = { emails: [], invalid: false, truncated: false }
    if (meta.needsRecipient || meta.recipientOptional) {
      recipients = normalizeRecipients(recipientEmails, { max: MAX_RECIPIENTS })
      if (recipients.invalid) return errorResult('bad-email')
      if (meta.needsRecipient && !recipients.emails.length) return errorResult('no-recipient')
    }

    inFlight.add(id)
    let result
    try {
      const out = (await providers[id].send(contextFor(id, recap, recipients.emails))) || {}
      const notes = []
      if (out.detail) notes.push(out.detail)
      if (recipients.truncated) notes.push(`Only the first ${MAX_RECIPIENTS} email addresses were used.`)
      result = { ok: true }
      if (out.url) result.url = out.url
      if (notes.length) result.detail = notes.join(' ')
      if (out.partial) result.partial = true
      if (Array.isArray(out.matched)) result.matched = out.matched
      if (Array.isArray(out.unmatched)) result.unmatched = out.unmatched
    } catch (err) {
      const e = toConnectorError(err)
      result = { ok: false, error: e.message, code: e.code }
      if (typeof e.detail === 'string' && e.detail) result.detail = e.detail
      if (Array.isArray(e.unmatched)) result.unmatched = e.unmatched
    } finally {
      inFlight.delete(id)
    }
    recordStatus(id, 'lastSend', result)
    return result
  }

  return { getCatalog, getStatus, save, remove, test, send }
}

module.exports = {
  createConnectorsService,
  createRulesService,
  AUTO_SEND_STORE_KEYS,
  RULE_LIMITS,
  RULES_KEY,
  PAUSED_KEY,
  LOG_KEY,
  buildRecap,
  providers,
  CONNECTOR_IDS,
  CONNECTOR_SECRET_KEYS,
  CONNECTOR_STORE_KEYS,
  converters,
  ...converters,
}
