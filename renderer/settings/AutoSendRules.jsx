// Copyright (c) 2026 VeilAssist. All rights reserved.
// "Automatic sending" on the Connectors tab: rules that send ONE saved meeting recap to ONE connector, without asking
// each time, and the list of what they did. It is off until the user creates a rule, a global switch pauses all rules,
// and the transcript is only ever included when a rule says so. Nothing on this page sends a recap by itself: the
// sending happens in the main process when a meeting is saved. The log holds titles and results, never content.

import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createIpcShim } from '../shared/ipcShim'
import { SettingsNote, SettingsRow, SettingsSection, SettingsSelect, ToggleSwitch } from './SettingsComponents'
import {
  LOG_PREVIEW_COUNT,
  RULE_FIELD_ORDER,
  RULE_LIMITS,
  describeAutoStatus,
  describeLogEntry,
  describeRule,
  describeWhatWillBeSent,
  draftFromRule,
  friendlyRuleError,
  isConnectorReady,
  modeOptions,
  newRuleDraft,
  normalizeRulesPayload,
  ruleFromDraft,
  ruleLabels,
  ruleLimitProblem,
  sortLog,
  toggleDraftMode,
  validateRuleDraft,
} from './connectorsUi.js'

const ipc = createIpcShim()

const NOT_AVAILABLE = 'Not available right now.'

const monogram = (name) => String(name || '?').charAt(0).toUpperCase()

/** One saved rule: connector, plain-language summary, a switch, Edit and Remove (with its inline "Remove? Yes / No"). */
function RuleRow({ rule, label, desc, notReady, confirming, onToggle, onEdit, onAskRemove, onRemove, onKeep, registerEdit, noRef }) {
  return (
    <div className="rule-row">
      <div className="rule-head">
        <span className="connector-tile" aria-hidden="true">
          {monogram(desc.name)}
        </span>
        <div className="rule-main">
          <h4 className="connector-name rule-name">{desc.name}</h4>
          <p className="rule-summary">{desc.summary}</p>
          {notReady ? (
            <p className="rule-warn">
              <span className="rule-chip rule-chip-warn">Connector not set up: this rule will not send</span>
            </p>
          ) : null}
          {confirming ? (
            <div
              className="rule-confirm"
              role="group"
              aria-label={`Remove ${label}?`}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  onKeep()
                }
              }}
            >
              <span className="connector-ask">Remove?</span>
              <button type="button" className="btn-ghost connector-btn" onClick={onRemove} aria-label={`Yes, remove ${label}`}>
                Yes
              </button>
              <button ref={noRef} type="button" className="btn-ghost connector-btn" onClick={onKeep} aria-label={`No, keep ${label}`}>
                No
              </button>
            </div>
          ) : null}
        </div>
        <div className="rule-actions">
          <span className="rule-switch">
            <ToggleSwitch checked={rule.enabled} onChange={onToggle} aria-label={label} />
            <span className="rule-switch-text" aria-hidden="true">
              {rule.enabled ? 'On' : 'Off'}
            </span>
          </span>
          <button ref={registerEdit} type="button" className="btn-ghost connector-btn" onClick={onEdit} aria-label={`Edit ${label}`}>
            Edit
          </button>
          <button type="button" className="btn-ghost connector-btn" onClick={onAskRemove} disabled={confirming} aria-label={`Remove ${label}`}>
            Remove
          </button>
        </div>
      </div>
    </div>
  )
}

/** The add / edit form, inline in the page (not a modal). Errors show after the first Save press or when a field is left. */
function RuleForm({
  uid,
  form,
  readyConnectors,
  statusState,
  rules,
  modeNames,
  needsConfirm,
  onChange,
  onTouch,
  onSave,
  onCancel,
  onSetUp,
  onRetryStatus,
  formRef,
}) {
  const { draft, mode, saving, error } = form
  const editing = mode === 'edit'
  const ids = {
    title: `${uid}-title`,
    connector: `${uid}-connector`,
    modes: `${uid}-modes`,
    minutes: `${uid}-minutes`,
    minutesHelp: `${uid}-minutes-help`,
    minutesError: `${uid}-minutes-error`,
    ai: `${uid}-ai`,
    aiHelp: `${uid}-ai-help`,
    transcript: `${uid}-transcript`,
    transcriptWarn: `${uid}-transcript-warn`,
    recipients: `${uid}-recipients`,
    recipientsHelp: `${uid}-recipients-help`,
    recipientsError: `${uid}-recipients-error`,
    confirm: `${uid}-confirm`,
    confirmError: `${uid}-confirm-error`,
    connectorError: `${uid}-connector-error`,
  }
  const connector = readyConnectors.find((c) => c.id === draft.connectorId) || null
  const { errors } = validateRuleDraft(draft, connector, { rules, needsConfirm })
  const shown = (field) => (form.attempted || form.touched[field] ? errors[field] || '' : '')
  const takesRecipients = !!connector && (connector.needsRecipient === true || connector.recipientOptional === true)
  const recipientRequired = !!connector && connector.needsRecipient === true
  const options = modeOptions(modeNames, draft.modes)
  const anyMeeting = draft.modes.length === 0
  const noConnectors = readyConnectors.length === 0

  const submitOnEnter = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      onSave()
    }
  }

  return (
    <div
      ref={formRef}
      className="rule-form"
      role="group"
      aria-labelledby={ids.title}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          onCancel()
        }
      }}
    >
      <h4 id={ids.title} className="rule-form-title">
        {editing ? 'Edit rule' : 'New rule'}
      </h4>

      <div className="rule-field">
        {noConnectors ? (
          <p className="send-label">Connector</p>
        ) : (
          <label htmlFor={ids.connector} className="send-label">
            Connector
          </label>
        )}
        {noConnectors ? (
          <div className="rule-nodata">
            {statusState === 'unknown' ? (
              <p className="send-help" role="status">
                Checking which connectors are set up…
              </p>
            ) : statusState === 'failed' ? (
              <p className="send-help">
                What is set up could not be read right now.{' '}
                <button type="button" className="settings-link-btn" onClick={onRetryStatus}>
                  Try again
                </button>
              </p>
            ) : (
              <>
                <p className="send-help">
                  No connector is set up yet. A rule can only send through a connector that is ready, so set one up in the cards above first.
                </p>
                <div className="connector-actions">
                  <button id={ids.connector} type="button" className="btn-ghost connector-btn" onClick={onSetUp}>
                    Go to the connectors
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <SettingsSelect
            id={ids.connector}
            value={draft.connectorId}
            onChange={(e) => onChange({ connectorId: e.target.value, recipients: '' })}
            aria-label="Connector"
            fullWidth
          >
            <option value="" disabled={editing}>
              Choose a connector
            </option>
            {readyConnectors.map((c) => {
              const full = ruleLimitProblem(rules, c.id, draft.id) !== ''
              return (
                <option key={c.id} value={c.id} disabled={full && c.id !== draft.connectorId}>
                  {c.name}
                  {c.notReady ? ' (not set up)' : ''}
                  {full && c.id !== draft.connectorId ? ` (${RULE_LIMITS.maxPerConnector} rules already)` : ''}
                </option>
              )
            })}
          </SettingsSelect>
        )}
        {shown('connector') && !noConnectors ? (
          <p id={ids.connectorError} className="send-error" role="alert">
            {shown('connector')}
          </p>
        ) : null}
      </div>

      <fieldset className="rule-fieldset" aria-describedby={`${ids.modes}-help`}>
        <legend className="send-label">Meeting types</legend>
        <div className="rule-modes">
          <label className="send-check">
            <input
              type="checkbox"
              checked={anyMeeting}
              onChange={(e) => {
                if (e.target.checked) onChange({ modes: [] })
              }}
            />
            <span>Any meeting</span>
          </label>
          {options.map((o) => (
            <label key={o.name} className="send-check">
              <input
                type="checkbox"
                checked={o.selected}
                disabled={o.locked}
                onChange={(e) => onChange({ modes: toggleDraftMode(draft.modes, o.name, e.target.checked) })}
              />
              <span>
                {o.name}
                {o.missing ? ' (not a current mode)' : ''}
                {o.tooLong ? ' (name too long for a rule)' : ''}
              </span>
            </label>
          ))}
        </div>
        <p id={`${ids.modes}-help`} className="send-help">
          {modeNames.length
            ? 'The rule applies to meetings recorded in the modes you tick. Leave Any meeting ticked to match all of them.'
            : 'The modes you create in Profile will be listed here. Until then the rule applies to any meeting.'}
        </p>
      </fieldset>

      <div className="rule-field">
        <label htmlFor={ids.minutes} className="send-label">
          Only meetings of at least (minutes)
        </label>
        <input
          id={ids.minutes}
          type="number"
          inputMode="numeric"
          min={0}
          max={RULE_LIMITS.maxMinutes}
          step={1}
          className="input-shadow rule-number px-3 py-2 text-[13px]"
          value={draft.minutes}
          aria-invalid={shown('minutes') ? true : undefined}
          aria-describedby={`${ids.minutesHelp}${shown('minutes') ? ` ${ids.minutesError}` : ''}`}
          onChange={(e) => onChange({ minutes: e.target.value })}
          onBlur={() => onTouch('minutes')}
          onKeyDown={submitOnEnter}
        />
        <p id={ids.minutesHelp} className="send-help">
          0 means any length. Shorter meetings are skipped.
        </p>
        {shown('minutes') ? (
          <p id={ids.minutesError} className="send-error" role="alert">
            {shown('minutes')}
          </p>
        ) : null}
      </div>

      <div className="rule-field">
        <label className="send-check">
          <input
            id={ids.ai}
            type="checkbox"
            checked={draft.onlyAiSummary}
            aria-describedby={ids.aiHelp}
            onChange={(e) => onChange({ onlyAiSummary: e.target.checked })}
          />
          <span>Only AI summaries</span>
        </label>
        <p id={ids.aiHelp} className="send-warning">
          Skips meetings whose summary was not written by the AI.
        </p>
      </div>

      <div className="rule-field">
        <label className="send-check">
          <input
            id={ids.transcript}
            type="checkbox"
            checked={draft.includeTranscript}
            aria-describedby={ids.transcriptWarn}
            onChange={(e) => onChange({ includeTranscript: e.target.checked })}
          />
          <span>Include the full transcript</span>
        </label>
        <p id={ids.transcriptWarn} className={`send-warning ${draft.includeTranscript ? 'send-warning-on' : ''}`.trim()}>
          This sends everything that was said in every matching meeting.
        </p>
      </div>

      {takesRecipients ? (
        <div className="rule-field">
          <label htmlFor={ids.recipients} className="send-label">
            {recipientRequired ? 'Contact email' : 'To (optional)'}
          </label>
          <input
            id={ids.recipients}
            type="text"
            autoComplete="off"
            spellCheck={false}
            className="input-shadow w-full px-3 py-2 text-[13px]"
            placeholder={recipientRequired ? 'Email of the contact(s), separated by commas' : 'To (optional)'}
            value={draft.recipients}
            aria-invalid={shown('recipients') ? true : undefined}
            aria-describedby={`${ids.recipientsHelp}${shown('recipients') ? ` ${ids.recipientsError}` : ''}`}
            onChange={(e) => onChange({ recipients: e.target.value })}
            onBlur={() => onTouch('recipients')}
            onKeyDown={submitOnEnter}
          />
          <p id={ids.recipientsHelp} className="send-help">
            {connector.recipientHelp || `Up to 20 addresses, separated by commas. Every matching meeting goes to these.`}
          </p>
          {shown('recipients') ? (
            <p id={ids.recipientsError} className="send-error" role="alert">
              {shown('recipients')}
            </p>
          ) : null}
        </div>
      ) : null}

      {connector ? (
        <p className="rule-sends">
          <strong>What will be sent:</strong> {describeWhatWillBeSent(connector, draft.includeTranscript)}
        </p>
      ) : null}

      {needsConfirm ? (
        <div className="rule-field rule-consent">
          <label className="send-check">
            <input
              id={ids.confirm}
              type="checkbox"
              checked={draft.confirmed}
              aria-describedby={shown('confirm') ? ids.confirmError : undefined}
              aria-invalid={shown('confirm') ? true : undefined}
              onChange={(e) => onChange({ confirmed: e.target.checked })}
            />
            <span>Matching meetings will be sent without asking each time.</span>
          </label>
          {shown('confirm') ? (
            <p id={ids.confirmError} className="send-error" role="alert">
              {shown('confirm')}
            </p>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p className="send-error rule-save-error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="connector-actions">
        <button type="button" className="btn-glow connector-btn" onClick={onSave} disabled={saving} aria-busy={saving || undefined}>
          {saving ? 'Saving…' : 'Save rule'}
        </button>
        <button type="button" className="btn-ghost connector-btn" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
      </div>
    </div>
  )
}

/**
 * @param {object} props
 * @param {object[]} props.catalog the connector catalog (names, `sends`, recipient needs)
 * @param {object | null | undefined} props.status connectors:get-status (undefined while loading, null when it failed)
 * @param {boolean} props.statusKnown
 * @param {string[]} [props.modeNames] the Profile mode names offered as meeting types
 * @param {(tab: string, section?: string) => void} [props.onSelectTab]
 * @param {() => void} [props.onRetryStatus]
 * @param {() => void} [props.onSent] called after an automatic send, so the cards above refresh their "Last sent" lines
 * @param {object} [props.preview] seeds the first render (data, form, removeId, clearing, showAll, notice, now) and skips
 *   loading. Used by tests and screenshots only.
 */
export default function AutoSendRules({ catalog, status, statusKnown, modeNames = [], onSelectTab, onRetryStatus, onSent, preview }) {
  const uid = useId()
  // data: undefined = loading, null = could not load, otherwise { rules, paused, log }.
  const [data, setData] = useState(preview ? preview.data : undefined)
  const [form, setForm] = useState(preview?.form ?? null)
  const [removeId, setRemoveId] = useState(preview?.removeId ?? '')
  const [clearing, setClearing] = useState(preview?.clearing ?? false)
  const [showAll, setShowAll] = useState(preview?.showAll ?? false)
  const [notice, setNotice] = useState(preview?.notice ?? null)
  const [now, setNow] = useState(preview?.now ?? Date.now())
  const alive = useRef(true)
  const generation = useRef(0)
  const pendingFocus = useRef(null)
  const attempts = useRef(0)
  const editRefs = useRef(new Map())
  const addRef = useRef(null)
  const noRef = useRef(null)
  const clearNoRef = useRef(null)
  const clearRef = useRef(null)
  const logEmptyRef = useRef(null)
  const formRef = useRef(null)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // "5 minutes ago" ages while the tab stays open.
  useEffect(() => {
    if (preview?.now) return undefined
    const timer = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(timer)
  }, [preview])

  /** Reads the rules and the log. `quiet` keeps what is on screen and ignores a failure (used for refreshes). */
  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!ipc) {
      setData(null)
      return
    }
    const started = generation.current
    if (!quiet) setData(undefined)
    try {
      const next = normalizeRulesPayload(await ipc.invoke('connectors:rules:list'))
      if (!alive.current) return
      if (next) {
        // A change made while this was loading wins: its own reload follows it.
        if (started === generation.current) setData(next)
      } else if (!quiet) setData(null)
    } catch {
      if (alive.current && !quiet) setData(null)
    }
  }, [])

  useEffect(() => {
    if (!preview) void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once on open
  }, [load])

  // An automatic send just finished in the main process: show it without the user having to reopen the tab.
  useEffect(() => {
    if (!ipc || preview) return undefined
    const off = ipc.on('connectors:auto-send-result', () => {
      void load({ quiet: true })
      onSent?.()
    })
    return () => {
      if (typeof off === 'function') off()
    }
  }, [load, onSent, preview])

  // Keyboard focus follows what the user just did (after save, cancel, remove) once the target is on screen.
  useEffect(() => {
    const want = pendingFocus.current
    if (!want) return
    let el = null
    if (want.kind === 'edit') el = editRefs.current.get(want.id) || null
    else if (want.kind === 'add') el = addRef.current
    else if (want.kind === 'log-empty') el = logEmptyRef.current
    else if (want.kind === 'clear') el = clearRef.current
    if (el) {
      pendingFocus.current = null
      attempts.current = 0
      el.focus()
    } else if (++attempts.current > 6) {
      pendingFocus.current = null
      attempts.current = 0
    }
  })

  // Opening the form puts the keyboard in its first control; the inline confirms put it on "No".
  const formOpenKey = form ? `${form.mode}:${form.draft.id}` : ''
  useEffect(() => {
    if (!formOpenKey || preview) return
    const first = formRef.current?.querySelector('select, input, button')
    first?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when a different form opens
  }, [formOpenKey])
  useEffect(() => {
    if (removeId) noRef.current?.focus()
  }, [removeId])
  useEffect(() => {
    if (clearing) clearNoRef.current?.focus()
  }, [clearing])

  const rules = data ? data.rules : []
  const paused = data ? data.paused : false
  const labels = ruleLabels(rules, catalog)
  const entries = status?.connectors || {}
  const gmail = status?.gmail || {}
  const statusState = statusKnown ? 'known' : status === null ? 'failed' : 'unknown'

  // Connectors a rule can use: the ones that are set up. While editing, the rule's own connector stays listed.
  const readyConnectors = (Array.isArray(catalog) ? catalog : [])
    .filter((c) => isConnectorReady(c, entries[c.id], gmail) || (form?.mode === 'edit' && form.draft.connectorId === c.id))
    .map((c) => (isConnectorReady(c, entries[c.id], gmail) ? c : { ...c, notReady: true }))

  const mutate = () => {
    generation.current += 1
  }

  // ── pause ───────────────────────────────────────────────────────────────────────────────────────
  const setPaused = async (next) => {
    if (!data) return
    mutate()
    setNotice(null)
    setData((d) => (d ? { ...d, paused: next } : d))
    let r = null
    try {
      r = ipc ? await ipc.invoke('connectors:rules:set-paused', { paused: next }) : null
    } catch {
      r = null
    }
    if (!alive.current) return
    if (!r || r.ok !== true) {
      setData((d) => (d ? { ...d, paused: !next } : d))
      setNotice({ tone: 'error', text: 'Could not change this. Try again.' })
    }
    void load({ quiet: true })
  }

  // ── per-rule switch ─────────────────────────────────────────────────────────────────────────────
  const toggleRule = async (rule, next) => {
    mutate()
    setNotice(null)
    setData((d) => (d ? { ...d, rules: d.rules.map((x) => (x.id === rule.id ? { ...x, enabled: next } : x)) } : d))
    let r = null
    try {
      r = ipc ? await ipc.invoke('connectors:rules:save', { rule: { ...rule, enabled: next } }) : null
    } catch {
      r = null
    }
    if (!alive.current) return
    if (!r || r.ok !== true) {
      setData((d) => (d ? { ...d, rules: d.rules.map((x) => (x.id === rule.id ? { ...x, enabled: rule.enabled } : x)) } : d))
      setNotice({ tone: 'error', text: r && r.error ? friendlyRuleError(r.error, 'Could not change this rule. Try again.') : 'Could not change this rule. Try again.' })
    }
    void load({ quiet: true })
  }

  // ── remove ──────────────────────────────────────────────────────────────────────────────────────
  const removeRule = async (rule) => {
    const index = rules.findIndex((r) => r.id === rule.id)
    setRemoveId('')
    mutate()
    let r = null
    try {
      r = ipc ? await ipc.invoke('connectors:rules:remove', { id: rule.id }) : null
    } catch {
      r = null
    }
    if (!alive.current) return
    if (r && r.ok === true) {
      const left = rules.filter((x) => x.id !== rule.id)
      setData((d) => (d ? { ...d, rules: d.rules.filter((x) => x.id !== rule.id) } : d))
      setNotice({ tone: 'ok', text: 'Rule removed.' })
      const next = left[Math.min(index, left.length - 1)]
      pendingFocus.current = next ? { kind: 'edit', id: next.id } : { kind: 'add' }
    } else {
      setNotice({ tone: 'error', text: 'Could not remove that rule. Try again.' })
      pendingFocus.current = { kind: 'edit', id: rule.id }
    }
    void load({ quiet: true })
  }

  // ── add / edit form ─────────────────────────────────────────────────────────────────────────────
  const openCreate = () => {
    setRemoveId('')
    setNotice(null)
    const only = readyConnectors.length === 1 ? readyConnectors[0].id : ''
    setForm({ mode: 'create', draft: newRuleDraft(only), touched: {}, attempted: false, saving: false, error: '' })
  }
  const openEdit = (rule) => {
    setRemoveId('')
    setNotice(null)
    setForm({ mode: 'edit', draft: draftFromRule(rule), touched: {}, attempted: false, saving: false, error: '' })
  }
  const patchDraft = (patch) => setForm((f) => (f ? { ...f, error: '', draft: { ...f.draft, ...patch } } : f))
  const touch = (field) => setForm((f) => (f ? { ...f, touched: { ...f.touched, [field]: true } } : f))
  const closeForm = (focus) => {
    pendingFocus.current = focus
    setForm(null)
  }
  const cancelForm = () => {
    if (!form || form.saving) return
    closeForm(form.mode === 'edit' ? { kind: 'edit', id: form.draft.id } : { kind: 'add' })
  }

  const saveForm = async () => {
    if (!form || form.saving) return
    const connector = readyConnectors.find((c) => c.id === form.draft.connectorId) || null
    const needsConfirm = form.mode === 'create' && rules.length === 0
    const { errors, valid } = validateRuleDraft(form.draft, connector, { rules, needsConfirm })
    if (!valid) {
      setForm((f) => (f ? { ...f, attempted: true } : f))
      const first = RULE_FIELD_ORDER.find((k) => errors[k])
      const target = first ? document.getElementById(`${uid}-${first}`) : null
      target?.focus()
      return
    }
    mutate()
    setForm((f) => (f ? { ...f, saving: true, error: '' } : f))
    let r = null
    try {
      r = ipc ? await ipc.invoke('connectors:rules:save', { rule: ruleFromDraft(form.draft, connector) }) : null
    } catch {
      r = null
    }
    if (!alive.current) return
    if (!r || typeof r !== 'object') {
      setForm((f) => (f ? { ...f, saving: false, error: NOT_AVAILABLE } : f))
      return
    }
    if (r.ok !== true) {
      setForm((f) => (f ? { ...f, saving: false, error: friendlyRuleError(r.error, 'Could not save this rule. Check it and try again.') } : f))
      return
    }
    const saved = normalizeRulesPayload({ rules: r.rule ? [r.rule] : [] })?.rules[0] || null
    if (saved) {
      setData((d) => {
        if (!d) return d
        const exists = d.rules.some((x) => x.id === saved.id)
        return { ...d, rules: exists ? d.rules.map((x) => (x.id === saved.id ? saved : x)) : [...d.rules, saved] }
      })
    }
    setNotice({ tone: 'ok', text: form.mode === 'edit' ? 'Rule saved.' : 'Rule added.' })
    closeForm(saved ? { kind: 'edit', id: saved.id } : { kind: 'add' })
    void load({ quiet: true })
  }

  // ── log ─────────────────────────────────────────────────────────────────────────────────────────
  const clearLog = async () => {
    setClearing(false)
    mutate()
    let r = null
    try {
      r = ipc ? await ipc.invoke('connectors:rules:clear-log') : null
    } catch {
      r = null
    }
    if (!alive.current) return
    if (r && r.ok === true) {
      setData((d) => (d ? { ...d, log: [] } : d))
      setNotice({ tone: 'ok', text: 'The list was cleared.' })
      pendingFocus.current = { kind: 'log-empty' }
    } else {
      setNotice({ tone: 'error', text: 'Could not clear the list. Try again.' })
    }
    void load({ quiet: true })
  }

  const goToConnectors = () => {
    const first = Array.isArray(catalog) && catalog[0] ? catalog[0].id : ''
    onSelectTab?.('connectors', first ? `connector-${first}` : 'send-recap')
  }

  const autoStatus = describeAutoStatus(rules, paused)
  const limitReached = ruleLimitProblem(rules, '') !== ''
  const log = data ? sortLog(data.log) : []
  const visibleLog = showAll ? log : log.slice(0, LOG_PREVIEW_COUNT)
  const formInList = form?.mode === 'edit' ? form.draft.id : ''
  const needsConfirm = form?.mode === 'create' && rules.length === 0

  const renderForm = () => (
    <RuleForm
      uid={uid}
      form={form}
      readyConnectors={readyConnectors}
      statusState={statusState}
      rules={rules}
      modeNames={modeNames}
      needsConfirm={needsConfirm}
      onChange={patchDraft}
      onTouch={touch}
      onSave={() => void saveForm()}
      onCancel={cancelForm}
      onSetUp={goToConnectors}
      onRetryStatus={() => onRetryStatus?.()}
      formRef={formRef}
    />
  )

  return (
    <>
      <SettingsSection title="Automatic sending" description="Send a recap without pressing Send. Off until you create a rule." anchor="automatic-sending">
        <div className="connector-intro">
          <p>
            Automatic sending is off until you create a rule. A rule sends one recap to one connector when a saved meeting
            matches it. Nothing else is sent automatically. If <strong>Don&apos;t save meeting recaps</strong> is on, no recap is
            made, so nothing is sent.
          </p>
        </div>

        {data === undefined ? (
          <p className="settings-note settings-note-info" role="status">
            Loading automatic rules…
          </p>
        ) : null}
        {data === null ? (
          <SettingsNote tone="warning">
            Automatic rules are not available right now.{' '}
            <button type="button" className="settings-link-btn" onClick={() => void load()}>
              Try again
            </button>
          </SettingsNote>
        ) : null}

        {data ? (
          <>
            <SettingsRow
              label="Pause automatic sending"
              hint="Stops every rule at once. Your rules stay saved."
              anchor="automatic-sending-pause"
            >
              <ToggleSwitch checked={paused} onChange={(v) => void setPaused(v)} />
            </SettingsRow>
            {/* Wrapped, because the section body zeroes the top margin of its direct children. */}
            <div className="rule-statusbar">
              {/* With no rules and not paused the intro above and the empty state below already say it; a third line is noise. */}
              {rules.length || paused ? (
                <p className={`rule-status rule-status-${autoStatus.tone}`} role="status">
                  {autoStatus.text}
                </p>
              ) : null}
              <div className="rule-notice" role="status" aria-live="polite">
                {notice ? <p className={`connector-result ${notice.tone === 'error' ? 'connector-result-error' : ''}`.trim()}>{notice.text}</p> : null}
              </div>
            </div>

            {rules.length ? (
              <ul className={`rule-list ${paused ? 'rule-list-paused' : ''}`.trim()} aria-label="Automatic rules">
                {rules.map((rule) => (
                  <li key={rule.id} className="rule-item">
                    {formInList === rule.id && form ? (
                      renderForm()
                    ) : (
                      <RuleRow
                        rule={rule}
                        label={labels[rule.id]}
                        desc={describeRule(rule, catalog)}
                        notReady={
                          statusKnown &&
                          !isConnectorReady(
                            (Array.isArray(catalog) ? catalog : []).find((c) => c.id === rule.connectorId),
                            entries[rule.connectorId],
                            gmail,
                          )
                        }
                        confirming={removeId === rule.id}
                        onToggle={(v) => void toggleRule(rule, v)}
                        onEdit={() => openEdit(rule)}
                        onAskRemove={() => setRemoveId(rule.id)}
                        onRemove={() => void removeRule(rule)}
                        onKeep={() => {
                          setRemoveId('')
                          pendingFocus.current = { kind: 'edit', id: rule.id }
                        }}
                        registerEdit={(el) => {
                          if (el) editRefs.current.set(rule.id, el)
                          else editRefs.current.delete(rule.id)
                        }}
                        noRef={noRef}
                      />
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rule-empty">No automatic rules. Nothing is sent unless you press Send on a meeting.</p>
            )}

            {form?.mode === 'create' ? (
              <div className="rule-create">{renderForm()}</div>
            ) : (
              <div className="rule-add">
                <div className="connector-actions">
                  <button ref={addRef} type="button" className="btn-glow connector-btn" onClick={openCreate} disabled={limitReached}>
                    Add rule
                  </button>
                  {limitReached ? <span className="send-help rule-limit">{`You can have up to ${RULE_LIMITS.maxRules} rules.`}</span> : null}
                </div>
              </div>
            )}
          </>
        ) : null}
      </SettingsSection>

      {data ? (
        <SettingsSection
          title="Recent automatic sends"
          description="Newest first. Only the meeting title and the result are kept here, never the recap or who it went to."
          anchor="automatic-send-log"
        >
          {log.length ? (
            <>
              <ul className="rule-log">
                {visibleLog.map((entry, i) => {
                  const row = describeLogEntry(entry, catalog, now)
                  return (
                    <li key={`${entry.at}-${entry.ruleId}-${entry.sessionId}-${i}`} className="rule-log-row">
                      <span className={`rule-chip rule-chip-${row.kind}`}>{row.label}</span>
                      <div className="rule-log-main">
                        <p className="rule-log-line">
                          <strong>{row.connectorName}</strong>
                          <span className="rule-sep" aria-hidden="true">
                            {' · '}
                          </span>
                          <span className="rule-log-title">{row.title}</span>
                        </p>
                        <p className="rule-log-meta">
                          {row.when ? (
                            <time dateTime={row.iso || undefined} title={row.whenTitle || undefined}>
                              {row.when}
                            </time>
                          ) : null}
                          {row.when && row.detail ? (
                            <span className="rule-sep" aria-hidden="true">
                              {' · '}
                            </span>
                          ) : null}
                          {row.detail ? <span className={row.kind === 'failed' ? 'rule-log-fail' : ''}>{row.detail}</span> : null}
                        </p>
                      </div>
                    </li>
                  )
                })}
              </ul>
              <div className="rule-log-actions">
                <div className="connector-actions">
                  {log.length > LOG_PREVIEW_COUNT ? (
                    <button type="button" className="btn-ghost connector-btn" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
                      {showAll ? 'Show fewer' : `Show all ${log.length}`}
                    </button>
                  ) : null}
                  {clearing ? (
                    <span
                      className="connector-confirm"
                      role="group"
                      aria-label="Clear the list of automatic sends?"
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          setClearing(false)
                          pendingFocus.current = { kind: 'clear' }
                        }
                      }}
                    >
                      <span className="connector-ask">Clear the list?</span>
                      <button type="button" className="btn-ghost connector-btn" onClick={() => void clearLog()} aria-label="Yes, clear the list">
                        Yes
                      </button>
                      <button
                        ref={clearNoRef}
                        type="button"
                        className="btn-ghost connector-btn"
                        onClick={() => {
                          setClearing(false)
                          pendingFocus.current = { kind: 'clear' }
                        }}
                        aria-label="No, keep the list"
                      >
                        No
                      </button>
                    </span>
                  ) : (
                    <button ref={clearRef} type="button" className="btn-ghost connector-btn" onClick={() => setClearing(true)} aria-label="Clear recent automatic sends">
                      Clear
                    </button>
                  )}
                </div>
                {clearing ? <p className="settings-field-hint connector-test-hint">Clearing also forgets which meetings were already sent.</p> : null}
              </div>
            </>
          ) : (
            <p ref={logEmptyRef} tabIndex={-1} className="rule-empty rule-log-empty">
              Nothing has been sent automatically yet.
            </p>
          )}
        </SettingsSection>
      ) : null}
    </>
  )
}
