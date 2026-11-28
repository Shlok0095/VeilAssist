// Copyright (c) 2026 VeilAssist. All rights reserved.
// Automatic send rules: when a meeting recap has just been saved, send it through the connectors the user has
// set up rules for. The privacy contract, enforced here and covered by tests:
//   - nothing is sent unless the user created an ENABLED rule, and never while the global pause switch is on
//   - the transcript is sent only when that rule says includeTranscript === true; assistant Q&A is never sent
//   - a recap is sent at most once per rule (the log remembers, also across restarts), at most 5 sends per meeting
//   - every attempt is logged, without content, recipients or secrets (only fixed sentences)
// This module never sends anything itself: it decides, then asks the connectors service to send.

const crypto = require('node:crypto')
const { CATALOG, CONNECTOR_IDS } = require('./catalog.cjs')
const { ConnectorError, MESSAGES } = require('./http.cjs')
const { normalizeRecipients, MAX_RECIPIENTS } = require('./validators.cjs')
const { buildRecap } = require('./recap.cjs')
const { cleanText } = require('./markdownLite.cjs')

const RULES_KEY = 'connectorRules'
const PAUSED_KEY = 'connectorsAutoSendPaused'
const LOG_KEY = 'connectorAutoSendLog'

/** Store keys the main process registers for this feature (none of them holds a secret). */
const AUTO_SEND_STORE_KEYS = Object.freeze([RULES_KEY, PAUSED_KEY, LOG_KEY])

const LIMITS = Object.freeze({
  maxRules: 10,
  maxRulesPerConnector: 3,
  maxModes: 20,
  maxModeChars: 60,
  maxMinutes: 240,
  maxRecipients: MAX_RECIPIENTS,
  maxSendsPerSession: 5,
  maxLogEntries: 30,
  maxTitleChars: 80,
})

/** Failure codes that are worth one more try after a pause. Everything else (auth, permission, ...) never retries. */
const RETRYABLE_CODES = Object.freeze(['network', 'timeout', 'server', 'rate-limit', 'busy'])

/** Skips that are written to the log because the user would wonder about them. Ordinary filters are not logged. */
const LOGGED_SKIPS = new Set(['not-configured', 'cap'])

const MESSAGE = Object.freeze({
  pickConnector: 'Pick a connector.',
  notValid: 'That rule is not valid.',
  badId: 'The rule id is not valid.',
  tooManyRules: 'You can have up to 10 rules.',
  tooManyForConnector: 'This connector already has 3 rules.',
  minutes: 'Minimum length must be between 0 and 240 minutes.',
  needRecipient: 'Add at least one email address for this connector.',
  badEmail: 'One of the email addresses is not valid.',
  tooManyEmails: 'You can add up to 20 email addresses.',
  tooManyModes: 'You can pick up to 20 modes.',
  modeTooLong: 'Mode names must be 60 characters or fewer.',
  noStore: 'Saving is not available right now.',
  noRule: 'That rule was not found.',
})

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/

function oneLine(value, max) {
  return cleanText(value).replace(/\s+/g, ' ').trim().slice(0, max)
}

function modeKey(value) {
  return oneLine(value, 400).toLowerCase()
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Validate and normalise one rule. Unknown fields are dropped. Returns { ok, rule } or { ok: false, error }.
 * @param {object} input
 * @param {{ existing?: object | null, now: () => number, keepCreatedAt?: boolean }} ctx
 */
function normalizeRule(input, { existing = null, now, keepCreatedAt = false }) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: MESSAGE.notValid }
  const meta = CATALOG.find((c) => c.id === input.connectorId)
  if (!meta) return { ok: false, error: MESSAGE.pickConnector }

  let id = existing ? existing.id : null
  if (!id) {
    if (input.id === undefined || input.id === null || input.id === '') id = crypto.randomUUID()
    else if (typeof input.id === 'string' && ID_RE.test(input.id)) id = input.id
    else return { ok: false, error: MESSAGE.badId }
  }

  // modes: names compared case-insensitively; empty means any mode
  const rawModes = Array.isArray(input.modes) ? input.modes : typeof input.modes === 'string' ? [input.modes] : []
  const modes = []
  const seen = new Set()
  for (const raw of rawModes) {
    if (typeof raw !== 'string') continue
    const name = oneLine(raw, 1000)
    if (!name) continue
    if (name.length > LIMITS.maxModeChars) return { ok: false, error: MESSAGE.modeTooLong }
    const key = modeKey(name)
    if (seen.has(key)) continue
    seen.add(key)
    modes.push(name)
  }
  if (modes.length > LIMITS.maxModes) return { ok: false, error: MESSAGE.tooManyModes }

  let minMinutes = 0
  if (input.minMinutes !== undefined && input.minMinutes !== null && input.minMinutes !== '') {
    const n = typeof input.minMinutes === 'string' && input.minMinutes.trim() ? Number(input.minMinutes) : input.minMinutes
    if (!isFiniteNumber(n) || n < 0 || n > LIMITS.maxMinutes) return { ok: false, error: MESSAGE.minutes }
    minMinutes = n
  }

  let recipients = []
  if (meta.needsRecipient || meta.recipientOptional) {
    const parsed = normalizeRecipients(input.recipients, { max: LIMITS.maxRecipients })
    if (parsed.invalid) return { ok: false, error: MESSAGE.badEmail }
    if (parsed.truncated) return { ok: false, error: MESSAGE.tooManyEmails }
    if (meta.needsRecipient && !parsed.emails.length) return { ok: false, error: MESSAGE.needRecipient }
    recipients = parsed.emails
  }

  let createdAt
  if (existing && isFiniteNumber(existing.createdAt)) createdAt = existing.createdAt
  else if (keepCreatedAt && isFiniteNumber(input.createdAt)) createdAt = input.createdAt
  else createdAt = now()

  return {
    ok: true,
    rule: {
      id,
      connectorId: meta.id,
      enabled: typeof input.enabled === 'boolean' ? input.enabled : true,
      modes,
      minMinutes,
      onlyAiSummary: typeof input.onlyAiSummary === 'boolean' ? input.onlyAiSummary : true,
      includeTranscript: input.includeTranscript === true,
      recipients,
      createdAt,
    },
  }
}

function cleanLogEntry(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (!CONNECTOR_IDS.includes(raw.connectorId)) return null
  const entry = {
    at: isFiniteNumber(raw.at) ? raw.at : 0,
    ruleId: oneLine(raw.ruleId, 80),
    connectorId: raw.connectorId,
    sessionId: oneLine(raw.sessionId, 80),
    title: oneLine(raw.title, LIMITS.maxTitleChars) || 'Meeting',
    ok: raw.ok === true,
  }
  if (typeof raw.error === 'string' && raw.error) entry.error = oneLine(raw.error, 200)
  if (typeof raw.skipped === 'string' && raw.skipped) entry.skipped = oneLine(raw.skipped, 40)
  return entry
}

/** The fixed sentence for a failure. Only known codes map to text; reply text from a service is never used. */
function sentenceFor(code) {
  return Object.prototype.hasOwnProperty.call(MESSAGES, code) ? MESSAGES[code] : MESSAGES.unknown
}

function sessionDurationMs(session) {
  const direct = Number(session.durationMs)
  if (Number.isFinite(direct) && direct > 0) return direct
  const start = Number(session.startedAt)
  const end = Number(session.endedAt)
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? end - start : 0
}

/**
 * @param {{
 *   getStore: (key: string) => any,
 *   setStore?: (key: string, value: any) => void,
 *   connectors: { send: Function, getStatus: Function },
 *   now?: () => number,
 *   sleep?: (ms: number) => Promise<void>,
 *   retryDelayMs?: number,
 * }} options
 */
function createRulesService({ getStore, setStore, connectors, now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), retryDelayMs = 5000 } = {}) {
  const inFlight = new Set() // `${sessionId}|${ruleId}`

  function readKey(key) {
    try {
      return typeof getStore === 'function' ? getStore(key) : undefined
    } catch {
      return undefined
    }
  }

  function readRules() {
    const raw = readKey(RULES_KEY)
    if (!Array.isArray(raw)) return []
    const rules = []
    const seen = new Set()
    for (const item of raw) {
      // a stored rule must carry the id it was saved with; one without a usable id cannot be tracked, so it is ignored
      if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !ID_RE.test(item.id)) continue
      const checked = normalizeRule(item, { existing: null, now, keepCreatedAt: true })
      if (!checked.ok) continue
      const rule = checked.rule
      if (seen.has(rule.id)) continue
      seen.add(rule.id)
      rules.push(rule)
      if (rules.length >= LIMITS.maxRules) break
    }
    return rules
  }

  function readLog() {
    const raw = readKey(LOG_KEY)
    if (!Array.isArray(raw)) return []
    return raw.map(cleanLogEntry).filter(Boolean).slice(0, LIMITS.maxLogEntries)
  }

  function isPaused() {
    return readKey(PAUSED_KEY) === true
  }

  function writeKey(key, value) {
    if (typeof setStore !== 'function') return false
    try {
      setStore(key, value)
      return true
    } catch {
      return false
    }
  }

  function addLog(entry) {
    const clean = cleanLogEntry(entry)
    if (!clean) return
    writeKey(LOG_KEY, [clean, ...readLog()].slice(0, LIMITS.maxLogEntries))
  }

  function configuredMap() {
    try {
      const status = connectors && typeof connectors.getStatus === 'function' ? connectors.getStatus() : {}
      return status && typeof status === 'object' ? status : {}
    } catch {
      return {}
    }
  }

  // -----------------------------------------------------------------------------------------------------
  // list / save / remove / pause / log
  // -----------------------------------------------------------------------------------------------------

  function list() {
    return { rules: readRules(), paused: isPaused(), log: readLog() }
  }

  /** Create (no id, or an unknown id) or update (known id) a rule. */
  function save(input) {
    if (typeof setStore !== 'function') return { ok: false, error: MESSAGE.noStore }
    const rules = readRules()
    const wantedId = input && typeof input === 'object' && typeof input.id === 'string' ? input.id : null
    const existing = wantedId ? rules.find((r) => r.id === wantedId) || null : null
    const checked = normalizeRule(input, { existing, now })
    if (!checked.ok) return { ok: false, error: checked.error }
    const rule = checked.rule
    const others = rules.filter((r) => r.id !== rule.id)
    if (others.length >= LIMITS.maxRules) return { ok: false, error: MESSAGE.tooManyRules }
    if (others.filter((r) => r.connectorId === rule.connectorId).length >= LIMITS.maxRulesPerConnector) {
      return { ok: false, error: MESSAGE.tooManyForConnector }
    }
    const next = existing ? rules.map((r) => (r.id === rule.id ? rule : r)) : [...rules, rule]
    if (!writeKey(RULES_KEY, next)) return { ok: false, error: MESSAGE.noStore }
    return { ok: true, rule }
  }

  function remove(id) {
    if (typeof setStore !== 'function') return { ok: false, error: MESSAGE.noStore }
    const rules = readRules()
    if (!rules.some((r) => r.id === id)) return { ok: false, error: MESSAGE.noRule }
    if (!writeKey(RULES_KEY, rules.filter((r) => r.id !== id))) return { ok: false, error: MESSAGE.noStore }
    return { ok: true }
  }

  function setPaused(paused) {
    const value = paused === true
    if (!writeKey(PAUSED_KEY, value)) return { ok: false, error: MESSAGE.noStore }
    return { ok: true, paused: value }
  }

  function clearLog() {
    if (!writeKey(LOG_KEY, [])) return { ok: false, error: MESSAGE.noStore }
    return { ok: true }
  }

  // -----------------------------------------------------------------------------------------------------
  // matching
  // -----------------------------------------------------------------------------------------------------

  function sessionIdOf(session) {
    if (!session || typeof session !== 'object') return ''
    if (typeof session.id === 'string') return oneLine(session.id, 80)
    if (isFiniteNumber(session.id)) return String(session.id)
    return ''
  }

  function titleOf(session) {
    return oneLine(session && session.modeName, LIMITS.maxTitleChars) || 'Meeting'
  }

  function alreadySent(log, sessionId, ruleId) {
    return log.some((e) => e.ok && !e.skipped && e.sessionId === sessionId && e.ruleId === ruleId)
  }

  /**
   * Decide, for every saved rule, whether it fires for this session. Nothing is sent or written.
   * @returns {{ rule: object, fire: boolean, reason: string | null }[]}
   */
  function evaluate(session) {
    const rules = readRules()
    const sessionId = sessionIdOf(session)
    const paused = isPaused()
    const status = configuredMap()
    const log = readLog()
    const recaps = new Map()
    const hasContent = (withTranscript) => {
      if (!recaps.has(withTranscript)) {
        const recap = buildRecap(session, { includeTranscript: withTranscript })
        recaps.set(withTranscript, Boolean(recap.summaryMarkdown || recap.transcriptText))
      }
      return recaps.get(withTranscript)
    }
    const priorOk = log.filter((e) => e.ok && !e.skipped && e.sessionId === sessionId).length
    let budget = LIMITS.maxSendsPerSession - priorOk
    const modeName = session && typeof session === 'object' ? modeKey(session.modeName) : ''
    const durationMs = session && typeof session === 'object' ? sessionDurationMs(session) : 0

    return rules.map((rule) => {
      const skip = (reason) => ({ rule, fire: false, reason })
      if (paused) return skip('paused')
      if (!rule.enabled) return skip('disabled')
      if (!sessionId) return skip('no-session')
      if (rule.modes.length && !rule.modes.some((m) => modeKey(m) === modeName)) return skip('mode')
      if (rule.minMinutes > 0 && durationMs < rule.minMinutes * 60000) return skip('too-short')
      if (rule.onlyAiSummary && session.summarySource !== 'llm') return skip('not-ai-summary')
      if (!(status[rule.connectorId] && status[rule.connectorId].configured === true)) return skip('not-configured')
      if (!hasContent(rule.includeTranscript)) return skip('nothing-to-send')
      if (alreadySent(log, sessionId, rule.id)) return skip('already-sent')
      if (inFlight.has(`${sessionId}|${rule.id}`)) return skip('in-flight')
      if (budget <= 0) return skip('cap')
      budget -= 1
      return { rule, fire: true, reason: null }
    })
  }

  function matchSession(session) {
    return evaluate(session)
  }

  // -----------------------------------------------------------------------------------------------------
  // running
  // -----------------------------------------------------------------------------------------------------

  async function sendOnce(rule, session) {
    try {
      const res = await connectors.send(rule.connectorId, {
        session,
        recipientEmails: rule.recipients,
        includeTranscript: rule.includeTranscript === true,
      })
      if (res && res.ok === true) return { ok: true }
      return { ok: false, code: res && typeof res.code === 'string' ? res.code : 'unknown' }
    } catch {
      return { ok: false, code: 'unknown' }
    }
  }

  function stillAllowed(ruleId) {
    if (isPaused()) return false
    const rule = readRules().find((r) => r.id === ruleId)
    return Boolean(rule && rule.enabled)
  }

  /**
   * Send the recap of a just-saved session through every rule that matches. Never throws.
   * @returns {Promise<{ attempted: number, sent: number, failed: number, skipped: number,
   *   failures: { connectorId: string, title: string, error: string }[], results: object[], paused?: boolean }>}
   */
  async function runForSession(session) {
    const out = { attempted: 0, sent: 0, failed: 0, skipped: 0, failures: [], results: [] }
    try {
      if (isPaused()) {
        out.paused = true
        return out
      }
      const sessionId = sessionIdOf(session)
      const title = titleOf(session)
      const decisions = evaluate(session)
      for (const { rule, fire, reason } of decisions) {
        try {
          if (!rule.enabled) continue // switched off: not evaluated, not counted
          if (!fire) {
            out.skipped += 1
            out.results.push({ ruleId: rule.id, connectorId: rule.connectorId, status: 'skipped', reason })
            if (LOGGED_SKIPS.has(reason) && sessionId) {
              const last = readLog().find((e) => e.ruleId === rule.id && e.sessionId === sessionId)
              if (!(last && last.skipped === reason)) {
                addLog({ at: now(), ruleId: rule.id, connectorId: rule.connectorId, sessionId, title, ok: false, skipped: reason })
              }
            }
            continue
          }
          // the user may have paused, or another call may have claimed this rule, since the decision was made
          const key = `${sessionId}|${rule.id}`
          if (isPaused()) {
            out.skipped += 1
            out.results.push({ ruleId: rule.id, connectorId: rule.connectorId, status: 'skipped', reason: 'paused' })
            continue
          }
          if (inFlight.has(key) || alreadySent(readLog(), sessionId, rule.id)) {
            out.skipped += 1
            out.results.push({ ruleId: rule.id, connectorId: rule.connectorId, status: 'skipped', reason: 'already-sent' })
            continue
          }
          inFlight.add(key)
          out.attempted += 1
          let outcome
          try {
            outcome = await sendOnce(rule, session)
            if (!outcome.ok && RETRYABLE_CODES.includes(outcome.code)) {
              await sleep(retryDelayMs)
              if (stillAllowed(rule.id)) outcome = await sendOnce(rule, session)
            }
          } catch {
            outcome = { ok: false, code: 'unknown' }
          } finally {
            inFlight.delete(key)
          }
          if (outcome.ok) {
            out.sent += 1
            out.results.push({ ruleId: rule.id, connectorId: rule.connectorId, status: 'sent' })
            addLog({ at: now(), ruleId: rule.id, connectorId: rule.connectorId, sessionId, title, ok: true })
          } else {
            const error = sentenceFor(outcome.code)
            out.failed += 1
            out.failures.push({ connectorId: rule.connectorId, title, error })
            out.results.push({ ruleId: rule.id, connectorId: rule.connectorId, status: 'failed', error })
            addLog({ at: now(), ruleId: rule.id, connectorId: rule.connectorId, sessionId, title, ok: false, error })
          }
        } catch {
          // a broken rule must not stop the others
          out.failed += 1
          out.failures.push({ connectorId: rule.connectorId, title, error: new ConnectorError('unknown').message })
        }
      }
    } catch {
      /* never throw out of runForSession */
    }
    return out
  }

  return { list, save, remove, setPaused, clearLog, matchSession, runForSession }
}

module.exports = {
  createRulesService,
  normalizeRule,
  AUTO_SEND_STORE_KEYS,
  RULES_KEY,
  PAUSED_KEY,
  LOG_KEY,
  LIMITS,
  RETRYABLE_CODES,
}
