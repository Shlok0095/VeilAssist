// Copyright (c) 2026 VeilAssist. All rights reserved.
// Process Disguise picker — 2×2 icon tiles matching reference General settings UX.
// Locked while Undetectable is on (must pick disguise first, then enable Undetectable).

import React, { useMemo } from 'react'
import { Activity, AlertTriangle, AppWindow, Settings, Terminal } from './icons'
import {
  listProcessDisguiseOptions,
  normalizeProcessDisguiseId,
} from './processDisguiseOptions'

const ICONS = {
  off: AppWindow,
  terminal: Terminal,
  settings: Settings,
  activity: Activity,
}

/**
 * @param {{
 *   value?: string,
 *   onChange?: (id: string) => void,
 *   locked?: boolean,
 *   brandName?: string,
 * }} props
 */
export default function DisguiseTilePicker({
  value = 'off',
  onChange,
  locked = false,
  brandName = 'VeilAssist',
}) {
  const selected = normalizeProcessDisguiseId(value)
  const options = useMemo(() => listProcessDisguiseOptions(), [])

  return (
    <div className="disguise-picker" data-settings-anchor="process-disguise">
      <div className="disguise-picker-head">
        <h3 className="disguise-picker-title">Process Disguise</h3>
        <p className="disguise-picker-desc">
          Disguise {brandName} as another application to prevent detection during screen sharing.
          <span className="disguise-picker-desc-sub">
            Select a disguise to be automatically applied when Undetectable mode is on.
          </span>
        </p>
      </div>

      {locked ? (
        <p className="disguise-picker-lock" role="status">
          <AlertTriangle size={13} strokeWidth={2} aria-hidden="true" />
          Disable Undetectable mode first to change disguise.
        </p>
      ) : null}

      <div
        className={`disguise-tile-grid${locked ? ' is-locked' : ''}`}
        role="group"
        aria-label="Process Disguise"
        aria-disabled={locked || undefined}
      >
        {options.map((opt) => {
          const Icon = ICONS[opt.id] || AppWindow
          const pressed = selected === opt.id
          return (
            <button
              key={opt.id}
              type="button"
              className={`disguise-tile${pressed ? ' is-selected' : ''}`}
              aria-pressed={pressed}
              disabled={locked}
              onClick={() => {
                if (!locked) onChange?.(opt.id)
              }}
            >
              <span className="disguise-tile-icon" aria-hidden="true">
                <Icon size={18} strokeWidth={1.75} />
              </span>
              <span className="disguise-tile-label">{opt.label}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
