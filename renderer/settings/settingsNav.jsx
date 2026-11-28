// Copyright (c) 2026 VeilAssist. All rights reserved.
// Sidebar — grouped navigation rail with in-window search and the one global save indicator.

import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronRight, LogOut, Search, X } from './icons'
import { createIpcShim } from '../shared/ipcShim'
import AppIcon from '../shared/AppIcon'
import { useBrand } from '../shared/branding'
import { searchSettings } from './settingsRegistry'
import { TAB_ICONS, TAB_ICONS_ACTIVE } from './tabIcons.js'
import {
  ADVANCE_SECTION_TABS,
  LEGACY_ADVANCE_TAB_IDS,
  LEGACY_PROFILE_TAB_IDS,
  SETTINGS_TAB_DEFS,
  TAB_ALIASES,
  normalizeSettingsTabId,
  parseSettingsQuery,
} from './settingsTabs.js'

const ipc = createIpcShim()

/** @typedef {{ id: string, label: string, icon: import('react').ComponentType<{ size?: number | string, className?: string }>, group: string }} SettingsTab */

/** @type {SettingsTab[]} */
export const SETTINGS_TABS = SETTINGS_TAB_DEFS.map((t) => ({ ...t, icon: TAB_ICONS[t.id], iconActive: TAB_ICONS_ACTIVE[t.id] }))

export const SETTINGS_TAB_LABELS = Object.fromEntries(SETTINGS_TABS.map((t) => [t.id, t.label]))

// Tab id / legacy deep-link resolution lives in settingsTabs.js (pure, shared with the tests).
export {
  ADVANCE_SECTION_TABS,
  LEGACY_ADVANCE_TAB_IDS,
  LEGACY_PROFILE_TAB_IDS,
  TAB_ALIASES,
  normalizeSettingsTabId,
  parseSettingsQuery,
}

function NavSearch({ onPick }) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listId = useId()
  const inputRef = useRef(null)
  const results = useMemo(
    () => searchSettings(query, { tabLabels: SETTINGS_TAB_LABELS, limit: 8 }),
    [query],
  )
  const open = query.trim().length > 0

  useEffect(() => setActive(0), [query])

  const pick = (entry) => {
    if (!entry) return
    setQuery('')
    // Rows inside a collapsed, unmounted collapsible are reached through that collapsible.
    onPick(entry.tab, entry.via || entry.section)
  }

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => Math.min(Math.max(0, results.length - 1), i + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(0, i - 1))
    } else if (e.key === 'Enter') {
      if (results[active]) {
        e.preventDefault()
        pick(results[active])
      }
    } else if (e.key === 'Escape' && open) {
      e.preventDefault()
      setQuery('')
    }
  }

  return (
    <div className="settings-nav-search" role="search">
      <div className="settings-nav-search-field">
        <AppIcon icon={Search} size={14} strokeWidth={1.75} className="settings-nav-search-icon" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="Search settings"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && results[active] ? `${listId}-${active}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          placeholder="Search settings"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          className="settings-nav-search-input"
        />
        {query ? (
          <button
            type="button"
            className="settings-nav-search-clear"
            aria-label="Clear search"
            onClick={() => {
              setQuery('')
              inputRef.current?.focus()
            }}
          >
            <AppIcon icon={X} size={13} strokeWidth={2} />
          </button>
        ) : null}
      </div>

      {open ? (
        results.length ? (
          <ul id={listId} role="listbox" aria-label="Matching settings" className="settings-nav-results">
            {results.map((entry, i) => (
              <li
                key={`${entry.tab}:${entry.section}`}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                className={`settings-nav-result ${i === active ? 'settings-nav-result-active' : ''}`}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(entry)}
              >
                <span className="settings-nav-result-label">{entry.label}</span>
                <span className="settings-nav-result-crumb">{SETTINGS_TAB_LABELS[entry.tab]}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="settings-nav-noresults" role="status">
            No settings match "{query.trim()}".
          </p>
        )
      ) : null}
    </div>
  )
}

/** The profile page is reached through the card at the foot of the rail, like the reference's profile card, so it is
 *  not repeated as a list row. */
const PROFILE_TAB_ID = 'profile'

export function SettingsNav({ activeTab, onSelectTab, compact = false, profile = null }) {
  const { name } = useBrand()
  const quit = () => {
    ipc?.send('app-quit')
  }

  const normalizedActive = normalizeSettingsTabId(activeTab)
  const groups = useMemo(() => {
    const out = []
    for (const tab of SETTINGS_TABS) {
      if (tab.id === PROFILE_TAB_ID) continue
      const last = out[out.length - 1]
      if (last && last.name === tab.group) last.tabs.push(tab)
      else out.push({ name: tab.group, tabs: [tab] })
    }
    return out
  }, [])

  const navIconSize = compact ? 16 : 20
  // The avatar shows the initials of the active resume's name; with no resume yet it shows a person.
  const profileName = String(profile?.name || '').trim()
  const hasProfileName = !!profileName && profileName !== 'Your profile'
  const initials = hasProfileName
    ? profileName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => Array.from(w)[0].toUpperCase())
        .join('')
    : ''
  const ProfileIcon = TAB_ICONS[PROFILE_TAB_ID]
  const profileActive = normalizedActive === PROFILE_TAB_ID

  return (
    <nav className={`settings-nav${compact ? ' settings-nav--compact' : ''}`} aria-label="Settings sections">
      <h1 className="settings-nav-title">Settings</h1>

      <NavSearch onPick={onSelectTab} />

      <div className="settings-nav-list">
        {groups.map((group, gi) => (
          <div key={group.name} role="group" aria-labelledby={`settings-nav-group-${gi}`} className="settings-nav-group-block">
            {/* The group name is for screen readers; sighted users get a divider between groups (keeps all tabs on screen). */}
            <p id={`settings-nav-group-${gi}`} className="settings-nav-group sr-only">
              {group.name}
            </p>
            {group.tabs.map((t) => {
              const active = normalizedActive === t.id
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onSelectTab(t.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`settings-nav-btn ${active ? 'settings-nav-btn-active' : ''}`}
                >
                  <span className="settings-nav-icon" aria-hidden="true">
                    <AppIcon icon={active ? t.iconActive : t.icon} size={navIconSize} />
                  </span>
                  <span className="settings-nav-label">{t.label}</span>
                </button>
              )
            })}
          </div>
        ))}
      </div>

      <div className="settings-nav-footer">
        <button
          type="button"
          onClick={() => onSelectTab(PROFILE_TAB_ID)}
          aria-current={profileActive ? 'page' : undefined}
          className={`settings-profile-card${profileActive ? ' settings-profile-card-active' : ''}`}
        >
          <span className="settings-profile-avatar" aria-hidden="true">
            {initials || <AppIcon icon={ProfileIcon} size={compact ? 14 : 18} />}
          </span>
          <span className="settings-profile-text">
            <span className="settings-profile-name">{profile?.name || 'Your profile'}</span>
            <span className="settings-profile-detail">{profile?.detail || 'Set up your profile'}</span>
          </span>
          <AppIcon icon={ChevronRight} size={18} className="settings-profile-chevron" />
        </button>
        <button type="button" onClick={quit} className="settings-nav-quit">
          <AppIcon icon={LogOut} size={16} />
          <span>Quit {name}</span>
        </button>
      </div>
    </nav>
  )
}
