// Copyright (c) 2026 VeilAssist. All rights reserved.
// Browsable list of the on-device models for one Retrieval stage (embedding or reranker): what each one is,
// how big it is, how it did in our own small test, and buttons to download, switch to, test and remove it.
// Presentational: the page owns the IPC calls and passes state and callbacks in.

import React, { useEffect, useId, useRef, useState } from 'react'
import { Search } from './icons'
import { SegmentedControl } from './SettingsComponents'
import { describeModelState, formatModelSize } from './settingsFormatters'
import {
  NO_RERANKER_ID,
  NO_RERANKER_ROW,
  baselineBenchLine,
  bestForLine,
  countModels,
  filterModels,
  isInstalledState,
  isLargeDownload,
  modelBadges,
  modelBenchLines,
  modelMetaLine,
  modelStateFor,
  noRerankerMatches,
} from './modelList.js'

const STAGE_WORD = { embedding: 'embedding', reranker: 'reranker' }

/**
 * One model row. All actions are named after the model ("Download BGE Small"). The Download / progress / Remove
 * control shares one fixed-size slot, so a state change never moves the other buttons.
 */
function ModelRow({
  model,
  stage,
  info,
  inUse,
  busyKind,
  note,
  pending,
  confirming,
  canUse,
  onUse,
  onDownload,
  onTest,
  onRemove,
  onAskRemove,
  onCancelRemove,
}) {
  const rowRef = useRef(null)
  const hadFocus = useRef(false)
  const noRef = useRef(null)
  const label = model.label || model.id
  const installed = isInstalledState(info)
  const downloading = info.state === 'downloading' || busyKind === 'prepare'
  const loading = info.state === 'loading'
  // A failed download: the status says error, or this window's last Download attempt failed.
  const errored = !downloading && (info.state === 'error' || (note?.kind === 'download' && !installed))
  const testing = busyKind === 'test'
  const removing = busyKind === 'remove'
  const working = downloading || loading || removing
  const view = describeModelState(info.state === 'unknown' ? { state: 'missing' } : info, model.sizeMb)
  const pct = info.state === 'downloading' ? info.progress : null
  const badges = modelBadges(model, { inUse, installed })
  const meta = modelMetaLine(model, stage, info)
  const bench = modelBenchLines(model, stage)
  // The warning is about the download, so it goes away once the model is on disk.
  const large = isLargeDownload(model) && !installed
  const size = formatModelSize(model.sizeMb)

  // Focus the safe choice when the inline "Remove?" question opens.
  useEffect(() => {
    if (confirming) noRef.current?.focus()
  }, [confirming])

  // A button that was focused can vanish or become disabled when the row changes state: keep the keyboard
  // user on this row instead of dropping to the page.
  useEffect(() => {
    const active = document.activeElement
    if (hadFocus.current && (active === document.body || active?.disabled)) rowRef.current?.focus({ preventScroll: true })
  })

  let slot = null
  if (confirming) {
    slot = (
      <>
        <span className="settings-model-ask">Remove?</span>
        <button
          type="button"
          className="btn-ghost settings-model-btn"
          onClick={onRemove}
          aria-label={`Yes, remove ${label}`}
        >
          Yes
        </button>
        <button
          ref={noRef}
          type="button"
          className="btn-ghost settings-model-btn"
          onClick={onCancelRemove}
          aria-label={`No, keep ${label}`}
        >
          No
        </button>
      </>
    )
  } else if (removing) {
    slot = <span className="settings-model-state">Removing…</span>
  } else if (downloading) {
    const known = pct != null
    slot = (
      <>
        <div
          role="progressbar"
          aria-label={`${label} download`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={known ? pct : undefined}
          aria-valuetext={known ? `${pct}%` : 'Downloading'}
          className="settings-progress settings-model-progress"
        >
          <div
            className={`settings-progress-fill ${known ? '' : 'settings-progress-fill-unknown'}`.trim()}
            style={known ? { width: `${pct}%` } : undefined}
          />
        </div>
        <span className="settings-model-pct">{known ? `${pct}%` : '…'}</span>
      </>
    )
  } else if (loading) {
    slot = <span className="settings-model-state">Loading…</span>
  } else if (errored) {
    slot = (
      <button
        type="button"
        className="btn-ghost settings-model-btn"
        onClick={onDownload}
        aria-label={`Try again to download ${label}`}
      >
        Try again
      </button>
    )
  } else if (installed && !inUse) {
    slot = (
      <button
        type="button"
        className="btn-ghost settings-model-btn"
        onClick={onAskRemove}
        aria-label={`Remove ${label}`}
        data-action="remove"
      >
        Remove
      </button>
    )
  } else if (!installed) {
    slot = (
      <button
        type="button"
        className="btn-ghost settings-model-btn"
        onClick={onDownload}
        aria-label={`Download ${label}`}
      >
        Download
      </button>
    )
  }

  // One short line to the right of the buttons: the last result, a pending switch, or a failed download.
  let resultText = ''
  let resultTone = 'info'
  if (note?.text) {
    resultText = note.text
    resultTone = note.tone === 'error' ? 'error' : 'info'
  } else if (pending) {
    resultText = 'Will switch to this model when it is ready.'
  } else if (errored) {
    resultText = view.text
    resultTone = 'error'
  }

  return (
    <li
      ref={rowRef}
      tabIndex={-1}
      aria-label={label}
      className={`settings-model-row ${inUse ? 'settings-model-row-active' : ''}`.trim()}
      data-model-id={model.id}
      onFocus={() => {
        hadFocus.current = true
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) hadFocus.current = false
      }}
    >
      <div className="settings-model-titleline">
        <span className="settings-model-name">{label}</span>
        {badges.length ? (
          <span className="settings-model-badges">
            {badges.map((b) => (
              <span
                key={b.text}
                className={`settings-model-badge ${b.kind === 'strong' ? 'settings-model-badge-strong' : ''}`.trim()}
              >
                {b.text}
              </span>
            ))}
          </span>
        ) : null}
      </div>
      {meta ? <p className="settings-model-meta">{meta}</p> : null}
      {model.summary ? <p className="settings-model-summary">{model.summary}</p> : null}
      {bench.map((line) => (
        <p key={line} className="settings-model-bench">
          {line}
        </p>
      ))}
      {model.licenseNote ? <p className="settings-model-note">{model.licenseNote}</p> : null}
      {large ? (
        <p className="settings-model-warn">
          {`Large download${size ? ` (${size})` : ''}. It can take a few minutes on a slow connection.`}
        </p>
      ) : null}
      <div className="settings-model-actions">
        <button
          type="button"
          className="btn-ghost settings-model-btn"
          onClick={onUse}
          disabled={inUse || working || !canUse}
          aria-label={`Use ${label}`}
        >
          Use
        </button>
        <button
          type="button"
          className="btn-ghost settings-model-btn"
          onClick={onTest}
          disabled={testing || working || (!installed && !inUse)}
          aria-busy={testing || undefined}
          aria-label={`Test ${label}`}
        >
          {testing ? 'Testing…' : 'Test'}
        </button>
        <div className="settings-model-slot">{slot}</div>
        {resultText ? (
          <span className={`settings-model-result ${resultTone === 'error' ? 'settings-model-result-error' : ''}`.trim()}>
            {resultText}
          </span>
        ) : null}
      </div>
    </li>
  )
}

/** The "No reranker" row: always available, nothing to download, only Use. */
function NoRerankerRow({ inUse, canUse, onUse, baseline }) {
  return (
    <li
      tabIndex={-1}
      aria-label={NO_RERANKER_ROW.label}
      className={`settings-model-row ${inUse ? 'settings-model-row-active' : ''}`.trim()}
      data-model-id={NO_RERANKER_ID}
    >
      <div className="settings-model-titleline">
        <span className="settings-model-name">{NO_RERANKER_ROW.label}</span>
        {inUse ? (
          <span className="settings-model-badges">
            <span className="settings-model-badge settings-model-badge-strong">In use</span>
          </span>
        ) : null}
      </div>
      <p className="settings-model-summary">{NO_RERANKER_ROW.summary}</p>
      {baseline ? <p className="settings-model-bench">{baseline}</p> : null}
      <div className="settings-model-actions">
        <button
          type="button"
          className="btn-ghost settings-model-btn"
          onClick={onUse}
          disabled={inUse || !canUse}
          aria-label="Use No reranker"
        >
          Use
        </button>
      </div>
    </li>
  )
}

/**
 * @param {object} props
 * @param {'embedding'|'reranker'} props.stage
 * @param {object[]} props.models      catalog models for the on-device provider
 * @param {string|null} props.activeId model in use ('' / null when none)
 * @param {boolean} [props.noneActive] reranker only: "No reranker" is in use
 * @param {boolean} [props.allowNone]  reranker only: show the "No reranker" row first
 * @param {object|null|undefined} props.status retrieval:get-status
 * @param {Record<string,string>} props.busy   model id -> 'prepare' | 'test' | 'remove'
 * @param {Record<string,{tone:string,text:string}>} props.notes model id -> last result
 * @param {string|null} props.pendingUseId model that will be switched to once downloaded
 * @param {boolean} props.canUse   false while Find the right passages is Off
 * @param {string} [props.announce] text for the polite live region
 */
export default function OnDeviceModelList({
  stage,
  models,
  activeId,
  noneActive = false,
  allowNone = false,
  status,
  busy = {},
  notes = {},
  pendingUseId = null,
  canUse = true,
  announce = '',
  onUse,
  onUseNone,
  onDownload,
  onTest,
  onRemove,
}) {
  const word = STAGE_WORD[stage] || stage
  const baseId = useId()
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [confirmId, setConfirmId] = useState(null)

  const list = Array.isArray(models) ? models : []
  const stateOf = (m) => modelStateFor(status, stage, m.id, activeId)
  const installedOf = (m) => isInstalledState(stateOf(m))
  const counts = countModels(list, installedOf)
  const shown = filterModels(list, filter, query, installedOf)
  const showNone = allowNone && filter !== 'recommended' && (filter === 'all' || filter === 'installed') && noRerankerMatches(query)
  const best = bestForLine(list, status?.bestFor?.[stage], status?.system)

  const clearFilters = () => {
    setFilter('all')
    setQuery('')
  }

  return (
    <div className="settings-model-card" role="group" aria-labelledby={`${baseId}-title`}>
      <div className="settings-model-head">
        <h4 id={`${baseId}-title`} className="settings-model-title">
          On-device models
        </h4>
        <span className="settings-model-count">{`${counts.installed} of ${counts.all} installed`}</span>
      </div>
      {best ? (
        <p className="settings-model-best">
          Best for this PC: <strong>{best.label}</strong>.
          {best.hint ?<span className="settings-model-best-hint">{` ${best.hint}`}</span> : null}
        </p>
      ) : null}
      {stage === 'embedding' ? (
        <p className="settings-model-help">Switching re-indexes your documents, takes a moment.</p>
      ) : null}
      {!canUse ? <p className="settings-model-help">Turn on Find the right passages to switch models.</p> : null}

      <div className="settings-model-tools">
        <SegmentedControl
          ariaLabel={`Show ${word} models`}
          value={filter}
          onChange={setFilter}
          options={[
            { id: 'all', label: `All (${counts.all})` },
            { id: 'installed', label: `Installed (${counts.installed})` },
            { id: 'recommended', label: `Recommended (${counts.recommended})` },
          ]}
        />
        <div className="settings-model-search">
          <Search size={14} strokeWidth={1.75} className="settings-model-search-icon" aria-hidden="true" />
          <input
            type="search"
            className="input-shadow settings-model-search-input"
            placeholder="Filter by name, size or language"
            aria-label={`Filter ${word} models by name, size or language`}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      <p className="settings-model-results" role="status" aria-live="polite">
        {`Showing ${shown.length} of ${counts.all} models`}
      </p>

      <div className="settings-model-scroll" tabIndex={0} role="region" aria-label={`${word} model list`}>
        <ul className="settings-model-list">
          {showNone ? <NoRerankerRow inUse={noneActive} canUse={canUse} onUse={onUseNone} baseline={baselineBenchLine(list)} /> : null}
          {shown.map((m) => (
            <ModelRow
              key={m.id}
              model={m}
              stage={stage}
              info={stateOf(m)}
              inUse={m.id === activeId && !noneActive}
              busyKind={busy[m.id]}
              note={notes[m.id]}
              pending={pendingUseId === m.id}
              confirming={confirmId === m.id}
              canUse={canUse}
              onUse={() => onUse(m.id)}
              onDownload={() => onDownload(m.id)}
              onTest={() => onTest(m.id)}
              onAskRemove={() => setConfirmId(m.id)}
              onCancelRemove={() => {
                setConfirmId(null)
                window.setTimeout(() => {
                  document.querySelector(`[data-model-id="${CSS.escape(m.id)}"] [data-action="remove"]`)?.focus()
                }, 0)
              }}
              onRemove={() => {
                setConfirmId(null)
                onRemove(m.id)
              }}
            />
          ))}
        </ul>
        {shown.length === 0 ? (
          <p className="settings-model-empty">
            No models match{' '}
            <button type="button" className="settings-link-btn" onClick={clearFilters}>
              Clear filters
            </button>
          </p>
        ) : null}
      </div>
      <p className="settings-model-foot">Scores come from our own small 30-question test, so treat them as a guide.</p>
      <span className="sr-only" role="status" aria-live="polite">
        {announce}
      </span>
    </div>
  )
}
