// Copyright (c) 2026 VeilAssist. All rights reserved.

import React, { useCallback, useEffect, useState } from 'react'
import { useBrand } from '../shared/branding'
import { createIpcShim } from '../shared/ipcShim'
import { SettingsPage, SettingsRow, SettingsSection } from './SettingsComponents'
import { emitSettingsToast } from './settingsToast'

const ipc = createIpcShim()

export default function AboutSettingsPanel({ logoSrc, appVersion }) {
  const { name } = useBrand()
  const [usage, setUsage] = useState(null)
  const [busy, setBusy] = useState('')

  const refreshUsage = useCallback(async () => {
    if (!ipc) return
    try {
      const stats = await ipc.invoke('usage:get')
      setUsage(stats && typeof stats === 'object' ? stats : null)
    } catch {
      setUsage(null)
    }
  }, [])

  useEffect(() => {
    void refreshUsage()
  }, [refreshUsage])

  const exportDiagnostic = async () => {
    if (!ipc || busy) return
    setBusy('diagnostic')
    try {
      const r = await ipc.invoke('diagnostic-report:export')
      if (r?.canceled) return
      if (!r?.ok) {
        emitSettingsToast({ tone: 'error', message: 'Could not export diagnostic', detail: r?.error || '' })
        return
      }
      emitSettingsToast({ tone: 'success', message: 'Diagnostic saved', detail: r.path || '' })
    } catch (e) {
      emitSettingsToast({ tone: 'error', message: 'Could not export diagnostic', detail: e?.message || String(e) })
    } finally {
      setBusy('')
    }
  }

  const clearUsage = async () => {
    if (!ipc || busy) return
    setBusy('usage')
    try {
      const next = await ipc.invoke('usage:clear')
      setUsage(next && typeof next === 'object' ? next : null)
      emitSettingsToast({ tone: 'success', message: 'Usage counters cleared' })
    } catch (e) {
      emitSettingsToast({ tone: 'error', message: 'Could not clear usage', detail: e?.message || String(e) })
    } finally {
      setBusy('')
    }
  }

  const asks = Number(usage?.asks) || 0
  const visionAsks = Number(usage?.visionAsks) || 0
  const lastProvider = String(usage?.lastProvider || '')
  const lastModel = String(usage?.lastModel || '')

  return (
    <SettingsPage title="About" description="Private AI overlay for meetings and interviews.">
      <SettingsSection>
        <div className="flex flex-col items-center py-6 text-center">
          <img
            src={logoSrc}
            alt={name}
            className="mb-4 h-16 w-16 rounded-xl object-contain"
            draggable={false}
          />
          <h3 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
            {name}
          </h3>
          {appVersion ? (
            <p
              className="mt-2 inline-flex items-center gap-1.5 rounded-md border px-3 py-1 font-mono text-[11px]"
              style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-input)', color: 'var(--text-secondary)' }}
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: '#22c55e' }} aria-hidden="true" />
              v{appVersion}
            </p>
          ) : null}
        </div>
        <div className="grid grid-cols-1 gap-3 border-t pt-5 sm:grid-cols-3" style={{ borderColor: 'var(--border-subtle)' }}>
          {[
            { label: 'Undetectable', desc: 'Hidden from screen capture & shares' },
            { label: 'AI-powered', desc: 'Answers from your chosen LLM provider' },
            { label: 'Private', desc: 'Audio is never saved. Screenshots stay on this device' },
          ].map((item) => (
            <div
              key={item.label}
              className="rounded-lg border px-4 py-3 text-center"
              style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-input)' }}
            >
              <p className="text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>{item.label}</p>
              <p className="mt-1 text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>{item.desc}</p>
            </div>
          ))}
        </div>
      </SettingsSection>

      <SettingsSection
        title="Usage on this device"
        description="Local counters only. Nothing is sent to a cloud account or billing service."
        anchor="usage"
      >
        <SettingsRow label="Asks completed" hint="Successful answers from the overlay or Global Chat." anchor="usage-asks">
          <span className="font-mono text-[13px]" style={{ color: 'var(--text-primary)' }}>{asks}</span>
        </SettingsRow>
        <SettingsRow label="With screen" hint="Asks that included a screenshot." anchor="usage-screen">
          <span className="font-mono text-[13px]" style={{ color: 'var(--text-primary)' }}>{visionAsks}</span>
        </SettingsRow>
        {lastProvider ? (
          <SettingsRow label="Last provider" hint={lastModel || undefined} anchor="usage-last-provider">
            <span className="font-mono text-[12px]" style={{ color: 'var(--text-secondary)' }}>
              {lastProvider}{lastModel ? ` · ${lastModel}` : ''}
            </span>
          </SettingsRow>
        ) : null}
        <div className="flex flex-wrap gap-2 pt-1">
          <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={() => void refreshUsage()}>
            Refresh
          </button>
          <button
            type="button"
            className="btn-ghost px-3 py-1.5 text-xs"
            disabled={busy === 'usage' || asks === 0}
            onClick={() => void clearUsage()}
          >
            Clear counters
          </button>
        </div>
      </SettingsSection>

      <SettingsSection
        title="Diagnostic report"
        description="Optional JSON snapshot of non-secret settings for support. API keys are never included."
        anchor="diagnostic"
      >
        <button
          type="button"
          className="btn-glow px-4 py-2 text-xs"
          disabled={busy === 'diagnostic'}
          onClick={() => void exportDiagnostic()}
        >
          {busy === 'diagnostic' ? 'Saving…' : 'Export diagnostic JSON'}
        </button>
      </SettingsSection>
    </SettingsPage>
  )
}
