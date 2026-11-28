// Copyright (c) 2026 VeilAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.

import React, { memo } from 'react'
import { ChevronDown, ChevronUp, SlidersHorizontal } from 'lucide-react'
import AppIcon from '../../shared/AppIcon'
import overlayBrandLogo from '../../shared/overlayBrandLogo'

import { useBrand } from '../../shared/branding'

/**
 * The notch: logo, Hide / Show for the panel under it (the answers stay where they were), the listen switch, settings.
 * `panelOpen` is whether the panel is showing; `onTogglePanel` folds it away to the notch or brings it back.
 * `managedDrag`: the notch lives in its own window, which the main process moves from pointer deltas (see
 * renderer/overlay-aux/App.jsx), so the CSS drag region (a modal OS move loop on Windows) is switched off.
 */
function StatusBar({ sessionOn, panelOpen = false, managedDrag = false, onTogglePanel, onToggleSession, onOpenSettings, onQuit }) {
  const { name } = useBrand()

  return (
    <div className="crystal-status-row crystal-notch-bar relative flex h-10 items-center justify-between gap-2 pl-2 pr-2.5 select-none"
      style={managedDrag ? { WebkitAppRegion: 'no-drag' } : undefined}
    >
      <div className="flex shrink-0 items-center gap-2" style={{ WebkitAppRegion: 'no-drag' }}>
        <img
          src={overlayBrandLogo}
          alt="VeilAssist"
          className="crystal-notch-logo"
          draggable={false}
        />
      </div>

      <div className="flex shrink-0 items-center gap-1.5" style={{ WebkitAppRegion: 'no-drag' }}>
        {sessionOn && onTogglePanel ? (
          <button
            type="button"
            // Clicking the notch must not pull focus out of the question being typed.
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation()
              onTogglePanel()
            }}
            aria-label={panelOpen ? 'Hide the answer panel' : 'Show the answer panel'}
            aria-expanded={panelOpen}
            className="crystal-notch-chip cursor-default"
          >
            {panelOpen ? <ChevronUp size={13} strokeWidth={2} aria-hidden /> : <ChevronDown size={13} strokeWidth={2} aria-hidden />}
            <span>{panelOpen ? 'Hide' : 'Show'}</span>
          </button>
        ) : null}
        <button
          type="button"
          role="switch"
          aria-checked={sessionOn}
          onClick={(e) => {
            e.stopPropagation()
            onToggleSession()
          }}
          aria-label={sessionOn ? 'Listening on' : 'Listening off'}
          className="crystal-listen-switch cursor-default shrink-0"
        >
          <span className="crystal-listen-switch-knob" aria-hidden>
            {sessionOn ? (
              <span className="crystal-listen-switch-stop" />
            ) : (
              <span className="crystal-listen-switch-play" />
            )}
          </span>
        </button>

        <button
          type="button"
          onMouseDown={(e) => e.stopPropagation()}
          onMouseUp={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onOpenSettings()
          }}
          aria-label="Settings"
          className="crystal-icon-btn cursor-default flex h-7 w-7 shrink-0 items-center justify-center rounded-lg active:scale-95"
        >
          <AppIcon icon={SlidersHorizontal} size={15} strokeWidth={2} />
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onQuit?.()
          }}
          aria-label={`Quit ${name}`}
          className="crystal-quit-btn cursor-default flex h-7 shrink-0 items-center justify-center rounded-lg px-2.5 text-[10px] font-semibold transition duration-150 active:scale-95"
        >
          Quit
        </button>
      </div>
    </div>
  )
}

export default memo(StatusBar)
