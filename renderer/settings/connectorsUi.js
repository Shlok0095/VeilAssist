// Copyright (c) 2026 VeilAssist. All rights reserved.
// Pure helpers behind the Connectors tab, the "Send this recap" dialog and Automatic sending (no React, so Node tests
// can load it): grouping the catalog, the status line of a connector, relative times, recipient emails, form validity,
// and (at the end) the rules: plain-language summaries, the rule form's checks and payload, the log's wording.

/** Section order on the Connectors tab. A group the backend adds later is shown after these. */
export const GROUP_ORDER = ['Email and workspace', 'CRM', 'Automation']

/** The most addresses one send may carry (the backend caps it at 20 too). */
export const MAX_RECIPIENTS = 20

/** Catalog entries grouped for display, in GROUP_ORDER; connectors keep the catalog order inside a group. */
export function groupCatalog(catalog) {
  const list = Array.isArray(catalog) ? catalog.filter((c) => c && typeof c === 'object' && typeof c.id === 'string') : []
  const groups = []
  const byName = new Map()
  for (const name of GROUP_ORDER) {
    const g = { name, items: [] }
    groups.push(g)
    byName.set(name, g)
  }
  for (const c of list) {
    const name = String(c.group || 'Automation')
    let g = byName.get(name)
    if (!g) {
      g = { name, items: [] }
      groups.push(g)
      byName.set(name, g)
    }
    g.items.push(c)
  }
  return groups.filter((g) => g.items.length)
}

/** "just now", "5 minutes ago", "2 hours ago", "yesterday", "3 days ago", then a short date. Empty when unknown. */
export function relativeTime(at, now = Date.now()) {
  const t = typeof at === 'number' ? at : Date.parse(String(at || ''))
  if (!Number.isFinite(t)) return ''
  const diff = Math.max(0, now - t)
  const min = Math.floor(diff / 60000)
  if (diff < 45000) return 'just now'
  if (min < 60) return `${Math.max(1, min)} ${min <= 1 ? 'minute' : 'minutes'} ago`
  const hours = Math.floor(min / 60)
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
  const days = Math.floor(hours / 24)
  if (days === 1) return 'yesterday'
  if (days < 7) return `${days} days ago`
  try {
    return `on ${new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
  } catch {
    return ''
  }
}

/**
 * A sentence from the backend, shown only when it is short, plain words. Anything that looks like a code, a link,
 * a token or a stack message is replaced by `fallback`, so nothing raw ever reaches the screen.
 */
export function friendlyConnectorError(message, fallback = 'Something went wrong. Try again.') {
  const raw = String(message || '').trim()
  if (!raw) return fallback
  const looksRaw =
    raw.length > 220 ||
    /https?:|[\\/]|\b[A-Za-z0-9_-]{28,}\b|\b\d{3}\b|\bE[A-Z]{3,}\b|\bError\b|\bat\b.+:\d+|\[object|undefined|null/.test(raw) ||
    !/[a-z]{3}/i.test(raw)
  return looksRaw ? fallback : raw
}

/** The line under a connector's name about its last send (or last failed test). { tone: 'ok'|'error'|'none', text } */
export function describeLastEvent(entry, now = Date.now()) {
  const send = entry?.lastSend
  const test = entry?.lastTest
  if (send && typeof send === 'object') {
    if (send.ok) {
      const when = relativeTime(send.at, now)
      return { tone: 'ok', text: when ? `Last sent ${when}` : 'Last sent' }
    }
    return { tone: 'error', text: `Last send failed. ${friendlyConnectorError(send.error, 'Try again.')}` }
  }
  if (test && typeof test === 'object' && test.ok === false) {
    return { tone: 'error', text: `Last test failed. ${friendlyConnectorError(test.error, 'Check the details and try again.')}` }
  }
  return { tone: 'none', text: '' }
}

/** Whether a connector is usable. Gmail is usable when Google is connected; every other one when it has saved details. */
export function isConnectorReady(connector, entry, gmail) {
  if (connector?.id === 'gmail') return gmail?.connected === true || entry?.configured === true
  return entry?.configured === true
}

/** { ready, label, hint } for the status chip. The hint is the masked summary the backend considers safe. */
export function statusChipFor(connector, entry, gmail) {
  const ready = isConnectorReady(connector, entry, gmail)
  const hint = connector?.id === 'gmail' && ready && gmail?.connectedEmail ? String(gmail.connectedEmail) : String(entry?.summary || '')
  return { ready, label: ready ? 'Ready' : 'Not set up', hint: ready ? hint : '' }
}

// ── Recipients ────────────────────────────────────────────────────────────────────────────────────

/** A plain address check: ASCII, one @, a dot in the domain, no spaces, quotes, commas or brackets. */
export function isValidEmail(value) {
  const s = String(value || '')
  if (s.length < 5 || s.length > 254) return false
  if (!/^[\x21-\x7e]+$/.test(s)) return false
  return /^[^\s@,;'"<>()[\]\\]+@[^\s@,;'"<>()[\]\\.]+(\.[^\s@,;'"<>()[\]\\.]+)+$/.test(s) && /\.[A-Za-z]{2,}$/.test(s)
}

/** Splits what was typed (commas, semicolons, spaces or new lines) into { emails, invalid, tooMany }. Duplicates go. */
export function parseRecipients(text) {
  const seen = new Set()
  const emails = []
  const invalid = []
  for (const part of String(text || '').split(/[,;\s]+/).filter(Boolean)) {
    const key = part.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    if (isValidEmail(part)) emails.push(part)
    else invalid.push(part)
  }
  return { emails, invalid, tooMany: emails.length > MAX_RECIPIENTS }
}

/** The message under the recipients field, or '' when the text is fine. `required` = a CRM connector. */
export function recipientProblem(text, { required = false } = {}) {
  const { emails, invalid, tooMany } = parseRecipients(text)
  if (invalid.length) {
    const shown = invalid.slice(0, 3).join(', ')
    return `${invalid.length === 1 ? 'This is not a valid email' : 'These are not valid emails'}: ${shown}${invalid.length > 3 ? ', and more' : ''}.`
  }
  if (tooMany) return `Enter at most ${MAX_RECIPIENTS} email addresses.`
  if (required && !emails.length) return 'Enter at least one email address.'
  return ''
}

// ── Setup form ────────────────────────────────────────────────────────────────────────────────────

/** Only what was typed is sent: an untouched (empty) field keeps its saved value on the backend. */
export function fieldsToSave(connector, drafts) {
  const out = {}
  for (const f of Array.isArray(connector?.fields) ? connector.fields : []) {
    const v = String(drafts?.[f.key] ?? '').trim()
    if (v) out[f.key] = v
  }
  return out
}

/** { dirty, valid }: Save is enabled only when something was typed and every required field has a value. */
export function formState(connector, drafts, configured) {
  const typed = fieldsToSave(connector, drafts)
  const dirty = Object.keys(typed).length > 0
  const valid = (Array.isArray(connector?.fields) ? connector.fields : []).every(
    (f) => !f.required || typed[f.key] || configured === true,
  )
  return { dirty, valid }
}

// ── Send dialog ───────────────────────────────────────────────────────────────────────────────────

const asList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : [])

/** Only web links are offered as an "Open" link. */
export function safeHttpUrl(value) {
  const s = String(value || '').trim()
  return /^https?:\/\/[^\s]+$/i.test(s) && s.length <= 2048 ? s : ''
}

/**
 * What the Send dialog shows after a send: { kind: 'ok' | 'partial' | 'error', title, lines, detail, url }.
 * Success is "Sent to <name>" (a Gmail draft says so); partial and unmatched results list who was and was not found;
 * an error is one friendly sentence.
 */
export function describeSendResult(connector, result) {
  const name = connector?.name || 'the connector'
  if (!result || typeof result !== 'object') {
    return { kind: 'error', title: `Could not send to ${name}.`, lines: ['Not available right now.'], detail: '', url: '' }
  }
  const matched = asList(result.matched)
  const unmatched = asList(result.unmatched)
  const lines = []
  if (matched.length) lines.push(`Note added for: ${matched.join(', ')}.`)
  if (unmatched.length) lines.push(`No contact found for: ${unmatched.join(', ')}.`)
  const detail = result.detail ? friendlyConnectorError(result.detail, '') : ''
  if (result.ok) {
    const sent = connector?.id === 'gmail' ? 'Sent to Gmail as a draft' : `Sent to ${name}`
    const partial = result.partial === true || unmatched.length > 0
    let title = `${sent}.`
    if (partial) title = unmatched.length ? `${sent}, but not for everyone.` : `${sent}, but only part of it could be added.`
    // The matched / unmatched lines already say who got the note, so the service's own summary sentence is dropped.
    return { kind: partial ? 'partial' : 'ok', title, lines, detail: lines.length ? '' : detail, url: safeHttpUrl(result.url) }
  }
  const error = friendlyConnectorError(result.error, 'Try again in a moment.')
  const noContact = unmatched.length > 0 && /no contact/i.test(error)
  if (!noContact) lines.push(error)
  return { kind: 'error', title: unmatched.length ? `Nothing was sent to ${name}.` : `Could not send to ${name}.`, lines, detail: '', url: '' }
}

// ── Automatic sending (rules) ─────────────────────────────────────────────────────────────────────
// Pure helpers for the "Automatic sending" section: plain-language rule summaries, the add/edit form's validation and
// payload, the log's wording. The limits mirror the backend's (lib/connectors/rules.cjs); the backend still checks them.

export const RULE_LIMITS = Object.freeze({
  maxRules: 10,
  maxPerConnector: 3,
  maxModes: 20,
  maxModeChars: 60,
  maxMinutes: 240,
  maxLog: 30,
})

/** How many log rows are shown before "Show all". */
export const LOG_PREVIEW_COUNT = 8

/** The fixed sentences the rules service answers with. They are safe to show; anything else goes through the generic filter. */
const RULE_SENTENCES = new Set([
  'Pick a connector.',
  'That rule is not valid.',
  'The rule id is not valid.',
  'You can have up to 10 rules.',
  'This connector already has 3 rules.',
  'Minimum length must be between 0 and 240 minutes.',
  'Add at least one email address for this connector.',
  'One of the email addresses is not valid.',
  'You can add up to 20 email addresses.',
  'You can pick up to 20 modes.',
  'Mode names must be 60 characters or fewer.',
  'Saving is not available right now.',
  'That rule was not found.',
])

/** A sentence from the rules service or from a failed send. Known sentences pass; anything raw becomes `fallback`. */
export function friendlyRuleError(message, fallback = 'Something went wrong. Try again.') {
  const raw = String(message || '').trim()
  if (RULE_SENTENCES.has(raw)) return raw
  return friendlyConnectorError(raw, fallback)
}

/** The mode names the Settings window knows (the Profile modes), trimmed, without blanks or case-insensitive repeats. */
export function modeNamesFrom(prompts) {
  const out = []
  const seen = new Set()
  for (const p of Array.isArray(prompts) ? prompts : []) {
    const raw = p && typeof p === 'object' ? p.name : p
    const name = String(raw ?? '').replace(/\s+/g, ' ').trim()
    const key = name.toLowerCase()
    if (!name || seen.has(key)) continue
    seen.add(key)
    out.push(name)
  }
  return out
}

/** What connectors:rules:list answered, cleaned up. null when it is not the expected shape. */
export function normalizeRulesPayload(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.rules)) return null
  const rules = payload.rules
    .filter((r) => r && typeof r === 'object' && typeof r.id === 'string' && typeof r.connectorId === 'string')
    .map((r) => ({
      id: r.id,
      connectorId: r.connectorId,
      enabled: r.enabled !== false,
      modes: Array.isArray(r.modes) ? r.modes.filter((m) => typeof m === 'string' && m.trim()) : [],
      minMinutes: Number.isFinite(Number(r.minMinutes)) ? Math.max(0, Number(r.minMinutes)) : 0,
      onlyAiSummary: r.onlyAiSummary !== false,
      includeTranscript: r.includeTranscript === true,
      recipients: Array.isArray(r.recipients) ? r.recipients.filter((e) => typeof e === 'string' && e) : [],
      createdAt: Number.isFinite(Number(r.createdAt)) ? Number(r.createdAt) : 0,
    }))
  const log = (Array.isArray(payload.log) ? payload.log : [])
    .filter((e) => e && typeof e === 'object' && typeof e.connectorId === 'string')
    .map((e) => ({
      at: Number.isFinite(Number(e.at)) ? Number(e.at) : 0,
      ruleId: String(e.ruleId || ''),
      connectorId: e.connectorId,
      sessionId: String(e.sessionId || ''),
      title: String(e.title || '').trim() || 'Meeting',
      ok: e.ok === true,
      ...(typeof e.error === 'string' && e.error ? { error: e.error } : {}),
      ...(typeof e.skipped === 'string' && e.skipped ? { skipped: e.skipped } : {}),
    }))
  return { rules, paused: payload.paused === true, log }
}

const connectorOf = (catalog, id) => (Array.isArray(catalog) ? catalog.find((c) => c && c.id === id) : null) || null

const modesText = (rule) => (rule.modes.length ? rule.modes.join(', ') : 'any meeting')

/** "Slack rule for Sales call, Interview" / "Slack rule for any meeting": the name a control of that rule carries. */
export function ruleLabel(rule, catalog) {
  const name = connectorOf(catalog, rule.connectorId)?.name || rule.connectorId
  return `${name} rule for ${modesText(rule)}`
}

/** One unique label per rule id: two rules with the same label get " (2)", " (3)" so every control name is distinct. */
export function ruleLabels(rules, catalog) {
  const counts = new Map()
  const out = {}
  for (const rule of Array.isArray(rules) ? rules : []) {
    const base = ruleLabel(rule, catalog)
    const n = (counts.get(base) || 0) + 1
    counts.set(base, n)
    out[rule.id] = n === 1 ? base : `${base} (${n})`
  }
  // The first of a repeated label is numbered too, so the pair reads as (1) and (2) rather than one bare and one numbered.
  for (const rule of Array.isArray(rules) ? rules : []) {
    const base = ruleLabel(rule, catalog)
    if (counts.get(base) > 1 && out[rule.id] === base) out[rule.id] = `${base} (1)`
  }
  return out
}

/**
 * The plain-language line of a rule, in parts: meeting types, minimum length, AI summaries, transcript, recipients.
 * { name, parts, summary }. The connector name is separate (it is the row's heading).
 */
export function describeRule(rule, catalog) {
  const connector = connectorOf(catalog, rule.connectorId)
  const name = connector?.name || rule.connectorId
  const parts = []
  parts.push(rule.modes.length ? rule.modes.join(', ') : 'Any meeting')
  if (rule.minMinutes > 0) parts.push(`meetings of ${rule.minMinutes} ${rule.minMinutes === 1 ? 'minute' : 'minutes'} or more`)
  parts.push(rule.onlyAiSummary ? 'AI summaries only' : 'any summary')
  parts.push(rule.includeTranscript ? 'with the full transcript' : 'without the transcript')
  if (rule.recipients.length) {
    const shown = rule.recipients.slice(0, 2).join(', ')
    const more = rule.recipients.length - 2
    parts.push(`to ${shown}${more > 0 ? ` and ${more} more` : ''}`)
  }
  // A no-break space before each dot keeps the dot at the end of its part, so a wrapped line never starts with one.
  return { name, parts, summary: parts.join('\u00a0· ') }
}

/** The status line under the pause switch: { tone: 'off' | 'paused' | 'on', text }. */
export function describeAutoStatus(rules, paused) {
  const list = Array.isArray(rules) ? rules : []
  const active = list.filter((r) => r.enabled).length
  if (paused) {
    return { tone: 'paused', text: 'Automatic sending is paused. Nothing is sent automatically until you turn it back on.' }
  }
  if (!list.length) return { tone: 'off', text: 'Automatic sending is off until you create a rule.' }
  if (!active) return { tone: 'off', text: 'Every rule is switched off, so nothing is sent automatically.' }
  return {
    tone: 'on',
    text: `Automatic sending is on for ${active} ${active === 1 ? 'rule' : 'rules'}.`,
  }
}

/** '' when another rule may be added (or this one kept), otherwise the sentence the backend would answer with. */
export function ruleLimitProblem(rules, connectorId, editingId = '') {
  const others = (Array.isArray(rules) ? rules : []).filter((r) => r.id !== editingId)
  if (others.length >= RULE_LIMITS.maxRules) return `You can have up to ${RULE_LIMITS.maxRules} rules.`
  if (connectorId && others.filter((r) => r.connectorId === connectorId).length >= RULE_LIMITS.maxPerConnector) {
    return `This connector already has ${RULE_LIMITS.maxPerConnector} rules.`
  }
  return ''
}

// ── The add / edit form ───────────────────────────────────────────────────────────────────────────

/** A fresh form: every meeting, at least 0 minutes, AI summaries only, no transcript, no recipients. */
export function newRuleDraft(connectorId = '') {
  return { id: '', connectorId, enabled: true, modes: [], minutes: '0', onlyAiSummary: true, includeTranscript: false, recipients: '', confirmed: false }
}

/** The form's fields filled from a saved rule. */
export function draftFromRule(rule) {
  return {
    id: rule.id,
    connectorId: rule.connectorId,
    enabled: rule.enabled !== false,
    modes: [...rule.modes],
    minutes: String(rule.minMinutes ?? 0),
    onlyAiSummary: rule.onlyAiSummary !== false,
    includeTranscript: rule.includeTranscript === true,
    recipients: (rule.recipients || []).join(', '),
    confirmed: false,
  }
}

/** A whole number from 0 to 240, or null. Empty is not a number: it is asked for, not guessed. */
export function parseMinutes(text) {
  const s = String(text ?? '').trim()
  if (!/^\d{1,3}$/.test(s)) return null
  const n = Number(s)
  return n >= 0 && n <= RULE_LIMITS.maxMinutes ? n : null
}

/** Ticking "Any meeting" clears the types; ticking a type unticks "Any meeting"; the last type unticked brings it back. */
export function toggleDraftMode(modes, name, on) {
  const key = String(name).toLowerCase()
  const rest = (Array.isArray(modes) ? modes : []).filter((m) => String(m).toLowerCase() !== key)
  if (!on) return rest
  return rest.length >= RULE_LIMITS.maxModes ? rest : [...rest, name]
}

/**
 * The meeting types the form lists: every current mode, then any saved name that is no longer a mode (so it can be
 * unticked). { name, selected, missing, tooLong, locked }: `locked` = the 20 allowed are picked and this is not one.
 */
export function modeOptions(modeNames, selected) {
  const picked = Array.isArray(selected) ? selected : []
  const pickedKeys = new Set(picked.map((m) => String(m).toLowerCase()))
  const names = Array.isArray(modeNames) ? modeNames : []
  const known = new Set(names.map((m) => String(m).toLowerCase()))
  const full = picked.length >= RULE_LIMITS.maxModes
  const rows = names.map((name) => ({ name, missing: false }))
  for (const m of picked) if (!known.has(String(m).toLowerCase())) rows.push({ name: m, missing: true })
  return rows.map((r) => {
    const isOn = pickedKeys.has(r.name.toLowerCase())
    const tooLong = r.name.length > RULE_LIMITS.maxModeChars
    return { ...r, selected: isOn, tooLong, locked: !isOn && (tooLong || full) }
  })
}

/**
 * Checks the form. errors has a key per problem: connector, minutes, recipients, confirm. `valid` = none.
 * @param {object} draft
 * @param {object | null} connector the chosen catalog entry
 * @param {{ rules?: object[], needsConfirm?: boolean }} [ctx]
 */
export function validateRuleDraft(draft, connector, { rules = [], needsConfirm = false } = {}) {
  const errors = {}
  if (!connector) errors.connector = 'Pick a connector.'
  else {
    const limit = ruleLimitProblem(rules, connector.id, draft.id || '')
    if (limit) errors.connector = limit
  }
  if (parseMinutes(draft.minutes) === null) errors.minutes = `Enter a whole number from 0 to ${RULE_LIMITS.maxMinutes}. Use 0 for any length.`
  if (connector && (connector.needsRecipient === true || connector.recipientOptional === true)) {
    const problem = recipientProblem(draft.recipients, { required: connector.needsRecipient === true })
    if (problem) errors.recipients = problem
  }
  if (needsConfirm && draft.confirmed !== true) errors.confirm = 'Tick the box to turn on automatic sending.'
  return { errors, valid: Object.keys(errors).length === 0 }
}

/** The order the form's controls appear in, so the first problem gets the focus. */
export const RULE_FIELD_ORDER = Object.freeze(['connector', 'minutes', 'recipients', 'confirm'])

/** What connectors:rules:save is given. Recipients are sent only for connectors that take them. */
export function ruleFromDraft(draft, connector) {
  const takesRecipients = !!connector && (connector.needsRecipient === true || connector.recipientOptional === true)
  const rule = {
    connectorId: connector?.id || draft.connectorId,
    enabled: draft.enabled !== false,
    modes: [...draft.modes],
    minMinutes: parseMinutes(draft.minutes) ?? 0,
    onlyAiSummary: draft.onlyAiSummary !== false,
    includeTranscript: draft.includeTranscript === true,
    recipients: takesRecipients ? parseRecipients(draft.recipients).emails : [],
  }
  if (draft.id) rule.id = draft.id
  return rule
}

/** "What will be sent" under the form: the connector's own sentence, plus the transcript choice in words. */
export function describeWhatWillBeSent(connector, includeTranscript) {
  if (!connector) return ''
  return `${connector.sends}${includeTranscript ? ' The full transcript will be included.' : ''}`
}

// ── Recent automatic sends ────────────────────────────────────────────────────────────────────────

/** Why a rule was skipped, in words. Only two skips are logged by the backend; anything else is generic. */
export function skipReasonText(reason) {
  if (reason === 'not-configured') return 'The connector was not set up, so nothing was sent.'
  if (reason === 'cap') return 'Five recaps were already sent for this meeting.'
  return 'This rule did not apply to the meeting.'
}

/** A date and time to hover over a relative time. Empty when the time is unknown. */
export function absoluteTime(at) {
  if (!(Number(at) > 0)) return ''
  try {
    return new Date(Number(at)).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  } catch {
    return ''
  }
}

function isoTime(at) {
  try {
    return new Date(Number(at)).toISOString()
  } catch {
    return ''
  }
}

/** Newest first, at most RULE_LIMITS.maxLog entries. */
export function sortLog(log) {
  return (Array.isArray(log) ? log : [])
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => (b.entry.at || 0) - (a.entry.at || 0) || a.index - b.index)
    .map((x) => x.entry)
    .slice(0, RULE_LIMITS.maxLog)
}

/** One row of "Recent automatic sends": { kind: 'sent' | 'failed' | 'skipped', label, connectorName, title, when, whenTitle, iso, detail }. */
export function describeLogEntry(entry, catalog, now = Date.now()) {
  const connectorName = connectorOf(catalog, entry.connectorId)?.name || entry.connectorId
  const known = Number(entry.at) > 0
  const base = {
    connectorName,
    title: entry.title || 'Meeting',
    when: known ? relativeTime(entry.at, now) : '',
    whenTitle: absoluteTime(entry.at),
    iso: known ? isoTime(entry.at) : '',
  }
  if (entry.skipped) return { ...base, kind: 'skipped', label: 'Skipped', detail: skipReasonText(entry.skipped) }
  if (entry.ok) return { ...base, kind: 'sent', label: 'Sent', detail: '' }
  return { ...base, kind: 'failed', label: 'Failed', detail: friendlyRuleError(entry.error, 'It could not be sent.') }
}
