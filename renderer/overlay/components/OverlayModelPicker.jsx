// Copyright (c) 2026 VeilAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import AppIcon from '../../shared/AppIcon'
import { createIpcShim } from '../../shared/ipcShim'

const ipc = createIpcShim()

/** Short label for the closed trigger (Natively-style compact name). */
export function formatOverlayModelLabel(modelId) {
  const raw = String(modelId || '').trim()
  if (!raw) return 'Model'
  const tail = raw.includes('/') ? raw.split('/').pop() : raw
  const stripped = tail.replace(/:free$/i, '').replace(/^qwen3\.?/i, 'Qwen 3.')
  if (/^qwen/i.test(stripped)) return stripped.replace(/^qwen/i, 'Qwen').replace(/-/g, ' ')
  return stripped.length > 28 ? `${stripped.slice(0, 26)}…` : stripped
}

function modelsForProvider(catalog, providerId, remoteList) {
  if (Array.isArray(remoteList) && remoteList.length) return remoteList
  const curated = catalog?.[providerId]
  return Array.isArray(curated) ? curated : []
}

export default function OverlayModelPicker({ disabled = false }) {
  const [open, setOpen] = useState(false)
  const [catalog, setCatalog] = useState(null)
  const [meta, setMeta] = useState([])
  const [providerId, setProviderId] = useState('groq')
  const [modelId, setModelId] = useState('')
  const [remoteByProvider, setRemoteByProvider] = useState({})
  const rootRef = useRef(null)

  const hydrate = useCallback(async () => {
    if (!ipc) return
    try {
      const [cat, providers, snap] = await Promise.all([
        ipc.invoke('get-chat-model-catalog').catch(() => ({})),
        ipc.invoke('get-provider-metadata').catch(() => []),
        ipc.invoke('get-all-settings').catch(() => null),
      ])
      setCatalog(cat && typeof cat === 'object' ? cat : {})
      setMeta(Array.isArray(providers) ? providers : [])
      const pid = String(snap?.provider || 'groq').trim() || 'groq'
      setProviderId(pid)
      const row = (Array.isArray(providers) ? providers : []).find((p) => p.id === pid)
      const field = row?.modelField
      const fromStore = field && snap?.[field] != null ? String(snap[field]).trim() : ''
      const fallback = row?.defaultModel || fromStore || ''
      setModelId(fromStore || fallback)
    } catch {
      /* keep prior state */
    }
  }, [])

  useEffect(() => {
    void hydrate()
    const onFocus = () => void hydrate()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [hydrate])

  useEffect(() => {
    if (!open || !ipc || remoteByProvider[providerId]) return
    void (async () => {
      try {
        const list = await ipc.invoke('list-remote-models', providerId)
        if (Array.isArray(list) && list.length) {
          setRemoteByProvider((m) => ({ ...m, [providerId]: list }))
        }
      } catch {
        /* catalog fallback */
      }
    })()
  }, [open, providerId, remoteByProvider])

  useEffect(() => {
    if (!open) return
    const onDoc = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false)
    }
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const sections = useMemo(() => {
    if (!meta.length) return []
    return meta
      .map((p) => ({
        id: p.id,
        label: p.label || p.id,
        color: p.color,
        models: modelsForProvider(catalog, p.id, remoteByProvider[p.id]),
        modelField: p.modelField,
        defaultModel: p.defaultModel,
      }))
      .filter((s) => s.models.length > 0)
  }, [meta, catalog, remoteByProvider])

  const activeMeta = meta.find((p) => p.id === providerId)
  const triggerLabel = formatOverlayModelLabel(modelId || activeMeta?.defaultModel)

  const pickModel = async (nextProvider, nextModel) => {
    if (!ipc || !nextModel) return
    const row = meta.find((p) => p.id === nextProvider)
    if (!row?.modelField) return
    try {
      if (nextProvider !== providerId) {
        await ipc.invoke('set-store', 'provider', nextProvider)
        setProviderId(nextProvider)
      }
      await ipc.invoke('set-store', row.modelField, nextModel)
      setModelId(nextModel)
    } catch {
      /* ignore */
    }
    setOpen(false)
  }

  return (
    <div ref={rootRef} className="overlay-model-picker relative shrink-0">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Chat model: ${triggerLabel}`}
        onClick={() => setOpen((v) => !v)}
        className={[
          'overlay-model-picker-trigger flex h-[34px] max-w-[8rem] items-center gap-1 rounded-lg px-2 py-1 text-left text-[11px] font-medium transition-colors',
          'disabled:cursor-not-allowed disabled:opacity-40',
        ].join(' ')}
      >
        <span className="truncate text-zinc-200">{triggerLabel}</span>
        <AppIcon icon={ChevronDown} size={12} className="shrink-0 text-zinc-500" />
      </button>
      {open ? (
        <div
          role="listbox"
          aria-label="Chat models"
          className="overlay-model-picker-menu absolute bottom-full right-0 z-50 mb-1 max-h-56 w-[min(18rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border border-white/10 bg-zinc-950/95 py-1 shadow-lg backdrop-blur-sm"
        >
          {sections.length === 0 ? (
            <p className="px-3 py-2 text-[10px] text-zinc-500">Open Settings → AI Provider to configure models.</p>
          ) : (
            sections.map((section) => (
              <div key={section.id} className="py-0.5">
                <p
                  className="px-3 py-1 text-[9px] font-semibold uppercase tracking-wide text-zinc-500"
                  style={section.color ? { color: section.color } : undefined}
                >
                  {section.label}
                </p>
                {section.models.map((m) => {
                  const selected = section.id === providerId && m === modelId
                  return (
                    <button
                      key={`${section.id}:${m}`}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={[
                        'flex w-full px-3 py-1.5 text-left text-[11px] transition-colors',
                        selected ? 'bg-white/[0.1] text-white' : 'text-zinc-300 hover:bg-white/[0.05]',
                      ].join(' ')}
                      onClick={() => void pickModel(section.id, m)}
                    >
                      <span className="truncate">{formatOverlayModelLabel(m)}</span>
                      <span className="sr-only">{m}</span>
                    </button>
                  )
                })}
              </div>
            ))
          )}
          <button
            type="button"
            className="mt-0.5 w-full border-t border-white/10 px-3 py-2 text-left text-[10px] text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
            onClick={() => {
              setOpen(false)
              ipc?.send('open-settings', { tab: 'ai' })
            }}
          >
            All models in Settings…
          </button>
        </div>
      ) : null}
    </div>
  )
}