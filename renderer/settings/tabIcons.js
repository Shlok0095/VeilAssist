// Copyright (c) 2026 VeilAssist. All rights reserved.
// One icon per Settings tab. The sidebar and each page's header badge both read this file, so a tab is drawn the same
// way in both places. Pure data: Remix line icons keyed by tab id (see settingsTabs.js for the ids).

import {
  RiBrainFill,
  RiBrainLine,
  RiCalendarEventFill,
  RiCalendarEventLine,
  RiFileSearchFill,
  RiFileSearchLine,
  RiInformationFill,
  RiInformationLine,
  RiKeyboardBoxFill,
  RiKeyboardBoxLine,
  RiLifebuoyFill,
  RiLifebuoyLine,
  RiPictureInPicture2Fill,
  RiPictureInPicture2Line,
  RiPlugFill,
  RiPlugLine,
  RiSettings3Fill,
  RiSettings3Line,
  RiShieldCheckFill,
  RiShieldCheckLine,
  RiSmartphoneFill,
  RiSmartphoneLine,
  RiSparklingFill,
  RiSparklingLine,
  RiUser3Fill,
  RiUser3Line,
  RiVoiceprintFill,
  RiVoiceprintLine,
} from '@remixicon/react'
import { SETTINGS_TAB_DEFS } from './settingsTabs.js'

/** What each icon says: a person (profile), sparks (the AI you choose), a page with a magnifier (finding passages), a
 *  brain (smart features), a waveform (speech), a gear (general), a floating window (the overlay), a keyboard,
 *  a dated calendar (meetings), a plug (connectors), a phone (companion), a shield with a tick (privacy), a lifebuoy
 *  (help) and an info mark. */
export const TAB_ICONS = Object.freeze({
  profile: RiUser3Line,
  ai: RiSparklingLine,
  retrieval: RiFileSearchLine,
  intelligence: RiBrainLine,
  audio: RiVoiceprintLine,
  display: RiSettings3Line,
  overlay: RiPictureInPicture2Line,
  keybinds: RiKeyboardBoxLine,
  meetings: RiCalendarEventLine,
  connectors: RiPlugLine,
  phone: RiSmartphoneLine,
  privacy: RiShieldCheckLine,
  help: RiLifebuoyLine,
  about: RiInformationLine,
})

/** The filled twin of each icon: the sidebar draws the current page with it, so the selection is a change of shape and
 *  not only of colour. */
export const TAB_ICONS_ACTIVE = Object.freeze({
  profile: RiUser3Fill,
  ai: RiSparklingFill,
  retrieval: RiFileSearchFill,
  intelligence: RiBrainFill,
  audio: RiVoiceprintFill,
  display: RiSettings3Fill,
  overlay: RiPictureInPicture2Fill,
  keybinds: RiKeyboardBoxFill,
  meetings: RiCalendarEventFill,
  connectors: RiPlugFill,
  phone: RiSmartphoneFill,
  privacy: RiShieldCheckFill,
  help: RiLifebuoyFill,
  about: RiInformationFill,
})

const BY_LABEL = new Map(SETTINGS_TAB_DEFS.map((t) => [t.label.toLowerCase(), TAB_ICONS[t.id]]))

/** Pages whose title is not the tab's label in the rail ("AI Providers" tab, "AI Provider" page), so every page opens
 *  with its badge. */
const TITLE_TO_TAB = Object.freeze({
  'ai provider': 'ai',
  shortcuts: 'keybinds',
  meetings: 'meetings',
  help: 'help',
})

/** The icon for a tab id, or null. */
export function iconForTab(id) {
  return TAB_ICONS[id] || null
}

/** The icon for a page title that matches a tab label ("Audio", "Privacy", ...) or a known page title, or null. */
export function iconForTitle(title) {
  const key = String(title || '').trim().toLowerCase()
  return BY_LABEL.get(key) || TAB_ICONS[TITLE_TO_TAB[key]] || null
}
