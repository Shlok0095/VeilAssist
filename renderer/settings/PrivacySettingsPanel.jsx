// Copyright (c) 2026 VeilAssist. All rights reserved.

import React, { useState } from 'react'
import { createIpcShim } from '../shared/ipcShim'
import {
  ConfirmDialog,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  ToggleSwitch,
} from './SettingsComponents'
import { useBrand } from '../shared/branding'
import { emitSettingsToast, toastExportResult } from './settingsToast'
import { normalizeProcessDisguiseId } from './processDisguiseOptions'
import DisguiseTilePicker from './DisguiseTilePicker'

const ipc = createIpcShim()

export default function PrivacySettingsPanel({
  stealthModeUi = false,
  onStealthModeChange,
  doNotSaveMeetingsEnabled = false,
  onDoNotSaveMeetingsChange,
  processDisguiseMode = 'off',
  onProcessDisguiseModeChange,
}) {
  const { name } = useBrand()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [exporting, setExporting] = useState(false)

  const exportData = async () => {
    if (!ipc || exporting) return
    setExporting(true)
    try {
      const r = await ipc.invoke('export-user-data')
      toastExportResult(r, 'Data export')
    } catch (e) {
      emitSettingsToast({ tone: 'error', message: 'Data export failed', detail: e?.message || String(e) })
    } finally {
      setExporting(false)
    }
  }

  return (
    <SettingsPage title="Privacy" description="Who can see the overlay, what is saved, and how to export or delete local data.">
      <SettingsSection title="Controls" description="Applied immediately.">
        <SettingsRow
          label="Hide from screen capture"
          hint="Makes the overlay harder to capture in screen shares and recordings. Same as General → Undetectable."
          anchor="hide-from-capture"
        >
          <ToggleSwitch checked={stealthModeUi} onChange={onStealthModeChange} />
        </SettingsRow>
        <SettingsRow
          label="Don't save meeting recaps"
          hint="When on, Stop Listen will not write a session recap to this device. Also under General → Show advanced settings."
          anchor="do-not-save-meetings"
        >
          <ToggleSwitch checked={doNotSaveMeetingsEnabled} onChange={onDoNotSaveMeetingsChange} />
        </SettingsRow>
      </SettingsSection>

      <div className="disguise-picker-card" style={{ marginTop: 8, marginBottom: 16 }}>
        <DisguiseTilePicker
          value={normalizeProcessDisguiseId(processDisguiseMode)}
          onChange={onProcessDisguiseModeChange}
          locked={stealthModeUi === true}
          brandName={name}
        />
      </div>

      <SettingsSection title="Conversation">
        <p className="text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          Conversation Memory in General keeps a short tail of the live transcript and the questions already
          answered in this session. VeilAssist also remembers your last few answers, in memory only, so a follow-up
          such as &ldquo;make it shorter&rdquo; or &ldquo;other solution&rdquo; can work from the answer it refers to.
          They are never written to disk and are cleared when you clear the chat or stop listening. Resumes and
          documents stay in Profile.
        </p>
      </SettingsSection>

      <SettingsSection title="What stays on this device">
        <ul className="space-y-3 text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          {[
            'Profile notes, preferences, and encrypted API keys (Windows DPAPI).',
            'Session recaps (when you Stop Listen) are saved locally. Live transcript buffers are cleared.',
            'Audio is never stored. Screenshots you queue stay on this device until an answer uses them.',
          ].map((line) => (
            <li key={line} className="flex items-start gap-3">
              <span
                aria-hidden
                className="mt-[9px] h-[5px] w-[5px] shrink-0 rounded-full"
                style={{ background: 'var(--text-tertiary)' }}
              />
              <span>{line}</span>
            </li>
          ))}
        </ul>
      </SettingsSection>

      <SettingsSection
        title="What can be sent to other services"
        description="Only when you ask, or when smart retrieval is on."
        anchor="sent-to-services"
      >
        <p className="text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          Your chosen AI provider receives the question text (and a screenshot when you capture one). Optional
          retrieval embeddings may call the provider you configured under Retrieval. With a custom reranker server, the question and the best-matching passages are sent to the address you enter. Connectors (Settings, Connectors) send a meeting recap only when you press Send, or when you create an automatic rule that matches a saved meeting. It goes to the tool you pick. The transcript is included only if you tick the box. Nothing is uploaded for analytics.
        </p>
      </SettingsSection>

      <SettingsSection title="Your data" anchor="your-data">
        <SettingsRow
          label="Export my data"
          hint="Resumes, prompts, preferences, meeting recaps, and the consent record. API keys, connected-account sign-ins, and audio are not included."
          anchor="export-data"
        >
          <button
            type="button"
            onClick={() => void exportData()}
            disabled={exporting}
            className="nat-btn-secondary px-4 py-2 text-[13px] disabled:opacity-60"
          >
            {exporting ? 'Exporting…' : 'Export'}
          </button>
        </SettingsRow>
        <SettingsRow
          label="Delete all my data"
          hint="Erases local settings, recaps, and logs, then restarts. Downloaded AI model files are kept."
          anchor="delete-data"
        >
          <button type="button" onClick={() => setConfirmDelete(true)} className="btn-danger px-4 py-2 text-[13px]">
            Delete…
          </button>
        </SettingsRow>
      </SettingsSection>

      <ConfirmDialog
        open={confirmDelete}
        title="Delete all local data?"
        description={`This permanently deletes all local ${name} data and restarts the app. This cannot be undone.`}
        confirmLabel="Delete & restart"
        danger
        onCancel={() => setConfirmDelete(false)}
        onConfirm={async () => {
          setConfirmDelete(false)
          if (!ipc) return
          try {
            await ipc.invoke('delete-all-data-relaunch')
          } catch (e) {
            emitSettingsToast({ tone: 'error', message: 'Could not delete your data', detail: e?.message || String(e) })
          }
        }}
      />
    </SettingsPage>
  )
}
