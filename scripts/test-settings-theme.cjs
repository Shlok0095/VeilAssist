// Copyright (c) 2026 VeilAssist. All rights reserved.
// Settings theme contract: two modes (Dark and Light), one violet accent, Inter for text and Manrope for headings,
// Remix line icons with filled twins for the current page.
//  - both modes keep WCAG contrast for text, form-control edges, focus rings, toggles, the accent fill and soft tints;
//  - the first-paint scripts set the scheme only; the six-palette picker is gone;
//  - the font and icons changed for the Settings family only (the overlay keeps its own).
//
//   node --test scripts/test-settings-theme.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')
const exists = (...p) => fs.existsSync(path.join(root, ...p))
const themeCss = read('renderer', 'settings', 'theme.css')
const indexCss = read('renderer', 'settings', 'index.css')

// ── helpers ─────────────────────────────────────────────────────────────────────────────────
const hex = (h) => {
  h = String(h).trim().replace('#', '')
  if (h.length === 3) h = h.split('').map((c) => c + c).join('')
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16))
}
const lum = ([r, g, b]) => {
  const f = (v) => {
    v /= 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}
const ratio = (a, b) => {
  const [hi, lo] = [lum(hex(a)), lum(hex(b))].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
/** `a` at `t` (0..1) over `b`: both color-mix(in srgb, a t%, b) and a translucent fill of `a` over `b`. */
const mix = (a, b, t) => '#' + hex(a).map((v, i) => Math.round(v * t + hex(b)[i] * (1 - t)).toString(16).padStart(2, '0')).join('')

function varsOf(head) {
  const a = themeCss.indexOf(head)
  assert.ok(a >= 0, `${head} exists`)
  const body = themeCss.slice(a, themeCss.indexOf('\n}', a))
  const out = {}
  for (const d of body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) out[d[1]] = d[2].trim()
  return out
}
const THEMES = {
  dark: varsOf(":root,\n:root[data-color-scheme='dark'] {"),
  light: varsOf(":root[data-color-scheme='light'] {"),
}
/** The percentage the stylesheet mixes the accent in at for a soft fill token. */
const percent = (token) => Number((themeCss.match(new RegExp(`${token}: color-mix\\(in srgb, var\\(--c1\\) (\\d+)%`)) || [])[1])

// ── the two modes ───────────────────────────────────────────────────────────────────────────
test('theme.css defines a Dark and a Light mode with one violet accent each', () => {
  assert.equal(THEMES.dark['--c1'].toLowerCase(), '#7a5af8')
  assert.equal(THEMES.light['--c1'].toLowerCase(), '#6a3fd8')
  assert.ok(lum(hex(THEMES.dark['--c4'])) < 0.02, 'dark page is dark')
  assert.ok(lum(hex(THEMES.light['--c4'])) > 0.85, 'light page is light')
  assert.match(themeCss.slice(themeCss.indexOf("data-color-scheme='dark'")), /color-scheme: dark;/)
  assert.match(themeCss.slice(themeCss.indexOf("data-color-scheme='light'")), /color-scheme: light;/)
  // exactly two mode selectors (dark is also the bare :root default), no palette selectors left
  assert.equal((themeCss.match(/data-color-scheme='/g) || []).length, 2, 'one selector for dark, one for light')
  assert.doesNotMatch(themeCss, /data-palette/)
})

test('both modes keep WCAG contrast for text, form-control edges, focus rings, toggles, accent fills and soft tints', () => {
  const surfaces = (v) => [['card', v['--ca']], ['page', v['--c4']], ['sidebar', v['--c2']]]
  for (const [mode, v] of Object.entries(THEMES)) {
    const fail = []
    const need = (label, a, b, min) => {
      const r = ratio(a, b)
      if (r < min) fail.push(`${label}: ${r.toFixed(2)} < ${min} (${a} on ${b})`)
    }
    for (const [bn, bg] of surfaces(v)) {
      need(`text on ${bn}`, v['--c1-text'], bg, 4.5)
      need(`text-secondary on ${bn}`, v['--text-secondary'], bg, 4.5)
      need(`text-tertiary on ${bn}`, v['--text-tertiary'], bg, 4.5)
      need(`accent text/icon on ${bn}`, v['--accent-text'], bg, 4.5)
      need(`focus ring on ${bn}`, v['--focus-ring'], bg, 3)
      need(`danger text on ${bn}`, v['--danger-text'], bg, 4.5)
      need(`success text on ${bn}`, v['--success-text'], bg, 4.5)
      need(`warning text on ${bn}`, v['--warning-text'], bg, 4.5)
    }
    // the accent fill with its white text (buttons, selected chips, the avatar) and against the card (toggle track, selected edge)
    need('white on accent fill', '#ffffff', v['--c1'], 4.5)
    need('white on flat danger fill', '#ffffff', themeCss.match(/--danger-fill-flat: (#[0-9a-f]{6})/)[1], 4.5)
    need('accent fill against the card', v['--c1'], v['--ca'], 3)
    // form controls (WCAG 1.4.11): the edge against the card, the page and the field's own fill
    need('control border on card', v['--control-border'], v['--ca'], 3)
    need('control border on page', v['--control-border'], v['--c4'], 3)
    need('control border on field fill', v['--control-border'], v['--bg-input'], 3)
    need('toggle off edge on card', v['--toggle-track-border-off'], v['--ca'], 3)
    // soft violet fills (active row, hover row, selected card, open menu): text must still read on them
    const fills = [['surface', percent('--bg-item-surface')], ['hover', percent('--bg-subtle-hover')], ['active', percent('--bg-item-active')], ['menu-hover', percent('--menu-hover')], ['menu-active', percent('--menu-active')]]
    for (const [name, pct] of fills) {
      assert.ok(pct > 0 && pct <= 20, `${name} is a soft fill (${pct}%)`)
      for (const [bn, bg] of surfaces(v)) {
        const fill = mix(v['--c1'], bg, pct / 100)
        need(`text on ${name} over ${bn}`, v['--c1-text'], fill, 4.5)
        need(`text-secondary on ${name} over ${bn}`, v['--text-secondary'], fill, 4.5)
        need(`accent text on ${name} over ${bn}`, v['--accent-text'], fill, 4.5)
      }
    }
    // the page-header tile and the soft violet base
    need('accent text on the icon tile', v['--accent-text'], v['--c3'], 4.5)
    assert.deepEqual(fail, [], `${mode} contrast`)
  }
})

test('both modes carry every token the stylesheet reads', () => {
  const need = ['--c1', '--c2', '--c3', '--c4', '--ca', '--c-line', '--c1-text', '--c-shadow', '--text-secondary', '--text-tertiary', '--accent-text', '--control-border', '--control-border-hover', '--focus-ring', '--bg-input', '--toggle-track-off', '--toggle-track-border-off', '--danger-text', '--success-text', '--warning-text', '--success-rgb', '--accent-rgb', '--accent-light-rgb', '--shadow-xs', '--shadow-menu', '--shadow-window']
  for (const [mode, v] of Object.entries(THEMES)) for (const t of need) assert.ok(v[t], `${mode} defines ${t}`)
})

// ── the first-paint scripts: scheme only ────────────────────────────────────────────────────
test('the first-paint scripts (Settings and the quit dialog) set the scheme from ?theme= and nothing else', () => {
  for (const file of [['settings', 'theme-init.js'], ['quit-confirm', 'theme-init.js']]) {
    const src = read('renderer', ...file)
    const run = (search) => {
      const attrs = {}
      const document = { documentElement: { setAttribute: (k, v) => (attrs[k] = v) } }
      vm.runInNewContext(src, { window: { location: { search } }, document, URLSearchParams })
      return attrs
    }
    assert.deepEqual(run('?theme=light'), { 'data-color-scheme': 'light' }, file.join('/'))
    assert.deepEqual(run('?theme=dark'), { 'data-color-scheme': 'dark' })
    assert.deepEqual(run('?theme=banana'), { 'data-color-scheme': 'dark' }, 'unknown falls back to dark')
    assert.deepEqual(run(''), { 'data-color-scheme': 'dark' })
  }
})

test('the six-colour-palette picker is gone: no setting, no picker, no palette plumbing', () => {
  assert.ok(!exists('renderer', 'settings', 'ThemePalettePicker.jsx'))
  assert.ok(!exists('renderer', 'settings', 'settingsThemes.js'))
  assert.doesNotMatch(read('lib', 'store.js'), /uiPalette/)
  assert.doesNotMatch(read('lib', 'dataExport.cjs'), /uiPalette/)
  const main = read('main', 'index.js')
  assert.doesNotMatch(main, /resolveUiPalette|settingsThemeSearch|palette=/)
  for (const f of ['App.jsx', 'DisplaySettingsPanel.jsx', 'SettingsTabContent.jsx', 'settingsConstants.js', 'settingsRegistry.js']) {
    assert.doesNotMatch(read('renderer', 'settings', f), /uiPalette|ThemePalettePicker|Color theme/, `${f} has no palette code`)
  }
  // the Theme control (System / Light / Dark) is the one place the mode is chosen, and Reset still restores it
  const display = read('renderer', 'settings', 'DisplaySettingsPanel.jsx')
  assert.match(display, /THEME_OPTS/)
  assert.match(display, /await onUiColorSchemeChange\?\.\(SETTINGS_DEFAULTS\.uiColorScheme\)/)
  // the quit / consent / onboarding windows follow the mode because they share the stylesheet and the ?theme= query
  assert.match(main, /quitConfirmWindow\.loadFile\(getQuitConfirmHtmlPath\(\), \{ search: `\?theme=\$\{resolveUiColorScheme\(\)\}` \}\)/)
})

// ── type, icons, depth ──────────────────────────────────────────────────────────────────────
test('Inter (text) and Manrope (headings) are bundled, declared on .settings-body, and only the Settings family uses them', () => {
  assert.match(themeCss, /@import '@fontsource-variable\/inter\/index\.css';/)
  assert.match(themeCss, /@import '@fontsource-variable\/manrope\/index\.css';/)
  // Declared on .settings-body (not :root): designTokens.css sets --font-ui to Poppins on :root and the bundler may emit the
  // Settings stylesheet before OR after it, so a :root declaration would silently lose (it did, once).
  const bodyBlock = themeCss.slice(themeCss.indexOf('\n.settings-body {'))
  assert.match(bodyBlock, /^\.settings-body \{[\s\S]*?--font-ui: 'Inter Variable'/m)
  assert.match(bodyBlock, /--font-display: 'Manrope Variable'/)
  assert.doesNotMatch(themeCss.slice(0, themeCss.indexOf('\n.settings-body {')), /--font-ui:/, 'no :root --font-ui in theme.css')
  const pkg = JSON.parse(read('package.json'))
  for (const dep of ['@fontsource-variable/inter', '@fontsource-variable/manrope', '@remixicon/react']) assert.ok(pkg.dependencies[dep], `${dep} is a dependency`)
  assert.doesNotMatch(indexCss + themeCss, /fonts\.googleapis|fonts\.gstatic/)
  // headings use the display face; everything else the UI face
  assert.match(indexCss, /\.settings-page-title \{[^}]*font-family: var\(--font-display/)
  assert.match(indexCss, /\.settings-nav-title \{[^}]*font-family: var\(--font-display/)
  // the shared tokens (read by the overlay, launcher and global chat) are untouched
  assert.match(read('renderer', 'shared', 'designTokens.css'), /--font-ui: 'Poppins'/)
  assert.match(read('renderer', 'shared', 'app-fonts.css'), /--font-ui: 'Poppins'/)
  for (const w of ['overlay', 'launcher', 'global-chat', 'meeting-toast']) {
    const entry = ['main.jsx', 'main.js'].find((f) => exists('renderer', w, f))
    assert.ok(entry, `${w} has an entry file`)
    assert.doesNotMatch(read('renderer', w, entry), /settings\/(theme|index)\.css|manrope|inter/i, `${w} does not load the Settings theme`)
  }
  assert.match(indexCss, /^@import '\.\/theme\.css';/, 'theme.css is the first thing the Settings stylesheet loads')
})

test('Settings files take icons from the Remix facade, and every facade name resolves to a real Remix icon', () => {
  const remix = require('@remixicon/react')
  const facade = read('renderer', 'settings', 'icons.js')
  const pairs = [...facade.matchAll(/^\s+(Ri[A-Za-z0-9]+) as ([A-Za-z0-9]+),$/gm)]
  assert.ok(pairs.length >= 40, 'facade has its icons')
  for (const [, ri, alias] of pairs) assert.equal(typeof remix[ri], 'function', `${alias} -> ${ri} exists`)
  const names = pairs.map((m) => m[2])
  for (const f of fs.readdirSync(path.join(root, 'renderer', 'settings'))) {
    if (!/\.(jsx|js)$/.test(f)) continue
    const src = read('renderer', 'settings', f)
    assert.doesNotMatch(src.replace(/\/\*\*[\s\S]*?\*\//g, ''), /from 'lucide-react'/, `${f} does not import lucide-react`)
    for (const m of src.matchAll(/import \{([^}]*)\} from '\.\/icons'/g)) {
      for (const n of m[1].split(',').map((s) => s.trim()).filter(Boolean)) assert.ok(names.includes(n), `${f}: ${n} is in the facade`)
    }
  }
})

test('the current page is drawn with the filled twin of its line icon (a change of shape, not only of colour)', () => {
  const remix = require('@remixicon/react')
  const src = read('renderer', 'settings', 'tabIcons.js')
  const line = Object.fromEntries([...src.slice(src.indexOf('export const TAB_ICONS = ')).matchAll(/^\s+([a-z]+): (Ri[A-Za-z0-9]+Line),$/gm)].map((m) => [m[1], m[2]]))
  const fill = Object.fromEntries([...src.slice(src.indexOf('export const TAB_ICONS_ACTIVE')).matchAll(/^\s+([a-z]+): (Ri[A-Za-z0-9]+Fill),$/gm)].map((m) => [m[1], m[2]]))
  assert.equal(Object.keys(line).length, 14)
  assert.deepEqual(Object.keys(fill).sort(), Object.keys(line).sort())
  for (const [id, name] of Object.entries(line)) {
    assert.equal(fill[id], name.replace(/Line$/, 'Fill'), `${id} uses the twin of ${name}`)
    assert.equal(typeof remix[fill[id]], 'function', `${fill[id]} exists`)
  }
  const nav = read('renderer', 'settings', 'settingsNav.jsx')
  assert.match(nav, /icon=\{active \? t\.iconActive : t\.icon\}/)
})

test('text on an accent fill is white (written for the old light accent, "var(--bg-card)" on violet read at 3.97:1), and the avatar gradient keeps white at 4.5:1 on every stop', () => {
  assert.doesNotMatch(indexCss, /color: var\(--bg-card\);/, 'no chip uses the card colour as its text')
  for (const sel of ['.retrieval-chip-ready', '.connector-chip-ready', '.settings-model-badge-strong', '.rule-chip-sent']) {
    const m = indexCss.match(new RegExp(`\\n${sel.replace('.', '\\.')} \\{[^}]*\\}`))
    assert.ok(m, `${sel} exists`)
    assert.match(m[0], /background: var\(--accent-primary\)/)
    assert.match(m[0], /color: var\(--on-accent\)/, `${sel} text is white on the accent`)
  }
  const avatar = indexCss.match(/\n\.settings-profile-avatar \{[^}]*\}/)[0]
  for (const stop of avatar.match(/#[0-9a-f]{6}/gi).filter((c) => c.toLowerCase() !== '#ffffff')) assert.ok(ratio('#ffffff', stop) >= 4.5, `white on ${stop}`)
})

test('depth is a hairline and a tiny shadow: no chunky bottom edges, and Delete / Quit are flat red', () => {
  assert.doesNotMatch(indexCss, /box-shadow: 0 2px 0 /, 'no 0 2px 0 "bottom edge" shadows')
  assert.match(indexCss, /\.btn-danger \{[^}]*background: var\(--danger-fill-flat\)/)
  assert.doesNotMatch(indexCss.slice(indexCss.indexOf('\n.btn-danger {'), indexCss.indexOf('\n.btn-danger:active')), /--danger-fill\b(?!-flat)|translateY/, 'no glossy gradient, no lift')
  assert.match(themeCss, /--shadow-elevation-1: var\(--shadow-xs\)/)
})

test('the reference is credited (MIT) where its structure is used', () => {
  assert.match(themeCss, /Vedang Singh/)
  assert.match(themeCss, /MIT/)
  assert.match(themeCss, /github\.com\/Vedang-Singh\/settings-page/)
  const notices = read('legal', 'third-party-notices.txt')
  assert.match(notices, /Vedang Singh/)
  assert.match(notices, /Manrope/)
  assert.match(notices, /Inter/)
  assert.match(notices, /Remix Icon/)
})
