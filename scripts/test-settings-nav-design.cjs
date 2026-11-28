// Copyright (c) 2026 VeilAssist. All rights reserved.
// Settings sidebar and page-header design contract: one distinct, existing icon per tab (declared once and shared by the
// sidebar and the page header), group names kept for screen readers, a compact rhythm that fits every tab on screen,
// the profile card at the foot of the rail, and dropdowns that share one width so controls line up down a page.
//
//   node --test scripts/test-settings-nav-design.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')
const css = read('renderer', 'settings', 'index.css')
const nav = read('renderer', 'settings', 'settingsNav.jsx')
const icons = read('renderer', 'settings', 'tabIcons.js')
const components = read('renderer', 'settings', 'SettingsComponents.jsx')
const tabsSrc = read('renderer', 'settings', 'settingsTabs.js')

const tabIds = [...tabsSrc.matchAll(/\{ id: '([^']+)', label: '([^']+)', group: '([^']+)' \}/g)].map((m) => ({ id: m[1], label: m[2], group: m[3] }))
const lineBlock = icons.slice(icons.indexOf('export const TAB_ICONS = '), icons.indexOf('})', icons.indexOf('export const TAB_ICONS = ')))
const iconMap = Object.fromEntries([...lineBlock.matchAll(/^\s+([a-z]+): ([A-Za-z0-9]+),$/gm)].map((m) => [m[1], m[2]]))

function rule(selector) {
  const head = `\n${selector} {\n`
  const start = css.indexOf(head)
  assert.ok(start >= 0, `${selector} exists`)
  return css.slice(start + 1, css.indexOf('\n}\n', start) + 2)
}

test('every tab has exactly one icon, no two tabs share one, and each icon really exists in the Remix icon library', () => {
  assert.equal(tabIds.length, 14, 'fourteen tabs')
  const remix = require('@remixicon/react')
  const used = []
  for (const t of tabIds) {
    assert.ok(iconMap[t.id], `${t.id} has an icon`)
    assert.equal(typeof remix[iconMap[t.id]], 'function', `${iconMap[t.id]} exists in @remixicon/react`)
    used.push(iconMap[t.id])
  }
  assert.equal(new Set(used).size, used.length, 'icons are distinct')
  assert.deepEqual(Object.keys(iconMap).sort(), tabIds.map((t) => t.id).sort(), 'no icon for a tab that does not exist')
  // line icons only: one consistent outline style across the rail and the page badges
  for (const name of used) assert.match(name, /Line$/, `${name} is a line icon`)
})

test('the icons say what the tab is (a reviewed mapping, so a careless swap is caught)', () => {
  assert.deepEqual(iconMap, {
    profile: 'RiUser3Line',
    ai: 'RiSparklingLine',
    retrieval: 'RiFileSearchLine',
    intelligence: 'RiBrainLine',
    audio: 'RiVoiceprintLine',
    display: 'RiSettings3Line',
    overlay: 'RiPictureInPicture2Line',
    keybinds: 'RiKeyboardBoxLine',
    meetings: 'RiCalendarEventLine',
    connectors: 'RiPlugLine',
    phone: 'RiSmartphoneLine',
    privacy: 'RiShieldCheckLine',
    help: 'RiLifebuoyLine',
    about: 'RiInformationLine',
  })
})

test('the sidebar and the page header read the same icon file; every page title finds its tab icon', () => {
  assert.match(nav, /import \{ TAB_ICONS, TAB_ICONS_ACTIVE \} from '\.\/tabIcons\.js'/)
  assert.match(components, /import \{ iconForTitle \} from '\.\/tabIcons\.js'/)
  assert.match(components, /const PageIcon = iconForTitle\(title\)/)
  assert.match(components, /className="settings-page-icon" aria-hidden="true"/)
  // The module is ESM with icon imports: evaluate its pure lookup with the same tables instead of bundling.
  const labels = new Map(tabIds.map((t) => [t.label.toLowerCase(), iconMap[t.id]]))
  const aliasBlock = icons.slice(icons.indexOf('const TITLE_TO_TAB'), icons.indexOf('})', icons.indexOf('const TITLE_TO_TAB')))
  const alias = Object.fromEntries([...aliasBlock.matchAll(/^\s+'?([a-z ]+)'?: '([a-z]+)',$/gm)].map((m) => [m[1], m[2]]))
  const iconForTitle = (title) => {
    const key = String(title || '').trim().toLowerCase()
    return labels.get(key) || iconMap[alias[key]] || null
  }
  for (const t of tabIds) assert.equal(iconForTitle(t.label), iconMap[t.id], `${t.label} finds its icon`)
  assert.equal(iconForTitle('Something else'), null)
  // The title each tab's panel really shows must resolve to that tab's icon, so no page opens without its badge.
  const panels = {
    profile: 'ProfileSettingsPanel.jsx',
    ai: 'AiProviderPanel.jsx',
    retrieval: 'RetrievalSettingsPanel.jsx',
    intelligence: 'IntelligenceSettingsPanel.jsx',
    audio: 'SpeechSettingsPanel.jsx',
    display: 'DisplaySettingsPanel.jsx',
    overlay: 'OverlaySettingsPanel.jsx',
    keybinds: 'KeybindsSettingsPanel.jsx',
    meetings: 'MeetingsSettingsPanel.jsx',
    connectors: 'ConnectorsSettingsPanel.jsx',
    phone: 'PhoneLinkSettingsPanel.jsx',
    privacy: 'PrivacySettingsPanel.jsx',
    help: 'HelpSettingsPanel.jsx',
    about: 'AboutSettingsPanel.jsx',
  }
  for (const [tab, file] of Object.entries(panels)) {
    const src = read('renderer', 'settings', file)
    const title = (src.match(/<(?:SettingsPage|SettingsPanelShell)[^>]*?\btitle="([^"]+)"/s) || [])[1]
    assert.ok(title, `${file} has a page title`)
    assert.equal(iconForTitle(title), iconMap[tab], `the "${title}" page shows the ${tab} icon`)
  }
})

test('group names stay for screen readers (labelled role=group blocks) but are not drawn; groups are separated by a divider', () => {
  assert.match(nav, /role="group" aria-labelledby=\{`settings-nav-group-\$\{gi\}`\}/)
  assert.match(nav, /className="settings-nav-group sr-only"/)
  assert.doesNotMatch(css, /\n\.settings-nav-group \{/, 'no visible group-heading style remains')
  const divider = rule('.settings-nav-group-block:not(:first-child)')
  assert.match(divider, /border-top: 1px solid var\(--border-subtle\)/)
})

test('the rail is compact enough to keep every tab on screen at the normal window height, and its icon slot is a fixed box', () => {
  const btn = rule('.settings-nav-btn')
  assert.match(btn, /height: 36px/)
  assert.match(btn, /gap: 12px/)
  const slot = rule('.settings-nav-icon')
  assert.match(slot, /width: 20px/)
  assert.match(slot, /height: 20px/)
  assert.match(slot, /flex-shrink: 0/)
  // 13 list rows x 36px (no gap) + 4 dividers x 9px, plus padding (12 + 10), title (40), search (46) and the card + quit
  // footer (6 + 54 + 2 + 30), must fit the 714px content area of the normal window (measured: 522px free for the list
  // at a 760px window, 503px needed).
  const rows = 13 * 36 + 4 * 9
  const chrome = 12 + 10 + 40 + 46 + (6 + 54 + 2 + 30)
  assert.ok(rows + chrome <= 714, `rail needs ${rows + chrome}px, the normal window gives 714px`)
  assert.match(nav, /<AppIcon icon=\{active \? t\.iconActive : t\.icon\} size=\{navIconSize\} \/>/)
  assert.match(nav, /const navIconSize = compact \? 16 : 20/)
})

test('a window too short for the rail scrolls it, with soft edge shadows so nothing is hidden silently', () => {
  const list = rule('.settings-nav-list')
  assert.match(list, /overflow-y: auto/)
  assert.match(list, /no-repeat local/, 'cover layers use background-attachment: local')
  assert.match(list, /no-repeat scroll/, 'shadow layers stay fixed')
})

test('hovering or pressing never resizes a sidebar row or the profile card (a 1px growth added a horizontal scrollbar and made the hover flicker)', () => {
  // The reference scales rows on hover. Here the rows live in a scrolling list: a row 1px wider than the list adds an
  // 11px horizontal scrollbar, which shifts every row under the pointer, which changes the hover, which flickers.
  assert.match(rule('.settings-nav-list'), /overflow-x: hidden/, 'the list can never grow a horizontal bar')
  for (const sel of ['.settings-nav-btn:hover', '.settings-nav-btn:active', '.settings-profile-card:hover', '.settings-profile-card:active']) {
    assert.doesNotMatch(rule(sel), /(^|\s)(scale|transform|zoom):/, `${sel} changes colour only`)
  }
  assert.doesNotMatch(rule('.settings-nav-btn'), /(^|\s)(scale|transform):/)
})

test('the profile is a card at the foot of the rail, not a row in the list, and it shows who and which mode', () => {
  assert.match(nav, /const PROFILE_TAB_ID = 'profile'/)
  assert.match(nav, /if \(tab\.id === PROFILE_TAB_ID\) continue/, 'not repeated in the list')
  assert.match(nav, /className=\{`settings-profile-card\$\{profileActive \? ' settings-profile-card-active' : ''\}`\}/)
  assert.match(nav, /aria-current=\{profileActive \? 'page' : undefined\}/)
  assert.match(nav, /onClick=\{\(\) => onSelectTab\(PROFILE_TAB_ID\)\}/)
  assert.match(nav, /settings-profile-name/)
  assert.match(nav, /settings-profile-detail/)
  const app = read('renderer', 'settings', 'App.jsx')
  assert.match(app, /profile=\{profileCard\}/)
  assert.match(app, /detail: activePrompt\?\.name \? `\$\{activePrompt\.name\} mode` : 'Set up your profile'/)
  const card = rule('.settings-profile-card')
  assert.match(card, /background: var\(--bg-card\)/, 'a flat panel')
  assert.match(card, /border: 1px solid var\(--c-line\)/)
  const avatar = rule('.settings-profile-avatar')
  assert.match(avatar, /border-radius: 50%/)
  assert.match(avatar, /linear-gradient\(/, 'a gradient avatar')
  assert.match(avatar, /color: #ffffff/)
  assert.match(nav, /\{initials \|\| <AppIcon icon=\{ProfileIcon\}/, 'initials of the active resume, a person when there is none')
  assert.match(nav, /settings-profile-chevron/)
})

test('the selected tab is marked by shape and weight as well as colour, and the footer Quit is a quiet text button, not a block of red', () => {
  const active = rule('.settings-nav-btn-active,\n.settings-nav-btn-active:hover')
  assert.match(active, /font-weight: 700/)
  assert.match(active, /background: var\(--bg-item-active\)/, 'a violet-tinted row')
  const activeIcon = rule('.settings-nav-btn-active .settings-nav-icon,\n.settings-nav-btn-active:hover .settings-nav-icon')
  assert.match(activeIcon, /color: var\(--accent-text\)/)
  // and the icon itself changes shape: the filled twin (checked in scripts/test-settings-theme.cjs)
  assert.match(nav, /icon=\{active \? t\.iconActive : t\.icon\}/)
  const quit = rule('.settings-nav-quit')
  assert.match(quit, /background: transparent/)
  assert.match(quit, /color: var\(--danger-text\)/)
  assert.match(quit, /height: 30px/)
  assert.doesNotMatch(quit, /danger-fill/)
  assert.match(rule('.settings-nav-quit:hover'), /rgb\(var\(--danger-rgb\) \/ 0\.12\)/)
})

test('dropdowns in rows share one width so controls line up down the page', () => {
  const select = rule('.checkmark-select')
  assert.match(select, /width: 232px/)
  assert.match(select, /flex: 0 0 auto/)
})

test('privacy claims in the About and Privacy pages match what the app does (screenshots are stored temporarily)', () => {
  const about = read('renderer', 'settings', 'AboutSettingsPanel.jsx')
  const privacy = read('renderer', 'settings', 'PrivacySettingsPanel.jsx')
  assert.doesNotMatch(about, /never stored on disk/)
  assert.match(about, /Audio is never saved\. Screenshots stay on this device/)
  assert.doesNotMatch(privacy, /Only text sent to your chosen AI provider/)
  assert.match(privacy, /Audio is never stored\. Screenshots you queue stay on this device until an answer uses them\./)
})

test('controls that a label element cannot reach carry their own accessible name (found by the accessibility audit)', () => {
  const skills = read('renderer', 'settings', 'SkillsSettingsPanel.jsx')
  assert.match(skills, /aria-label="Skill display name"/)
  assert.match(skills, /aria-label="Skill short description"/)
  const intelligence = read('renderer', 'settings', 'IntelligenceSettingsPanel.jsx')
  assert.match(intelligence, /aria-label="Auto-start local gateway"/)
})
