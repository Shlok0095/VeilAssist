#!/usr/bin/env node
/**
 * "Automatic sending" on the Connectors tab (rules that send a saved meeting recap by themselves).
 *   renderer/settings/AutoSendRules.jsx, ConnectorsSettingsPanel.jsx, connectorsUi.js (rule helpers), index.css
 *
 * No Electron and no network:
 *   1. wiring and source contract: IPC channels, anchors, registry, privacy copy, no Reset, nothing raw, theme tokens
 *   2. the pure helpers, checked against the REAL backend (lib/connectors/rules.cjs and the real catalog)
 *   3. the real component server-rendered in every state (empty, several rules, paused, forms, log, failures)
 *
 * Usage: node scripts/test-connectors-rules-ui.cjs
 */
const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')

const root = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')
const S = (name) => read(`renderer/settings/${name}`)
const esm = (name) => import(pathToFileURL(path.join(root, 'renderer', 'settings', name)).href)

let failed = 0
let passed = 0
function check(name, ok, detail = '') {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${name}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

/** Strip // and block comments so copy checks only see what can reach the screen. */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
}

const NBSP = ' '
const plain = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;| /g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()

/** Controls in rendered HTML that have no accessible name (label, aria-label, aria-labelledby, or text). */
function unnamedControls(html) {
  const labelFor = new Set([...html.matchAll(/<label[^>]*\sfor="([^"]+)"/g)].map((m) => m[1]))
  const out = []
  for (const m of html.matchAll(/<(button|input|select)\b([^>]*)>/g)) {
    const [, tag, attrs] = m
    if (/type="hidden"/.test(attrs)) continue
    if (/aria-label="[^"]+"|aria-labelledby="[^"]+"/.test(attrs)) continue
    if (tag === 'button') {
      const after = html.slice(m.index + m[0].length)
      const text = plain(after.slice(0, after.indexOf('</button>')))
      if (text) continue
    } else {
      const id = (attrs.match(/\sid="([^"]+)"/) || [])[1]
      if (id && labelFor.has(id)) continue
      const before = html.slice(0, m.index)
      if (before.lastIndexOf('<label') > before.lastIndexOf('</label>')) continue
    }
    out.push(m[0].slice(0, 90))
  }
  return out
}

function brokenReferences(html) {
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])
  const dup = ids.filter((v, i) => ids.indexOf(v) !== i)
  const missing = []
  for (const m of html.matchAll(/aria-(?:describedby|labelledby)="([^"]+)"/g)) {
    for (const id of m[1].split(/\s+/)) if (!ids.includes(id)) missing.push(id)
  }
  return { dup, missing }
}

async function main() {
  console.log('\n── Automatic sending (Connectors tab) ──\n')

  const src = S('AutoSendRules.jsx')
  const visible = stripComments(src)
  const panel = S('ConnectorsSettingsPanel.jsx')
  const css = S('index.css')
  const ui = S('connectorsUi.js')
  const { createConnectorsService } = require('../lib/connectors/index.cjs')
  const rulesMod = require('../lib/connectors/rules.cjs')
  const { MESSAGES } = require('../lib/connectors/http.cjs')
  const catalog = createConnectorsService({ getStore: () => '' }).getCatalog()
  const byId = Object.fromEntries(catalog.map((c) => [c.id, c]))

  // ── 1. wiring and source contract ───────────────────────────────────────────────────────────────
  {
    const registry = await esm('settingsRegistry.js')
    const entries = registry.SETTINGS_REGISTRY.filter((e) => e.tab === 'connectors')
    const labels = Object.fromEntries((await esm('settingsTabs.js')).SETTINGS_TAB_DEFS.map((t) => [t.id, t.label]))
    check('the section is anchored "automatic-sending" and the log "automatic-send-log" (literal anchors, so search can find them)', /<SettingsSection[^>]*anchor="automatic-sending"/.test(src) && /<SettingsSection[^>]*anchor="automatic-send-log"/.test(src))
    check('the pause switch is a SettingsRow with its own anchor', /<SettingsRow[^>]*anchor="automatic-sending-pause"/.test(src) && /<ToggleSwitch checked=\{paused\}/.test(src))
    check('search entries: "Automatic sending", "Pause automatic sending" and "Recent automatic sends" on the Connectors tab', [['automatic-sending', 'Automatic sending'], ['automatic-sending-pause', 'Pause automatic sending'], ['automatic-send-log', 'Recent automatic sends']].every(([s, l]) => entries.some((e) => e.section === s && e.label === l && e.hint && e.keywords)))
    for (const q of ['automatic sending', 'auto send rules', 'pause automatic', 'recent automatic sends']) {
      check(`searching "${q}" shows a Connectors result`, registry.searchSettings(q, { tabLabels: labels, limit: 8 }).some((e) => e.tab === 'connectors'))
    }
    check('the panel mounts the section after the connector groups, once the catalog is an array', /\{Array\.isArray\(catalog\) \? \(\s*<AutoSendRules/.test(panel) && panel.indexOf('<AutoSendRules') > panel.indexOf('groups.map') && /import AutoSendRules from '\.\/AutoSendRules'/.test(panel))
    check('the panel receives the Profile modes from the tab router and turns them into names', /<ConnectorsSettingsPanel onSelectTab=\{props\.onSelectTab\} modes=\{props\.profilePanel\?\.contextPrompts\}/.test(S('SettingsTabContent.jsx')) && /modeNamesFrom\(modes\)/.test(panel))
    check('the panel passes the catalog, status, mode names and refresh callbacks down', /catalog=\{catalog\}/.test(panel) && /status=\{status\}/.test(panel) && /statusKnown=\{statusKnown\}/.test(panel) && /modeNames=\{modeNames\}/.test(panel) && /onRetryStatus=\{refreshStatus\}/.test(panel) && /onSent=\{refreshStatus\}/.test(panel))

    const preload = read('preload.js')
    const channels = ['connectors:rules:list', 'connectors:rules:save', 'connectors:rules:remove', 'connectors:rules:set-paused', 'connectors:rules:clear-log']
    check('the five rules channels exist in the preload allowlist, and the event is allowed in', channels.every((c) => preload.includes(`'${c}'`)) && preload.includes("'connectors:auto-send-result'"))
    check('the component calls exactly those five channels', channels.every((c) => visible.includes(`invoke('${c}'`)) && !/connectors:send|connectors:test|connectors:save|connectors:remove|gmail:/.test(visible))
    check('rule saves go through connectors:rules:save with a { rule } payload; removal with { id }; pause with { paused }', /invoke\('connectors:rules:save', \{ rule: ruleFromDraft/.test(visible) && /invoke\('connectors:rules:save', \{ rule: \{ \.\.\.rule, enabled: next \} \}/.test(visible) && /invoke\('connectors:rules:remove', \{ id: rule\.id \}/.test(visible) && /invoke\('connectors:rules:set-paused', \{ paused: next \}/.test(visible))
    check('it listens for connectors:auto-send-result, refreshes quietly, tells the cards, and unsubscribes', /ipc\.on\('connectors:auto-send-result'/.test(visible) && /load\(\{ quiet: true \}\)/.test(visible) && /onSent\?\.\(\)/.test(visible) && /if \(typeof off === 'function'\) off\(\)/.test(visible))
    check('a failed load keeps what is on screen on a quiet refresh and shows "Try again" otherwise', /if \(!quiet\) setData\(null\)/.test(visible) && /Automatic rules are not available right now\./.test(visible) && /onClick=\{\(\) => void load\(\)\}/.test(visible))
    check('a change made while a load was running wins (generation counter), so a late reply never undoes it', /generation\.current \+= 1/.test(visible) && /started === generation\.current/.test(visible))
    check('no Reset button on the tab (it is exempt), and no native confirm()', !/onReset|ResetToDefaultButton|Reset to default/.test(visible + panel) && !/window\.confirm|\bconfirm\(/.test(visible))
    check('copy: off until a rule; one recap to one connector; nothing else is sent; Do not save means nothing is sent', /Automatic sending is off until you create a rule\./.test(src) && /sends one recap to one connector when a saved meeting/.test(src) && /Nothing else is sent automatically\./.test(src) && /Don&apos;t save meeting recaps/.test(src) && /no recap is\s+made, so nothing is sent/.test(src.replace(/\n\s*/g, ' ').replace(/\s+/g, ' ')) )
    check('copy: the rules empty state, the first-rule confirmation and the transcript warning are the specified sentences', /No automatic rules\. Nothing is sent unless you press Send on a meeting\./.test(src) && /Matching meetings will be sent without asking each time\./.test(src) && /This sends everything that was said in every matching meeting\./.test(src) && /Connector not set up: this rule will not send/.test(src))
    check('the privacy page tells the truth about automatic rules', S('PrivacySettingsPanel.jsx').includes('send a meeting recap only when you press Send, or when you create an automatic rule that matches a saved meeting. It goes to the tool you pick. The transcript is included only if you tick the box.'))
    check('the log keeps titles and results only: its section says it never keeps the recap or who it went to', /never the recap or who it went to/.test(src))

    // focus management
    check('focus management: Edit after save/cancel, Add rule after cancel/remove, the empty log after clear, No on confirms, the first control on open', /pendingFocus\.current = \{ kind: 'edit'/.test(visible) && /pendingFocus\.current = \{ kind: 'add' \}|\{ kind: 'add' \}/.test(visible) && /kind: 'log-empty'/.test(visible) && /noRef\.current\?\.focus\(\)/.test(visible) && /clearNoRef\.current\?\.focus\(\)/.test(visible) && /querySelector\('select, input, button'\)/.test(visible))
    check('the first invalid field is focused after a refused Save', /RULE_FIELD_ORDER\.find\(\(k\) => errors\[k\]\)/.test(visible) && /document\.getElementById\(`\$\{uid\}-\$\{first\}`\)/.test(visible))
    check('Escape cancels the form; Enter in a text field saves it', /e\.key === 'Escape'/.test(visible) && /e\.key === 'Enter'/.test(visible) && /onKeyDown=\{submitOnEnter\}/.test(visible))
    check('inline remove: "Remove?" with Yes and No, named after the rule, focus on No; clear asks the same way', /`Yes, remove \$\{label\}`/.test(visible) && /`No, keep \$\{label\}`/.test(visible) && /role="group"\s+aria-label=\{`Remove \$\{label\}\?`\}/.test(visible) && /Clear the list\?/.test(visible) && /aria-label="Yes, clear the list"/.test(visible) && /aria-label="No, keep the list"/.test(visible))
    check('Escape closes both inline confirmations without removing or clearing, and hands focus back (Edit / Clear)', /className="rule-confirm"[\s\S]{0,260}e\.key === 'Escape'[\s\S]{0,80}onKeep\(\)/.test(visible) && /aria-label="Clear the list of automatic sends\?"[\s\S]{0,260}e\.key === 'Escape'[\s\S]{0,300}kind: 'clear'/.test(visible) && /ref=\{clearRef\}/.test(visible) && /pendingFocus\.current = \{ kind: 'edit', id: rule\.id \}/.test(visible))
    check('every rule control is named after its rule: switch, Edit, Remove', /<ToggleSwitch checked=\{rule\.enabled\} onChange=\{onToggle\} aria-label=\{label\}/.test(visible) && /aria-label=\{`Edit \$\{label\}`\}/.test(visible) && /aria-label=\{`Remove \$\{label\}`\}/.test(visible))
    check('live regions are always mounted: the status line and the notice (role=status), errors are role=alert', /role="status"/.test(visible) && /rule-notice" role="status" aria-live="polite"/.test(visible) && (visible.match(/role="alert"/g) || []).length >= 5)
    check('nothing raw reaches the screen: errors go through friendlyRuleError', (visible.match(/friendlyRuleError\(/g) || []).length >= 2 && !/\{\s*(r|e|err)\??\.(error|message)\s*\}/.test(visible) && !/set(Notice|Form)\([^)]*(r|e)\.error\b(?!\s*\?)/.test(visible.replace(/friendlyRuleError\([^)]*\)/g, '')))
    check('no images, no logos, no raw HTML', !/<img|<svg|dangerouslySetInnerHTML/.test(visible))
    check('the meeting-types list is capped at 20 and a name longer than 60 characters is locked (the backend would refuse both)', /locked/.test(visible) && /RULE_LIMITS\.maxModes/.test(ui) && /RULE_LIMITS\.maxModeChars/.test(ui))
    check('the transcript starts unticked and AI summaries start ticked', /includeTranscript: false/.test(ui) && /onlyAiSummary: true/.test(ui) && /newRuleDraft/.test(visible))

    // CSS
    const start = css.indexOf('/* ── Automatic sending (Connectors tab)')
    const end = css.indexOf('.settings-advance-ai-model-row {')
    const ruleCss = start >= 0 && end > start ? css.slice(start, end).replace(/\n/g, ' ') : ''
    const noVars = ruleCss.replace(/rgb\(var\(--[a-z-]+\)(?: \/ [0-9.]+)?\)/g, '')
    check('the CSS block exists, covers rows, the form, the log and the paused look', ruleCss.length > 3000 && ['.rule-row', '.rule-form', '.rule-log-row', '.rule-list-paused', '.rule-chip-warn', '.rule-chip-failed', '.rule-chip-sent', '.rule-chip-skipped', '.rule-status-paused'].every((c) => ruleCss.includes(c)))
    check('theme tokens only: no hex colours, no rgb()/rgba() literals (the tint comes from --warning-rgb and --danger-rgb)', !/#[0-9a-fA-F]{3,8}\b/.test(noVars) && !/rgba?\(|hsla?\(/.test(noVars) && /--warning-rgb: 245 158 11/.test(css + S('theme.css')))
    check('paused dims by style (dashed, no fill), never by opacity, so the text keeps its contrast', /\.rule-list-paused \.rule-row \{[^}]*border-style: dashed/.test(ruleCss) && !/opacity/.test(ruleCss))
    check('direct children of a section body get no top margin from the shell, so the block spaces them with padding', !/\.rule-(add|create|status|list)\s*\{[^}]*margin-top/.test(ruleCss))
    check('the form uses the stronger border token on its fields (3:1 on the tint)', /\.rule-form \.input-shadow \{[^}]*--control-border-hover/.test(ruleCss))
    check('the connector help tests keep passing: no `connectors:send` and no second "What is sent:" in the panel', !/connectors:send/.test(panel) && (panel.match(/<strong>What is sent:/g) || []).length === 2)
  }

  // ── 2. the pure helpers, against the real backend ───────────────────────────────────────────────
  const u = await esm('connectorsUi.js')
  const store = {}
  const status = Object.fromEntries(catalog.map((c) => [c.id, { configured: true }]))
  const service = rulesMod.createRulesService({
    getStore: (k) => store[k],
    setStore: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)) },
    connectors: { getStatus: () => status, send: async () => ({ ok: true }) },
  })
  const now = Date.now()
  const mk = (input) => {
    const r = rulesMod.normalizeRule(input, { now: () => now })
    if (!r.ok) throw new Error(`sample rule refused: ${r.error}`)
    return r.rule
  }
  {
    const L = rulesMod.LIMITS
    check('limits mirror the backend (rules, per connector, modes, mode name length, minutes, log)', u.RULE_LIMITS.maxRules === L.maxRules && u.RULE_LIMITS.maxPerConnector === L.maxRulesPerConnector && u.RULE_LIMITS.maxModes === L.maxModes && u.RULE_LIMITS.maxModeChars === L.maxModeChars && u.RULE_LIMITS.maxMinutes === L.maxMinutes && u.RULE_LIMITS.maxLog === L.maxLogEntries)

    // friendly errors: every sentence the backend can answer with passes through
    const ruleSrc = read('lib/connectors/rules.cjs')
    const block = ruleSrc.slice(ruleSrc.indexOf('const MESSAGE = Object.freeze({'), ruleSrc.indexOf('const ID_RE'))
    const sentences = [...block.matchAll(/: '([^']+)'/g)].map((m) => m[1])
    check('every fixed sentence of the rules service is recognised and shown as written', sentences.length >= 12 && sentences.every((s) => u.friendlyRuleError(s, 'FALLBACK') === s), sentences.filter((s) => u.friendlyRuleError(s, 'FALLBACK') !== s).join(' | '))
    check('every fixed failure sentence of the connectors (what a log entry can carry) is shown as written', Object.values(MESSAGES).every((s) => u.friendlyRuleError(s, 'FALLBACK') === s), Object.values(MESSAGES).filter((s) => u.friendlyRuleError(s, 'FALLBACK') !== s).join(' | '))
    const raws = ['HTTP 403 {"message":"forbidden"}', 'https://hooks.slack.com/services/T0/B0/xyz', 'Error: ECONNRESET at foo.js:12:3', 'pat-na1-TESTONLY0TESTONLY0TESTONLY0TEST', '[object Object]', 'undefined', 'x'.repeat(300), '']
    check('anything raw is replaced by the fallback', raws.every((r) => u.friendlyRuleError(r, 'FALLBACK') === 'FALLBACK') && u.friendlyRuleError(null) === 'Something went wrong. Try again.')
    // and the real service's own errors, end to end
    const bad = [
      [{ connectorId: 'nope' }, 'Pick a connector.'],
      [{ connectorId: 'slack', minMinutes: 999 }, 'Minimum length must be between 0 and 240 minutes.'],
      [{ connectorId: 'hubspot' }, 'Add at least one email address for this connector.'],
      [{ connectorId: 'hubspot', recipients: ['nope'] }, 'One of the email addresses is not valid.'],
      [{ connectorId: 'hubspot', recipients: Array.from({ length: 21 }, (_, i) => `a${i}@example.com`) }, 'You can add up to 20 email addresses.'],
      [{ connectorId: 'slack', modes: ['x'.repeat(61)] }, 'Mode names must be 60 characters or fewer.'],
    ]
    check('the real service refuses what the form would refuse, with sentences the UI shows unchanged', bad.every(([input, want]) => { const r = service.save(input); return r.ok === false && r.error === want && u.friendlyRuleError(r.error, 'FALLBACK') === want }))

    // modes, payload
    check('mode names: trimmed, no blanks, no case-insensitive repeats, objects or strings', JSON.stringify(u.modeNamesFrom([{ name: ' Sales  call ' }, { name: 'sales call' }, { name: '' }, null, 'Interview', { id: 'x' }])) === '["Sales call","Interview"]' && u.modeNamesFrom(undefined).length === 0)
    check('the list payload is cleaned: bad rules and entries dropped, flags defaulted, null when it is not the expected shape', u.normalizeRulesPayload(null) === null && u.normalizeRulesPayload({}) === null && u.normalizeRulesPayload({ rules: 'x' }) === null && (() => {
      const p = u.normalizeRulesPayload({ rules: [{ id: 'a', connectorId: 'slack' }, { id: 5, connectorId: 'slack' }, null], paused: 'yes', log: [{ connectorId: 'slack', at: 5, ok: true }, { at: 1 }, 'x'] })
      return p.rules.length === 1 && p.rules[0].enabled === true && p.rules[0].onlyAiSummary === true && p.rules[0].includeTranscript === false && p.rules[0].modes.length === 0 && p.paused === false && p.log.length === 1 && p.log[0].title === 'Meeting'
    })())

    // minutes
    const mins = [['0', 0], ['10', 10], [' 240 ', 240], ['241', null], ['-1', null], ['2.5', null], ['', null], ['abc', null], ['1e2', null], ['001', 1]]
    check('minutes: whole numbers from 0 to 240 only; empty is asked for, not guessed', mins.every(([t, want]) => u.parseMinutes(t) === want), mins.filter(([t, want]) => u.parseMinutes(t) !== want).map((x) => x[0]).join(','))

    // describing rules
    const slack = mk({ connectorId: 'slack', modes: ['Sales call', 'Interview'], minMinutes: 10, onlyAiSummary: true, includeTranscript: false })
    const gmail = mk({ connectorId: 'gmail', modes: [], minMinutes: 0, onlyAiSummary: false, includeTranscript: true, recipients: ['a@example.com'] })
    const hub = mk({ connectorId: 'hubspot', modes: ['Customer call'], minMinutes: 1, recipients: ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com'] })
    const sentence = (d) => d.summary.replace(/ /g, ' ')
    check('summary: "Sales call, Interview · meetings of 10 minutes or more · AI summaries only · without the transcript"', sentence(u.describeRule(slack, catalog)) === 'Sales call, Interview · meetings of 10 minutes or more · AI summaries only · without the transcript' && u.describeRule(slack, catalog).name === 'Slack')
    check('summary: any meeting, any summary, the full transcript, who it goes to', sentence(u.describeRule(gmail, catalog)) === 'Any meeting · any summary · with the full transcript · to a@example.com')
    check('summary: one minute is singular; more than two recipients become "and N more"', sentence(u.describeRule(hub, catalog)) === 'Customer call · meetings of 1 minute or more · AI summaries only · without the transcript · to a@example.com, b@example.com and 2 more')
    check('summary: a no-break space keeps each dot with the part before it (a wrapped line never starts with a dot)', u.describeRule(slack, catalog).summary.includes(`${NBSP}· `) && !/ · /.test(u.describeRule(slack, catalog).summary.replace(new RegExp(`${NBSP}· `, 'g'), '')))
    check('a rule for a connector the catalog does not know still has a name (its id)', u.describeRule({ ...slack, connectorId: 'zzz' }, catalog).name === 'zzz')
    const labels = u.ruleLabels([slack, { ...slack, id: 'b' }, gmail, { ...slack, id: 'c' }], catalog)
    const all = Object.values(labels)
    check('control labels are unique even for look-alike rules: "Slack rule for Sales call, Interview (1)" ... "(3)"', new Set(all).size === all.length && all[0] === 'Slack rule for Sales call, Interview (1)' && all[1] === 'Slack rule for Sales call, Interview (2)' && all[2] === 'Gmail rule for any meeting' && all[3] === 'Slack rule for Sales call, Interview (3)', JSON.stringify(all))

    // status line
    const st = (rules, paused) => u.describeAutoStatus(rules, paused)
    check('status line: off with no rules; off when every rule is off; on for N rules (singular/plural); paused wins', st([], false).tone === 'off' && /off until you create a rule/.test(st([], false).text) && st([{ enabled: false }], false).tone === 'off' && /Every rule is switched off/.test(st([{ enabled: false }], false).text) && st([{ enabled: true }], false).text === 'Automatic sending is on for 1 rule.' && st([{ enabled: true }, { enabled: true }, { enabled: false }], false).text === 'Automatic sending is on for 2 rules.' && st([{ enabled: true }], true).tone === 'paused' && /paused\. Nothing is sent automatically until you turn it back on\./.test(st([{ enabled: true }], true).text))

    // limits agree with the backend's own answers
    for (const k of ['a', 'b', 'c']) service.save({ connectorId: 'slack', modes: [k] })
    const fourth = service.save({ connectorId: 'slack', modes: ['d'] })
    const listed = service.list().rules
    check('the per-connector limit sentence is the backend\'s own', fourth.ok === false && fourth.error === u.ruleLimitProblem(listed, 'slack') && u.ruleLimitProblem(listed, 'gmail') === '' && u.ruleLimitProblem(listed, 'slack', listed[0].id) === '')
    for (const id of ['gmail', 'webhook', 'notion', 'gmail', 'webhook', 'notion', 'gmail']) service.save({ connectorId: id, modes: [String(Math.random())] })
    const full = service.list().rules
    const eleventh = service.save({ connectorId: 'affinity', recipients: ['a@example.com'] })
    check('the ten-rules limit sentence is the backend\'s own', full.length === 10 && eleventh.ok === false && eleventh.error === u.ruleLimitProblem(full, 'affinity') && u.ruleLimitProblem(full, '') === 'You can have up to 10 rules.')
    store.connectorRules = []

    // the form
    const draft = (over = {}) => ({ ...u.newRuleDraft('slack'), confirmed: true, ...over })
    const V = (d, connector, ctx) => u.validateRuleDraft(d, connector, ctx)
    check('a fresh draft: any meeting, 0 minutes, AI summaries only, no transcript, enabled, nothing confirmed', JSON.stringify(u.newRuleDraft('slack')) === JSON.stringify({ id: '', connectorId: 'slack', enabled: true, modes: [], minutes: '0', onlyAiSummary: true, includeTranscript: false, recipients: '', confirmed: false }))
    check('validation: no connector, bad minutes, the first-rule confirmation', V(draft(), null).errors.connector === 'Pick a connector.' && /whole number from 0 to 240/.test(V(draft({ minutes: '300' }), byId.slack).errors.minutes) && V(draft({ confirmed: false }), byId.slack, { needsConfirm: true }).errors.confirm === 'Tick the box to turn on automatic sending.' && V(draft({ confirmed: false }), byId.slack, { needsConfirm: false }).valid === true && V(draft(), byId.slack).valid === true)
    check('validation: recipients are required for HubSpot and Affinity, optional for Gmail, ignored for the rest (the Send dialog\'s own rules)', V(draft({ connectorId: 'hubspot' }), byId.hubspot).errors.recipients === 'Enter at least one email address.' && /not a valid email: nope/.test(V(draft({ connectorId: 'hubspot', recipients: 'nope' }), byId.hubspot).errors.recipients) && V(draft({ connectorId: 'gmail' }), byId.gmail).valid === true && /not a valid email/.test(V(draft({ connectorId: 'gmail', recipients: 'x' }), byId.gmail).errors.recipients) && V(draft({ recipients: 'garbage' }), byId.slack).valid === true && V(draft({ connectorId: 'affinity' }), byId.affinity).errors.recipients === 'Enter at least one email address.')
    check('validation: a connector that already has 3 rules, or a 10-rule list, refuses with the backend sentence', V(draft(), byId.slack, { rules: ['a', 'b', 'c'].map((m, i) => mk({ connectorId: 'slack', modes: [m], id: `r${i}` })) }).errors.connector === 'This connector already has 3 rules.' && V(draft({ id: 'r0' }), byId.slack, { rules: ['a', 'b', 'c'].map((m, i) => mk({ connectorId: 'slack', modes: [m], id: `r${i}` })) }).valid === true)
    check('the field order is the order on screen (the first problem gets the focus)', JSON.stringify(u.RULE_FIELD_ORDER) === '["connector","minutes","recipients","confirm"]')

    // every connector of the real catalog: a valid draft becomes a payload the REAL backend accepts and normalises
    let all6 = true
    const why = []
    for (const c of catalog) {
      const d = draft({ connectorId: c.id, modes: ['Sales call'], minutes: '15', recipients: c.needsRecipient || c.recipientOptional ? 'a@example.com, B@example.com, a@example.com' : 'ignored@example.com', includeTranscript: true })
      const v = V(d, c)
      const payload = u.ruleFromDraft(d, c)
      const res = service.save(payload)
      const wantRecipients = c.needsRecipient || c.recipientOptional ? ['a@example.com', 'b@example.com'] : [] // the backend lowercases addresses
      const okShape = v.valid && res.ok && res.rule.connectorId === c.id && res.rule.minMinutes === 15 && res.rule.includeTranscript === true && JSON.stringify(res.rule.modes) === '["Sales call"]' && JSON.stringify(res.rule.recipients) === JSON.stringify(wantRecipients) && typeof payload.minMinutes === 'number' && !('confirmed' in payload) && !('minutes' in payload)
      if (!okShape) { all6 = false; why.push(c.id + ':' + JSON.stringify(res)) }
      store.connectorRules = []
    }
    check('every connector of the real catalog: the form\'s payload is accepted by the backend and comes back as entered', all6 && catalog.length === 6, why.join(' | '))
    check('an edit keeps its id (so the backend updates instead of adding); a new rule carries none', u.ruleFromDraft(draft({ id: 'abc' }), byId.slack).id === 'abc' && !('id' in u.ruleFromDraft(draft(), byId.slack)))
    const edited = u.draftFromRule(hub)
    check('editing: the draft is the saved rule written back as text (comma-separated emails, minutes as a string), nothing confirmed', edited.id === hub.id && edited.minutes === '1' && edited.recipients === 'a@example.com, b@example.com, c@example.com, d@example.com' && edited.confirmed === false && JSON.stringify(edited.modes) === '["Customer call"]' && JSON.stringify(u.ruleFromDraft(edited, byId.hubspot).recipients) === JSON.stringify(hub.recipients))

    // meeting types
    check('ticking types: adds, removes (case-insensitive), stops at 20', JSON.stringify(u.toggleDraftMode([], 'Sales call', true)) === '["Sales call"]' && u.toggleDraftMode(['Sales call'], 'sales call', false).length === 0 && u.toggleDraftMode(Array.from({ length: 20 }, (_, i) => `m${i}`), 'one more', true).length === 20)
    const opts = u.modeOptions(['Sales call', 'x'.repeat(61), 'Interview'], ['interview', 'Gone mode'])
    check('type options: current modes first, a saved name that is no longer a mode stays (so it can be unticked), a name over 60 characters is locked', opts.length === 4 && opts[0].selected === false && opts[2].selected === true && opts[3].missing === true && opts[3].selected === true && opts[1].tooLong === true && opts[1].locked === true && opts[0].locked === false)
    check('type options: with 20 picked, every other one is locked but the picked ones stay editable', (() => { const names = Array.from({ length: 22 }, (_, i) => `m${i}`); const o = u.modeOptions(names, names.slice(0, 20)); return o.slice(0, 20).every((x) => x.selected && !x.locked) && o.slice(20).every((x) => !x.selected && x.locked) })())
    check('what will be sent: the connector\'s own sentence, plus the transcript choice in words', catalog.every((c) => u.describeWhatWillBeSent(c, false) === c.sends && u.describeWhatWillBeSent(c, true) === `${c.sends} The full transcript will be included.`) && u.describeWhatWillBeSent(null, true) === '')

    // the log
    const mkLog = (over) => ({ at: now - 120000, ruleId: 'r', connectorId: 'slack', sessionId: 's1', title: 'Sales call', ok: true, ...over })
    const sent = u.describeLogEntry(mkLog(), catalog, now)
    const failedE = u.describeLogEntry(mkLog({ ok: false, error: MESSAGES.auth }), catalog, now)
    const skippedE = u.describeLogEntry(mkLog({ ok: false, skipped: 'not-configured' }), catalog, now)
    check('log row: Sent with the connector name, the title and a relative time (and the absolute time for the title attribute)', sent.kind === 'sent' && sent.label === 'Sent' && sent.connectorName === 'Slack' && sent.title === 'Sales call' && sent.when === '2 minutes ago' && sent.whenTitle.length > 6 && sent.iso === new Date(now - 120000).toISOString() && sent.detail === '')
    check('log row: Failed shows the friendly sentence; Skipped says why in words', failedE.kind === 'failed' && failedE.detail === MESSAGES.auth && skippedE.kind === 'skipped' && skippedE.label === 'Skipped' && skippedE.detail === 'The connector was not set up, so nothing was sent.' && u.skipReasonText('cap') === 'Five recaps were already sent for this meeting.' && /did not apply/.test(u.skipReasonText('something-new')))
    check('log row: a raw error becomes a generic line, an unknown connector shows its id, a missing time shows no time', u.describeLogEntry(mkLog({ ok: false, error: 'HTTP 500 https://x.example/y' }), catalog, now).detail === 'It could not be sent.' && u.describeLogEntry(mkLog({ connectorId: 'zzz' }), catalog, now).connectorName === 'zzz' && u.describeLogEntry(mkLog({ at: 0 }), catalog, now).when === '' && u.describeLogEntry(mkLog({ at: 1e20 }), catalog, now).iso === '')
    const sortedLog = u.sortLog([mkLog({ at: 1, sessionId: 'a' }), mkLog({ at: 3, sessionId: 'b' }), mkLog({ at: 2, sessionId: 'c' })])
    check('the log is newest first and capped at 30', sortedLog.map((e) => e.sessionId).join('') === 'bca' && u.sortLog(Array.from({ length: 40 }, (_, i) => mkLog({ at: i + 1 }))).length === 30 && u.sortLog(Array.from({ length: 40 }, (_, i) => mkLog({ at: i + 1 })))[0].at === 40)
    // what main really writes: run a meeting through the real service (a send that fails with an auth error, one that works)
    const outcomes = []
    for (const code of ['auth', 'ok']) {
      store.connectorRules = []
      store.connectorAutoSendLog = []
      const s2 = rulesMod.createRulesService({
        getStore: (k) => store[k],
        setStore: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)) },
        connectors: { getStatus: () => ({ slack: { configured: true } }), send: async () => (code === 'ok' ? { ok: true } : { ok: false, code }) },
        sleep: async () => {},
      })
      const saved = s2.save({ connectorId: 'slack', onlyAiSummary: false })
      const out = await s2.runForSession({ id: 'sess-1', modeName: 'Standup', summary: 'We agreed to ship.', summarySource: 'llm', startedAt: now - 600000, endedAt: now })
      const log = u.normalizeRulesPayload(s2.list()).log
      const row = log[0] ? u.describeLogEntry(log[0], catalog, Date.now()) : null
      outcomes.push({ code, saved: saved.ok, attempted: out.attempted, row })
    }
    check('the real service\'s own log entries (what main writes) are described without loss: a failed send and a sent one', outcomes[0].saved && outcomes[0].row && outcomes[0].row.kind === 'failed' && outcomes[0].row.detail === MESSAGES.auth && outcomes[0].row.title === 'Standup' && outcomes[0].row.connectorName === 'Slack' && outcomes[1].row && outcomes[1].row.kind === 'sent' && outcomes[1].row.detail === '', JSON.stringify(outcomes))
    store.connectorRules = []
    store.connectorAutoSendLog = []
  }

  // ── 3. the real component, server-rendered ──────────────────────────────────────────────────────
  {
    const esbuild = require('esbuild')
    const outDir = path.join(root, 'node_modules', '.cache', 'connectors-rules-ui-test')
    fs.mkdirSync(outDir, { recursive: true })
    const bundle = (name) => {
      const out = path.join(outDir, `${name}.cjs`)
      esbuild.buildSync({
        entryPoints: [path.join(root, 'renderer', 'settings', `${name}.jsx`)],
        bundle: true,
        platform: 'node',
        format: 'cjs',
        packages: 'external',
        outfile: out,
        loader: { '.jsx': 'jsx', '.js': 'jsx' },
        logLevel: 'silent',
      })
      return out
    }
    const rulesOut = bundle('AutoSendRules')
    const panelOut = bundle('ConnectorsSettingsPanel')
    try {
      const React = require('react')
      const { renderToStaticMarkup } = require('react-dom/server')
      const realError = console.error
      const html = (el) => {
        console.error = () => {} // useLayoutEffect notices are expected on the server
        try {
          return renderToStaticMarkup(el)
        } finally {
          console.error = realError
        }
      }
      const Rules = require(rulesOut).default
      const Panel = require(panelOut).default
      const u = await esm('connectorsUi.js')

      const ready = (...ids) => ({ connectors: Object.fromEntries(catalog.map((c) => [c.id, { configured: ids.includes(c.id), summary: null, lastTest: null, lastSend: null }])), gmail: { connected: ids.includes('gmail'), connectedEmail: ids.includes('gmail') ? 'me@example.com' : '', oauthReady: true } })
      const mk = (input) => { const r = require('../lib/connectors/rules.cjs').normalizeRule({ id: `rule-${Math.random().toString(36).slice(2, 8)}`, ...input }, { now: () => Date.now() }); if (!r.ok) throw new Error(r.error); return r.rule }
      const slack = mk({ connectorId: 'slack', modes: ['Sales call', 'Interview'], minMinutes: 10 })
      const gmail = mk({ connectorId: 'gmail', onlyAiSummary: false, includeTranscript: true, recipients: ['team@example.com'] })
      const hub = mk({ connectorId: 'hubspot', modes: ['Customer call'], minMinutes: 1, recipients: ['a@example.com', 'b@example.com', 'c@example.com'] })
      const notion = mk({ connectorId: 'notion', minMinutes: 30, enabled: false })
      const status = ready('slack', 'gmail', 'hubspot')
      const modeNames = ['Sales call', 'Interview', 'Customer call', 'Standup']
      const T = Date.now()
      const logRows = [
        { at: T - 2 * 60000, ruleId: slack.id, connectorId: 'slack', sessionId: 's1', title: 'Sales call', ok: true },
        { at: T - 95 * 60000, ruleId: hub.id, connectorId: 'hubspot', sessionId: 's2', title: 'Sales call', ok: false, error: 'The token was rejected. Check it and try again.' },
        { at: T - 200 * 60000, ruleId: notion.id, connectorId: 'notion', sessionId: 's3', title: 'Interview', ok: false, skipped: 'not-configured' },
        { at: T - 26 * 3600e3, ruleId: slack.id, connectorId: 'slack', sessionId: 's4', title: 'A very long meeting title that keeps on going and going so it has to wrap somewhere sensible '.repeat(2), ok: true },
        { at: T - 30 * 3600e3, ruleId: slack.id, connectorId: 'slack', sessionId: 's5', title: 'Sales call', ok: false, skipped: 'cap' },
        { at: T - 40 * 3600e3, ruleId: hub.id, connectorId: 'hubspot', sessionId: 's6', title: 'Sales call', ok: false, error: 'HTTP 500 https://api.hubapi.com/x pat-na1-TESTONLY0TESTONLY0TESTONLY0TEST' },
      ]
      const data = (extra = {}) => ({ rules: [slack, gmail, hub, notion], paused: false, log: logRows, ...extra })
      const R = (props, preview) => html(React.createElement(Rules, { catalog, status, statusKnown: true, modeNames, onSelectTab() {}, ...props, preview: { now: T, ...preview } }))
      const draftOf = (over) => ({ mode: 'create', draft: { ...u.newRuleDraft(''), ...over }, touched: {}, attempted: false, saving: false, error: '' })
      const a11y = (name, h) => {
        const un = unnamedControls(h)
        const br = brokenReferences(h)
        check(`${name}: every control has a name; ids are unique; every aria-describedby/labelledby points at something`, un.length === 0 && br.dup.length === 0 && br.missing.length === 0, JSON.stringify({ un, dup: br.dup, missing: br.missing }))
      }

      // loading / failed
      const loading = R({}, { data: undefined })
      check('loading: "Loading automatic rules…" as a status, the section and its intro, no switch and no form yet', /Loading automatic rules…/.test(loading) && /role="status"/.test(loading) && /data-settings-anchor="automatic-sending"/.test(loading) && !/role="switch"/.test(loading) && !/Recent automatic sends/.test(loading))
      const failedLoad = R({}, { data: null })
      check('failed load: a warning with Try again; no switch, no Add rule, no log', /Automatic rules are not available right now\./.test(failedLoad) && /settings-note-warning/.test(failedLoad) && />Try again</.test(failedLoad) && !/role="switch"/.test(failedLoad) && !/Add rule/.test(failedLoad) && !/Recent automatic sends/.test(failedLoad))
      const page = html(React.createElement(Panel, { onSelectTab() {}, modes: [] }))
      check('the page does not mount the section before the connector catalog has arrived', !/automatic-sending/.test(page) && /Loading connectors…/.test(page))

      // empty
      const empty = R({}, { data: { rules: [], paused: false, log: [] } })
      const emptyText = plain(empty)
      check('empty: the intro (off until a rule, one recap to one connector, nothing else, Do not save), the pause switch off, no repeated status line, the empty state, Add rule, an empty log', /Automatic sending is off until you create a rule\. A rule sends one recap to one connector when a saved meeting matches it\. Nothing else is sent automatically\. If Don't save meeting recaps is on, no recap is made, so nothing is sent\./.test(emptyText) && /role="switch"[^>]*aria-checked="false"|aria-checked="false"[^>]*role="switch"/.test(empty) && /Pause automatic sending/.test(emptyText) && /Stops every rule at once\. Your rules stay saved\./.test(emptyText) && !/rule-status-/.test(empty) && /No automatic rules\. Nothing is sent unless you press Send on a meeting\./.test(emptyText) && />Add rule</.test(empty) && !/disabled=""[^>]*>Add rule/.test(empty) && /Nothing has been sent automatically yet\./.test(emptyText))
      check('empty: the first section is "Automatic sending", the second "Recent automatic sends", each with its anchor and a description', /<h3[^>]*>Automatic sending<\/h3>/.test(empty) && /<h3[^>]*>Recent automatic sends<\/h3>/.test(empty) && /data-settings-anchor="automatic-sending-pause"/.test(empty) && /data-settings-anchor="automatic-send-log"/.test(empty) && /Newest first\. Only the meeting title and the result are kept here, never the recap or who it went to\./.test(emptyText))
      check('empty: no Reset button, no Remove, no form, and no confirmation yet', !/Reset/.test(empty) && !/Remove/.test(empty) && !/rule-form/.test(empty))
      a11y('empty', empty)

      // several rules
      const several = R({}, { data: data() })
      const severalText = plain(several)
      const rows = [...several.matchAll(/<li class="rule-item">([\s\S]*?)<\/li>/g)].map((m) => plain(m[1]))
      check('rules: one row each with the connector, a plain-language summary and the On / Off word', rows.length === 4 && /^S Slack Sales call, Interview · meetings of 10 minutes or more · AI summaries only · without the transcript On Edit Remove$/.test(rows[0]) && /^G Gmail Any meeting · any summary · with the full transcript · to team@example\.com On Edit Remove$/.test(rows[1]) && /^H HubSpot Customer call · meetings of 1 minute or more · AI summaries only · without the transcript · to a@example\.com, b@example\.com and 1 more On Edit Remove$/.test(rows[2]) && /^N Notion Any meeting · meetings of 30 minutes or more · AI summaries only · without the transcript Connector not set up: this rule will not send Off Edit Remove$/.test(rows[3]), JSON.stringify(rows))
      check('rules: only the rule for the connector that is not set up shows the warning chip, once', (several.match(/Connector not set up: this rule will not send/g) || []).length === 1 && /rule-chip rule-chip-warn/.test(several))
      check('rules: every rule has its own switch (role=switch, aria-checked per rule), Edit and Remove, named after the rule', (several.match(/role="switch"/g) || []).length === 5 && /aria-label="Slack rule for Sales call, Interview" aria-checked="true"|aria-checked="true"[^>]*aria-label="Slack rule for Sales call, Interview"|aria-label="Slack rule for Sales call, Interview"[^>]*aria-checked="true"/.test(several) && /aria-label="Notion rule for any meeting"[^>]*/.test(several) && /aria-label="Edit Slack rule for Sales call, Interview"/.test(several) && /aria-label="Remove Notion rule for any meeting"/.test(several))
      check('rules: the disabled Notion rule\'s switch is off (aria-checked=false) and the others are on', (() => { const sw = [...several.matchAll(/<button[^>]*role="switch"[^>]*>/g)].map((m) => m[0]); const n = sw.filter((s) => /aria-label="Notion rule/.test(s)); return n.length === 1 && /aria-checked="false"/.test(n[0]) && sw.filter((s) => /aria-label="(Slack|Gmail|HubSpot) rule/.test(s)).every((s) => /aria-checked="true"/.test(s)) })())
      check('status line: on for 3 rules (the disabled one does not count); the list is not dimmed', /rule-status-on[^>]*role="status">Automatic sending is on for 3 rules\./.test(several) && !/rule-list-paused/.test(several))
      check('the status of a connector that could not be read shows no warning (it is not known)', !/Connector not set up/.test(R({ statusKnown: false, status: null }, { data: data() })))
      a11y('several rules', several)

      // paused
      const paused = R({}, { data: data({ paused: true }) })
      check('paused: switch on, a clear status line, the list dimmed by class, every rule still editable', /aria-checked="true"[^>]*>|role="switch"/.test(paused) && /rule-status-paused[^>]*role="status">Automatic sending is paused\. Nothing is sent automatically until you turn it back on\./.test(paused) && /rule-list rule-list-paused/.test(paused) && !/disabled=""[^>]*aria-label="(Edit|Remove) /.test(paused) && !/disabled=""[^>]*role="switch"/.test(paused))
      check('paused: the pause switch itself reads on', (() => { const sw = [...paused.matchAll(/<button[^>]*role="switch"[^>]*>/g)].map((m) => m[0]); return /aria-labelledby/.test(sw[0]) && /aria-checked="true"/.test(sw[0]) })())

      // remove confirmation
      const removing = R({}, { data: data(), removeId: slack.id })
      check('remove: inline "Remove?" with Yes and No named after the rule; the Remove button is off while asking; the other rules are untouched', /role="group" aria-label="Remove Slack rule for Sales call, Interview\?"/.test(removing) && /aria-label="Yes, remove Slack rule for Sales call, Interview"/.test(removing) && /aria-label="No, keep Slack rule for Sales call, Interview"/.test(removing) && /disabled=""[^>]*aria-label="Remove Slack rule for Sales call, Interview"/.test(removing) && (removing.match(/>Remove\?</g) || []).length === 1 && !/aria-label="Yes, remove Gmail/.test(removing))
      a11y('remove confirmation', removing)

      // the form
      const first = R({}, { data: { rules: [], paused: false, log: [] }, form: draftOf({ connectorId: 'slack' }) })
      const firstText = plain(first)
      check('new rule (the first): form titled "New rule" in place of the Add button, inside the section, not a dialog', /<h4[^>]*class="rule-form-title"[^>]*>New rule<\/h4>/.test(first) && /class="rule-create"/.test(first) && !/role="dialog"/.test(first) && !/>Add rule</.test(first))
      check('new rule: connector select with only the connectors that are set up, after a placeholder', (() => { const sel = (first.match(/<select[\s\S]*?<\/select>/) || [''])[0]; const names = [...sel.matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((m) => m[1]); return names.length === 4 && names[0] === 'Choose a connector' && names.slice(1).join() === 'Slack,Gmail,HubSpot' })())
      check('new rule: Meeting types lists "Any meeting" first (ticked) then the Profile modes; minutes starts at 0; AI summaries ticked; the transcript unticked with its warning', /<legend[^>]*>Meeting types<\/legend>/.test(first) && (() => { const labels = [...first.matchAll(/<label class="send-check"><input type="checkbox"([^>]*)\/?><span>([^<]*)<\/span><\/label>/g)]; const names = labels.map((l) => l[2]); return names.slice(0, 5).join('|') === 'Any meeting|Sales call|Interview|Customer call|Standup' && /checked=""/.test(labels[0][1]) && !/checked=""/.test(labels[1][1]) })() && /type="number"[^>]*value="0"|value="0"[^>]*type="number"/.test(first) && /Only AI summaries/.test(first) && /<input id="[^"]*" type="checkbox" aria-describedby="[^"]*" checked=""\/><span>Only AI summaries/.test(first) && /Include the full transcript/.test(first) && /<input id="[^"]*" type="checkbox" aria-describedby="[^"]*"\/?><span>Include the full transcript/.test(first) && /This sends everything that was said in every matching meeting\./.test(firstText))
      check('new rule (the first): the explicit confirmation is there, unticked; Save rule and Cancel', /Matching meetings will be sent without asking each time\./.test(firstText) && /rule-consent/.test(first) && /<input id="[^"]*" type="checkbox"[^>]*\/?><span>Matching meetings will be sent without asking each time\./.test(first) && !/<input[^>]*checked=""[^>]*\/?><span>Matching meetings/.test(first) && />Save rule</.test(first) && />Cancel</.test(first))
      check('new rule: What will be sent is the connector\'s own sentence (Slack)', plain(first).includes(`What will be sent: ${byId.slack.sends}`))
      check('new rule (not the first): no confirmation', !/without asking each time/.test(R({}, { data: data(), form: draftOf({ connectorId: 'slack' }) })))
      check('new rule: nothing is invalid-looking before the first Save or a blur, and there are no alerts', !/role="alert"/.test(first) && !/aria-invalid/.test(first))
      a11y('new rule', first)

      // every connector: What will be sent and recipients
      let eachOk = true
      const why = []
      for (const c of catalog) {
        const st = ready(...catalog.map((x) => x.id))
        const h = R({ status: st }, { data: { rules: [], paused: false, log: [] }, form: draftOf({ connectorId: c.id, includeTranscript: true }) })
        const t = plain(h)
        const needs = c.needsRecipient === true
        const optional = c.recipientOptional === true
        const okC = t.includes(`What will be sent: ${c.sends} The full transcript will be included.`) &&
          (needs ? /Contact email/.test(t) && !/To \(optional\)/.test(t) : optional ? /To \(optional\)/.test(t) : !/Contact email|To \(optional\)/.test(t)) &&
          (!c.recipientHelp || t.includes(c.recipientHelp)) &&
          /send-warning send-warning-on/.test(h)
        if (!okC) { eachOk = false; why.push(c.id) }
        a11y(`new rule (${c.id})`, h)
      }
      check('every real connector: What will be sent reuses its sentence (with the transcript line when ticked); recipients appear as required (HubSpot, Affinity), optional (Gmail) or not at all', eachOk, why.join(','))

      // errors after the first Save
      const attempted = R({}, { data: { rules: [], paused: false, log: [] }, form: { ...draftOf({ connectorId: '', minutes: '999' }), attempted: true } })
      check('after a refused Save: every problem is explained under its field as an alert, in the order they appear', (attempted.match(/role="alert"/g) || []).length === 3 && /Pick a connector\./.test(attempted) && /Enter a whole number from 0 to 240\. Use 0 for any length\./.test(attempted) && /Tick the box to turn on automatic sending\./.test(attempted) && attempted.indexOf('Pick a connector.') < attempted.indexOf('Enter a whole number') && attempted.indexOf('Enter a whole number') < attempted.indexOf('Tick the box'))
      check('after a refused Save: invalid fields say so (aria-invalid) and name their message (aria-describedby)', /aria-invalid="true"/.test(attempted) && /aria-describedby="[^"]*-minutes-help [^"]*-minutes-error"/.test(attempted))
      a11y('new rule with errors', attempted)
      const touchedOnly = R({}, { data: { rules: [], paused: false, log: [] }, form: { ...draftOf({ connectorId: 'slack', minutes: 'x' }), touched: { minutes: true } } })
      check('leaving a field shows only that field\'s problem', (touchedOnly.match(/role="alert"/g) || []).length === 1 && /whole number/.test(touchedOnly) && !/Tick the box/.test(touchedOnly))
      const hubInvalid = R({}, { data: data(), form: { ...draftOf({ connectorId: 'hubspot', recipients: 'nope, a@b.com' }), attempted: true } })
      check('HubSpot with a bad address: "This is not a valid email: nope." as an alert on the field', /This is not a valid email: nope\./.test(hubInvalid) && /<input[^>]*type="text"[^>]*aria-invalid="true"/.test(hubInvalid))
      const hubEmpty = R({}, { data: data(), form: { ...draftOf({ connectorId: 'hubspot' }), attempted: true } })
      check('HubSpot with no address: "Enter at least one email address."', /Enter at least one email address\./.test(hubEmpty))
      a11y('HubSpot with errors', hubInvalid)

      // saving / save error
      const saving = R({}, { data: data(), form: { ...draftOf({ connectorId: 'slack' }), saving: true } })
      check('saving: the button reads "Saving…", is busy and disabled, and Cancel is disabled', /disabled=""[^>]*aria-busy="true"[^>]*>Saving…|aria-busy="true"[^>]*disabled=""[^>]*>Saving…/.test(saving) && /disabled=""[^>]*>Cancel</.test(saving))
      const saveErr = R({}, { data: data(), form: { ...draftOf({ connectorId: 'slack' }), error: 'Saving is not available right now.' } })
      check('a refused save keeps the form and shows the sentence as an alert', /class="send-error rule-save-error" role="alert">Saving is not available right now\./.test(saveErr))

      // edit
      const edit = R({}, { data: data(), form: { mode: 'edit', draft: u.draftFromRule(hub), touched: {}, attempted: false, saving: false, error: '' } })
      const editRows = [...edit.matchAll(/<li class="rule-item">([\s\S]*?)<\/li>/g)]
      check('edit: the form replaces that rule\'s row in the list, filled with its values, titled "Edit rule", no first-rule confirmation', /<h4[^>]*>Edit rule<\/h4>/.test(edit) && editRows.length === 4 && /Edit rule/.test(editRows[2][1]) && !/Edit rule/.test(editRows[0][1]) && /value="1"/.test(editRows[2][1]) && /value="a@example\.com, b@example\.com, c@example\.com"/.test(editRows[2][1]) && !/without asking each time/.test(edit) && /<option value="hubspot" selected="">HubSpot<\/option>|<option value="hubspot" selected>HubSpot<\/option>/.test(edit.replace(/selected=""/g, 'selected')))
      check('edit: the Customer call type is ticked, Any meeting is not', (() => { const labels = [...editRows[2][1].matchAll(/<label class="send-check"><input type="checkbox"([^>]*)\/?><span>([^<]*)<\/span><\/label>/g)]; const by = Object.fromEntries(labels.map((l) => [l[2], /checked=""/.test(l[1])])); return by['Customer call'] === true && by['Any meeting'] === false && by['Sales call'] === false })())
      const editNotion = R({}, { data: data(), form: { mode: 'edit', draft: u.draftFromRule(notion), touched: {}, attempted: false, saving: false, error: '' } })
      check('edit: a rule whose connector is no longer set up keeps that connector in the list, marked "(not set up)"', /Notion \(not set up\)/.test(editNotion))
      const editGone = R({}, { data: data(), form: { mode: 'edit', draft: u.draftFromRule({ ...slack, modes: ['Gone mode'] }), touched: {}, attempted: false, saving: false, error: '' } })
      check('edit: a saved meeting type that is no longer a mode is listed, ticked, and says so', /Gone mode \(not a current mode\)/.test(editGone))
      a11y('edit rule', edit)

      // no connectors set up
      const none = R({ status: ready() }, { data: { rules: [], paused: false, log: [] }, form: draftOf({}) })
      check('no connector set up: the form explains it, offers "Go to the connectors", and has no empty select', /No connector is set up yet\. A rule can only send through a connector that is ready, so set one up in the cards above first\./.test(plain(none)) && />Go to the connectors</.test(none) && !/<select/.test(none) && /<p class="send-label">Connector<\/p>/.test(none))
      check('no connector set up: while the status loads it says so; when it failed it offers Try again', /Checking which connectors are set up…/.test(R({ status: undefined, statusKnown: false }, { data: { rules: [], paused: false, log: [] }, form: draftOf({}) })) && /What is set up could not be read right now\./.test(R({ status: null, statusKnown: false }, { data: { rules: [], paused: false, log: [] }, form: draftOf({}) })))
      a11y('no connectors', none)

      // limits and modes
      const tenRules = Array.from({ length: 10 }, (_, i) => mk({ connectorId: ['slack', 'gmail', 'hubspot', 'webhook'][i % 4], modes: [`m${i}`], recipients: ['a@example.com'] }))
      const limitHtml = R({ status: ready(...catalog.map((c) => c.id)) }, { data: { rules: tenRules, paused: false, log: [] } })
      check('ten rules: Add rule is disabled and says why', /disabled=""[^>]*>Add rule</.test(limitHtml) && /You can have up to 10 rules\./.test(limitHtml))
      const threeSlack = [1, 2, 3].map((i) => mk({ connectorId: 'slack', modes: [`m${i}`] }))
      const full = R({}, { data: { rules: threeSlack, paused: false, log: [] }, form: draftOf({ connectorId: 'gmail' }) })
      check('three rules on one connector: it is listed as full and disabled in the select', /<option value="slack" disabled="">Slack \(3 rules already\)<\/option>/.test(full))
      const many = R({ modeNames: ['A', 'B', 'x'.repeat(61), ...Array.from({ length: 20 }, (_, i) => `M${i}`)] }, { data: { rules: [], paused: false, log: [] }, form: draftOf({ connectorId: 'slack', modes: Array.from({ length: 20 }, (_, i) => `M${i}`) }) })
      check('many modes: a name over 60 characters is disabled and says so; with 20 picked the rest are locked', /disabled=""[^>]*\/><span>x{61} \(name too long for a rule\)<\/span>/.test(many) && /disabled=""[^>]*\/><span>A<\/span>/.test(many) && !/disabled=""[^>]*checked=""|checked=""[^>]*disabled=""/.test(many))
      const noModes = R({ modeNames: [] }, { data: { rules: [], paused: false, log: [] }, form: draftOf({ connectorId: 'slack' }) })
      check('no Profile modes: only "Any meeting", with a sentence saying where modes come from', /The modes you create in Profile will be listed here\. Until then the rule applies to any meeting\./.test(noModes) && ((noModes.match(/<fieldset[\s\S]*?<\/fieldset>/) || [''])[0].match(/<label class="send-check">/g) || []).length === 1)

      // the log
      const withLog = R({}, { data: data() })
      const logText = plain(withLog.slice(withLog.indexOf('data-settings-anchor="automatic-send-log"')))
      check('log: Sent / Failed / Skipped chips with the connector, the title, a relative time and a reason in words', /Sent Slack · Sales call 2 minutes ago/.test(logText) && /Failed HubSpot · Sales call 1 hour ago · The token was rejected\. Check it and try again\./.test(logText) && /Skipped Notion · Interview 3 hours ago · The connector was not set up, so nothing was sent\./.test(logText) && /Skipped Slack · Sales call .*Five recaps were already sent for this meeting\./.test(logText), logText.slice(0, 700))
      check('log: a raw error in an entry never reaches the screen', !/hubapi|pat-na1|HTTP 500/.test(withLog) && /Failed HubSpot · Sales call .* It could not be sent\./.test(logText))
      check('log: each time is a <time> with the absolute date in its title and an ISO dateTime', (withLog.match(/<time dateTime="[^"]+" title="[^"]{6,}">/g) || []).length === 6)
      check('log: newest first', withLog.indexOf('2 minutes ago') < withLog.indexOf('1 hour ago') && withLog.indexOf('1 hour ago') < withLog.indexOf('3 hours ago'))
      check('log: a very long title wraps (the text is there in full, in a wrapping element)', /rule-log-title">A very long meeting title/.test(withLog))
      check('log: Clear is named, and there is no Show all with six entries', /aria-label="Clear recent automatic sends"/.test(withLog) && !/Show all/.test(withLog))
      const clearing = R({}, { data: data(), clearing: true })
      check('log: Clear asks "Clear the list? Yes / No" and says it also forgets what was sent', /role="group" aria-label="Clear the list of automatic sends\?"/.test(clearing) && /aria-label="Yes, clear the list"/.test(clearing) && /aria-label="No, keep the list"/.test(clearing) && /Clearing also forgets which meetings were already sent\./.test(clearing) && !/aria-label="Clear recent automatic sends"/.test(clearing))
      const bigLog = Array.from({ length: 30 }, (_, i) => ({ at: T - (i + 1) * 3600e3, ruleId: slack.id, connectorId: 'slack', sessionId: `x${i}`, title: `Meeting ${i}`, ok: true }))
      const collapsed = R({}, { data: data({ log: bigLog }) })
      const expanded = R({}, { data: data({ log: bigLog }), showAll: true })
      check('log: 30 entries show 8 with "Show all 30" (aria-expanded=false); expanded shows all 30 with "Show fewer"', (collapsed.match(/class="rule-log-row"/g) || []).length === 8 && /aria-expanded="false"[^>]*>Show all 30</.test(collapsed) && (expanded.match(/class="rule-log-row"/g) || []).length === 30 && /aria-expanded="true"[^>]*>Show fewer</.test(expanded))
      check('log: 31+ entries from a bad payload are still capped at 30', (R({}, { data: data({ log: Array.from({ length: 40 }, (_, i) => ({ at: T - i * 1000, ruleId: 'r', connectorId: 'slack', sessionId: `z${i}`, title: 'x', ok: true })) }), showAll: true }).match(/class="rule-log-row"/g) || []).length === 30)
      check('log: an empty log shows its empty state (focusable by the page so focus can land there after Clear)', /<p tabindex="-1" class="rule-empty rule-log-empty">Nothing has been sent automatically yet\./.test(empty))
      a11y('log', collapsed)
      a11y('log expanded', expanded)
      a11y('clear confirmation', clearing)

      // notices
      const notice = R({}, { data: data(), notice: { tone: 'ok', text: 'Rule saved.' } })
      const noticeErr = R({}, { data: data(), notice: { tone: 'error', text: 'Could not remove that rule. Try again.' } })
      check('notices: the live region is always there; success is plain, a failure is in the danger colour', /class="rule-notice" role="status" aria-live="polite"><p class="connector-result">Rule saved\./.test(notice) && /class="rule-notice" role="status" aria-live="polite"><\/div>/.test(several) && /connector-result connector-result-error">Could not remove that rule\. Try again\./.test(noticeErr))

      // the whole page, with the section
      const withCatalogPage = html(React.createElement(Panel, { onSelectTab() {}, modes: [{ name: 'Sales call' }] }))
      check('the panel renders without the section until the catalog loads (server render has no effects)', !/Recent automatic sends/.test(withCatalogPage))
    } finally {
      try {
        fs.rmSync(outDir, { recursive: true, force: true })
      } catch {
        /* a cache folder */
      }
    }
  }

  console.log(`\n${passed}/${passed + failed} passed`)
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error('TEST CRASHED', e && e.stack)
  process.exit(1)
})
