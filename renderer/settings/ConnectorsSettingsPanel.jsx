// Copyright (c) 2026 VeilAssist. All rights reserved.
// Connectors tab: send ONE saved meeting recap to another tool, only when the user presses Send on a meeting.
// This page sets each connector up (details, Test, Remove); the Send button lives in the meeting details window.
// Nothing here sends a recap, and nothing runs until the tab is open. Credentials are never shown back.

import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { ChevronRight, ExternalLink } from './icons'
import { ConnectorIcon } from './connectorIcons'
import { createIpcShim } from '../shared/ipcShim'
import AutoSendRules from './AutoSendRules'
import { SettingsNote, SettingsPage, SettingsSection } from './SettingsComponents'
import { formatLatency } from './settingsFormatters'
import {
  describeLastEvent,
  fieldsToSave,
  formState,
  friendlyConnectorError,
  groupCatalog,
  modeNamesFrom,
  statusChipFor,
} from './connectorsUi.js'

const ipc = createIpcShim()

const NOT_AVAILABLE = 'Not available right now.'

/** One saved-or-empty input of a connector. A saved secret shows "Saved" and a Replace button, never its value. */
function ConnectorField({ connector, field, value, onChange, configured, revealed, onReveal, onEnter }) {
  const id = useId()
  const secret = field.kind === 'secret'
  const hidden = secret && configured && !revealed
  const saved = configured && !secret
  return (
    <div className="connector-field">
      <div className="connector-field-head">
        <label htmlFor={hidden ? undefined : id} className="settings-field-label connector-field-label" id={`${id}-label`}>
          {field.label}
        </label>
        {configured && secret ? <span className="settings-advance-badge rounded-full border px-[7px] py-0.5 text-[10px] font-semibold">Saved</span> : null}
      </div>
      {hidden ? (
        <button
          type="button"
          className="btn-ghost connector-btn"
          onClick={onReveal}
          aria-label={`Replace ${field.label} of ${connector.name}`}
        >
          Replace
        </button>
      ) : (
        <input
          id={id}
          type={secret ? 'password' : 'text'}
          inputMode={field.kind === 'url' ? 'url' : undefined}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              onEnter()
            }
          }}
          placeholder={saved ? 'Saved. Type a new one to change it.' : field.placeholder || ''}
          className="input-shadow w-full px-3 py-2.5 text-[13px]"
        />
      )}
      {field.help ? <p className="settings-field-hint connector-field-help">{field.help}</p> : null}
    </div>
  )
}

/** Steps, instructions link and the plain sentence about what leaves the PC. Shared by every connector. */
function ConnectorGuide({ connector }) {
  return (
    <>
      <ol className="connector-steps">
        {(connector.setup || []).map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {connector.helpUrl ? (
        <p className="connector-link-row">
          <a href={connector.helpUrl} target="_blank" rel="noopener noreferrer" className="settings-link-btn">
            {`Open ${connector.name} instructions`}
            <ExternalLink size={12} strokeWidth={2} className="ml-1" aria-hidden="true" />
          </a>
        </p>
      ) : null}
    </>
  )
}

/** Gmail has no fields: it uses the Google sign-in. Connect, Cancel, Disconnect and Test, or a pointer to Meetings. */
function GmailBody({ connector, gmail, onChanged, onSelectTab }) {
  const [connecting, setConnecting] = useState(false)
  const [message, setMessage] = useState(null)
  const [test, setTest] = useState(null)
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const connected = gmail?.connected === true
  const oauthReady = gmail?.oauthReady === true

  const connect = async () => {
    if (connecting) return
    setConnecting(true)
    setMessage(null)
    try {
      const r = ipc ? await ipc.invoke('gmail:connect') : null
      if (!alive.current) return
      if (!r || typeof r !== 'object') setMessage({ tone: 'error', text: NOT_AVAILABLE })
      else if (!r.ok) setMessage({ tone: 'error', text: friendlyConnectorError(r.error, 'Google sign-in failed. Try again.') })
      else if (!r.connected) setMessage({ tone: 'error', text: 'Google did not allow email drafts. Try again and allow it when asked.' })
      else setMessage({ tone: 'ok', text: 'Connected.' })
    } catch {
      if (alive.current) setMessage({ tone: 'error', text: NOT_AVAILABLE })
    } finally {
      if (alive.current) setConnecting(false)
      onChanged()
    }
  }

  const cancel = async () => {
    try {
      await ipc?.invoke('gmail:cancel-connect')
    } catch {
      /* the sign-in window is closed either way */
    }
    if (alive.current) {
      setConnecting(false)
      setMessage({ tone: 'info', text: 'Google sign-in cancelled.' })
    }
    onChanged()
  }

  const disconnect = async () => {
    setBusy(true)
    setMessage(null)
    try {
      await ipc?.invoke('gmail:disconnect')
      if (alive.current) {
        setTest(null)
        setMessage({ tone: 'info', text: 'Disconnected from Google.' })
      }
    } catch {
      if (alive.current) setMessage({ tone: 'error', text: NOT_AVAILABLE })
    } finally {
      if (alive.current) setBusy(false)
      onChanged()
    }
  }

  const runTest = async () => {
    setTest({ state: 'testing' })
    let result
    try {
      const r = ipc ? await ipc.invoke('connectors:test', { id: connector.id }) : null
      if (!r || typeof r !== 'object') result = { state: 'error', text: NOT_AVAILABLE }
      else if (r.ok) result = { state: 'ok', text: `Working${formatLatency(r.latencyMs) ? ` · ${formatLatency(r.latencyMs)}` : ''}` }
      else result = { state: 'error', text: friendlyConnectorError(r.error, 'The test did not pass. Try again.') }
    } catch {
      result = { state: 'error', text: NOT_AVAILABLE }
    }
    if (alive.current) setTest(result)
    onChanged()
  }

  return (
    <div className="connector-gmail">
      {connected ? (
        <>
          <p className="connector-connected">
            Connected as <strong>{gmail?.connectedEmail || 'your Google account'}</strong>
          </p>
          <div className="connector-actions">
            <button
              type="button"
              className="btn-ghost connector-btn"
              onClick={() => void runTest()}
              disabled={test?.state === 'testing'}
              aria-busy={test?.state === 'testing' || undefined}
              aria-label="Test Gmail"
            >
              {test?.state === 'testing' ? 'Testing…' : 'Test'}
            </button>
            <button type="button" className="btn-ghost connector-btn" onClick={() => void disconnect()} disabled={busy} aria-label="Disconnect Gmail">
              Disconnect
            </button>
          </div>
          <p className="settings-field-hint connector-test-hint">{connector.testDescription}</p>
        </>
      ) : !oauthReady ? (
        <>
          <SettingsNote tone="warning">Add your Google client ID and secret in Meetings first.</SettingsNote>
          <div className="connector-actions">
            <button type="button" className="btn-ghost connector-btn" onClick={() => onSelectTab?.('meetings', 'calendar-developer-setup')}>
              Open Meetings
            </button>
          </div>
        </>
      ) : connecting ? (
        <>
          <p className="connector-connected" role="status">
            Waiting for Google. Finish signing in in your browser.
          </p>
          <div className="connector-actions">
            <button type="button" className="btn-ghost connector-btn" disabled aria-busy="true">
              Connecting…
            </button>
            <button type="button" className="btn-ghost connector-btn" onClick={() => void cancel()} aria-label="Cancel Google sign-in">
              Cancel
            </button>
          </div>
        </>
      ) : (
        <div className="connector-actions">
          <button type="button" className="btn-glow connector-btn" onClick={() => void connect()}>
            Connect Google
          </button>
        </div>
      )}
      <div role="status" aria-live="polite">
        {test && test.state !== 'testing' ? (
          <p className={`connector-result ${test.state === 'error' ? 'connector-result-error' : ''}`.trim()}>{test.text}</p>
        ) : null}
        {message ? <p className={`connector-result ${message.tone === 'error' ? 'connector-result-error' : ''}`.trim()}>{message.text}</p> : null}
      </div>
    </div>
  )
}

/** The setup form of a connector with details to save (everything except Gmail). */
function ConnectorForm({ connector, configured, onChanged }) {
  const [drafts, setDrafts] = useState({})
  const [revealed, setRevealed] = useState({})
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [notice, setNotice] = useState('')
  const [test, setTest] = useState(null)
  const [confirming, setConfirming] = useState(false)
  const [removing, setRemoving] = useState(false)
  const alive = useRef(true)
  const noRef = useRef(null)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    if (confirming) noRef.current?.focus()
  }, [confirming])

  const fields = Array.isArray(connector.fields) ? connector.fields : []
  const { dirty, valid } = formState(connector, drafts, configured)
  const canSave = dirty && valid && !saving

  const save = async () => {
    if (!canSave) return
    setSaving(true)
    setSaveError('')
    setNotice('')
    try {
      const r = ipc ? await ipc.invoke('connectors:save', { id: connector.id, fields: fieldsToSave(connector, drafts) }) : null
      if (!alive.current) return
      if (!r || typeof r !== 'object') setSaveError(NOT_AVAILABLE)
      else if (!r.ok) setSaveError(friendlyConnectorError(r.error, 'Could not save. Check the details and try again.'))
      else {
        setDrafts({})
        setRevealed({})
        setTest(null)
        setNotice('Saved on this device. Use Test to check it.')
      }
    } catch {
      if (alive.current) setSaveError(NOT_AVAILABLE)
    } finally {
      if (alive.current) setSaving(false)
      onChanged()
    }
  }

  const runTest = async () => {
    if (test?.state === 'testing') return
    setTest({ state: 'testing' })
    setNotice('')
    let result
    try {
      const r = ipc ? await ipc.invoke('connectors:test', { id: connector.id }) : null
      if (!r || typeof r !== 'object') {
        result = { state: 'error', text: NOT_AVAILABLE }
      } else if (r.ok) {
        const ms = formatLatency(r.latencyMs)
        const detail = r.detail ? friendlyConnectorError(r.detail, '') : ''
        result = { state: 'ok', text: `Working${ms ? ` · ${ms}` : ''}`, detail }
      } else {
        result = { state: 'error', text: friendlyConnectorError(r.error, 'The test did not pass. Check the details and try again.') }
      }
    } catch {
      result = { state: 'error', text: NOT_AVAILABLE }
    }
    if (alive.current) setTest(result)
    onChanged()
  }

  const remove = async () => {
    setConfirming(false)
    setRemoving(true)
    setSaveError('')
    try {
      const r = ipc ? await ipc.invoke('connectors:remove', { id: connector.id }) : null
      if (!alive.current) return
      if (r && r.ok) {
        setDrafts({})
        setRevealed({})
        setTest(null)
        setNotice('Removed. The saved details were deleted from this device.')
      } else {
        setSaveError('Could not remove it. Try again.')
      }
    } catch {
      if (alive.current) setSaveError('Could not remove it. Try again.')
    } finally {
      if (alive.current) setRemoving(false)
      onChanged()
    }
  }

  return (
    <>
      <div className="connector-fields">
        {fields.map((f) => (
          <ConnectorField
            key={f.key}
            connector={connector}
            field={f}
            value={drafts[f.key] || ''}
            onChange={(v) => setDrafts((d) => ({ ...d, [f.key]: v }))}
            configured={configured}
            revealed={!!revealed[f.key]}
            onReveal={() => setRevealed((r) => ({ ...r, [f.key]: true }))}
            onEnter={() => void save()}
          />
        ))}
      </div>
      {saveError ? (
        <p className="connector-error" role="alert">
          {saveError}
        </p>
      ) : null}
      <p className="connector-sends">
        <strong>What is sent:</strong> {connector.sends}
      </p>
      <div className="connector-actions">
        <button
          type="button"
          className="btn-glow connector-btn"
          onClick={() => void save()}
          disabled={!canSave}
          aria-busy={saving || undefined}
          aria-label={`Save ${connector.name}`}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button
          type="button"
          className="btn-ghost connector-btn"
          onClick={() => void runTest()}
          disabled={!configured || dirty || test?.state === 'testing'}
          aria-busy={test?.state === 'testing' || undefined}
          aria-label={`Test ${connector.name}`}
        >
          {test?.state === 'testing' ? 'Testing…' : 'Test'}
        </button>
        {configured ? (
          confirming ? (
            <span className="connector-confirm" role="group" aria-label={`Remove ${connector.name}?`}>
              <span className="connector-ask">Remove?</span>
              <button type="button" className="btn-ghost connector-btn" onClick={() => void remove()} aria-label={`Yes, remove ${connector.name}`}>
                Yes
              </button>
              <button
                ref={noRef}
                type="button"
                className="btn-ghost connector-btn"
                onClick={() => setConfirming(false)}
                aria-label={`No, keep ${connector.name}`}
              >
                No
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="btn-ghost connector-btn"
              onClick={() => setConfirming(true)}
              disabled={removing}
              aria-label={`Remove ${connector.name}`}
            >
              {removing ? 'Removing…' : 'Remove'}
            </button>
          )
        ) : null}
      </div>
      {confirming ? <p className="settings-field-hint connector-test-hint">This deletes the saved details from this device.</p> : null}
      <p className="settings-field-hint connector-test-hint">
        {dirty && configured ? 'Save your changes before testing them.' : connector.testDescription}
      </p>
      <div role="status" aria-live="polite">
        {test && test.state !== 'testing' ? (
          <p className={`connector-result ${test.state === 'error' ? 'connector-result-error' : ''}`.trim()}>
            {test.text}
            {test.detail ? ` ${test.detail}` : ''}
          </p>
        ) : null}
        {notice ? <p className="connector-result">{notice}</p> : null}
      </div>
    </>
  )
}

/** One connector: name, summary, status chip and the Set up / Edit disclosure with its form. */
export function ConnectorCard({ connector, entry, gmail, statusKnown, onChanged, onSelectTab, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen)
  const nameId = useId()
  const bodyId = useId()
  const toggleRef = useRef(null)
  const chip = statusChipFor(connector, entry, gmail)
  const last = describeLastEvent(entry)
  const ready = chip.ready
  const configured = connector.id === 'gmail' ? ready : entry?.configured === true
  const chipLabel = statusKnown ? chip.label : 'Checking…'

  const onKeyDown = (e) => {
    if (e.key === 'Escape' && open) {
      e.preventDefault()
      setOpen(false)
      toggleRef.current?.focus()
    }
  }

  return (
    <article className={`connector-card ${open ? 'connector-card-open' : ''}`.trim()} data-settings-anchor={`connector-${connector.id}`} aria-labelledby={nameId} onKeyDown={onKeyDown}>
      <button
        ref={toggleRef}
        type="button"
        className="connector-row"
        aria-expanded={open}
        aria-controls={bodyId}
        aria-label={`${ready ? 'Edit' : 'Set up'} ${connector.name}`}
        onClick={() => setOpen((v) => !v)}
      >
        <ConnectorIcon id={connector.id} name={connector.name} size={20} />
        <span className="connector-main">
          <span id={nameId} className="connector-name">
            {connector.name}
          </span>
          <span className="connector-summary truncate">{connector.summary}</span>
          <span className="connector-row-meta">
            <span className={`connector-chip ${statusKnown && ready ? 'connector-chip-ready' : ''}`.trim()}>{chipLabel}</span>
            {statusKnown && chip.hint ? <span className="connector-hint truncate">{chip.hint}</span> : null}
            {last.text ? (
              <span className={`connector-last ${last.tone === 'error' ? 'connector-last-error' : ''}`.trim()}>{last.text}</span>
            ) : null}
          </span>
        </span>
        <span className="connector-row-action" aria-hidden="true">
          {ready ? 'Edit' : 'Set up'}
          <ChevronRight size={16} className={`connector-chevron ${open ? 'connector-chevron-open' : ''}`.trim()} />
        </span>
      </button>
      <div id={bodyId} className="connector-body" role="group" aria-labelledby={nameId} hidden={!open}>
        <ConnectorGuide connector={connector} />
        {connector.id === 'gmail' ? (
          <>
            <p className="connector-sends">
              <strong>What is sent:</strong> {connector.sends}
            </p>
            <GmailBody connector={connector} gmail={gmail} onChanged={onChanged} onSelectTab={onSelectTab} />
          </>
        ) : (
          <ConnectorForm connector={connector} configured={configured} onChanged={onChanged} />
        )}
      </div>
    </article>
  )
}

/**
 * @param {object} props
 * @param {(tab: string, section?: string) => void} [props.onSelectTab]
 * @param {object[]} [props.modes] the Profile modes (`{ name }`); their names are the meeting types a rule can pick
 */
export default function ConnectorsSettingsPanel({ onSelectTab, modes }) {
  const modeNames = modeNamesFrom(modes)
  // catalog / status: undefined = still loading, null = not available.
  const [catalog, setCatalog] = useState(undefined)
  const [status, setStatus] = useState(undefined)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const loadCatalog = useCallback(async () => {
    if (!ipc) {
      setCatalog(null)
      return
    }
    setCatalog(undefined)
    try {
      const c = await ipc.invoke('connectors:get-catalog')
      if (alive.current) setCatalog(Array.isArray(c) && c.length ? c : null)
    } catch {
      if (alive.current) setCatalog(null)
    }
  }, [])

  const refreshStatus = useCallback(async () => {
    if (!ipc) {
      setStatus(null)
      return
    }
    try {
      const s = await ipc.invoke('connectors:get-status')
      if (alive.current) setStatus(s && typeof s === 'object' ? s : null)
    } catch {
      if (alive.current) setStatus(null)
    }
  }, [])

  // Both are local reads: they never wait on the internet, so the page is usable offline.
  useEffect(() => {
    void loadCatalog()
    void refreshStatus()
  }, [loadCatalog, refreshStatus])

  const groups = groupCatalog(catalog)
  const statusKnown = status !== undefined && status !== null
  const entries = status?.connectors || {}
  const gmail = status?.gmail || {}
  const connectedCount = statusKnown
    ? (Array.isArray(catalog) ? catalog : []).filter((c) => {
        if (c.id === 'gmail') return !!gmail?.connected || !!gmail?.email
        return entries[c.id]?.configured === true
      }).length
    : null

  return (
    <SettingsPage
      title="Connectors"
      description="Connect VeilAssist to the tools you use. Meeting notes stay on this computer until you send them, or until a rule you made sends them."
    >
      <SettingsSection title="Send a recap" description="Credentials are stored encrypted on this device." anchor="send-recap">
        <div className="connector-intro connector-intro-master">
          <div className="connector-master-card" data-settings-anchor="connectors-master">
            <div className="connector-master-copy">
              <p className="connector-master-hint">
                Open a saved meeting in Meetings and choose <strong>Send to…</strong>. Pick a connection, check what will be
                sent, and press Send. Each press sends one recap. The transcript is included only if you tick the box.
              </p>
              {statusKnown ? (
                <p className="connector-master-status" role="status">
                  <span className={`connector-chip ${connectedCount > 0 ? 'connector-chip-ready' : ''}`.trim()}>
                    {connectedCount > 0 ? `${connectedCount} ready` : 'None set up'}
                  </span>
                  <span className="connector-hint">Credentials stay encrypted on this device.</span>
                </p>
              ) : null}
            </div>
            <button type="button" className="btn-glow connector-btn" onClick={() => onSelectTab?.('meetings', 'session-recaps')}>
              Open Meetings
            </button>
          </div>
        </div>
      </SettingsSection>

      {catalog === undefined ? (
        <p className="settings-note settings-note-info" role="status">
          Loading connectors…
        </p>
      ) : null}
      {catalog === null ? (
        <SettingsNote tone="warning">
          The connector list is not available right now.{' '}
          <button type="button" className="settings-link-btn" onClick={() => void loadCatalog()}>
            Try again
          </button>
        </SettingsNote>
      ) : null}
      {status === null && catalog ? (
        <SettingsNote>
          What is set up could not be read right now.{' '}
          <button type="button" className="settings-link-btn" onClick={() => void refreshStatus()}>
            Try again
          </button>
        </SettingsNote>
      ) : null}

      {Array.isArray(catalog) && catalog.length ? (
        <div className="connector-connections-head">
          <h3 className="connector-connections-title">Connections</h3>
          {statusKnown ? (
            <span className="connector-connections-count" role="status">
              {connectedCount} of {catalog.length} set up
            </span>
          ) : null}
        </div>
      ) : null}

      {groups.map((g) => (
        <SettingsSection key={g.name} title={g.name}>
          <div className="connector-list">
            {g.items.map((c) => (
              <ConnectorCard
                key={c.id}
                connector={c}
                entry={entries[c.id]}
                gmail={gmail}
                statusKnown={statusKnown}
                onChanged={refreshStatus}
                onSelectTab={onSelectTab}
              />
            ))}
          </div>
        </SettingsSection>
      ))}

      {Array.isArray(catalog) ? (
        <AutoSendRules
          catalog={catalog}
          status={status}
          statusKnown={statusKnown}
          modeNames={modeNames}
          onSelectTab={onSelectTab}
          onRetryStatus={refreshStatus}
          onSent={refreshStatus}
        />
      ) : null}
    </SettingsPage>
  )
}
