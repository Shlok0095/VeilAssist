#!/usr/bin/env node
/**
 * Connectors tab and the "Send this recap" dialog.
 *   renderer/settings/ConnectorsSettingsPanel.jsx, SendRecapDialog.jsx, MeetingDetailsModal.jsx, connectorsUi.js
 *
 * Source-contract + behaviour checks, no Electron and no network:
 *   1. wiring: tab id / order / group / alias / icon / lazy route / search entries / privacy copy
 *   2. the pure helpers (grouping, relative time, friendly errors, recipients, form validity, send results)
 *   3. panel and dialog contract (source): copy, IPC, accessibility, no auto-send, nothing raw, theme tokens only
 *   4. the real components server-rendered in every state, over the REAL backend catalog
 *
 * Usage: node scripts/test-connectors-settings-ui.cjs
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

async function main() {
  console.log('\n── Connectors settings ──\n')

  const panel = S('ConnectorsSettingsPanel.jsx')
  const dialog = S('SendRecapDialog.jsx')
  const modal = S('MeetingDetailsModal.jsx')
  const panelVisible = stripComments(panel)
  const dialogVisible = stripComments(dialog)
  const css = S('index.css')

  // ── 1. Wiring ───────────────────────────────────────────────────────────────────────────────────
  {
    const tabs = await esm('settingsTabs.js')
    const ids = tabs.SETTINGS_TAB_DEFS.map((t) => t.id)
    const def = tabs.SETTINGS_TAB_DEFS.find((t) => t.id === 'connectors')
    check('Connectors tab exists with the label "Connectors" in Meetings & devices', !!def && def.label === 'Connectors' && def.group === 'Meetings & devices')
    check('Connectors sits right after Meetings and before Phone', ids.indexOf('connectors') === ids.indexOf('meetings') + 1 && ids.indexOf('phone') === ids.indexOf('connectors') + 1)
    check('every other tab keeps its relative order', JSON.stringify(ids.filter((i) => i !== 'connectors')) === JSON.stringify(['profile', 'ai', 'retrieval', 'intelligence', 'audio', 'display', 'overlay', 'keybinds', 'meetings', 'phone', 'privacy', 'help', 'about']))
    check('the tab id and its "integrations" alias resolve (deep links)', tabs.normalizeSettingsTabId('connectors') === 'connectors' && tabs.normalizeSettingsTabId('integrations') === 'connectors' && tabs.parseSettingsQuery('?tab=integrations&section=connector-slack').tab === 'connectors')
    check('the nav has an icon for the tab (declared in tabIcons.js, which the nav imports)', /connectors:\s*RiPlugLine/.test(S('tabIcons.js')) && /\bRiPlugLine,/.test(S('tabIcons.js')) && /from '\.\/tabIcons\.js'/.test(S('settingsNav.jsx')))

    const router = S('SettingsTabContent.jsx')
    check('router lazy-loads the panel and mounts it only inside its own tab branch', /const ConnectorsSettingsPanel = lazy\(\(\) => import\('\.\/ConnectorsSettingsPanel'\)\)/.test(router) && /activeTab === 'connectors'/.test(router) && (router.match(/<ConnectorsSettingsPanel\b/g) || []).length === 1 && /<ConnectorsSettingsPanel onSelectTab=\{props\.onSelectTab\}/.test(router))
    check('Meetings gets the tab switcher so the Send dialog can open Connectors', /<MeetingsSettingsPanel[\s\S]{0,3000}onSelectTab=\{props\.onSelectTab\}/.test(router) && /onOpenTab=\{onSelectTab\}/.test(S('MeetingsSettingsPanel.jsx')))

    const { SETTINGS_REGISTRY, searchSettings } = await esm('settingsRegistry.js')
    const labels = Object.fromEntries(tabs.SETTINGS_TAB_DEFS.map((t) => [t.id, t.label]))
    const entries = SETTINGS_REGISTRY.filter((e) => e.tab === 'connectors')
    const { CONNECTOR_IDS } = require('../lib/connectors/catalog.cjs')
    check('search entries: "Send a recap", overview, one per connector, and the three Automatic sending entries (see test-connectors-rules-ui.cjs)', entries.some((e) => e.section === 'send-recap' && e.label === 'Send a recap') && entries.some((e) => e.section === 'connectors-master') && CONNECTOR_IDS.every((id) => entries.some((e) => e.section === `connector-${id}`)) && ['automatic-sending', 'automatic-sending-pause', 'automatic-send-log'].every((s) => entries.some((e) => e.section === s)) && entries.length === CONNECTOR_IDS.length + 5)
    for (const q of ['send a recap', 'slack', 'notion', 'gmail', 'hubspot', 'affinity', 'webhook', 'integrations', 'zapier', 'crm']) {
      check(`searching "${q}" shows a Connectors result`, searchSettings(q, { tabLabels: labels, limit: 8 }).some((e) => e.tab === 'connectors'))
    }
    check('"Send a recap" has a literal anchor on the page and every card is anchored by id', /anchor="send-recap"/.test(panel) && /data-settings-anchor=\{`connector-\$\{connector\.id\}`\}/.test(panel))

    const privacy = S('PrivacySettingsPanel.jsx')
    check('Privacy lists Connectors under "What can be sent to other services", with the exact sentence', privacy.includes('Connectors (Settings, Connectors) send a meeting recap only when you press Send, or when you create an automatic rule that matches a saved meeting. It goes to the tool you pick. The transcript is included only if you tick the box.') && privacy.indexOf('Connectors (Settings, Connectors)') > privacy.indexOf('What can be sent to other services'))
  }

  // ── 2. Pure helpers ─────────────────────────────────────────────────────────────────────────────
  const u = await esm('connectorsUi.js')
  {
    const cat = [
      { id: 'a', group: 'CRM' },
      { id: 'b', group: 'Email and workspace' },
      { id: 'c', group: 'Automation' },
      { id: 'd', group: 'Email and workspace' },
      { id: 'e', group: 'Brand new group' },
    ]
    const groups = u.groupCatalog(cat)
    check('groups follow Email and workspace, CRM, Automation (then any new one); connectors keep catalog order inside', JSON.stringify(groups.map((g) => g.name)) === JSON.stringify(['Email and workspace', 'CRM', 'Automation', 'Brand new group']) && groups[0].items.map((i) => i.id).join() === 'b,d')
    check('grouping survives junk (null, non-array, missing ids)', u.groupCatalog(null).length === 0 && u.groupCatalog([null, {}, { id: 'x' }]).length === 1)

    const now = Date.UTC(2026, 10, 25, 12, 0, 0)
    check('relative time: just now, minutes, hours, yesterday, days, a short date, nothing for junk', u.relativeTime(now - 10000, now) === 'just now' && u.relativeTime(now - 60000, now) === '1 minute ago' && u.relativeTime(now - 5 * 60000, now) === '5 minutes ago' && u.relativeTime(now - 3600e3, now) === '1 hour ago' && u.relativeTime(now - 5 * 3600e3, now) === '5 hours ago' && u.relativeTime(now - 30 * 3600e3, now) === 'yesterday' && u.relativeTime(now - 3 * 86400e3, now) === '3 days ago' && /^on /.test(u.relativeTime(now - 30 * 86400e3, now)) && u.relativeTime('nonsense', now) === '' && u.relativeTime(undefined, now) === '' && u.relativeTime(now + 5000, now) === 'just now')

    check('friendly errors: the backend\'s fixed sentences pass through', u.friendlyConnectorError('The token was rejected. Check it and try again.') === 'The token was rejected. Check it and try again.' && u.friendlyConnectorError('Could not reach the service. Check your connection.') === 'Could not reach the service. Check your connection.')
    const raws = ['HTTP 401 Unauthorized https://hooks.slack.com/services/T0/B0/xyz', 'Error: connect ECONNREFUSED 127.0.0.1:443', 'secret_aB3dEfGhIjKlMnOpQrStUvWxYz123456 was rejected', 'undefined', 'x'.repeat(400), 'C:\\Users\\me\\x.json', '']
    check('friendly errors: anything that looks raw is replaced by the fallback', raws.every((r) => u.friendlyConnectorError(r, 'FALLBACK') === 'FALLBACK') && u.friendlyConnectorError(null) === 'Something went wrong. Try again.')

    check('last event: a good send reads "Last sent <time>"; a failed send names the failure in friendly words', u.describeLastEvent({ lastSend: { ok: true, at: now - 5 * 60000 } }, now).text === 'Last sent 5 minutes ago' && u.describeLastEvent({ lastSend: { ok: false, at: now, error: 'The token was rejected. Check it and try again.' } }, now).text === 'Last send failed. The token was rejected. Check it and try again.' && u.describeLastEvent({ lastSend: { ok: false, at: now, error: 'HTTP 500 https://x.y/z' } }, now).text === 'Last send failed. Try again.')
    check('last event: with no send, only a failed test is mentioned; good tests and empty status say nothing', u.describeLastEvent({ lastTest: { ok: false, at: now, error: 'Not found. Check the page or contact.' } }, now).text === 'Last test failed. Not found. Check the page or contact.' && u.describeLastEvent({ lastTest: { ok: true, at: now } }, now).tone === 'none' && u.describeLastEvent(undefined, now).text === '' && u.describeLastEvent({ lastSend: null, lastTest: null }, now).tone === 'none')

    const slack = { id: 'slack', name: 'Slack' }
    const gmailC = { id: 'gmail', name: 'Gmail' }
    check('status chip: Not set up / Ready, with the safe masked hint only when ready', u.statusChipFor(slack, { configured: false, summary: 'hooks.slack.com/…abc' }, {}).label === 'Not set up' && u.statusChipFor(slack, { configured: false, summary: 'hooks.slack.com/…abc' }, {}).hint === '' && u.statusChipFor(slack, { configured: true, summary: 'hooks.slack.com/…abc' }, {}).label === 'Ready' && u.statusChipFor(slack, { configured: true, summary: 'hooks.slack.com/…abc' }, {}).hint === 'hooks.slack.com/…abc' && u.statusChipFor(slack, undefined, undefined).label === 'Not set up')
    check('Gmail is ready when Google is connected, and shows the address instead of a masked hint', u.statusChipFor(gmailC, { configured: false }, { connected: true, connectedEmail: 'a@b.com' }).label === 'Ready' && u.statusChipFor(gmailC, { configured: false }, { connected: true, connectedEmail: 'a@b.com' }).hint === 'a@b.com' && u.statusChipFor(gmailC, { configured: false }, { connected: false, oauthReady: true }).label === 'Not set up' && u.isConnectorReady(gmailC, { configured: true }, {}))

    check('emails: a plain address check (ASCII, one @, a dotted domain, no spaces or quotes)', ['a@b.co', 'first.last+tag@sub.example.org'].every(u.isValidEmail) && ['a@b', 'a b@c.com', '"a"@b.com', 'a@b.c', 'é@x.com', '@x.com', 'a@@x.com', 'a,b@x.com', '', null].every((e) => !u.isValidEmail(e)))
    const parsed = u.parseRecipients('a@b.com, c@d.org;a@B.com\ne@f  g@h.io')
    check('recipients: commas, semicolons, spaces and new lines split; duplicates (any case) drop; invalid ones are listed', JSON.stringify(parsed.emails) === JSON.stringify(['a@b.com', 'c@d.org', 'g@h.io']) && JSON.stringify(parsed.invalid) === JSON.stringify(['e@f']) && !parsed.tooMany && u.parseRecipients('').emails.length === 0)
    const many = Array.from({ length: 21 }, (_, i) => `u${i}@example.com`).join(', ')
    check('recipients: at most 20 addresses', u.parseRecipients(many).tooMany === true && u.recipientProblem(many) === 'Enter at most 20 email addresses.' && u.recipientProblem(Array.from({ length: 20 }, (_, i) => `u${i}@example.com`).join(',')) === '')
    check('recipient message: required vs optional, invalid listed in plain words', u.recipientProblem('', { required: true }) === 'Enter at least one email address.' && u.recipientProblem('', { required: false }) === '' && u.recipientProblem('nope') === 'This is not a valid email: nope.' && /^These are not valid emails: a, b, c, and more\.$/.test(u.recipientProblem('a b c d')) && u.recipientProblem('ok@x.com') === '')

    const notion = { id: 'notion', fields: [{ key: 'token', kind: 'secret', required: true }, { key: 'parentPage', kind: 'url', required: true }] }
    const hook = { id: 'webhook', fields: [{ key: 'url', kind: 'secret', required: true }, { key: 'secret', kind: 'secret', required: false }] }
    check('form: only typed values are sent; blanks are left out so the saved value is kept', JSON.stringify(u.fieldsToSave(notion, { token: '  tok  ', parentPage: '' })) === JSON.stringify({ token: 'tok' }) && Object.keys(u.fieldsToSave(notion, {})).length === 0 && Object.keys(u.fieldsToSave({ id: 'gmail', fields: [] }, { x: 'y' })).length === 0)
    check('form: Save needs something typed and every required field present (a saved connector may change one field)', JSON.stringify(u.formState(notion, {}, false)) === JSON.stringify({ dirty: false, valid: false }) && JSON.stringify(u.formState(notion, { token: 't' }, false)) === JSON.stringify({ dirty: true, valid: false }) && JSON.stringify(u.formState(notion, { token: 't', parentPage: 'p' }, false)) === JSON.stringify({ dirty: true, valid: true }) && JSON.stringify(u.formState(notion, { token: 't' }, true)) === JSON.stringify({ dirty: true, valid: true }) && JSON.stringify(u.formState(hook, { url: 'https://x.y' }, false)) === JSON.stringify({ dirty: true, valid: true }) && JSON.stringify(u.formState(hook, { secret: 's' }, false)) === JSON.stringify({ dirty: true, valid: false }))

    check('send result: success is "Sent to <name>."; a Gmail draft says it is a draft; a good link is kept, a bad one dropped', u.describeSendResult(slack, { ok: true }).title === 'Sent to Slack.' && u.describeSendResult(slack, { ok: true }).kind === 'ok' && u.describeSendResult(gmailC, { ok: true, url: 'https://mail.google.com/mail/u/0/#drafts/abc' }).title === 'Sent to Gmail as a draft.' && u.describeSendResult(gmailC, { ok: true, url: 'https://mail.google.com/x' }).url === 'https://mail.google.com/x' && u.describeSendResult(slack, { ok: true, url: 'javascript:alert(1)' }).url === '' && u.describeSendResult(slack, { ok: true, url: 'file:///c:/x' }).url === '')
    const hub = { id: 'hubspot', name: 'HubSpot' }
    const mixed = u.describeSendResult(hub, { ok: true, matched: ['a@b.com'], unmatched: ['c@d.com', 'e@f.com'] })
    check('send result: found and not-found contacts are listed; partial success says it was not for everyone', mixed.kind === 'partial' && mixed.title === 'Sent to HubSpot, but not for everyone.' && mixed.lines.join('|') === 'Note added for: a@b.com.|No contact found for: c@d.com, e@f.com.')
    const none = u.describeSendResult(hub, { ok: false, error: 'No contact with that email was found.', unmatched: ['c@d.com'] })
    check('send result: nothing matched is an error that lists the emails once (no duplicate generic line)', none.kind === 'error' && none.title === 'Nothing was sent to HubSpot.' && none.lines.join('|') === 'No contact found for: c@d.com.')
    check('send result: a partial Notion page says only part was added; detail is shown only when it is plain words', u.describeSendResult({ id: 'notion', name: 'Notion' }, { ok: true, partial: true, detail: 'The first 100 blocks were added.' }).title === 'Sent to Notion, but only part of it could be added.' && u.describeSendResult({ id: 'notion', name: 'Notion' }, { ok: true, partial: true, detail: 'The first 100 blocks were added.' }).detail === '' && u.describeSendResult(slack, { ok: true, detail: 'Posted to the channel.' }).detail === 'Posted to the channel.')
    check('send result: an error is one friendly sentence; raw text and a missing reply never leak', u.describeSendResult(slack, { ok: false, error: 'The token was rejected. Check it and try again.' }).lines.join('|') === 'The token was rejected. Check it and try again.' && u.describeSendResult(slack, { ok: false, error: 'HTTP 403 https://hooks.slack.com/services/T0/B0/x' }).lines.join('|') === 'Try again in a moment.' && u.describeSendResult(slack, null).kind === 'error' && u.describeSendResult(slack, null).lines[0] === 'Not available right now.' && u.describeSendResult(slack, undefined).title === 'Could not send to Slack.')
  }

  // ── 3. Contract (source) ────────────────────────────────────────────────────────────────────────
  {
    check('intro copy: notes stay until Send; credentials are encrypted on this device', (/Meeting notes stay on this computer until you send them/.test(panel) || panel.includes('Nothing leaves this device until you press Send')) && (panel.includes('description="Credentials are stored encrypted on this device."') || panel.includes('Credentials stay encrypted on this device.')))
    check('the tab has no Reset button (every action is explicit)', !/onReset|ResetToDefaultButton|Reset to default/.test(panel))
    check('connectors are grouped from the catalog (not hard-coded) and loaded from the two read-only IPC calls', /groupCatalog\(catalog\)/.test(panel) && /invoke\('connectors:get-catalog'\)/.test(panel) && /invoke\('connectors:get-status'\)/.test(panel) && !/id: 'slack'|name: 'Slack'|'HubSpot'/.test(panelVisible))
    check('catalog or status failing shows a friendly retry and never blocks the page', /The connector list is not available right now\./.test(panel) && /What is set up could not be read right now\./.test(panel) && (panel.match(/Try again/g) || []).length >= 2 && /catch \{\s*if \(alive\.current\) setCatalog\(null\)/.test(panel))
    check('status is read again after every action (save, test, remove, connect, disconnect)', (panel.match(/onChanged\(\)/g) || []).length >= 6)
    check('the disclosure is a real button with aria-expanded and aria-controls, named after the connector; its body is a labelled group', /aria-expanded=\{open\}/.test(panel) && /aria-controls=\{bodyId\}/.test(panel) && /aria-label=\{`\$\{ready \? 'Edit' : 'Set up'\} \$\{connector\.name\}`\}/.test(panel) && /id=\{bodyId\} className="connector-body" role="group" aria-labelledby=\{nameId\} hidden=\{!open\}/.test(panel))
    check('Escape collapses an open card and returns focus to its button', /e\.key === 'Escape' && open/.test(panel) && /toggleRef\.current\?\.focus\(\)/.test(panel))
    check('instructions link: external, noopener noreferrer, named "Open <name> instructions"', /href=\{connector\.helpUrl\} target="_blank" rel="noopener noreferrer"/.test(panel) && /`Open \$\{connector\.name\} instructions`/.test(panel))
    check('secret inputs are password fields with autocomplete off and are never prefilled (only what the user typed is shown)', /type=\{secret \? 'password' : 'text'\}/.test(panel) && /autoComplete="off"/.test(panel) && /value=\{value\}/.test(panel) && /value=\{drafts\[f\.key\] \|\| ''\}/.test(panel) && !/snap|keySetMap|get-store/.test(panelVisible))
    check('a saved secret shows "Saved" and a Replace button instead of an input', /configured && secret \? <span[^>]*>Saved<\/span>/.test(panel) && /hidden = secret && configured && !revealed/.test(panel) && /`Replace \$\{field\.label\} of \$\{connector\.name\}`/.test(panel))
    check('"What is sent:" is a visible sentence in every connector card', (panel.match(/<strong>What is sent:<\/strong> \{connector\.sends\}/g) || []).length === 2)
    check('Save is the only thing that writes, sends only typed fields, and stays disabled until valid and changed', /invoke\('connectors:save', \{ id: connector\.id, fields: fieldsToSave\(connector, drafts\) \}\)/.test(panel) && /const canSave = dirty && valid && !saving/.test(panel) && /disabled=\{!canSave\}/.test(panel))
    check('Test needs saved details and no unsaved edits, shows a busy state, and reads "Working · <ms>" or a friendly error', /disabled=\{!configured \|\| dirty \|\| test\?\.state === 'testing'\}/.test(panel) && /Testing…/.test(panel) && /`Working\$\{ms \? ` · \$\{ms\}` : ''\}`/.test(panel) && /invoke\('connectors:test', \{ id: connector\.id \}\)/.test(panel) && /connector\.testDescription/.test(panel))
    check('Remove asks inline ("Remove? Yes / No"), says it deletes the saved details from this device, and focuses No', /Remove\?/.test(panel) && /This deletes the saved details from this device\./.test(panel) && /invoke\('connectors:remove', \{ id: connector\.id \}\)/.test(panel) && /noRef\.current\?\.focus\(\)/.test(panel) && /`Yes, remove \$\{connector\.name\}`/.test(panel) && /`No, keep \$\{connector\.name\}`/.test(panel) && !/window\.confirm|confirm\(/.test(panelVisible))
    check('save errors are one friendly sentence under the fields (role alert), never the raw reply', /connector-error" role="alert"/.test(panel) && (panelVisible.match(/friendlyConnectorError\(/g) || []).length >= 5 && !/\{\s*(r|e|err)\??\.(error|message)\s*\}/.test(panelVisible) && !/setSaveError\(\s*(r|e)\??\.(error|message)/.test(panelVisible))
    check('Gmail: Connect Google with a busy state and Cancel, Connected as <email> with Disconnect and Test, and its own IPC', /gmail:connect/.test(panel) && /gmail:cancel-connect/.test(panel) && /gmail:disconnect/.test(panel) && /Connect Google/.test(panel) && /Connecting…/.test(panel) && /aria-label="Cancel Google sign-in"/.test(panel) && /Connected as <strong>/.test(panel) && /aria-label="Disconnect Gmail"/.test(panel) && /aria-label="Test Gmail"/.test(panel))
    check('Gmail without Google credentials says so and offers a button that switches to the Meetings tab', /Add your Google client ID and secret in Meetings first\./.test(panel) && /onSelectTab\?\.\('meetings', 'calendar-developer-setup'\)/.test(panel))
    check('nothing on this page sends a recap (the only send channel is in the Send dialog)', !/connectors:send/.test(panel) && /Open a saved meeting in Meetings and choose <strong>Send to…<\/strong>/.test(panel))
    check('brand mark tile: ConnectorIcon with inline brand SVGs (no logo image files)', /import \{ ConnectorIcon \} from '\.\/connectorIcons'/.test(panel) && /<ConnectorIcon id=\{connector\.id\} name=\{connector\.name\}/.test(panel) && /CONNECTOR_BRAND_MARKS/.test(S('connectorBrandMarks.js')) && /GOOGLE_MARK|SLACK_MARK|NOTION_MARK|HUBSPOT_MARK/.test(S('connectorBrandMarks.js')) && !/<img|logo\.png/i.test(panelVisible))
    const connCss = css.slice(css.indexOf('/* Connectors tab and the Send dialog.'), css.indexOf('.settings-advance-ai-model-row {')).replace(/\r?\n/g, ' ')
    const connNoScrim = connCss.replace(/\.send-overlay \{[^}]*\}/, '').replace(/rgb\(var\(--[a-z-]+\)[^)]*\)/g, '')
    check('Connectors and Send CSS use theme tokens only (the one literal is the dialog scrim, the same as the other dialogs)', connCss.length > 1000 && !/#[0-9a-fA-F]{3,8}\b/.test(connNoScrim) && !/rgba?\(|hsla?\(/.test(connNoScrim) && /\.send-overlay \{[^}]*rgba\(0, 0, 0, 0\.55\)/.test(connCss))
    check('no hard-coded colours or inline styles in the panel or the dialog', [panelVisible, dialogVisible].every((v) => !/#[0-9a-fA-F]{3,8}\b/.test(v) && !/rgba?\(/.test(v) && !/style=\{/.test(v)))
    check('buttons are at least 28px tall and the disclosure 32px', /\.connector-btn \{[^}]*min-height: 30px/.test(connCss) && /\.connector-toggle \{[^}]*min-height: 32px/.test(connCss) && /\.send-btn \{[^}]*min-height: 32px/.test(connCss))
    check('fields inside the tinted cards use the stronger border token (3:1 in dark mode), and the scrolling dialog body is not a stray tab stop', /\.connector-card \.input-shadow,\s*\.send-card \.input-shadow \{[^}]*var\(--control-border-hover\)/.test(css) && /<div className="send-body" tabIndex=\{-1\}>/.test(dialog))
    check('no dashes used as punctuation in the copy (the app strips them)', ![panelVisible, dialogVisible].some((v) => /[—–]/.test(v)))
    check('every connector action is named after the connector (Save, Test, Remove, Yes, No, Replace, Set up, Edit)', ['Save ${connector.name}', 'Test ${connector.name}', 'Remove ${connector.name}', 'Yes, remove ${connector.name}', 'No, keep ${connector.name}'].every((n) => panel.includes('`' + n + '`')))

    // Send dialog
    check('the dialog is titled "Send this recap" and is a modal dialog with the shared Escape / focus-trap hook', />\s*Send this recap\s*</.test(dialog) && /role="dialog" aria-modal="true" aria-labelledby=\{titleId\}/.test(dialog) && /useDialogA11y\(true, guardedClose, cardRef\)/.test(dialog))
    check('only connectors that are set up are listed, as a radio group with name and safe hint', /isConnectorReady\(c, entries\[c\.id\], gmail\)/.test(dialog) && /role="radiogroup" aria-labelledby=\{groupId\}/.test(dialog) && /type="radio"/.test(dialog) && /statusChipFor\(c, entries\[c\.id\], gmail\)/.test(dialog))
    check('with none set up: "No connectors set up yet" and a "Set up connectors" button that closes the dialog, then the meeting, then opens the tab', /No connectors set up yet/.test(dialog) && /Set up connectors/.test(dialog) && /goTo\('connectors'\)/.test(dialog) && /const goTo = \(tab, section\) => \{\s*onClose\(\)\s*onOpenTab\?\.\(tab, section\)/.test(dialog) && /onClose\(\)\s*onOpenTab\?\.\(tab, section\)/.test(modal))
    check('the transcript box is unchecked by default and the warning is always shown', /useState\(preview\?\.includeTranscript \?\? false\)/.test(dialog) && /Include the full transcript/.test(dialog) && /This sends everything that was said in the meeting\./.test(dialog) && /aria-describedby=\{warnId\}/.test(dialog))
    check('recipients: required for CRMs, optional for Gmail, hidden for the rest; validated client side; the specified wording', /chosen\.needsRecipient === true \|\| chosen\.recipientOptional === true/.test(dialog) && /'Contact email' : 'To \(optional\)'/.test(dialog) && /'Email of the contact\(s\), separated by commas' : 'To \(optional\)'/.test(dialog) && /recipientProblem\(recipients, \{ required: recipientRequired \}\)/.test(dialog) && /MAX_RECIPIENTS/.test(dialog) && /role="alert"/.test(dialog))
    check('"What is sent:" is shown for the chosen connector before Send is active', /<strong>What is sent:<\/strong> \{chosen\.sends\}/.test(dialog))
    check('Send is the only trigger: one invoke of connectors:send, inside send(), called by the button or Enter in the recipients field (never an effect)', (dialog.match(/connectors:send/g) || []).length === 1 && !/useEffect\([^)]*send\(/.test(dialog) && /onClick=\{\(\) => void send\(\)\}/.test(dialog) && /const canSend = !!chosen && !problem && !sending && !result/.test(dialog) && /disabled=\{!canSend\}/.test(dialog))
    check('the payload is the connector id, the meeting id, only validated emails, and an explicit boolean for the transcript', /id: chosen\.id,\s*sessionId,\s*recipientEmails: takesRecipients \? parseRecipients\(recipients\)\.emails : \[\],\s*includeTranscript: includeTranscript === true,/.test(dialog))
    check('one connector set up is chosen for you; several need an explicit choice (Send stays disabled until then)', /ready\.length === 1/.test(dialog) && /Choose where to send this recap\./.test(dialog))
    check('busy state, no dismissal while sending, and the result stays until Done (never closes silently)', /Sending…/.test(dialog) && /if \(!sending\) onClose\(\)/.test(dialog) && /disabled=\{sending\}/.test(dialog) && /result\.kind === 'error'[\s\S]{0,400}Retry[\s\S]{0,300}Close[\s\S]{0,200}Done/.test(dialog) && !/setTimeout\([^)]*onClose/.test(dialog))
    check('the result shows "Sent to <name>", an Open link only for a web address, the detail, matched and unmatched contacts, or the friendly error with Retry', /describeSendResult\(chosen, r\)/.test(dialog) && /result\.url \?/.test(dialog) && /rel="noopener noreferrer"/.test(dialog) && /result\.lines\.map/.test(dialog) && /result\.detail \?/.test(dialog) && /role="status" aria-live="polite" className="send-result-slot"/.test(dialog))
    check('after a send the keyboard moves to the next useful button (Done or Retry) and the result is scrolled into view on a small window', /if \(result\) \{\s*footerRef\.current\?\.querySelector\('button'\)\?\.focus\(\)\s*resultRef\.current\?\.scrollIntoView\?\.\(\{ block: 'nearest' \}\)/.test(dialog))
    check('a recipients message that appears is scrolled into view too, so a disabled Send always has a visible reason', /if \(shownProblem\) errorRef\.current\?\.scrollIntoView\?\.\(\{ block: 'nearest' \}\)/.test(dialog) && /<p ref=\{errorRef\} className="send-error" role="alert">/.test(dialog))

    // Modal
    check('the meeting details window has a "Send to…" button next to Follow-up and Export that opens the dialog', />\s*Send to…\s*</.test(modal) && /aria-haspopup="dialog"/.test(modal) && /<SendRecapDialog/.test(modal) && /setSendOpen\(true\)/.test(modal) && modal.indexOf('Export') < modal.indexOf('Send to…') && modal.indexOf('Follow-up email') < modal.indexOf('Send to…'))
    check('the dialog receives the saved meeting id only (never the meeting content)', /<SendRecapDialog\s+sessionId=\{session\.id\}/.test(modal) && !/session\.(summary|transcript)/.test(dialog))
  }

  // ── 4. Server render of the real components, over the REAL backend catalog ──────────────────────
  {
    let esbuild = null
    try {
      esbuild = require('esbuild')
    } catch {
      /* optional */
    }
    if (!esbuild) {
      check('esbuild unavailable: server render skipped', true)
    } else {
      const cacheDir = path.join(root, 'node_modules', '.cache')
      fs.mkdirSync(cacheDir, { recursive: true })
      const bundle = (name) => {
        const out = path.join(cacheDir, `connectors-${name}-${process.pid}.cjs`)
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
      const panelOut = bundle('ConnectorsSettingsPanel')
      const dialogOut = bundle('SendRecapDialog')
      const modalOut = bundle('MeetingDetailsModal')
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
        const { default: Panel, ConnectorCard } = require(panelOut)
        const Dialog = require(dialogOut).default
        const Modal = require(modalOut).default

        const { createConnectorsService } = require('../lib/connectors/index.cjs')
        const catalog = createConnectorsService({ getStore: () => '' }).getCatalog()
        const byId = Object.fromEntries(catalog.map((c) => [c.id, c]))
        const now = Date.now()
        const card = (id, entry, gmail = {}, extra = {}) =>
          html(React.createElement(ConnectorCard, { connector: byId[id], entry, gmail, statusKnown: true, onChanged() {}, onSelectTab() {}, ...extra }))

        check('real backend catalog: six connectors in three groups, with the fields the UI expects', catalog.length === 6 && new Set(catalog.map((c) => c.group)).size === 3 && catalog.every((c) => c.name && c.summary && c.sends && Array.isArray(c.setup) && c.setup.length >= 3 && Array.isArray(c.fields)))

        // the page itself: loading state
        const page = html(React.createElement(Panel, { onSelectTab() {} }))
        check('page: title, the two intro sentences, no Reset, and a loading state before the catalog arrives', /<h2[^>]*>Connectors<\/h2>/.test(page) && (/Meeting notes stay on this computer until you send them/.test(page) || /Nothing leaves this device until you press Send/.test(page)) && /Credentials are stored encrypted on this device\./.test(page) && !/Reset to default/.test(page) && /Loading connectors…/.test(page) && /data-settings-anchor="send-recap"/.test(page))
        check('page: the Send a recap section explains where Send lives and offers Open Meetings', /choose <strong>Send to…<\/strong>/.test(page) && />Open Meetings</.test(page))

        // not set up
        const slackNew = card('slack', undefined)
        check('card (not set up): brand icon row, name, summary, collapsed setup', /connector-tile-slack|connector-tile-google/.test(slackNew) && /<svg[\s\S]*?<\/svg>/.test(slackNew) && />Slack</.test(slackNew) && /Post notes to channels\./.test(slackNew) && /aria-expanded="false"/.test(slackNew) && /aria-label="Set up Slack"/.test(slackNew) && /class="connector-body"[^>]*hidden=""/.test(slackNew) && /class="connector-row"/.test(slackNew))
        const gmailNew = card('gmail', undefined, { connected: false, oauthReady: true })
        check('card (Gmail): Google brand mark SVG on the row', /connector-tile-gmail|connector-tile-google/.test(gmailNew) && /<svg[\s\S]*?<\/svg>/.test(gmailNew) && /#4285F4|#EA4335/.test(gmailNew))
        check('card body: numbered steps, the instructions link, the field, "What is sent:", Save disabled, Test disabled, no Remove', (slackNew.match(/<li>/g) || []).length === 4 && /<a href="https:\/\/docs\.slack\.dev[^"]*" target="_blank" rel="noopener noreferrer"[^>]*>Open Slack instructions/.test(slackNew) && /<strong>What is sent:<\/strong> The meeting title/.test(slackNew) && /disabled=""[^>]*aria-label="Save Slack"/.test(slackNew) && /disabled=""[^>]*aria-label="Test Slack"/.test(slackNew) && !/aria-label="Remove Slack"/.test(slackNew) && /Posts a short test message to the channel\./.test(slackNew))
        check('card fields: a secret is a password input with autocomplete off and no value; the placeholder comes from the catalog', /<input[^>]*type="password"[^>]*autoComplete="off"|<input[^>]*type="password"[^>]*autocomplete="off"/.test(slackNew) && !/<input[^>]*type="password"[^>]*value="[^"]+"/.test(slackNew) && slackNew.includes('placeholder="https://hooks.slack.com/services/T.../B.../..."') && /<label[^>]*for="[^"]+"[^>]*>Webhook URL<\/label>/.test(slackNew))
        const notionNew = card('notion', undefined)
        check('card fields: Notion has a password token and a plain-text parent page; both required and labelled', /<input[^>]*type="password"/.test(notionNew) && /<input[^>]*type="text"[^>]*inputMode="url"|<input[^>]*type="text"[^>]*inputmode="url"/.test(notionNew) && />Integration token</.test(notionNew) && />Parent page link</.test(notionNew) && (notionNew.match(/<input/g) || []).length === 2)
        const hookNew = card('webhook', undefined)
        check('card fields: Webhook has two secret fields, the second optional', (hookNew.match(/type="password"/g) || []).length === 2 && />Signing secret \(optional\)</.test(hookNew))

        // ready
        const slackReady = card('slack', { configured: true, summary: 'hooks.slack.com/…a1b2', lastTest: null, lastSend: { ok: true, at: now - 5 * 60000 } })
        check('card (ready): "Ready" chip, the safe hint, "Last sent 5 minutes ago", Edit, Test enabled, Remove offered', /connector-chip connector-chip-ready">Ready</.test(slackReady) && />hooks\.slack\.com\/…a1b2</.test(slackReady) && />Last sent 5 minutes ago</.test(slackReady) && /aria-label="Edit Slack"/.test(slackReady) && />Edit</.test(slackReady) && !/disabled=""[^>]*aria-label="Test Slack"/.test(card('slack', { configured: true, summary: 'hooks.slack.com/…a1b2', lastTest: null, lastSend: { ok: true, at: now - 5 * 60000 } }, {}, { defaultOpen: true })) && /aria-label="Remove Slack"[^>]*>Remove</.test(card('slack', { configured: true, summary: 'hooks.slack.com/…a1b2' }, {}, { defaultOpen: true })))
        const slackReadyOpen = card('slack', { configured: true, summary: 'hooks.slack.com/…a1b2', lastTest: null, lastSend: { ok: true, at: now - 5 * 60000 } }, {}, { defaultOpen: true })
        check('card (ready): a saved secret shows "Saved" and Replace, never an input or a value', />Saved</.test(slackReadyOpen) && /aria-label="Replace Webhook URL of Slack"[^>]*>Replace</.test(slackReadyOpen) && !/type="password"/.test(slackReadyOpen))
        const notionReady = card('notion', { configured: true, summary: 'Page …db54' }, {}, { defaultOpen: true })
        check('card (ready): the plain-text field stays editable, with a "Saved" hint in its placeholder and no value', /<input[^>]*type="text"[^>]*placeholder="Saved\. Type a new one to change it\."/.test(notionReady) && !/<input[^>]*type="text"[^>]*value="[^"]+"/.test(notionReady))
        const failedSend = card('hubspot', { configured: true, summary: 'pat-…x9', lastSend: { ok: false, at: now, error: 'The token was rejected. Check it and try again.' } })
        check('card: a failed last send is shown in friendly words', />Last send failed\. The token was rejected\. Check it and try again\.</.test(failedSend) && /connector-last connector-last-error/.test(failedSend))
        const rawFail = card('hubspot', { configured: true, lastSend: { ok: false, at: now, error: 'HTTP 403 {"message":"forbidden"} https://api.hubapi.com/x pat-na1-TESTONLY0TESTONLY0TESTONLY0TEST' } })
        check('card: a raw reply, URL or token in the last error never reaches the screen', />Last send failed\. Try again\.</.test(rawFail) && !/hubapi|pat-na1|403|forbidden/.test(rawFail))
        const longErr = card('notion', { configured: true, lastTest: { ok: false, at: now, error: 'The page could not be found. '.repeat(20) } })
        check('card: a very long error is replaced, so it cannot overflow the card', !/The page could not be found\. The page/.test(longErr) && />Last test failed\. Check the details and try again\.</.test(longErr))
        check('card: the chip reads "Checking…" until the status has loaded, and never claims Ready then', />Checking…</.test(card('slack', undefined, {}, { statusKnown: false })) && !/connector-chip-ready/.test(card('slack', { configured: true }, {}, { statusKnown: false })))

        // Gmail
        const gNot = card('gmail', { configured: false }, { connected: false, oauthReady: false })
        const gNotOpen = card('gmail', undefined, { connected: false, oauthReady: false }, { defaultOpen: true })
        check('Gmail (no Google credentials): the note, an Open Meetings button, no Connect button', /Add your Google client ID and secret in Meetings first\./.test(gNotOpen) && />Open Meetings</.test(gNotOpen) && !/Connect Google/.test(gNotOpen) && />Not set up</.test(gNot) && /role="alert"/.test(gNotOpen))
        const gReady = card('gmail', { configured: false }, { connected: false, oauthReady: true })
        check('Gmail (ready to connect): a Connect Google button and no Disconnect', />Connect Google</.test(gReady) && !/Disconnect/.test(gReady) && !/Add your Google client ID/.test(gReady))
        const gOn = card('gmail', { configured: true, lastSend: { ok: true, at: now - 3600e3 } }, { connected: true, connectedEmail: 'me@example.com', oauthReady: true })
        check('Gmail (connected): "Connected as <email>", Disconnect and Test, the Ready chip with the address, last sent', /Connected as <strong>me@example\.com<\/strong>/.test(gOn) && /aria-label="Disconnect Gmail"/.test(gOn) && /aria-label="Test Gmail"[^>]*>Test</.test(gOn) && /connector-chip-ready">Ready</.test(gOn) && />me@example\.com</.test(gOn) && />Last sent 1 hour ago</.test(gOn) && !/Connect Google/.test(gOn) && /Reads your Gmail address to confirm the connection\./.test(gOn))
        check('Gmail has no field inputs at all, and says drafts are never sent', !/<input/.test(gOn) && /VeilAssist never sends it/.test(gOn))

        // every real connector renders cleanly
        const all = catalog.map((c) => card(c.id, undefined))
        check('real catalog: every connector renders a card with no NaN, undefined or [object Object]', all.every((h) => h.includes('connector-card') && !/NaN|undefined|\[object/.test(h)))
        check('real catalog: every secret field is a password input and every card names its steps, link and what is sent', catalog.every((c, i) => c.fields.filter((f) => f.kind === 'secret').length === (all[i].match(/type="password"/g) || []).length && (all[i].match(/<li>/g) || []).length === c.setup.length && all[i].includes(`Open ${c.name} instructions`) && all[i].includes('What is sent:')))
        check('real catalog: every card is anchored for search by its id', catalog.every((c, i) => all[i].includes(`data-settings-anchor="connector-${c.id}"`)))
        check('real catalog: every button and input has a visible text, a label or an aria-label', all.every((h) => {
          const buttons = [...h.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)]
          const inputs = [...h.matchAll(/<input\b([^>]*)>/g)]
          return buttons.every((m) => /aria-label="[^"]+"/.test(m[1]) || m[2].replace(/<[^>]*>/g, '').trim()) && inputs.every((m) => /\bid="([^"]+)"/.test(m[1]) && h.includes(`for="${(m[1].match(/\bid="([^"]+)"/) || [])[1]}"`))
        }))

        // The Send dialog
        const dlg = (preview) => html(React.createElement(Dialog, { sessionId: 's1', onClose() {}, onOpenTab() {}, preview }))
        const status = (over = {}) => ({ connectors: Object.fromEntries(catalog.map((c) => [c.id, { configured: false, summary: null, lastTest: null, lastSend: null }])), gmail: { connected: false, oauthReady: true }, ...over })
        const cfg = (ids, summaries = {}) => {
          const s = status()
          for (const id of ids) s.connectors[id] = { configured: true, summary: summaries[id] || null, lastTest: null, lastSend: null }
          return s
        }
        const d0 = dlg({ catalog: undefined, status: undefined })
        check('dialog (loading): "Send this recap", a loading line, and nothing can be sent', /Send this recap/.test(d0) && /Loading connectors…/.test(d0) && !/>Send</.test(d0))
        const dNone = dlg({ catalog, status: status() })
        check('dialog (nothing set up): "No connectors set up yet", a Set up connectors button, no radios, no Send', /No connectors set up yet/.test(dNone) && /Set up connectors/.test(dNone) && !/type="radio"/.test(dNone) && !/aria-label="Send/.test(dNone) && !/Include the full transcript/.test(dNone))
        const dFail = dlg({ catalog: null, status: null })
        check('dialog (catalog unavailable): a friendly message and Try again', /Connectors are not available right now\./.test(dFail) && />Try again</.test(dFail))
        const dMany = dlg({ catalog, status: cfg(['slack', 'hubspot', 'gmail'], { slack: 'hooks.slack.com/…a1b2', hubspot: 'pat-…x9' }) })
        check('dialog (several set up): only those are listed, as radios, with the name and hint; none is chosen, so Send is disabled', (dMany.match(/type="radio"/g) || []).length === 3 && />Slack</.test(dMany) && />HubSpot</.test(dMany) && />Gmail</.test(dMany) && !/>Notion</.test(dMany) && !/>Affinity</.test(dMany) && !/>Webhook</.test(dMany) && />hooks\.slack\.com\/…a1b2</.test(dMany) && !/checked=""/.test(dMany) && /disabled=""[^>]*aria-label="Send"/.test(dMany) && /Choose where to send this recap\./.test(dMany) && /role="radiogroup"/.test(dMany))
        const dTranscript = dlg({ catalog, status: cfg(['slack']) })
        check('dialog (one set up): it is chosen, "What is sent:" is shown, the transcript box is UNCHECKED with its warning, Send is enabled and named', /checked=""/.test(dTranscript) && /<strong>What is sent:<\/strong> The meeting title/.test(dTranscript) && /type="checkbox"/.test(dTranscript) && !/type="checkbox"[^>]*checked/.test(dTranscript) && />Include the full transcript</.test(dTranscript) && /This sends everything that was said in the meeting\./.test(dTranscript) && !/disabled=""[^>]*aria-label="Send to Slack"/.test(dTranscript) && /aria-label="Send to Slack"[^>]*>Send</.test(dTranscript) && !/type="text"/.test(dTranscript))
        const dCrm = dlg({ catalog, status: cfg(['hubspot']) })
        check('dialog (CRM): a required recipients field with the specified placeholder and help; Send disabled until an address is entered', /<label[^>]*>Contact email<\/label>/.test(dCrm) && dCrm.includes('placeholder="Email of the contact(s), separated by commas"') && /The email of the HubSpot contact to attach the note to\. You can enter up to 20\./.test(dCrm) && /disabled=""[^>]*aria-label="Send to HubSpot"/.test(dCrm))
        const dCrmBad = dlg({ catalog, status: cfg(['hubspot']), recipients: 'nope, ok@x.com', touched: true })
        check('dialog (CRM): an invalid address is explained under the field (role alert, aria-invalid) and Send stays disabled', /This is not a valid email: nope\./.test(dCrmBad) && /aria-invalid="true"/.test(dCrmBad) && /disabled=""[^>]*aria-label="Send to HubSpot"/.test(dCrmBad))
        const dCrmOk = dlg({ catalog, status: cfg(['hubspot']), recipients: 'a@b.com, c@d.org', touched: true })
        check('dialog (CRM): valid addresses enable Send and show no message', !/send-error/.test(dCrmOk) && !/disabled=""[^>]*aria-label="Send to HubSpot"/.test(dCrmOk))
        const dGmail = dlg({ catalog, status: cfg(['gmail']) })
        check('dialog (Gmail): the recipients field is optional ("To (optional)") and Send is already enabled', /<label[^>]*>To \(optional\)<\/label>/.test(dGmail) && dGmail.includes('placeholder="To (optional)"') && /Optional\. Addresses go on the To line of the draft\./.test(dGmail) && !/disabled=""[^>]*aria-label="Send to Gmail"/.test(dGmail))
        const dSlackNoField = dlg({ catalog, status: cfg(['slack']) })
        check('dialog (Slack): no recipients field (Slack and Notion ignore emails)', !/Contact email|To \(optional\)/.test(dSlackNoField))
        const dBusy = dlg({ catalog, status: cfg(['slack']), selectedId: 'slack', sending: true })
        check('dialog (sending): a busy Send button, the close button and Cancel disabled, controls locked', /aria-busy="true"/.test(dBusy) && />Sending…</.test(dBusy) && /Sending to Slack…/.test(dBusy) && /disabled=""[^>]*aria-label="Close Send this recap"/.test(dBusy) && /type="checkbox"[^>]*disabled=""/.test(dBusy))
        const okSlack = dlg({ catalog, status: cfg(['slack']), selectedId: 'slack', result: { connectorId: 'slack', ...u.describeSendResult(byId.slack, { ok: true, detail: 'Posted to the channel.' }) } })
        check('dialog (success): "Sent to Slack.", the detail, only a Done button (no Send, no silent close)', />Sent to Slack\.</.test(okSlack) && />Posted to the channel\.</.test(okSlack) && /send-footer[^>]*>(?:(?!<\/div>)[\s\S])*>Done</.test(okSlack) && !/aria-label="Send to Slack"/.test(okSlack) && !/>Retry</.test(okSlack))
        const okGmail = dlg({ catalog, status: cfg(['gmail']), selectedId: 'gmail', result: { connectorId: 'gmail', ...u.describeSendResult(byId.gmail, { ok: true, url: 'https://mail.google.com/mail/u/0/#drafts/xyz' }) } })
        check('dialog (Gmail draft with a link): "Sent to Gmail as a draft." and an Open link that opens outside, with a name', />Sent to Gmail as a draft\.</.test(okGmail) && /<a href="https:\/\/mail\.google\.com\/mail\/u\/0\/#drafts\/xyz" target="_blank" rel="noopener noreferrer"[^>]*aria-label="Open the result in Gmail"[^>]*>Open</.test(okGmail))
        const unm = dlg({ catalog, status: cfg(['hubspot']), selectedId: 'hubspot', recipients: 'a@b.com, c@d.com', result: { connectorId: 'hubspot', ...u.describeSendResult(byId.hubspot, { ok: true, matched: ['a@b.com'], unmatched: ['c@d.com'] }) } })
        check('dialog (HubSpot, one email not found): partial title, the matched and the unmatched emails, Done', />Sent to HubSpot, but not for everyone\.</.test(unm) && />Note added for: a@b\.com\.</.test(unm) && />No contact found for: c@d\.com\.</.test(unm) && />Done</.test(unm))
        const bad = dlg({ catalog, status: cfg(['slack']), selectedId: 'slack', result: { connectorId: 'slack', ...u.describeSendResult(byId.slack, { ok: false, error: 'The token was rejected. Check it and try again.' }) } })
        check('dialog (error): the title, the friendly sentence, Retry and Close; no Done and no Send', />Could not send to Slack\.</.test(bad) && />The token was rejected\. Check it and try again\.</.test(bad) && />Retry</.test(bad) && />Close</.test(bad) && !/>Done</.test(bad) && /send-result-error/.test(bad))
        const raw = dlg({ catalog, status: cfg(['slack']), selectedId: 'slack', result: { connectorId: 'slack', ...u.describeSendResult(byId.slack, { ok: false, error: 'HTTP 500 https://hooks.slack.com/services/T0/B0/zzzzzzzzzzzzzzzzzzzzzzzz' }) } })
        check('dialog (raw error): nothing raw is shown, only the generic line', !/hooks\.slack|500|zzzz/.test(raw) && />Try again in a moment\.</.test(raw))
        check('dialog: every button, input and group has a name or label (all states)', [d0, dNone, dFail, dMany, dTranscript, dCrm, dCrmBad, dGmail, dBusy, okSlack, okGmail, unm, bad].every((h) => {
          const buttons = [...h.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)]
          const text = (x) => x.replace(/<[^>]*>/g, '').trim()
          const textInputs = [...h.matchAll(/<input\b([^>]*type="text"[^>]*)>/g)]
          return buttons.every((m) => /aria-label="[^"]+"/.test(m[1]) || text(m[2])) && textInputs.every((m) => h.includes(`for="${(m[1].match(/\bid="([^"]+)"/) || [])[1]}"`)) && (h.match(/<label\b/g) || []).length >= (h.match(/type="(radio|checkbox)"/g) || []).length
        }))

        // The meeting details window
        const modalHtml = html(React.createElement(Modal, { sessionId: 's1', onClose() {}, followUpDraftEnabled: false, onOpenTab() {} }))
        check('meeting details: "Send to…" sits after Follow-up and Export, and is disabled until the meeting has loaded', /Follow-up email[\s\S]*Export[\s\S]*Send to…[\s\S]*Close/.test(modalHtml) && /disabled=""[^>]*aria-haspopup="dialog"[^>]*>Send to…</.test(modalHtml) && !/Send this recap/.test(modalHtml))
      } finally {
        for (const f of [panelOut, dialogOut, modalOut]) {
          try {
            fs.unlinkSync(f)
          } catch {
            /* temp file */
          }
        }
      }
    }
  }

  console.log(`\n${passed}/${passed + failed} passed`)
  if (failed) process.exit(1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
