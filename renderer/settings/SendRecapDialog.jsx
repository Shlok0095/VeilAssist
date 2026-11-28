// Copyright (c) 2026 VeilAssist. All rights reserved.
// "Send this recap": the only place a recap leaves the PC. Pick one connector that is already set up, check what
// will be sent, and press Send. Nothing is sent on open, on pick or on tick. The result stays on screen until Done.

import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createIpcShim } from '../shared/ipcShim'
import { useDialogA11y } from './SettingsComponents'
import {
  MAX_RECIPIENTS,
  describeSendResult,
  isConnectorReady,
  parseRecipients,
  recipientProblem,
  statusChipFor,
} from './connectorsUi.js'

const ipc = createIpcShim()

const NOT_AVAILABLE = 'Not available right now.'

/**
 * @param {object} props
 * @param {string} props.sessionId  the saved meeting to send (the main process reads its own copy of it)
 * @param {() => void} props.onClose
 * @param {(tab: string, section?: string) => void} [props.onOpenTab] switch Settings to another tab (closes the meeting first)
 * @param {object} [props.preview] seeds the first render with loaded data (catalog, status, selectedId, recipients,
 *   includeTranscript, touched, sending, result) and skips loading. Used by tests and screenshots only.
 */
export default function SendRecapDialog({ sessionId, onClose, onOpenTab, preview }) {
  const cardRef = useRef(null)
  const footerRef = useRef(null)
  const errorRef = useRef(null)
  const resultRef = useRef(null)
  const titleId = useId()
  const groupId = useId()
  const recipientsId = useId()
  const warnId = useId()
  const alive = useRef(true)

  // catalog / status: undefined = loading, null = not available.
  const [catalog, setCatalog] = useState(preview ? preview.catalog : undefined)
  const [status, setStatus] = useState(preview ? preview.status : undefined)
  const [selectedId, setSelectedId] = useState(preview?.selectedId ?? '')
  const [includeTranscript, setIncludeTranscript] = useState(preview?.includeTranscript ?? false)
  const [recipients, setRecipients] = useState(preview?.recipients ?? '')
  const [touched, setTouched] = useState(preview?.touched ?? false)
  const [sending, setSending] = useState(preview?.sending ?? false)
  const [result, setResult] = useState(preview?.result ?? null)

  // While a send is running the dialog cannot be dismissed, so its result is never lost.
  const guardedClose = useCallback(() => {
    if (!sending) onClose()
  }, [sending, onClose])
  useDialogA11y(true, guardedClose, cardRef)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const load = useCallback(async () => {
    setCatalog(undefined)
    setStatus(undefined)
    if (!ipc) {
      setCatalog(null)
      setStatus(null)
      return
    }
    try {
      const [c, s] = await Promise.all([ipc.invoke('connectors:get-catalog'), ipc.invoke('connectors:get-status')])
      if (!alive.current) return
      setCatalog(Array.isArray(c) ? c : null)
      setStatus(s && typeof s === 'object' ? s : null)
    } catch {
      if (alive.current) {
        setCatalog(null)
        setStatus(null)
      }
    }
  }, [])

  useEffect(() => {
    if (!preview) void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once on open
  }, [load])

  const gmail = status?.gmail || {}
  const entries = status?.connectors || {}
  const ready = (Array.isArray(catalog) ? catalog : []).filter((c) => isConnectorReady(c, entries[c.id], gmail))
  // One connector set up: it is chosen for you. Several: the choice is yours.
  const chosenId = selectedId || (ready.length === 1 ? ready[0].id : '')
  const chosen = ready.find((c) => c.id === chosenId) || null
  const takesRecipients = !!chosen && (chosen.needsRecipient === true || chosen.recipientOptional === true)
  const recipientRequired = !!chosen && chosen.needsRecipient === true
  const problem = takesRecipients ? recipientProblem(recipients, { required: recipientRequired }) : ''
  const canSend = !!chosen && !problem && !sending && !result
  // Show the field's message after the first send attempt or when the user leaves the field.
  const shownProblem = touched ? problem : ''
  // The dialog body scrolls on a small window: bring a new message into view so Send is never disabled without a reason.
  useEffect(() => {
    if (shownProblem) errorRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [shownProblem])

  const send = async () => {
    if (!chosen) return
    setTouched(true)
    if (problem || sending) return
    setSending(true)
    setResult(null)
    let r = null
    try {
      r = ipc
        ? await ipc.invoke('connectors:send', {
            id: chosen.id,
            sessionId,
            recipientEmails: takesRecipients ? parseRecipients(recipients).emails : [],
            includeTranscript: includeTranscript === true,
          })
        : null
    } catch {
      r = null
    }
    if (!alive.current) return
    setResult({ connectorId: chosen.id, ...describeSendResult(chosen, r) })
    setSending(false)
  }

  const retry = () => {
    setResult(null)
    setTouched(false)
  }

  // After a send the form is replaced by its result: keep the keyboard user on the next useful button.
  // The result is the point of the dialog: on a small window it is scrolled into view, not left below the fold.
  useEffect(() => {
    if (result) {
      footerRef.current?.querySelector('button')?.focus()
      resultRef.current?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [result])

  const goTo = (tab, section) => {
    onClose()
    onOpenTab?.(tab, section)
  }

  const loading = catalog === undefined || status === undefined
  const failed = !loading && (catalog === null || status === null)

  return (
    <div className="send-overlay">
      <div ref={cardRef} className="send-card" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <div className="send-head">
          <h3 id={titleId} className="send-title">
            Send this recap
          </h3>
          <button type="button" className="btn-ghost send-close" onClick={guardedClose} disabled={sending} aria-label="Close Send this recap">
            ×
          </button>
        </div>

        {/* A scroller with nothing focusable in it would become a stray tab stop, so it stays out of the tab order. */}
        <div className="send-body" tabIndex={-1}>
          {loading ? (
            <p className="send-note" role="status">
              Loading connectors…
            </p>
          ) : failed ? (
            <>
              <p className="send-note" role="alert">
                Connectors are not available right now.
              </p>
              <button type="button" className="btn-ghost send-btn" onClick={() => void load()}>
                Try again
              </button>
            </>
          ) : ready.length === 0 ? (
            <>
              <p className="send-note send-note-strong">No connectors set up yet</p>
              <p className="send-note">Set one up in Settings, then come back and press Send. Nothing is sent until you do.</p>
              <button type="button" className="btn-glow send-btn" onClick={() => goTo('connectors')}>
                Set up connectors
              </button>
            </>
          ) : (
            <>
              <div role="radiogroup" aria-labelledby={groupId} className="send-group">
                <p id={groupId} className="send-label">
                  Send to
                </p>
                {ready.map((c) => {
                  const chip = statusChipFor(c, entries[c.id], gmail)
                  return (
                    <label key={c.id} className={`send-option ${chosenId === c.id ? 'send-option-on' : ''}`.trim()}>
                      <input
                        type="radio"
                        name={groupId}
                        value={c.id}
                        checked={chosenId === c.id}
                        disabled={sending || !!result}
                        onChange={() => {
                          setSelectedId(c.id)
                          setTouched(false)
                        }}
                      />
                      <span className="send-option-text">
                        <span className="send-option-name">{c.name}</span>
                        {chip.hint ? <span className="send-option-hint">{chip.hint}</span> : null}
                      </span>
                    </label>
                  )
                })}
              </div>

              {!chosen ? <p className="send-help">Choose where to send this recap.</p> : null}

              {chosen ? (
                <p className="send-sends">
                  <strong>What is sent:</strong> {chosen.sends}
                </p>
              ) : null}

              {takesRecipients ? (
                <div className="send-field">
                  <label htmlFor={recipientsId} className="send-label">
                    {recipientRequired ? 'Contact email' : 'To (optional)'}
                  </label>
                  <input
                    id={recipientsId}
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    className="input-shadow w-full px-3 py-2 text-[13px]"
                    placeholder={recipientRequired ? 'Email of the contact(s), separated by commas' : 'To (optional)'}
                    value={recipients}
                    disabled={sending || !!result}
                    aria-invalid={shownProblem ? true : undefined}
                    aria-describedby={`${recipientsId}-help`}
                    onChange={(e) => setRecipients(e.target.value)}
                    onBlur={() => setTouched(true)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        void send()
                      }
                    }}
                  />
                  <p id={`${recipientsId}-help`} className="send-help">
                    {chosen.recipientHelp || `Up to ${MAX_RECIPIENTS} addresses, separated by commas.`}
                  </p>
                  {shownProblem ? (
                    <p ref={errorRef} className="send-error" role="alert">
                      {shownProblem}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="send-field">
                <label className="send-check">
                  <input
                    type="checkbox"
                    checked={includeTranscript}
                    disabled={sending || !!result}
                    aria-describedby={warnId}
                    onChange={(e) => setIncludeTranscript(e.target.checked)}
                  />
                  <span>Include the full transcript</span>
                </label>
                <p id={warnId} className={`send-warning ${includeTranscript ? 'send-warning-on' : ''}`.trim()}>
                  This sends everything that was said in the meeting.
                </p>
              </div>
            </>
          )}

          <div role="status" aria-live="polite" className="send-result-slot">
            {sending ? <p className="send-note">{`Sending to ${chosen?.name || 'the connector'}…`}</p> : null}
            {result ? (
              <div ref={resultRef} className={`send-result send-result-${result.kind}`}>
                <p className="send-result-title">{result.title}</p>
                {result.lines.map((line) => (
                  <p key={line} className="send-result-line">
                    {line}
                  </p>
                ))}
                {result.detail ? <p className="send-result-line">{result.detail}</p> : null}
                {result.url ? (
                  <p className="send-result-line">
                    <a
                      href={result.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="settings-link-btn"
                      aria-label={`Open the result in ${chosen?.name || 'the connector'}`}
                    >
                      Open
                    </a>
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        <div ref={footerRef} className="send-footer">
          {result ? (
            result.kind === 'error' ? (
              <>
                <button type="button" className="btn-glow send-btn" onClick={retry}>
                  Retry
                </button>
                <button type="button" className="btn-ghost send-btn" onClick={onClose}>
                  Close
                </button>
              </>
            ) : (
              <button type="button" className="btn-glow send-btn" onClick={onClose}>
                Done
              </button>
            )
          ) : ready.length > 0 && !loading && !failed ? (
            <>
              <button
                type="button"
                className="btn-glow send-btn"
                onClick={() => void send()}
                disabled={!canSend}
                aria-busy={sending || undefined}
                aria-label={chosen ? `Send to ${chosen.name}` : 'Send'}
              >
                {sending ? 'Sending…' : 'Send'}
              </button>
              <button type="button" className="btn-ghost send-btn" onClick={guardedClose} disabled={sending}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className="btn-ghost send-btn" onClick={onClose}>
              Close
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
