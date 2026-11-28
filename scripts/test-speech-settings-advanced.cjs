// Copyright (c) 2026 VeilAssist. All rights reserved.
// Settings, Audio (and Phone):
//   - rows that only take effect at the next Listen / mirror start say so;
//   - the advanced NVIDIA function id and Azure language overrides: shown only for their provider, validated loosely,
//     saved through the shared helper, reset with the page, searchable, and actually honoured by the Azure engine.
//
//   node --test scripts/test-speech-settings-advanced.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const root = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')
const esm = (...p) => import(pathToFileURL(path.join(root, ...p)).href)

const panel = read('renderer', 'settings', 'SpeechSettingsPanel.jsx')
const phone = read('renderer', 'settings', 'PhoneLinkSettingsPanel.jsx')
const storeSrc = read('lib', 'store.js')

/** Source of the <SettingsRow ...> ... </SettingsRow> block that contains `needle`. */
function rowAround(src, needle) {
  const at = src.indexOf(needle)
  assert.ok(at >= 0, `found ${needle}`)
  const start = src.lastIndexOf('<SettingsRow', at)
  const end = src.indexOf('</SettingsRow>', at)
  assert.ok(start >= 0 && end > start, `row bounds for ${needle}`)
  return src.slice(start, end)
}

// ---- start-time hints ------------------------------------------------------------------------------------

test('Audio rows that are read once at Listen start say so', () => {
  assert.match(panel, /const NEXT_LISTEN_NOTE = 'Applies the next time you start Listening\.'/)
  assert.match(rowAround(panel, 'anchor="microphone-toggle"'), /NEXT_LISTEN_NOTE/)
  assert.match(rowAround(panel, 'anchor="processing"'), /NEXT_LISTEN_NOTE/)
  assert.match(rowAround(panel, 'anchor="stt-provider"'), /NEXT_LISTEN_NOTE/)
  assert.match(rowAround(panel, 'anchor="local-model"'), /NEXT_LISTEN_NOTE/)
})

test('the existing Mic sensitivity and Transcript speed hints are untouched', () => {
  assert.match(panel, /hint="Boost helps quiet microphones\. Restart Listen after changing\."/)
  assert.match(panel, /Fast shows text sooner but may split a long question at a thinking pause\. Applies to the next sentence\./)
})

test('Phone, Max width says it applies the next time the mirror starts', () => {
  const row = rowAround(phone, 'anchor="mirror-max-size"')
  assert.match(row, /Applies the next time the mirror starts\./)
  assert.match(row, /Largest mirror dimension in pixels/)
})

// ---- validators ------------------------------------------------------------------------------------------

test('NVIDIA function id: empty or a UUID is accepted, anything else is refused with friendly text', async () => {
  const { validateNvidiaFunctionId } = await esm('renderer', 'settings', 'settingsFormatters.js')
  assert.deepEqual(validateNvidiaFunctionId(''), { ok: true, value: '', error: '' })
  assert.deepEqual(validateNvidiaFunctionId('   '), { ok: true, value: '', error: '' })
  assert.deepEqual(validateNvidiaFunctionId(undefined), { ok: true, value: '', error: '' })
  const id = '71203149-d3b7-4460-8231-1be2543a1fca'
  assert.deepEqual(validateNvidiaFunctionId(`  ${id} `), { ok: true, value: id, error: '' })
  assert.equal(validateNvidiaFunctionId(id.toUpperCase()).value, id, 'tidied to lower case')
  for (const bad of ['parakeet', '71203149-d3b7-4460-8231', '71203149d3b744608231 1be2543a1fca', 'zzzzzzzz-d3b7-4460-8231-1be2543a1fca', `${id}-extra`]) {
    const r = validateNvidiaFunctionId(bad)
    assert.equal(r.ok, false, bad)
    assert.match(r.error, /function ID/i)
    assert.ok(r.error.length > 20 && !/undefined|\[object/.test(r.error))
  }
})

test('Azure language: empty or a locale such as en-GB is accepted, anything else is refused with friendly text', async () => {
  const { validateAzureLocale } = await esm('renderer', 'settings', 'settingsFormatters.js')
  assert.deepEqual(validateAzureLocale(''), { ok: true, value: '', error: '' })
  assert.deepEqual(validateAzureLocale('  '), { ok: true, value: '', error: '' })
  assert.deepEqual(validateAzureLocale('en-GB'), { ok: true, value: 'en-GB', error: '' })
  assert.equal(validateAzureLocale(' en-gb ').value, 'en-GB')
  assert.equal(validateAzureLocale('HI-in').value, 'hi-IN')
  assert.equal(validateAzureLocale('fil-PH').ok, true)
  for (const bad of ['english', 'en', 'en_GB', 'en-GBR', 'e-GB', '123-45', 'en-US-x']) {
    const r = validateAzureLocale(bad)
    assert.equal(r.ok, false, bad)
    assert.match(r.error, /en-GB/)
  }
})

// ---- the rows --------------------------------------------------------------------------------------------

test('the NVIDIA function id row exists only for the NVIDIA provider, labelled advanced, with the agreed hint', () => {
  const cond = panel.indexOf("{sttProvider === 'nvidia' ? (")
  assert.ok(cond > 0, 'conditional block present')
  const row = rowAround(panel.slice(cond), 'anchor="stt-nvidia-function"')
  assert.match(row, /label="NVIDIA function ID \(advanced\)"/)
  assert.match(row, /hint="Leave empty to use the built-in Parakeet function\. Set it only if NVIDIA replaces the function\."/)
  assert.match(row, /value=\{snap\.nvidiaNimFunctionId \|\| ''\}/)
  assert.match(row, /commitAdvanced\('nvidia', 'nvidiaNimFunctionId', validateNvidiaFunctionId\)/)
  assert.match(row, /error=\{advancedErrors\.nvidia\}/)
  // It lives inside the cloud-only block, so Local processing never shows it.
  assert.ok(panel.indexOf('const cloudModelRows = snap && isCloud') < cond)
})

test('the Azure language row exists only for the Azure provider, labelled advanced, and explains the override', () => {
  const cond = panel.indexOf("{sttProvider === 'azure' ? (\n        <SettingsRow\n          label=\"Azure language (advanced)\"")
  assert.ok(cond > 0, 'conditional block present')
  const row = rowAround(panel.slice(cond), 'anchor="stt-azure-language"')
  assert.match(row, /label="Azure language \(advanced\)"/)
  assert.match(row, /Leave empty to follow your Listen language \(en-US, hi-IN or en-IN\)\. A locale such as en-GB overrides it\./)
  assert.match(row, /commitAdvanced\('azure', 'azureSpeechLanguage', validateAzureLocale\)/)
  assert.match(row, /error=\{advancedErrors\.azure\}/)
  assert.ok(panel.indexOf('const cloudModelRows = snap && isCloud') < cond)
})

test('a value is saved only when it passes its check, through the shared patch-and-save helper', () => {
  const at = panel.indexOf('const commitAdvanced')
  assert.ok(at > 0)
  const body = panel.slice(at, panel.indexOf('// A stale error', at))
  assert.match(body, /const check = validate\(text\)/)
  assert.match(body, /if \(check\.ok\) patchAndSave\(key, check\.value\)/)
  assert.doesNotMatch(body, /onSave\(/, 'no direct save that skips the check')
  // patchAndSave is the existing helper: patch the snapshot, then save.
  assert.match(panel, /const patchAndSave = \(key, value\) => \{\n\s*onPatchSnap\(key, value\)\n\s*onSave\(key, value\)\n\s*\}/)
})

test('the page Reset restores both overrides to empty and clears a rejected entry', async () => {
  const at = panel.indexOf('const resetAll')
  const body = panel.slice(at, panel.indexOf('const cloudModelRows', at))
  assert.match(body, /patchAndSave\('nvidiaNimFunctionId', SETTINGS_DEFAULTS\.nvidiaNimFunctionId\)/)
  assert.match(body, /patchAndSave\('azureSpeechLanguage', SETTINGS_DEFAULTS\.azureSpeechLanguage\)/)
  assert.match(body, /setAdvancedErrors\(\{ nvidia: '', azure: '' \}\)/)
  assert.match(body, /setResetNonce\(/)
  const consts = await esm('renderer', 'settings', 'settingsConstants.js')
  assert.equal(consts.SETTINGS_DEFAULTS.nvidiaNimFunctionId, '')
  assert.equal(consts.SETTINGS_DEFAULTS.azureSpeechLanguage, '')
})

test('the shared defaults mirror lib/store.js (empty string for both keys)', () => {
  assert.match(storeSrc, /nvidiaNimFunctionId: \{ type: 'string', default: '' \}/)
  assert.match(storeSrc, /azureSpeechLanguage: \{ type: 'string', default: '' \}/)
})

test('search finds both rows and each registry entry points at a real anchor on the Audio tab', async () => {
  const { SETTINGS_REGISTRY, searchSettings } = await esm('renderer', 'settings', 'settingsRegistry.js')
  for (const [section, label] of [
    ['stt-nvidia-function', 'NVIDIA function ID (advanced)'],
    ['stt-azure-language', 'Azure language (advanced)'],
  ]) {
    const entry = SETTINGS_REGISTRY.find((e) => e.section === section)
    assert.ok(entry, `registry entry ${section}`)
    assert.equal(entry.tab, 'audio')
    assert.equal(entry.label, label)
    assert.ok(entry.hint)
    assert.ok(panel.includes(`anchor="${section}"`), `anchor ${section} in the panel`)
  }
  const hit = (q) => searchSettings(q).map((r) => r.section || r.entry?.section)
  assert.ok(hit('nvidia function').includes('stt-nvidia-function'), 'search: nvidia function')
  assert.ok(hit('parakeet').includes('stt-nvidia-function'), 'search: parakeet')
  assert.ok(hit('azure locale').includes('stt-azure-language'), 'search: azure locale')
})

// ---- the Azure engine honours the override ---------------------------------------------------------------

test('Azure speech: an explicit locale wins, empty follows the Listen language', () => {
  const { sttLocaleFromStore } = require('../lib/azureStt')
  const from = (o) => (k) => o[k]
  assert.equal(sttLocaleFromStore(from({})), 'en-US')
  assert.equal(sttLocaleFromStore(from({ micListenLanguage: 'en', azureSpeechLanguage: '' })), 'en-US')
  assert.equal(sttLocaleFromStore(from({ micListenLanguage: 'hi', azureSpeechLanguage: '' })), 'hi-IN')
  assert.equal(sttLocaleFromStore(from({ micListenLanguage: 'en_hi_hinglish', azureSpeechLanguage: '' })), 'en-IN')
  assert.equal(sttLocaleFromStore(from({ micListenLanguage: 'en', azureSpeechLanguage: 'en-GB' })), 'en-GB')
  assert.equal(sttLocaleFromStore(from({ micListenLanguage: 'hi', azureSpeechLanguage: 'en-GB' })), 'en-GB')
  assert.equal(sttLocaleFromStore(from({ micListenLanguage: 'hi', azureSpeechLanguage: '   ' })), 'hi-IN')
})
