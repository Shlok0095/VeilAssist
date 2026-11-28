// Copyright (c) 2026 VeilAssist. All rights reserved.
// Settings → Intelligence layout:
// master switch, core rows, Customize advanced, external recall, clear memory.

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Brain } from './icons'
import { createIpcShim } from '../shared/ipcShim'
import {
  CheckmarkSelect,
  ConfirmDialog,
  SettingsBadge,
  SettingsCollapsible,
  SettingsNote,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  ToggleSwitch,
} from './SettingsComponents'
import { emitSettingsToast } from './settingsToast'

const ipc = createIpcShim()

const RECALL_OPTS = [
  { id: 'off', label: 'Local only' },
  { id: 'gateway', label: 'Local gateway' },
  { id: 'hindsight', label: 'External recall' },
]

function FlagToggleRow({ flag, snap, onToggle, disabled = false }) {
  const effectiveChecked = flag.implemented
    ? snap?.[flag.storeKey] !== false && (snap?.[flag.storeKey] ?? flag.defaultOn)
    : false

  return (
    <SettingsRow label={flag.label} hint={flag.description} anchor={`intel-${flag.id}`}>
      <div className="flex items-center gap-2">
        {!flag.implemented ? <SettingsBadge>Soon</SettingsBadge> : null}
        <ToggleSwitch
          checked={effectiveChecked}
          disabled={disabled || !flag.implemented}
          aria-label={flag.label}
          onChange={(v) => {
            if (!flag.implemented) return
            onToggle?.(flag.storeKey, !!v)
          }}
        />
      </div>
    </SettingsRow>
  )
}

/**
 * @param {object} props
 * @param {object} props.snap
 * @param {(k: string, v: any) => void} props.onPatchSnap
 * @param {(k: string, v: any) => void|Promise} props.onSave
 * @param {object[]} [props.intelligenceFlags]
 * @param {string[]} [props.advancedGroupOrder]
 * @param {string[]} [props.coreFlagKeys]
 * @param {string} props.hindsightApiUrl
 * @param {(v: string) => void} props.onHindsightApiUrlChange
 * @param {() => void} props.onHindsightApiUrlBlur
 * @param {string} props.hindsightApiKey
 * @param {(v: string) => void} props.onHindsightApiKeyChange
 * @param {() => void} props.onSaveHindsightApiKey
 * @param {boolean} props.hindsightKeySaved
 * @param {(v: boolean) => void} props.onHindsightAutoStartChange
 */
export default function IntelligenceSettingsPanel({
  snap,
  onPatchSnap,
  onSave,
  intelligenceFlags = [],
  advancedGroupOrder = [],
  coreFlagKeys = [],
  hindsightApiUrl,
  onHindsightApiUrlChange,
  onHindsightApiUrlBlur,
  hindsightApiKey,
  onHindsightApiKeyChange,
  onSaveHindsightApiKey,
  hindsightKeySaved,
  onHindsightAutoStartChange,
}) {
  const [recallStatus, setRecallStatus] = useState(null)
  const [confirmClearMemory, setConfirmClearMemory] = useState(false)
  const [clearBusy, setClearBusy] = useState(false)

  const hindsightProvider = ['gateway', 'hindsight'].includes(snap?.hindsightProvider)
    ? snap.hindsightProvider
    : 'off'

  const coreFlags = useMemo(
    () => intelligenceFlags.filter((f) => f.tier === 'core' && f.implemented),
    [intelligenceFlags],
  )

  const advancedByGroup = useMemo(() => {
    const advanced = intelligenceFlags.filter((f) => f.tier === 'advanced')
    const map = new Map()
    for (const f of advanced) {
      const g = f.group || 'Other'
      if (!map.has(g)) map.set(g, [])
      map.get(g).push(f)
    }
    const order = advancedGroupOrder.length ? advancedGroupOrder : ['Memory', 'Meetings', 'Answer quality']
    return order.filter((g) => map.has(g)).map((g) => ({ group: g, flags: map.get(g) }))
  }, [intelligenceFlags, advancedGroupOrder])

  const masterOn = useMemo(() => {
    if (!coreFlags.length) return true
    return coreFlags.every((flag) => {
      const v = snap?.[flag.storeKey]
      if (v === undefined || v === null) return flag.defaultOn !== false
      return v !== false
    })
  }, [coreFlags, snap])

  const toggleFlag = useCallback(
    (storeKey, value) => {
      onPatchSnap?.(storeKey, value)
      void onSave?.(storeKey, value)
    },
    [onPatchSnap, onSave],
  )

  const setMaster = useCallback(
    (enabled) => {
      const keys = coreFlagKeys.length ? coreFlagKeys : coreFlags.map((f) => f.storeKey)
      for (const key of keys) {
        const flag = coreFlags.find((f) => f.storeKey === key)
        const value = enabled ? flag?.defaultOn !== false : false
        onPatchSnap?.(key, value)
        void onSave?.(key, value)
      }
    },
    [coreFlagKeys, coreFlags, onPatchSnap, onSave],
  )

  useEffect(() => {
    if (!ipc) return undefined
    let active = true
    const refresh = () => {
      ipc
        .invoke('hindsight-local:status')
        .then((status) => {
          if (active) setRecallStatus(status)
        })
        .catch(() => {})
    }
    refresh()
    const timer = window.setInterval(refresh, 5000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [hindsightProvider, snap?.hindsightAutoStartEnabled])

  const clearMemory = async () => {
    if (!ipc || clearBusy) return
    setClearBusy(true)
    try {
      const result = await ipc.invoke('long-term-memory:clear')
      const keyword = result?.keyword?.removed ?? 'all'
      const vector = result?.vector?.removed ?? 'all'
      const remote = result?.remote?.ok
        ? 'cleared'
        : result?.remote?.skipped
          ? 'not configured'
          : 'failed'
      emitSettingsToast({
        tone: 'success',
        message: 'Long-term memory cleared',
        detail: `Keyword: ${keyword}; vector: ${vector}; external: ${remote}.`,
      })
    } catch (e) {
      emitSettingsToast({ tone: 'error', message: 'Could not clear memory', detail: e?.message || String(e) })
    } finally {
      setClearBusy(false)
      setConfirmClearMemory(false)
    }
  }

  return (
    <SettingsPage
      title="Intelligence"
      description="Smart context, memory, and meeting-aware features. Turn the master switch off for a plain prompt on every ask."
    >
      <SettingsSection
        title="Smart features"
        description="Core intelligence that shapes every Ask."
        anchor="smart-features"
      >
        <div className="intel-master-card" data-settings-anchor="intelligence-master">
          <div className="intel-master-head">
            <span className="intel-master-icon" aria-hidden="true">
              <Brain size={18} strokeWidth={2} />
            </span>
            <div className="intel-master-copy">
              <p className="intel-master-title">Enable smart features</p>
              <p className="intel-master-hint">
                Turns routing, long-term memory, mode detect, and follow-up continuity on or off together.
              </p>
            </div>
            <ToggleSwitch checked={masterOn} onChange={(v) => setMaster(!!v)} aria-label="Enable smart features" />
          </div>
          <div className="intel-status-line" role="status">
            <span className={`retrieval-chip ${masterOn ? 'retrieval-chip-ready' : ''}`.trim()}>
              {masterOn ? 'On' : 'Off'}
            </span>
            <span className="retrieval-last">
              {masterOn
                ? 'Routing, memory, mode detect, and follow-up continuity are available.'
                : 'Asks use the active mode prompt without smart routing or recall.'}
            </span>
          </div>
        </div>

        {coreFlags.map((flag) => (
          <FlagToggleRow
            key={flag.id}
            flag={flag}
            snap={snap}
            onToggle={toggleFlag}
            disabled={!masterOn}
          />
        ))}
        {!masterOn ? (
          <SettingsNote>
            Smart features are off. Asks use the active mode prompt and transcript without resume routing or past-meeting recall.
          </SettingsNote>
        ) : null}
      </SettingsSection>

      <SettingsSection title="External recall" description="Optional service beyond on-device memory." anchor="external-recall">
        <SettingsNote>
          Local meeting recall stays on this device. Choose an external provider only if you want asks to also query the recall URL you enter, using your saved key. This app does not use a hosted access-control server for that call.
        </SettingsNote>
        <SettingsRow label="Recall provider" hint="Past meetings only. Local only needs no URL." anchor="recall-provider">
          <CheckmarkSelect
            value={hindsightProvider}
            onChange={(value) => {
              onPatchSnap?.('hindsightProvider', value)
              void onSave?.('hindsightProvider', value)
            }}
            options={RECALL_OPTS}
            menuMinWidth={200}
            aria-label="Recall provider"
          />
        </SettingsRow>

        <div className="settings-advance-flat-row settings-advance-flat-stack" data-settings-anchor="recall-url">
          <p className="settings-advance-ai-label">Recall URL</p>
          <input
            type="url"
            value={hindsightApiUrl}
            onChange={(e) => onHindsightApiUrlChange?.(e.target.value)}
            onBlur={() => onHindsightApiUrlBlur?.()}
            placeholder="https://your-service.example or http://127.0.0.1:8888"
            className="input-shadow mt-2 w-full px-3 py-2.5 font-mono text-xs"
          />
          <p className="settings-advance-ai-hint" style={{ marginTop: 6 }}>
            Gateway or external recall endpoint.
          </p>
        </div>

        <div className="settings-advance-flat-row settings-advance-flat-stack" data-settings-anchor="recall-key">
          <div className="settings-advance-ai-row-head">
            <p className="settings-advance-ai-label">API key</p>
            {hindsightKeySaved ? (
              <span className="settings-advance-badge rounded-full border px-[7px] py-0.5 text-[10px] font-semibold">
                Saved
              </span>
            ) : null}
          </div>
          <div className="settings-advance-ai-key-row">
            <input
              type="password"
              value={hindsightApiKey}
              onChange={(e) => onHindsightApiKeyChange?.(e.target.value)}
              placeholder={hindsightKeySaved ? '••••••••' : 'Bearer token'}
              className="input-shadow min-w-0 flex-1 px-3 py-2.5 text-[13px]"
            />
            <button type="button" onClick={() => onSaveHindsightApiKey?.()} className="btn-ghost shrink-0 px-3.5 py-2.5 text-xs">
              Save
            </button>
          </div>
          <p className="settings-advance-ai-hint" style={{ marginTop: 6 }}>
            External recall only. Stored encrypted on this device.
          </p>
        </div>

        <SettingsRow label="Auto-start local gateway" hint="Serves local meeting recall at 127.0.0.1:8888 for the recall URL." anchor="recall-autostart">
          <div className="flex items-center gap-2">
            {recallStatus?.running ? <SettingsBadge tone="success">Running</SettingsBadge> : null}
            <ToggleSwitch
              checked={snap?.hindsightAutoStartEnabled === true}
              aria-label="Auto-start local gateway"
              onChange={(v) => onHindsightAutoStartChange?.(!!v)}
            />
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="Memory" description="Local recall index only. Recaps stay in Meetings." anchor="clear-memory">
        <SettingsRow label="Clear long-term memory" hint="Wipes local recall entries. Session recaps and profile stay." anchor="clear-memory-action">
          <button type="button" onClick={() => setConfirmClearMemory(true)} className="btn-ghost px-3.5 py-2 text-xs" disabled={clearBusy}>
            Clear
          </button>
        </SettingsRow>
      </SettingsSection>

      <SettingsCollapsible
        title="Customize"
        description="Optional advanced flags. Expand to tune memory and answer quality."
        defaultOpen={false}
        className="intel-customize"
      >
        <div className="space-y-1 px-1 pb-1" data-settings-anchor="customize">
          {advancedByGroup.length === 0 ? (
            <p className="settings-advance-ai-hint">None in this build.</p>
          ) : (
            advancedByGroup.map(({ group, flags }) => (
              <div key={group} className="intel-customize-group">
                <p className="settings-advance-group-label">{group}</p>
                {flags.map((flag) => (
                  <FlagToggleRow key={flag.id} flag={flag} snap={snap} onToggle={toggleFlag} />
                ))}
              </div>
            ))
          )}
        </div>
      </SettingsCollapsible>

      <ConfirmDialog
        open={confirmClearMemory}
        title="Clear long-term memory?"
        description="Wipes local recall. Recaps and profile stay."
        confirmLabel={clearBusy ? 'Clearing…' : 'Clear'}
        onCancel={() => setConfirmClearMemory(false)}
        onConfirm={() => void clearMemory()}
      />
    </SettingsPage>
  )
}
