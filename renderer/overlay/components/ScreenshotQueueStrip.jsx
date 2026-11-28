// Copyright (c) 2026 VeilAssist. All rights reserved.
// Waiting screenshots — "N screenshots attached" above the ask input.
//
// The queue state lives in a small module-level store that starts when this file loads, NOT in the component. The strip
// is only mounted while the overlay panel is expanded; with component state, a screenshot taken while the panel was
// collapsed was never seen and the thumbnails only appeared after the window got focus (it looked like a long delay).

import React, { useCallback, useMemo, useSyncExternalStore } from 'react'
import { queueAttachmentTotal } from '../screenshotChip'
import { createIpcShim } from '../../shared/ipcShim'

const ipc = createIpcShim()

function isSafePreviewUrl(preview) {
  return (
    typeof preview === 'string' &&
    preview.length > 0 &&
    (preview.startsWith('data:image') || preview.startsWith('blob:'))
  )
}

function normalizePreviews(payload) {
  const merged = []
  const push = (list) => {
    for (const q of list || []) {
      merged.push({
        preview: isSafePreviewUrl(q?.preview) ? q.preview : '',
        selective: !!q?.selective || String(q?.path || '').includes('selective-'),
        source: q?.source === 'phone' ? 'phone' : 'screen',
      })
    }
  }
  if (Array.isArray(payload?.queuePreviews) && payload.queuePreviews.length) {
    push(payload.queuePreviews)
  } else {
    push(payload?.screenQueuePreviews)
    push(payload?.extraQueuePreviews)
    if (payload?.preview && isSafePreviewUrl(payload.preview)) {
      merged.push({
        preview: payload.preview,
        selective: !!payload.selective,
        source: payload.source === 'phone' ? 'phone' : 'screen',
      })
    }
  }
  return merged
}

function padItemsToCount(items, total) {
  if (!total || total <= items.length) return items
  const out = [...items]
  for (let i = items.length; i < total; i++) {
    out.push({ preview: '', selective: false, source: 'screen', placeholder: true })
  }
  return out
}

function labelFor(phase, count) {
  if (phase === 'selecting') return 'Drag to select an area (Esc to cancel)'
  if (phase === 'capturing') return 'Capturing screenshot…'
  if (count === 1) return '1 screenshot attached'
  return `${count} screenshots attached`
}

// ── queue store ──────────────────────────────────────────────────────────────────────────────────────────────────
let snapshot = Object.freeze({ items: [], queuedCount: 0, phase: 'idle' })
const listeners = new Set()
let started = false

function setSnapshot(patch) {
  snapshot = Object.freeze({ ...snapshot, ...patch })
  listeners.forEach((l) => l())
}

function applyPayload(payload) {
  const total = queueAttachmentTotal(payload)
  const items = padItemsToCount(normalizePreviews(payload), total)
  setSnapshot({ queuedCount: total, items, ...(total > 0 ? { phase: 'idle' } : {}) })
}

async function hydrate() {
  if (!ipc) return
  try {
    const q = await ipc.invoke('screenshot:get-queue')
    const raw = Array.isArray(q?.items) ? q.items : [...(q?.screen || []), ...(q?.extra || [])]
    const items = raw.map((row) => ({
      preview: isSafePreviewUrl(row.preview) ? row.preview : '',
      selective: String(row.path || '').includes('selective-'),
      source: row.source === 'phone' ? 'phone' : 'screen',
    }))
    setSnapshot({ queuedCount: items.length, items: padItemsToCount(items, items.length) })
  } catch {
    /* ignore */
  }
}

function startQueueStore() {
  if (started || typeof window === 'undefined') return
  const api = window.shadowAPI
  if (!api || typeof api.on !== 'function') return
  started = true
  void hydrate()
  // window.shadowAPI.on calls the listener with the payload ONLY (preload.js drops the Electron event). These used to be
  // written as (_, payload), so the payload arrived as undefined and every "queued" event emptied the strip.
  const onQueued = (payload) => applyPayload(payload)
  const onCleared = () => setSnapshot({ items: [], queuedCount: 0, phase: 'idle' })
  const onPhase = (payload) => {
    const next = payload?.phase === 'selecting' || payload?.phase === 'capturing' ? payload.phase : 'idle'
    setSnapshot({ phase: next })
  }
  api.on('screenshot:queued', onQueued)
  api.on('screenshot:queue-cleared', onCleared)
  api.on('screenshot:capture-phase', onPhase)
  window.addEventListener('focus', () => void hydrate())
}

startQueueStore()

/** The current queue: { items, queuedCount, phase }. */
export function getQueueSnapshot() {
  return snapshot
}

/** Call back on every change; returns the unsubscribe function. */
export function subscribeQueue(listener) {
  startQueueStore()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export default function ScreenshotQueueStrip() {
  const { items, queuedCount, phase } = useSyncExternalStore(subscribeQueue, getQueueSnapshot, getQueueSnapshot)

  const clearAll = useCallback(() => {
    void ipc?.invoke('screenshot:clear')
    setSnapshot({ items: [], queuedCount: 0, phase: 'idle' })
  }, [])

  const visible = phase !== 'idle' || queuedCount > 0 || items.length > 0
  const displayCount = Math.max(queuedCount, items.length)

  const thumbs = useMemo(
    () => (items.length ? items : padItemsToCount([], displayCount)),
    [items, displayCount],
  )

  if (!visible) return null

  const label = labelFor(phase, displayCount)
  const showClear = phase === 'idle' && displayCount > 0

  return (
    <div className="overlay-attachments-bar px-3 pt-2" aria-label={label} aria-busy={phase !== 'idle' ? 'true' : 'false'}>
      <div className="overlay-attachments-head flex items-center justify-between gap-2 pb-1.5">
        <span className="text-[11px] font-medium text-zinc-300">{label}</span>
        {showClear ? (
          <button
            type="button"
            className="overlay-attachments-clear flex h-5 w-5 items-center justify-center rounded-md text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200"
            aria-label="Clear queued screenshots"
            onClick={clearAll}
          >
            ×
          </button>
        ) : null}
      </div>
      {phase === 'idle' && thumbs.length ? (
        <div className="overlay-attachments-thumbs flex gap-2 overflow-x-auto pb-1.5">
          {thumbs.map((item, idx) => (
            <span
              key={`${idx}-${item.preview.slice(0, 12)}-${item.selective}`}
              className={[
                'overlay-queue-thumb',
                item.selective ? ' overlay-queue-thumb-selective' : '',
                !item.preview ? ' overlay-queue-thumb-pending' : '',
              ].join('')}
              title={
                !item.preview
                  ? 'Thumbnail loading…'
                  : item.selective
                    ? 'Selected area'
                    : item.source === 'phone'
                      ? 'Phone'
                      : 'Screen'
              }
            >
              {item.preview ? (
                <img src={item.preview} alt="" draggable={false} />
              ) : (
                <span className="overlay-queue-thumb-placeholder" aria-hidden />
              )}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}
