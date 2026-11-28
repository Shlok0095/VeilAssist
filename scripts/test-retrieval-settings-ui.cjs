#!/usr/bin/env node
/**
 * Retrieval settings page (renderer/settings/RetrievalSettingsPanel.jsx).
 *
 * Source-contract + behaviour checks, no Electron and no network:
 *   1. wiring: tab id / order / group / icon / lazy route / App props / search registry
 *   2. defaults mirror lib/store.js, and Reset never touches the saved voyageKey
 *   3. the panel's contract: privacy wording, disabled rows while Off, key + test stay usable, no raw errors,
 *      theme tokens only, one Reset, accessible names
 *   4. the pure formatters (index sentence, method, latency, friendly errors)
 *   5. a server render of the real panel for the Off / hosted / local / NVIDIA states (the key is never echoed)
 *
 * Usage: node scripts/test-retrieval-settings-ui.cjs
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

/** Opening tags of `<Name ...>` in JSX source (brace/quote aware so `=>` inside props is fine). */
function openingTags(src, name) {
  const tags = []
  let from = 0
  const needle = `<${name}`
  for (;;) {
    const at = src.indexOf(needle, from)
    if (at < 0) break
    const next = src[at + needle.length]
    if (next && /[\w.]/.test(next)) {
      from = at + needle.length
      continue
    }
    let i = at + needle.length
    let depth = 0
    let quote = ''
    for (; i < src.length; i += 1) {
      const c = src[i]
      if (quote) {
        if (c === quote && src[i - 1] !== '\\') quote = ''
        continue
      }
      if (c === '"' || c === "'" || c === '`') quote = c
      else if (c === '{') depth += 1
      else if (c === '}') depth -= 1
      else if (c === '>' && depth === 0) break
    }
    tags.push(src.slice(at, i + 1))
    from = i + 1
  }
  return tags
}

/** Whether comment-free source contains a piece of on-screen copy. */
const visibleHas = (src, text) => src.includes(text)

async function main() {
  console.log('\n── Retrieval settings page ──\n')

  const panel = S('RetrievalSettingsPanel.jsx')
  const visible = stripComments(panel)

  // ── 1. Wiring ───────────────────────────────────────────────────────────────────────────────────
  {
    const tabs = await esm('settingsTabs.js')
    const ids = tabs.SETTINGS_TAB_DEFS.map((t) => t.id)
    const def = tabs.SETTINGS_TAB_DEFS.find((t) => t.id === 'retrieval')
    check('Retrieval tab exists with the label "Retrieval" in the Setup group', !!def && def.label === 'Retrieval' && def.group === 'Setup')
    check('Retrieval sits right after AI Provider and before Intelligence', ids.indexOf('retrieval') === ids.indexOf('ai') + 1 && ids.indexOf('intelligence') === ids.indexOf('retrieval') + 1)
    check('other tabs keep their relative order', JSON.stringify(ids.filter((i) => i !== 'retrieval' && i !== 'connectors' && i !== 'intelligence')) === JSON.stringify(['profile', 'ai', 'audio', 'display', 'overlay', 'keybinds', 'meetings', 'phone', 'privacy', 'help', 'about']))
    check('the tab id resolves as itself (deep links)', tabs.normalizeSettingsTabId('retrieval') === 'retrieval' && tabs.parseSettingsQuery('?tab=retrieval&section=reindex').tab === 'retrieval')

    const nav = S('settingsNav.jsx')
    const tabIconsSrc = S('tabIcons.js')
    check('the nav has an icon for the tab (an undefined icon would crash the rail)', /retrieval:\s*RiFileSearchLine/.test(tabIconsSrc) && /\bRiFileSearchLine,/.test(tabIconsSrc) && /from '\.\/tabIcons\.js'/.test(nav))

    const router = S('SettingsTabContent.jsx')
    check('router lazy-loads the panel and mounts it only inside its own tab branch', /const RetrievalSettingsPanel = lazy\(\(\) => import\('\.\/RetrievalSettingsPanel'\)\)/.test(router) && /activeTab === 'retrieval'/.test(router) && (router.match(/<RetrievalSettingsPanel\b/g) || []).length === 1)
    check('router passes snap, keySetMap, onSaveKey, onRetrievalChange and onSelectTab', ['snap', 'keySetMap', 'onSaveKey', 'onRetrievalChange', 'onSelectTab'].every((p) => new RegExp(`${p}=\\{props\\.${p}\\}`).test(router)))

    const app = S('App.jsx')
    check('App hydrates voyageKey and customRerankerKey presence into keySetMap', /voyageKey: !!s\.voyageKey/.test(app) && /customRerankerKey: !!s\.customRerankerKey/.test(app))
    check('App hands the page its save handler and the tab switcher', /onRetrievalChange=\{applyRetrievalSetting\}/.test(app) && /onSelectTab=\{selectSettingsTab\}/.test(app))
  }

  // ── 2. Defaults / Reset ─────────────────────────────────────────────────────────────────────────
  {
    const consts = await esm('settingsConstants.js')
    const store = read('lib/store.js')
    // The seven retrieval settings plus the custom rerank server's address, model name and request format.
    const keys = ['retrievalEnabled', 'embeddingProvider', 'embeddingModel', 'embeddingDimensions', 'rerankerProvider', 'rerankerModel', 'customRerankerUrl', 'customRerankerModel', 'customRerankerFormat', 'retrievalFallbackLocal']
    const mirrors = keys.every((k) => {
      const m = store.match(new RegExp(`${k}: \\{ type: '(\\w+)', default: ([^}]+?) \\}`))
      if (!m) return false
      const storeDefault = m[1] === 'string' ? m[2].replace(/'/g, '') : JSON.parse(m[2])
      return consts.SETTINGS_DEFAULTS[k] === storeDefault
    })
    check('SETTINGS_DEFAULTS mirrors the lib/store.js defaults for every retrieval key', mirrors)
    check('defaults match the documented ones (Off, on-device BGE Small at 384, no model rerank, fallback on)', consts.SETTINGS_DEFAULTS.retrievalEnabled === false && consts.SETTINGS_DEFAULTS.embeddingProvider === 'onnx' && consts.SETTINGS_DEFAULTS.embeddingModel === 'Xenova/bge-small-en-v1.5' && consts.SETTINGS_DEFAULTS.embeddingDimensions === 384 && consts.SETTINGS_DEFAULTS.rerankerProvider === 'local' && consts.SETTINGS_DEFAULTS.rerankerModel === 'bm25' && consts.SETTINGS_DEFAULTS.retrievalFallbackLocal === true)

    const resetKeys = panel.match(/export const RETRIEVAL_RESET_KEYS = \[([\s\S]*?)\]/)
    const listed = resetKeys ? [...resetKeys[1].matchAll(/'(\w+)'/g)].map((m) => m[1]) : []
    check('Reset restores exactly the ten retrieval settings (the custom server\'s address, model name and format included)', JSON.stringify(listed.sort()) === JSON.stringify([...keys].sort()))
    check('Reset never touches the saved voyageKey or the custom server\'s saved key', !listed.includes('voyageKey') && !listed.includes('customRerankerKey') && !/resetAll[\s\S]{0,900}customRerankerKey/.test(panel.slice(panel.indexOf('const resetAll'), panel.indexOf('const goToAiProvider'))) && !/resetAll[\s\S]{0,600}voyageKey/.test(panel.slice(panel.indexOf('const resetAll'), panel.indexOf('const goToAiProvider'))))
    const resetFn = panel.slice(panel.indexOf('const resetAll'), panel.indexOf('const goToAiProvider'))
    check('Reset writes through the same handler and the shared defaults', /RETRIEVAL_RESET_KEYS/.test(resetFn) && /SETTINGS_DEFAULTS\[key\]/.test(resetFn) && /change\(key/.test(resetFn))
    check('a failed write during Reset is reported once (no success toast on top)', /ok: false, reported: true/.test(resetFn))
    check('exactly one page-level Reset button; sections carry none', (panel.match(/onReset=\{/g) || []).length === 1 && !/<SettingsSection[^>]*onReset/.test(panel))

    const app = S('App.jsx')
    const typed = app.match(/const RETRIEVAL_KEY_TYPES = \{([\s\S]*?)\}/)
    const typedKeys = typed ? [...typed[1].matchAll(/(\w+): '/g)].map((m) => m[1]) : []
    check('App only writes the ten retrieval keys through the page handler (never a secret)', JSON.stringify(typedKeys.sort()) === JSON.stringify([...keys].sort()))
    const apply = app.slice(app.indexOf('const applyRetrievalSetting'), app.indexOf('const applyPhoneLinkEnabled'))
    check('the handler shows the value, saves it with the tracked save, and restores the old value on failure', /patchSnap\(key, next\)/.test(apply) && /await save\(key, next\)/.test(apply) && /patchSnap\(key, previous\)/.test(apply) && /return false/.test(apply) && /return true/.test(apply))
    check('numbers are validated before they are saved', /Number\.isFinite\(next\)/.test(apply))
  }

  // ── 3. Search registry ──────────────────────────────────────────────────────────────────────────
  {
    const { SETTINGS_REGISTRY, searchSettings } = await esm('settingsRegistry.js')
    const tabs = await esm('settingsTabs.js')
    const labels = Object.fromEntries(tabs.SETTINGS_TAB_DEFS.map((t) => [t.id, t.label]))
    const entries = SETTINGS_REGISTRY.filter((e) => e.tab === 'retrieval')
    const anchors = new Set([...panel.matchAll(/(?:data-settings-anchor|anchor)="([a-z0-9-]+)"/g)].map((m) => m[1]))
    check('every control on the page is searchable (each page anchor has a registry entry)', [...anchors].every((a) => entries.some((e) => e.section === a)), [...anchors].filter((a) => !entries.some((e) => e.section === a)).join(', '))
    check('every retrieval registry entry points at a real anchor on the page', entries.every((e) => anchors.has(e.section)))
    const text = entries.map((e) => `${e.label} ${e.hint} ${e.keywords || ''}`).join(' ').toLowerCase()
    check('search keywords cover embeddings, reranker, voyage, retrieval, documents, passages and api key', ['embeddings', 'reranker', 'voyage', 'retrieval', 'documents', 'passages', 'api key'].every((w) => text.includes(w)))
    for (const q of ['embeddings', 'reranker', 'voyage', 'retrieval', 'documents', 'passages', 'api key', 'onnx', 'on device', 'download', 'hugging face']) {
      const hit = searchSettings(q, { tabLabels: labels, limit: 8 }).some((e) => e.tab === 'retrieval')
      check(`searching "${q}" shows a Retrieval result`, hit)
    }
    check('searching "voyage key" lands on the key field', searchSettings('voyage key', { tabLabels: labels })[0]?.section === 'voyage-key')
    check('every <SettingsRow> on the page has an anchor', openingTags(panel, 'SettingsRow').every((t) => /\banchor=/.test(t)))
  }

  // ── 4. Panel contract (source) ──────────────────────────────────────────────────────────────────
  {
    check('built from the shared page pieces (SettingsPage, SettingsSection, SettingsRow, ToggleSwitch, CheckmarkSelect, SecretKeyField, SettingsNote)', ['SettingsPage', 'SettingsSection', 'SettingsRow', 'ToggleSwitch', 'CheckmarkSelect', 'SecretKeyField', 'SettingsNote'].every((c) => new RegExp(`<${c}\\b`).test(panel)))
    check('sections and labels the owner specified', ['title="Smart retrieval"', 'Active Embedding Model', 'Active Reranker Model', 'aria-label="Find the right passages"', 'Fall back to the local reranker', 'label="Re-index documents"', 'label="Test embedding model"', 'label="Test reranker"', 'retrieval-tablist'].every((s) => panel.includes(s)))
    check('plain statement that hosted providers receive document text', visible.includes('Document text is sent to ${label} to ${what}.') && visible.includes("'index and rank it'"))
    check('plain statement that local ranking sends nothing', visible.includes('Runs on this device. Nothing is sent anywhere.'))
    check('the toggle explains Off keeps the current behaviour', /Off keeps the current behaviour/.test(panel))
    check('fallback row says what it does', visible.includes('If a hosted reranker fails, rerank on this device instead of keeping the original order.'))

    const ipcCalls = ['retrieval:get-catalog', 'retrieval:get-status', 'retrieval:test', 'retrieval:reindex']
    check('uses the four retrieval IPC channels', ipcCalls.every((c) => panel.includes(`'${c}'`)) && /invoke\('retrieval:test', \{ stage \}\)/.test(panel))
    check('an IPC call that returns null shows "Not available right now."', /const NOT_AVAILABLE = 'Not available right now\.'/.test(panel) && /!r \|\| typeof r !== 'object'/.test(panel) && /status === null/.test(panel) && /catalog === null/.test(panel))
    check('every IPC call is guarded (catch) so a rejection never crashes the page', (panel.match(/\.catch\(/g) || []).length >= 1 && (panel.match(/catch \(?e?\)? ?\{/g) || []).length >= 3)
    check('test results are announced through an always-mounted live region beside the Test button, and the visible copy is not read twice', /<span className="sr-only" role="status" aria-live="polite">/.test(panel) && /className=\{`settings-note \$\{tone\}`\} aria-hidden="true"/.test(panel))
    check('test success reads "Working · <latency>"', /`Working · \$\{ms\}`/.test(panel))
    check('re-index reports through the shared toast and shows a busy state', /emitSettingsToast\(/.test(panel) && /Re-indexing…/.test(panel) && /aria-busy=\{reindexing \|\| undefined\}/.test(panel) && /finally \{[\s\S]{0,160}setReindexing\(false\)/.test(panel))
    check('a Test button shows a busy state and cannot be pressed twice', /Testing…/.test(panel) && /const testing = result\?\.state === 'testing'/.test(panel) && /disabled=\{testing\}/.test(panel))

    // Off state: dependent rows are disabled with a reason; key + test stay usable.
    const dependentRows = openingTags(panel, 'SettingsRow').filter((t) => /anchor="(embedding-provider|embedding-model|embedding-dimensions|reranker-provider|reranker-model|fallback-local|reindex)"/.test(t))
    check('provider, model, dimensions, fallback and re-index rows are disabled with a reason while Off', dependentRows.length >= 6 && dependentRows.every((t) => /disabled=\{!enabled\}/.test(t) && /reason=\{OFF_REASON\}/.test(t)))
    const masterToggle = panel.includes('data-settings-anchor="retrieval-toggle"') && /aria-label="Find the right passages"/.test(panel)
    const exempt = openingTags(panel, 'SettingsRow').filter((t) => /anchor="(embedding-test|reranker-test)"/.test(t))
    check('the toggle and both Test rows are never disabled by Off (the list Download, Test and Remove buttons are not either)', masterToggle && exempt.length === 2 && exempt.every((t) => !/disabled=/.test(t)) && (S('OnDeviceModelList.jsx').match(/disabled=\{[^}]*!canUse[^}]*\}/g) || []).length === 2 && !/disabled=\{[^}]*!canUse[^}]*\}\s+aria-busy/.test(S('OnDeviceModelList.jsx')))

    // On-device model list
    const list = S('OnDeviceModelList.jsx')
    const listVisible = stripComments(list)
    const cssAll = S('index.css')
    const modelCss = cssAll.slice(cssAll.indexOf('.settings-model-card'), cssAll.indexOf('/* Connectors tab and the Send dialog.')).replace(/\r?\n/g, ' ')
    check('the list replaces the Model select for the on-device provider; hosted providers keep their rows', /showEmbList = embKind === 'device' && embModels\.length > 0/.test(panel) && /embKind !== 'keyword' && !showEmbList/.test(panel) && /rerKind !== 'keyword' && rerKind !== 'custom' && !showRerList/.test(panel) && /data-settings-anchor="embedding-models"/.test(panel) && /data-settings-anchor="reranker-models"/.test(panel))
    check('the reranker list is offered for the on-device and the keywords-only provider (so "No reranker" can be in use)', /showRerList = \(rerKind === 'device' \|\| rerKind === 'keyword'\) && onnxRerModels\.length > 0/.test(panel) && /noneActive=\{rerKind === 'keyword'\}/.test(panel) && /allowNone/.test(panel))
    check('the page no longer carries the old single status row', !/anchor="embedding-model-status"/.test(panel) && !/anchor="reranker-model-status"/.test(panel) && !/ModelStatusControl/.test(panel))
    check('Download calls retrieval:prepare with the stage AND the model (without switching)', /invoke\('retrieval:prepare', \{ stage, model: id \}\)/.test(panel) && /onDownload=\{\(id\) => void prepareModel\('embedding', id\)\}/.test(panel) && /onDownload=\{\(id\) => void prepareModel\('reranker', id\)\}/.test(panel))
    check('Test calls retrieval:test with the model, Remove calls retrieval:remove-model', /invoke\('retrieval:test', \{ stage, model: id \}\)/.test(panel) && /invoke\('retrieval:remove-model', \{ stage, model: id \}\)/.test(panel))
    check('Use sets exactly the store keys the backend reads: embedding onnx + model + default size; reranker onnx + model', /change\('embeddingProvider', 'onnx'\)/.test(panel) && /change\('embeddingModel', model\.id\)/.test(panel) && /change\('embeddingDimensions', Number\(model\.defaultDimensions\) \|\| dims\[0\]\)/.test(panel) && /change\('rerankerProvider', 'onnx'\)/.test(panel) && /change\('rerankerModel', model\.id\)/.test(panel))
    check('"No reranker" sets rerankerProvider local and model bm25 (the shared defaults)', /change\('rerankerProvider', SETTINGS_DEFAULTS\.rerankerProvider\)/.test(panel) && /change\('rerankerModel', SETTINGS_DEFAULTS\.rerankerModel\)/.test(panel))
    check('Use on a model that is not on disk downloads it first and switches only when that download finished and was not replaced', /if \(!isInstalledState\(modelStateFor\(status, stage, id, activeId\)\)\)/.test(panel) && /await prepareModel\(stage, id\)/.test(panel) && /pendingUseRef\.current\[stage\] !== id\) return/.test(panel) && /if \(!ok\) return/.test(panel) && /await applyModel\(stage, model\)/.test(panel))
    check('Use does nothing while Find the right passages is Off (the list shows why)', /const useModel = async \(stage, id\) => \{\s*if \(!enabled\) return/.test(panel) && /canUse=\{enabled\}/.test(panel) && visibleHas(listVisible, 'Turn on Find the right passages to switch models.'))
    check('switching the embedding model says it re-indexes', visibleHas(listVisible, 'Switching re-indexes your documents, takes a moment.') && /Your documents are re-indexed with it\. This takes a moment\./.test(panel))
    check('status is polled about once a second while any listed model downloads or loads, and not while the window is hidden', /setInterval\(\(\) => void refreshStatus\(\), 1000\)/.test(panel) && /anyModelBusy\(status\)/.test(panel) && /listBusy/.test(panel) && /document\.hidden/.test(panel) && /visibilitychange/.test(panel) && /if \(!needsPoll\) return undefined/.test(panel) && /clearInterval/.test(panel))
    check('status polls never overlap', /if \(inflight\.current\) return/.test(panel))
    check('a stage Test on an on-device model shows the busy state and follows the download', /if \(onDevice\) setBusy\(stage, 'test'\)/.test(panel))
    check('the on-device sentence is stated plainly and used only for on-device providers', visible.includes('Runs on this device. Downloaded once from Hugging Face; nothing you write is sent anywhere.') && /kind === 'device' \? ON_DEVICE_NOTE : KEYWORD_NOTE/.test(panel) && /if \(kind === 'hosted'\) \{/.test(panel))
    check('the reranker is described as optional on its provider row', visible.includes("'Optional. The embedding model already finds the right passages; a reranker re-orders them and adds a short delay.'") && /hint=\{RERANKER_HINT\}/.test(panel))
    check('the Dimensions row appears only when a model offers more than one size', /dimensionList\.length > 1/.test(panel))
    check('provider menu order is on-device model, Voyage, NVIDIA, your own server, then keywords only (the reranker list reads onnx, voyage, custom, local)', /PROVIDER_ORDER = \{ onnx: 0, voyage: 1, nvidia: 2, \[CUSTOM_PROVIDER\]: 3, \[KEYWORD_PROVIDER\]: 4 \}/.test(panel) && /\.sort\(\(a, b\) => \(PROVIDER_ORDER\[a\.id\] \?\? 9\) - \(PROVIDER_ORDER\[b\.id\] \?\? 9\)\)/.test(panel))
    check('the keyword-only provider is relabelled "Keywords only (no model)" unless the catalog already says keyword', /Keywords only \(no model\)/.test(panel) && /id === KEYWORD_PROVIDER && !\/keyword\/i\.test\(label \|\| ''\)/.test(panel))
    check('the Index says it is waiting for the model instead of showing an error', visible.includes("const INDEX_WAITING = 'Waiting for the model to finish loading.'") && /embNotReady \? INDEX_WAITING/.test(panel) && /status\?\.lastError && !embNotReady/.test(panel))
    check('no key field is ever asked for with an on-device or keyword provider (keys only come from hosted providers)', /const embKeyField = embHosted \?/.test(panel) && /const rerKeyField = rerHosted \?/.test(panel))
    check('Reset also clears pending switches and model notes', /setModelNotes\(\{\}\)/.test(panel) && /pendingUseRef\.current = \{\}/.test(panel))

    // The list component itself
    check('the card is titled "On-device models" and shows "N of M installed"', visibleHas(listVisible, 'On-device models') && /`\$\{counts\.installed\} of \$\{counts\.all\} installed`/.test(list))
    check('filter chips are a labelled radiogroup (SegmentedControl) with counts: All, Installed, Recommended', /<SegmentedControl/.test(list) && /ariaLabel=\{`Show \$\{word\} models`\}/.test(list) && /All \(\$\{counts\.all\}\)/.test(list) && /Installed \(\$\{counts\.installed\}\)/.test(list) && /Recommended \(\$\{counts\.recommended\}\)/.test(list))
    check('the search box is a named search field with the specified placeholder', /type="search"/.test(list) && /placeholder="Filter by name, size or language"/.test(list) && /aria-label=\{`Filter \$\{word\} models by name, size or language`\}/.test(list))
    check('the result count is announced politely, and the empty state reads "No models match"', /role="status" aria-live="polite">\s*\{`Showing \$\{shown\.length\} of \$\{counts\.all\} models`\}/.test(list) && /No models match/.test(list) && /Clear filters/.test(list))
    check('the list scrolls (max-height 420px), is keyboard reachable and named', /className="settings-model-scroll" tabIndex=\{0\} role="region" aria-label=\{`\$\{word\} model list`\}/.test(list) && /\.settings-model-scroll \{[^}]*max-height: 420px[^}]*overflow-y: auto/.test(modelCss))
    check('every row button is named after the model, with the visible word part of the name', ['Use ${label}', 'Test ${label}', 'Download ${label}', 'Remove ${label}', 'Try again to download ${label}', 'Yes, remove ${label}', 'No, keep ${label}', '${label} download'].every((n) => list.includes('`' + n + '`')) && list.includes('aria-label="Use No reranker"'))
    check('Remove is asked inline ("Remove? Yes / No"), never shown for the model in use or one that is not installed', /Remove\?/.test(list) && /installed && !inUse/.test(list) && /confirming/.test(list) && !/window\.confirm|confirm\(/.test(listVisible))
    check('Use is disabled for the model in use, while it downloads, and while Off', /disabled=\{inUse \|\| working \|\| !canUse\}/.test(list))
    check('Download, progress, loading, Remove and its confirm share one fixed-width slot (no layout jump)', /className="settings-model-slot"/.test(list) && /\.settings-model-slot \{[^}]*width: 11\.5rem/.test(modelCss))
    check('the progress bar is a real progressbar with min, max, now, text and the model name', /role="progressbar"/.test(list) && /aria-valuemin=\{0\}/.test(list) && /aria-valuemax=\{100\}/.test(list) && /aria-valuenow=\{known \? pct : undefined\}/.test(list) && /aria-valuetext=\{known \? `\$\{pct\}%` : 'Downloading'\}/.test(list))
    check('buttons are at least 24px tall and the list uses theme tokens only (no hex, rgb or hsl colours)', /\.settings-model-btn \{[^}]*min-height: 28px/.test(modelCss) && !/#[0-9a-fA-F]{3,8}\b/.test(modelCss) && !/rgba?\(|hsla?\(/.test(modelCss) && !/#[0-9a-fA-F]{3,8}\b/.test(listVisible))
    check('the model in use is marked by a bar and a tint as well as the "In use" badge (not colour alone)', /\.settings-model-row-active \{[^}]*inset 3px 0 0 var\(--accent-primary\)/.test(modelCss) && /kind: 'strong'/.test(S('modelList.js')))
    check('focus is kept on the row when a button vanishes or is disabled, and goes to "No" when the question opens', /rowRef\.current\?\.focus/.test(list) && /noRef\.current\?\.focus/.test(list))
    check('licence notes and the Large download warning are shown from the model data', /model\.licenseNote/.test(list) && /isLargeDownload\(model\)/.test(list) && /Large download\$\{size \? ` \(\$\{size\}\)` : ''\}\. It can take a few minutes on a slow connection\./.test(list))
    const secretTag = openingTags(panel, 'SecretKeyField')[0] || ''
    check('the key field stays usable while Off (so a key can be entered before enabling)', !!secretTag && !/disabled=/.test(secretTag))
    check('the Test buttons do not depend on Off', !/!enabled/.test(panel.slice(panel.indexOf('const testControl'), panel.indexOf('return (\n    <SettingsPage'))))
    check('each Test button is named after what it tests (visible word "Test" is part of the name)', /testControl\('embedding', 'Test embedding model'\)/.test(panel) && /testControl\('reranker', 'Test reranker'\)/.test(panel) && /aria-label=\{label\}/.test(panel))
    check('the reason text names the toggle', /const OFF_REASON = 'Turn on Find the right passages to change this\.'/.test(panel))

    // Key handling
    check('the key is entered in a labelled password field (SecretKeyField) and saved through saveKey', /onSave=\{saveVoyageKey\}/.test(panel) && /onSaveKey\?\.\('voyageKey', text\)/.test(panel))
    check('"Stored encrypted on this device" and the unsaved marker are shown', /Stored encrypted on this device\./.test(panel) && /className="settings-unsaved mt-2" role="status"/.test(panel) && /Unsaved changes/.test(panel))
    check('the key is shown once and the page says it serves both stages', /keySection === 'embedding' \? keyBlock : null/.test(panel) && /keySection === 'reranker' \? keyBlock : null/.test(panel) && /Used for both the embedding model and the reranker\./.test(panel))
    check('the saved key is never read back from the settings snapshot or logged', !/snap\??\.voyageKey/.test(panel) && !/console\./.test(panel) && /keySetMap\?\.voyageKey/.test(panel))
    check('NVIDIA reuses the chat key and links to AI Provider instead of asking again', /NVIDIA uses the same key as AI Provider\./.test(panel) && /onSelectTab\?\.\('ai', 'api-key'\)/.test(panel) && /Open AI Provider/.test(panel) && !/SecretKeyField[\s\S]{0,200}nvidiaKey/.test(panel))
    check('Test refuses to call out when the provider needs a key that is not saved', /keyMissing/.test(panel) && /friendlyRetrievalError\('missing key'\)/.test(panel))

    // Copy / errors / styling
    check('no raw error text can reach the screen (errors only render through friendlyRetrievalError, via plainError)', !/\{\s*(r|e|err|status)\??\.(error|message|lastError)\s*\}/.test(visible) && /const plainError = \(message, fallback\) => friendlyRetrievalError\(message, fallback\) \|\| fallback/.test(visible) && (visible.match(/plainError\(/g) || []).length >= 5 && !/(text|detail): (r|e|status)\??\.(error|message|lastError)\b/.test(visible))
    check('no dashes used as punctuation in the copy (the app strips them)', !/[—–]/.test(visible))
    check('no hard-coded colours or inline styles in the panel or the list (theme tokens only; the one inline style is the progress width)', !/#[0-9a-fA-F]{3,8}\b/.test(visible) && !/rgba?\(/.test(visible) && !/style=\{/.test(visible) && (stripComments(S('OnDeviceModelList.jsx')).match(/style=\{/g) || []).length === 1 && /style=\{known \? \{ width: `\$\{pct\}%` \} : undefined\}/.test(S('OnDeviceModelList.jsx')))
    check('no developer diagnostics in the UI (no JSON dumps, ids or stack text)', !/JSON\.stringify/.test(visible) && !/\.stack\b/.test(visible))
    const css = S('index.css')
    check('the in-page link style is 24px tall, theme-token coloured and relies on the shared focus ring', /\.settings-link-btn \{[^}]*min-height: 24px/.test(css) && /\.settings-link-btn \{[^}]*var\(--text-primary\)/.test(css) && !/\.settings-link-btn \{[^}]*#[0-9a-f]{3,6}/i.test(css))
    check('controls that have a short visible label carry the fuller accessible name', ['Embedding provider', 'Embedding model', 'Embedding dimensions', 'Reranker provider', 'Reranker model'].every((n) => panel.includes(`aria-label="${n}"`)))
    check('the Retrieval entry is not added to the legacy tab alias table (no behaviour change elsewhere)', !/retrieval/.test(read('renderer/settings/settingsTabs.js').match(/TAB_ALIASES = \{[\s\S]*?\}/)[0]))
  }

  // ── 5. Pure formatters ──────────────────────────────────────────────────────────────────────────
  {
    const f = await esm('settingsFormatters.js')
    check('pluralize', f.pluralize(1, 'passage', 'passages') === '1 passage' && f.pluralize(0, 'passage', 'passages') === '0 passages' && f.pluralize(86, 'passage', 'passages') === '86 passages')
    check('index sentence: all indexed', f.describeRetrievalIndex({ documents: 3, passages: 86, indexed: 86 }) === 'Indexed 86 passages from 3 documents.')
    check('index sentence: singular', f.describeRetrievalIndex({ documents: 1, passages: 1, indexed: true }) === 'Indexed 1 passage from 1 document.')
    check('index sentence: partly indexed says what is left', f.describeRetrievalIndex({ documents: 3, passages: 86, indexed: 61 }) === 'Indexed 61 passages from 3 documents. 25 passages are not indexed yet.')
    check('index sentence: nothing indexed yet', /^Indexed 0 passages from 2 documents\. 12 passages are not indexed yet\.$/.test(f.describeRetrievalIndex({ documents: 2, passages: 12, indexed: false })))
    check('index sentence: no documents', f.describeRetrievalIndex({ documents: 0, passages: 0, indexed: 0 }) === 'No documents to index yet.' && f.describeRetrievalIndex(null) === 'No documents to index yet.' && f.describeRetrievalIndex(undefined) === 'No documents to index yet.')
    check('index sentence: junk input never prints NaN or undefined', !/NaN|undefined|null/.test(f.describeRetrievalIndex({ documents: 'x', passages: 'y', indexed: {} })))
    check('method is humanized', f.describeRetrievalMethod('embeddings+rerank') === 'embeddings, reranker' && f.describeRetrievalMethod('keyword') === 'keyword ranking' && f.describeRetrievalMethod('embedding_rerank') === 'embeddings, reranker' && f.describeRetrievalMethod(null) === '')
    check('latency formatting', f.formatLatency(240) === '240 ms' && f.formatLatency(1234) === '1.2 s' && f.formatLatency(12000) === '12 s' && f.formatLatency(null) === '' && f.formatLatency(-1) === '' && f.formatLatency('abc') === '')

    const raw = [
      ['HTTP 401 Unauthorized: invalid api key (request id 7fa3)', 'The provider did not accept the key. Check it and try again.'],
      ['Voyage embeddings failed: HTTP 429 Too Many Requests', 'The provider is limiting requests right now. Try again in a moment.'],
      ['ETIMEDOUT connect 10.0.0.1:443', 'The provider took too long to answer. Try again.'],
      ['request timed out after 30000ms', 'The provider took too long to answer. Try again.'],
      ['getaddrinfo ENOTFOUND api.voyageai.com', 'Could not reach the provider. Check your internet connection.'],
      ['fetch failed', 'Could not reach the provider. Check your internet connection.'],
      ['HTTP 503 Service Unavailable', 'The provider had a problem on its side. Try again later.'],
      ['No API key configured for voyage', 'Add an API key first, then try again.'],
      ['model voyage-9 not found', 'The provider does not offer that model or size. Pick a different one.'],
      ['nothing to index', 'There are no documents to index yet. Add a resume or document first.'],
    ]
    for (const [input, expected] of raw) check(`friendly error: "${input.slice(0, 44)}"`, f.friendlyRetrievalError(input) === expected, f.friendlyRetrievalError(input))
    check('an unknown error becomes the fallback, never the raw text', f.friendlyRetrievalError('Error: ENOENT /x/y.js:12:3 at Object.<anonymous>', 'Try again.') === 'Try again.' && f.friendlyRetrievalError('') === '' && f.friendlyRetrievalError(null) === '')
    check('no friendly message contains a status code, id or file path', raw.every(([input]) => !/\d{3}|\/|\bat\b.*:\d+/.test(f.friendlyRetrievalError(input))))
    check('model size formatting', f.formatModelSize(35) === '35 MB' && f.formatModelSize(219.4) === '219 MB' && f.formatModelSize(1200) === '1.2 GB' && f.formatModelSize(null) === '' && f.formatModelSize(0) === '' && f.formatModelSize('x') === '')
    const st = f.describeModelState
    check('model state: missing reads "Not downloaded yet · 35 MB" and offers Download (size from the state or the catalog)', st({ state: 'missing', sizeMb: 35 }).text === 'Not downloaded yet · 35 MB' && st({ state: 'missing' }, 219).text === 'Not downloaded yet · 219 MB' && st({ state: 'missing' }).text === 'Not downloaded yet' && st({ state: 'missing' }).kind === 'missing')
    check('model state: downloading reads "Downloading 43%" with a clamped, rounded progress', st({ state: 'downloading', progress: 43 }).text === 'Downloading 43%' && st({ state: 'downloading', progress: 43.6 }).progress === 44 && st({ state: 'downloading', progress: 250 }).progress === 100 && st({ state: 'downloading', progress: -5 }).progress === 0 && st({ state: 'downloading' }).text === 'Downloading…' && st({ state: 'downloading' }).progress === null && st({ state: 'downloading', progress: 'x' }).progress === null)
    check('model state: loading, ready, checking and unavailable', st({ state: 'loading' }).text === 'Loading…' && st({ state: 'ready' }).text === 'Ready' && st(undefined).kind === 'checking' && st(undefined).text === 'Checking…' && st(null).kind === 'unknown' && st({}).kind === 'unknown' && st({ state: 'weird' }).kind === 'unknown' && st({ state: 'not-needed' }).kind === 'none')
    check('model state: a short user-safe error sentence is kept', st({ state: 'error', error: 'The download was interrupted. Check your internet connection and try again.' }).text === 'The download was interrupted. Check your internet connection and try again.' && st({ state: 'error', error: 'The download was interrupted. Check your internet connection and try again.' }).kind === 'error')
    check('model state: raw-looking errors are replaced, never shown', ['ENOTFOUND huggingface.co', 'Error: fetch failed at /app/lib/x.js:12:3', 'HTTP 404 https://huggingface.co/Xenova/x', 'x'.repeat(300), 'undefined', ''].every((e) => {
      const t = st({ state: 'error', error: e }).text
      return t && !/ENOTFOUND|https?:|\/app|\b404\b|Error:|undefined|x{50}/.test(t)
    }))
    check('model state: network and disk problems get specific plain sentences', f.friendlyModelError('getaddrinfo ENOTFOUND huggingface.co') === 'Could not download the model. Check your internet connection and try again.' && f.friendlyModelError('ENOSPC: no space left on device, write') === 'There is not enough disk space to download the model.')
    check('isModelNotReady: only a finished model is ready', ['missing', 'downloading', 'loading', 'error'].every((s) => f.isModelNotReady({ state: s })) && !f.isModelNotReady({ state: 'ready' }) && !f.isModelNotReady({ state: 'not-needed' }) && !f.isModelNotReady(null) && !f.isModelNotReady(undefined))
    // Model list helpers (renderer/settings/modelList.js)
    const ml = await esm('modelList.js')
    const M = (over) => ({ id: 'x/m', label: 'BGE Small (fast)', family: 'BGE', languages: 'English', license: 'MIT', tags: ['Fastest'], tier: 'small', params: '33M', sizeMb: 35, dimensions: [384], defaultDimensions: 384, recommended: true, ...over })
    const stat = { models: { embedding: { 'x/m': { state: 'downloading', progress: 43.4, downloaded: false }, 'x/r': { state: 'ready', downloaded: true, onDiskMb: 35 }, 'x/d': { state: 'missing', downloaded: true } } }, local: { embedding: { state: 'ready' } } }
    check('model state: reads the per-model entry, clamps progress, and trusts downloaded or ready for "installed"', ml.modelStateFor(stat, 'embedding', 'x/m').progress === 43 && ml.modelStateFor(stat, 'embedding', 'x/m').state === 'downloading' && !ml.isInstalledState(ml.modelStateFor(stat, 'embedding', 'x/m')) && ml.isInstalledState(ml.modelStateFor(stat, 'embedding', 'x/r')) && ml.isInstalledState(ml.modelStateFor(stat, 'embedding', 'x/d')) && ml.modelStateFor(stat, 'embedding', 'x/r').onDiskMb === 35)
    check('model state: the model in use falls back to status.local on an older backend; others are unknown, never installed', ml.modelStateFor({ local: { embedding: { state: 'ready' } } }, 'embedding', 'q', 'q').state === 'ready' && ml.modelStateFor({ local: { embedding: { state: 'ready' } } }, 'embedding', 'other', 'q').state === 'unknown' && !ml.isInstalledState(ml.modelStateFor(null, 'embedding', 'q', 'q')) && ml.modelStateFor({ local: { embedding: { state: 'not-needed' } } }, 'embedding', 'q', 'q').state === 'unknown')
    check('model state: busy detection for the poll covers downloading and loading in any stage', ml.anyModelBusy({ models: { reranker: { a: { state: 'loading' } } } }) && ml.anyModelBusy(stat) && !ml.anyModelBusy({ models: { embedding: { a: { state: 'ready' } } } }) && !ml.anyModelBusy(null) && !ml.anyModelBusy({}))
    check('meta line: "384-dim · 33M params · 35 MB · MIT · English", reranker has no dimension, missing parts are skipped', ml.modelMetaLine(M(), 'embedding') === '384-dim · 33M params · 35 MB · MIT · English' && ml.modelMetaLine(M(), 'reranker') === '33M params · 35 MB · MIT · English' && ml.modelMetaLine({ label: 'x' }, 'embedding') === '' && ml.modelMetaLine(M({ dimensions: [768, 512], defaultDimensions: 768, params: undefined }), 'embedding') === '768-dim · 35 MB · MIT · English')
    const bench = { top6: 90, hybridTop6: 96.7, mrr: 0.7, multilingualTop6: 50, queryMs: 5.1, ok: true }
    check('bench lines (embedding): the real pipeline score (hybridTop6, never the dense-only top6), speed, and non-English only when measured', JSON.stringify(ml.modelBenchLines(M({ bench }), 'embedding')) === JSON.stringify(['Right passage in the top 6: 97% on our 30-question test · 5 ms per question', 'Non-English questions: 50%']) && !ml.modelBenchLines(M({ bench }), 'embedding').join(' ').includes('90%') && ml.modelBenchLines(M({ bench: { ...bench, multilingualTop6: undefined } }), 'embedding').length === 1)
    check('bench lines (embedding): with no hybrid score only the speed is shown, never the dense-only number', JSON.stringify(ml.modelBenchLines(M({ bench: { top6: 90, queryMs: 5 } }), 'embedding')) === JSON.stringify(['About 5 ms per question']) && ml.modelBenchLines(M({ bench: { top6: 90 } }), 'embedding').length === 0)
    check('bench lines (reranker): top6 is the score after re-ranking, speed is per question for 12 passages, nothing else is claimed', JSON.stringify(ml.modelBenchLines(M({ bench: { top6: 100, baselineTop6: 96.7, queryMs: 211.5, ok: true } }), 'reranker')) === JSON.stringify(['Right passage in the top 6: 100% on our 30-question test · 212 ms per question, 12 passages']) && ml.modelBenchLines(M({ bench: { top6: 80, baselineTop6: 96.7, queryMs: 5.9 } }), 'reranker')[0].startsWith('Right passage in the top 6: 80%') && !/baseline|worse|better/i.test(ml.modelBenchLines(M({ bench: { top6: 80, baselineTop6: 96.7, queryMs: 5.9 } }), 'reranker').join(' ')))
    check('bench lines: none without a benchmark, with junk numbers, or when the benchmark failed', ml.modelBenchLines(M({ bench: null }), 'embedding').length === 0 && ml.modelBenchLines(M({ bench: { top6: 'x', hybridTop6: 'y', queryMs: null } }), 'embedding').length === 0 && ml.modelBenchLines(M({ bench: { hybridTop6: 99, queryMs: 5, ok: false } }), 'embedding').length === 0 && ml.modelBenchLines(undefined, 'embedding').length === 0)
    check('"No reranker" shows what the plain order scores, taken from the rerankers\' own baseline', ml.baselineBenchLine([M({ bench: null }), M({ bench: { top6: 100, baselineTop6: 96.7 } })]) === 'Right passage in the top 6: 97% on our 30-question test' && ml.baselineBenchLine([M({ bench: null })]) === '' && ml.baselineBenchLine(null) === '')
    check('licence names are shown the way people write them, and Gemma gets a gentle "Terms apply" (never a non-commercial warning)', ml.licenseLabel('mit') === 'MIT' && ml.licenseLabel('apache-2.0') === 'Apache-2.0' && ml.licenseLabel('gemma') === 'Gemma' && ml.licenseLabel('custom-x') === 'custom-x' && ml.licenseLabel(undefined) === '' && ml.modelBadges(M({ license: 'gemma' })).some((b) => b.text === 'Terms apply') && !ml.modelBadges(M({ license: 'mit' })).some((b) => b.text === 'Terms apply') && !/non-?commercial/i.test(S('modelList.js') + S('OnDeviceModelList.jsx') + S('RetrievalSettingsPanel.jsx')))
    check('size: an installed model shows its real size on disk, any other the download size', ml.modelMetaLine(M({ sizeMb: 24 }), 'embedding', { downloaded: true, state: 'missing', onDiskMb: 23.7 }) === '384-dim · 33M params · 24 MB · MIT · English' && ml.modelMetaLine(M({ sizeMb: 35 }), 'embedding', { downloaded: true, state: 'ready', onDiskMb: 34.7 }).includes('· 35 MB') && ml.modelMetaLine(M({ sizeMb: 111 }), 'embedding', { downloaded: false, state: 'missing', onDiskMb: 0 }).includes('· 111 MB') && ml.modelMetaLine(M({ sizeMb: 111 }), 'embedding', { downloaded: true, onDiskMb: 0 }).includes('· 111 MB'))
    check('installed means downloaded (even when the model is not loaded); "not downloaded" only when downloaded is false and state is missing', ml.isInstalledState({ state: 'missing', downloaded: true, onDiskMb: 23.7 }) && ml.isInstalledState({ state: 'ready', downloaded: true }) && ml.isInstalledState({ state: 'ready' }) && !ml.isInstalledState({ state: 'missing', downloaded: false }) && !ml.isInstalledState({ state: 'downloading', downloaded: false, progress: 43 }) && ml.modelStateFor({ models: { embedding: { m: { state: 'missing', progress: 0, downloaded: true, onDiskMb: 23.7 } } } }, 'embedding', 'm', null).downloaded === true && ml.countModels([{ id: 'a' }, { id: 'b' }], (m) => ml.isInstalledState(ml.modelStateFor({ models: { embedding: { a: { state: 'missing', downloaded: true }, b: { state: 'missing', downloaded: false } } } }, 'embedding', m.id, null))).installed === 1)
    check('badges: In use, Installed, Recommended, then tags; Large download is a warning line, not a badge', JSON.stringify(ml.modelBadges(M({ tags: ['Fastest', 'Large download'] }), { inUse: true, installed: true }).map((b) => b.text)) === JSON.stringify(['In use', 'Installed', 'Recommended', 'Fastest']) && ml.modelBadges(M({ recommended: false, tags: [] })).length === 0 && ml.isLargeDownload(M({ tier: 'large' })) && ml.isLargeDownload(M({ tags: ['Large download'] })) && !ml.isLargeDownload(M()))
    check('search: matches name, family, language, tag, licence and size text; every word must match', ml.modelMatchesQuery(M(), 'bge') && ml.modelMatchesQuery(M(), 'english') && ml.modelMatchesQuery(M(), 'mit') && ml.modelMatchesQuery(M(), 'fastest') && ml.modelMatchesQuery(M(), '35 MB') && ml.modelMatchesQuery(M(), 'bge english') && !ml.modelMatchesQuery(M(), 'bge multilingual') && ml.modelMatchesQuery(M(), '') && ml.modelMatchesQuery(M(), '   ') && ml.modelMatchesQuery(M({ languages: 'Multilingual' }), 'MULTILINGUAL'))
    check('search: a number matches a whole number only ("35" finds 35 MB, not 350 MB or 135 MB)', ml.modelMatchesQuery(M({ sizeMb: 35 }), '35') && !ml.modelMatchesQuery(M({ sizeMb: 350, params: '300M' }), '35') && !ml.modelMatchesQuery(M({ sizeMb: 135, params: '109M' }), '35') && ml.modelMatchesQuery(M({ sizeMb: 219 }), '219 mb') && !ml.modelMatchesQuery(M({ sizeMb: 35 }), '36 mb'))
    const set = [M({ id: 'a', label: 'A', recommended: true }), M({ id: 'b', label: 'B', recommended: false, languages: 'Multilingual' }), M({ id: 'c', label: 'C', recommended: true, languages: 'Multilingual' })]
    const inst = (m) => m.id !== 'b'
    check('filters: All, Installed and Recommended, combined with the search', ml.filterModels(set, 'all', '', inst).length === 3 && ml.filterModels(set, 'installed', '', inst).map((m) => m.id).join() === 'a,c' && ml.filterModels(set, 'recommended', '', inst).map((m) => m.id).join() === 'a,c' && ml.filterModels(set, 'all', 'multilingual', inst).map((m) => m.id).join() === 'b,c' && ml.filterModels(set, 'installed', 'multilingual', inst).map((m) => m.id).join() === 'c' && ml.filterModels(set, 'all', 'zzz', inst).length === 0 && ml.filterModels(null, 'all', '', inst).length === 0)
    check('chip counts cover the whole list and ignore the search', JSON.stringify(ml.countModels(set, inst)) === JSON.stringify({ all: 3, installed: 2, recommended: 2 }) && JSON.stringify(ml.countModels([], inst)) === JSON.stringify({ all: 0, installed: 0, recommended: 0 }))
    check('best for this PC: names the model and describes the machine; null when unknown', ml.bestForLine(set, 'c', { ramGb: 16, cpus: 8 }).label === 'C' && ml.bestForLine(set, 'c', { ramGb: 16, cpus: 8 }).hint === 'This PC has 16 GB memory and 8 processor cores.' && ml.bestForLine(set, 'c', null).hint === '' && ml.bestForLine(set, 'nope', { ramGb: 16 }) === null && ml.bestForLine(set, undefined, {}) === null)
    check('"No reranker" answers to its name and to "none" or "keyword" in the search box', ml.noRerankerMatches('') && ml.noRerankerMatches('no reranker') && ml.noRerankerMatches('none') && ml.noRerankerMatches('keyword') && !ml.noRerankerMatches('multilingual') && ml.NO_RERANKER_ROW.label === 'No reranker')
    check('an "unknown ... key" message is not mistaken for a missing key', f.friendlyRetrievalError('unknown api key format') !== 'Add an API key first, then try again.')
  }

  // ── 6. The real panel, rendered on the server ───────────────────────────────────────────────────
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
      // Inside node_modules so the bundle resolves react / react-dom / lucide-react like the app does (git-ignored).
      const cacheDir = path.join(root, 'node_modules', '.cache')
      fs.mkdirSync(cacheDir, { recursive: true })
      const out = path.join(cacheDir, `retrieval-panel-${process.pid}.cjs`)
      const listOut = path.join(cacheDir, `retrieval-list-${process.pid}.cjs`)
      esbuild.buildSync({
        entryPoints: [path.join(root, 'renderer', 'settings', 'RetrievalSettingsPanel.jsx')],
        bundle: true,
        platform: 'node',
        format: 'cjs',
        packages: 'external',
        outfile: out,
        loader: { '.jsx': 'jsx', '.js': 'jsx' },
        logLevel: 'silent',
      })
      const React = require('react')
      const { renderToStaticMarkup } = require('react-dom/server')
      const Panel = require(out).default
      const realError = console.error
      const render = (snap, keySetMap = {}) => {
        console.error = () => {} // useLayoutEffect notices are expected on the server
        try {
          return renderToStaticMarkup(
            React.createElement(Panel, { snap, keySetMap, onSaveKey: async () => true, onRetrievalChange: async () => true, onSelectTab: () => {} }),
          )
        } finally {
          console.error = realError
        }
      }
      const base = { retrievalEnabled: false, embeddingProvider: 'voyage', embeddingModel: 'voyage-4', embeddingDimensions: 1024, rerankerProvider: 'voyage', rerankerModel: 'rerank-2.5', retrievalFallbackLocal: true }
      const reasons = (html) => (html.match(/Turn on Find the right passages to change this\./g) || []).length

      const off = render(base)
      check('Off: page title, one Reset button and the toggle render', /<h2[^>]*>Retrieval<\/h2>/.test(off) && (off.match(/Reset to default/g) || []).length === 1 && /role="switch"[^>]*aria-checked="false"/.test(off))
      check('Off: the six dependent rows that exist before the catalog loads say why they are greyed', reasons(off) === 6, String(reasons(off)))
      check('Off: the hosted note is conditional, not a claim that text is being sent now', /Once Find the right passages is on, document text is sent to Voyage AI to index and rank it\./.test(off) && !/>Document text is sent to Voyage AI to index and rank it\.</.test(off))
      check('Off: the key field and both Test buttons are present and enabled', /type="password"/.test(off) && !/<input[^>]*type="password"[^>]*disabled/.test(off) && (off.match(/<button[^>]*>Test<\/button>/g) || []).length === 2 && !/<button[^>]*disabled[^>]*>Test<\/button>/.test(off))
      check('Off: loading state is shown (models and index)', /Loading models…/.test(off) && /Checking the index…/.test(off))
      check('Off: Re-index is disabled', /<button[^>]*disabled[^>]*>Re-index<\/button>/.test(off))

      const on = render({ ...base, retrievalEnabled: true }, { voyageKey: true })
      check('On: toggle reads on and no row is greyed', /role="switch"[^>]*aria-checked="true"/.test(on) && reasons(on) === 0)
      check('On: the hosted note says document text is sent to the provider, plainly', /Document text is sent to Voyage AI to index and rank it\./.test(on) && /Document text is sent to Voyage AI to rank the passages\./.test(on))
      check('On with a saved key: shows Saved, the encrypted-storage line and the shared-key line', />Saved</.test(on) && /Stored encrypted on this device\./.test(on) && /Used for both the embedding model and the reranker\./.test(on))
      check('On with a saved key: no "no key" warning', !/key is saved yet/.test(on))
      check('On without a key: says it ranks by keywords on this device until one is added', /No Voyage AI key is saved yet, so passages are ranked by keywords on this device until you add one\./.test(render({ ...base, retrievalEnabled: true }, {})))
      check('the key field is rendered once even though both stages use it', (on.match(/type="password"/g) || []).length === 1)

      const secret = 'pa-SUPER-SECRET-key-0123456789'
      const echoed = render({ ...base, retrievalEnabled: true, voyageKey: secret }, { voyageKey: true })
      check('the key is never echoed into the page (not in a value, placeholder or text)', !echoed.includes(secret) && !/<input[^>]*type="password"[^>]*value="[^"]+"/.test(echoed))

      const local = render({ ...base, retrievalEnabled: true, embeddingProvider: 'local', embeddingModel: 'keyword', rerankerProvider: 'local', rerankerModel: 'keyword' })
      check('Local: says nothing leaves the device, for both stages', (local.match(/Runs on this device\. Nothing is sent anywhere\./g) || []).length === 2 && !/Document text is sent to/.test(local))
      check('Local: no key field and no key warning', !/type="password"/.test(local) && !/key is saved yet/.test(local))
      check('Local: Test explains itself without mentioning a key', (local.match(/Checks that ranking works on this device\./g) || []).length === 2)

      const nvidia = render({ ...base, retrievalEnabled: true, embeddingProvider: 'nvidia', embeddingModel: 'x', rerankerProvider: 'nvidia', rerankerModel: 'y' }, { nvidiaKey: true })
      check('NVIDIA: reuses the chat key (hint + link), asks for no key of its own', /NVIDIA uses the same key as AI Provider\./.test(nvidia) && /Open AI Provider/.test(nvidia) && !/type="password"/.test(nvidia))
      check('NVIDIA: the hosted note names NVIDIA NIM', /Document text is sent to NVIDIA NIM to index and rank it\./.test(nvidia))
      check('NVIDIA without a saved key: warns once and points to AI Provider', (render({ ...base, retrievalEnabled: true, embeddingProvider: 'nvidia', rerankerProvider: 'nvidia' }, {}).match(/No NVIDIA key is saved yet\./g) || []).length === 1)

      const mixed = render({ ...base, retrievalEnabled: true, embeddingProvider: 'local', embeddingModel: 'keyword' }, { voyageKey: false })
      check('Embeddings local + reranker Voyage: the key field moves to the Reranker section and is not claimed as shared', (mixed.match(/type="password"/g) || []).length === 1 && mixed.indexOf('type="password"') > mixed.indexOf('>Reranker<') && !/Used for both/.test(mixed))

      // The shipped defaults: an on-device AI model for embeddings, keywords only for the reranker.
      const fmt = await esm('settingsFormatters.js')
      const deviceBase = { retrievalEnabled: false, embeddingProvider: 'onnx', embeddingModel: 'Xenova/bge-small-en-v1.5', embeddingDimensions: 384, rerankerProvider: 'local', rerankerModel: 'bm25', retrievalFallbackLocal: true }
      const dev = render(deviceBase)
      check('Defaults: no key field, no key warning and no "document text is sent" claim anywhere', !/type="password"/.test(dev) && !/key is saved yet/.test(dev) && !/Document text is sent to/.test(dev) && !/Once Find the right passages is on, document text/.test(dev))
      check('Defaults: the embedding section says plainly it runs on this device and downloads once from Hugging Face', (dev.match(/Runs on this device\. Downloaded once from Hugging Face; nothing you write is sent anywhere\./g) || []).length === 1)
      check('Defaults: the keywords-only reranker says nothing is sent and has no Model row; there is no old status row any more', /Runs on this device\. Nothing is sent anywhere\./.test(dev) && (dev.match(/>Model status</g) || []).length === 0 && (dev.match(/>Model</g) || []).length === 1)
      check('Defaults: while the catalog loads a plain Model row stands in for the list (no list yet, no raw model id)', />Model</.test(dev) && !/settings-model-card/.test(dev) && !/Xenova\//.test(dev))
      check('Defaults: the reranker provider row says it is optional', /Optional\. The embedding model already finds the right passages; a reranker re-orders them and adds a short delay\./.test(dev))
      check('Defaults: Test hints say the first run may take longer for the model, and plain ranking for keywords', /Runs a small sample on this device\. The first run may take longer while the model loads\./.test(dev) && /Checks that ranking works on this device\./.test(dev))
      check('Defaults: five dependent rows are greyed with a reason while Off (no Dimensions row for a one-size model, no reranker Model row)', reasons(dev) === 5, String(reasons(dev)))
      check('Defaults: the Index says it is checking, then (with the model not ready) is never an error', /Checking the index…/.test(dev))

      const devOn = render({ ...deviceBase, retrievalEnabled: true, rerankerProvider: 'onnx', rerankerModel: 'Xenova/ms-marco-MiniLM-L-6-v2' })
      check('On-device reranker: the on-device sentence is shown for both stages and no key is asked for', (devOn.match(/Downloaded once from Hugging Face/g) || []).length === 2 && !/type="password"/.test(devOn))

      // The on-device model list, rendered with a small realistic catalog and every state.
      esbuild.buildSync({
        entryPoints: [path.join(root, 'renderer', 'settings', 'OnDeviceModelList.jsx')],
        bundle: true,
        platform: 'node',
        format: 'cjs',
        packages: 'external',
        outfile: listOut,
        loader: { '.jsx': 'jsx', '.js': 'jsx' },
        logLevel: 'silent',
      })
      const List = require(listOut).default
      const fixture = [
        { id: 'a/bge-small', label: 'BGE Small (fast)', summary: 'Quick and light, a good first choice for English text.', family: 'BGE', params: '33M', sizeMb: 35, dimensions: [384], defaultDimensions: 384, languages: 'English', license: 'mit', licenseNote: 'MIT license. Free to use commercially.', commercialUse: true, tags: ['Fastest'], tier: 'small', recommended: true, bench: { top6: 90, hybridTop6: 97, mrr: 0.91, queryMs: 5, ok: true } },
        { id: 'a/minilm', label: 'MiniLM L6 (smallest)', summary: 'The smallest download.', family: 'MiniLM', params: '22M', sizeMb: 24, dimensions: [384], defaultDimensions: 384, languages: 'English', license: 'Apache-2.0', tags: ['Smallest'], tier: 'tiny', recommended: false, bench: null },
        { id: 'a/gemma', label: 'EmbeddingGemma (best quality, Google)', summary: 'Best matching, but a large download.', family: 'Gemma', params: '300M', sizeMb: 219, dimensions: [768, 512, 256], defaultDimensions: 768, languages: 'Multilingual', license: 'gemma', licenseNote: 'Use is governed by the Gemma terms.', commercialUse: true, tags: ['Most accurate', 'Multilingual', 'Large download'], tier: 'large', recommended: false, bench: { top6: 95, hybridTop6: 99, queryMs: 40, multilingualTop6: 83, ok: true } },
        { id: 'a/e5', label: 'Multilingual E5 Small', summary: 'Handles many languages.', family: 'E5', params: '118M', sizeMb: 118, dimensions: [384], defaultDimensions: 384, languages: 'Multilingual', license: 'MIT', tags: ['Multilingual'], tier: 'medium', recommended: true, bench: null },
      ]
      const listStatus = {
        models: { embedding: { 'a/bge-small': { state: 'ready', downloaded: true, onDiskMb: 35 }, 'a/minilm': { state: 'downloading', progress: 43, downloaded: false }, 'a/gemma': { state: 'missing', downloaded: false }, 'a/e5': { state: 'missing', progress: 0, downloaded: true, onDiskMb: 117.2 } } },
        system: { ramGb: 16, cpus: 8 },
        bestFor: { embedding: 'a/bge-small' },
      }
      const renderList = (props) => {
        console.error = () => {}
        try {
          return renderToStaticMarkup(React.createElement(List, { stage: 'embedding', models: fixture, activeId: 'a/bge-small', status: listStatus, canUse: true, onUse() {}, onDownload() {}, onTest() {}, onRemove() {}, ...props }))
        } finally {
          console.error = realError
        }
      }
      const rowOf = (html, id) => (html.match(new RegExp(`<li[^>]*data-model-id="${id.replace(/[/.]/g, (c) => `\\${c}`)}"[\\s\\S]*?</li>`)) || [''])[0]
      const lst = renderList({})
      check('list: titled On-device models with "2 of 4 installed"', />On-device models</.test(lst) && />2 of 4 installed</.test(lst))
      check('list: "Best for this PC" names the model and the machine', /Best for this PC: <strong>BGE Small \(fast\)<\/strong>/.test(lst) && /This PC has 16 GB memory and 8 processor cores\./.test(lst))
      check('list: the embedding card says switching re-indexes; the reranker card does not', /Switching re-indexes your documents, takes a moment\./.test(lst) && !/Switching re-indexes/.test(renderList({ stage: 'reranker', status: { models: { reranker: {} } } })))
      check('list: filter chips are a radiogroup with counts', /role="radiogroup" aria-label="Show embedding models"/.test(lst) && />All \(4\)</.test(lst) && />Installed \(2\)</.test(lst) && />Recommended \(2\)</.test(lst))
      check('list: search field, result count and a focusable named scroll region', /<input[^>]*type="search"[^>]*placeholder="Filter by name, size or language"/.test(lst) && />Showing 4 of 4 models</.test(lst) && /role="region"[^>]*aria-label="embedding model list"/.test(lst) && /class="settings-model-scroll" tabindex="0"/.test(lst))
      const bge = rowOf(lst, 'a/bge-small')
      check('row in use: badges In use, Installed, Recommended and its tag; meta line; measured line', />In use</.test(bge) && />Installed</.test(bge) && />Recommended</.test(bge) && />Fastest</.test(bge) && />384-dim · 33M params · 35 MB · MIT · English</.test(bge) && />Right passage in the top 6: 97% on our 30-question test · 5 ms per question</.test(bge) && !/90%/.test(bge) && />MIT license\. Free to use commercially\.</.test(bge) && !/Terms apply/.test(bge))
      check('row in use: Use is disabled, Test is enabled, and there is no Remove or Download', /<button[^>]*aria-label="Use BGE Small \(fast\)"[^>]*disabled=""/.test(bge) || /<button[^>]*disabled=""[^>]*aria-label="Use BGE Small \(fast\)"/.test(bge))
      check('row in use: Test enabled, no Remove, no Download', /aria-label="Test BGE Small \(fast\)"/.test(bge) && !/<button[^>]*disabled=""[^>]*aria-label="Test BGE Small/.test(bge) && !/aria-label="Remove BGE Small/.test(bge) && !/aria-label="Download BGE Small/.test(bge))
      check('row in use has the active marker class', /settings-model-row settings-model-row-active/.test(bge))
      const mini = rowOf(lst, 'a/minilm')
      check('row downloading: a progressbar named after the model with 43%, Use and Test disabled, no Download', /role="progressbar"[^>]*aria-label="MiniLM L6 \(smallest\) download"/.test(mini) && /aria-valuenow="43"/.test(mini) && /style="width:43%"/.test(mini) && />43%</.test(mini) && /disabled=""[^>]*aria-label="Use MiniLM L6/.test(mini) && /disabled=""[^>]*aria-label="Test MiniLM L6/.test(mini) && !/aria-label="Download MiniLM/.test(mini) && !/Right passage/.test(mini))
      const gem = rowOf(lst, 'a/gemma')
      check('row not installed: a Download button named after the model; Use enabled; Test disabled; no Remove', /aria-label="Download EmbeddingGemma \(best quality, Google\)"[^>]*>Download</.test(gem) && !/disabled=""[^>]*aria-label="Use EmbeddingGemma/.test(gem) && /disabled=""[^>]*aria-label="Test EmbeddingGemma/.test(gem) && !/aria-label="Remove EmbeddingGemma/.test(gem))
      check('row large and multilingual: warning with the size, licence note, non-English line, and no "Large download" badge', />Large download \(219 MB\)\. It can take a few minutes on a slow connection\.</.test(gem) && />Use is governed by the Gemma terms\.</.test(gem) && />Non-English questions: 83%</.test(gem) && !/settings-model-badge[^>]*>Large download</.test(gem) && />Multilingual</.test(gem) && />Most accurate</.test(gem))
      const e5 = rowOf(lst, 'a/e5')
      check('row installed, not in use: Use and Test enabled, Remove offered, Installed badge', />Installed</.test(e5) && /aria-label="Remove Multilingual E5 Small"[^>]*>Remove</.test(e5) && !/disabled=""[^>]*aria-label="Use Multilingual E5/.test(e5) && !/disabled=""[^>]*aria-label="Test Multilingual E5/.test(e5) && !/>In use</.test(e5))
      check('row on disk but not loaded (downloaded, state "missing"): Installed badge, real size, Use, Test and Remove all available, not "In use"', />Installed</.test(e5) && />384-dim · 118M params · 117 MB · MIT · Multilingual</.test(e5) && !/Download</.test(e5) && !/>Not downloaded</.test(e5) && !/>In use</.test(e5) && !/disabled=""[^>]*aria-label="(Use|Test) Multilingual E5/.test(e5) && /aria-label="Remove Multilingual E5 Small"/.test(e5))
      check('"In use" is shown for the active model only, and "N of M installed" counts models on disk even when not loaded', (lst.match(/>In use</g) || []).length === 1 && />In use</.test(bge) && />2 of 4 installed</.test(lst) && />Installed \(2\)</.test(lst))
      check('Gemma shows a gentle "Terms apply" and its licence note, and no non-commercial warning; the MIT model shows no Terms apply', />Terms apply</.test(gem) && /· Gemma ·/.test(gem) && />Use is governed by the Gemma terms\.</.test(gem) && !/non-?commercial/i.test(lst) && (lst.match(/>Terms apply</g) || []).length === 1)
      const gemInstalled = renderList({ status: { models: { embedding: { 'a/gemma': { state: 'missing', downloaded: true, onDiskMb: 217.5 } } } } })
      check('the Large download warning is about the download, so an installed large model no longer shows it', !/Large download/.test(rowOf(gemInstalled, 'a/gemma')) && /aria-label="Remove EmbeddingGemma/.test(rowOf(gemInstalled, 'a/gemma')) && /768-dim · 300M params · 218 MB/.test(rowOf(gemInstalled, 'a/gemma')))
      check('the list says its scores are from our own small test', />Scores come from our own small 30-question test, so treat them as a guide\.</.test(lst))
      const rerBase = renderList({ stage: 'reranker', allowNone: true, noneActive: true, activeId: null, models: [{ ...fixture[0], bench: { top6: 100, baselineTop6: 96.7, queryMs: 211.5, ok: true } }], status: { models: { reranker: {} } } })
      check('reranker list: "No reranker" shows the plain-order score, the model row shows its own score "per question, 12 passages"', />Right passage in the top 6: 97% on our 30-question test</.test(rowOf(rerBase, '__none__')) && />Right passage in the top 6: 100% on our 30-question test · 212 ms per question, 12 passages</.test(rowOf(rerBase, 'a/bge-small')))
      const mlib = await esm('modelList.js')
      let realCatalog = null
      try {
        realCatalog = require('../lib/retrieval/catalog.cjs').getCatalog()
      } catch {
        /* the backend catalog is optional for this test */
      }
      if (realCatalog) {
        const onnx = (list) => (list.find((p) => p.id === 'onnx') || { models: [] }).models
        const realEmb = onnx(realCatalog.embeddingProviders)
        const realRer = onnx(realCatalog.rerankerProviders)
        const realList = renderList({ models: realEmb, status: { models: { embedding: {} } }, activeId: realEmb[0] && realEmb[0].id })
        const realRerList = renderList({ stage: 'reranker', allowNone: true, models: realRer, status: { models: { reranker: {} } }, activeId: null, noneActive: true })
        check('real backend catalog: every on-device model renders a row, with no NaN, undefined or [object Object]', realEmb.length >= 12 && realRer.length >= 9 && (realList.match(/data-model-id=/g) || []).length === realEmb.length && (realRerList.match(/data-model-id=/g) || []).length === realRer.length + 1 && !/NaN|undefined|\[object/.test(realList + realRerList), `${realEmb.length}/${realRer.length}`)
        check('real backend catalog: embedding rows show the hybrid score and reranker rows the after-re-ranking score', realEmb.filter((m) => m.bench && m.bench.ok !== false && Number.isFinite(Number(m.bench.hybridTop6))).every((m) => rowOf(realList, m.id).includes(`${Math.round(m.bench.hybridTop6)}% on our 30-question test`)) && realRer.filter((m) => m.bench && m.bench.ok !== false && Number.isFinite(Number(m.bench.top6))).every((m) => rowOf(realRerList, m.id).includes(`${Math.round(m.bench.top6)}% on our 30-question test`) && rowOf(realRerList, m.id).includes('per question, 12 passages')))
        check('real backend catalog: licence names are readable and only Gemma carries "Terms apply"', realEmb.concat(realRer).every((m) => !/ mit | apache-2\.0 /.test(` ${mlib.modelMetaLine(m, 'embedding')} `)) && realEmb.filter((m) => /gemma/i.test(m.license)).length >= 1 && (realList.match(/>Terms apply</g) || []).length === realEmb.filter((m) => /^gemma$/i.test(m.license)).length && !/non-?commercial/i.test(realList + realRerList))
        check('real backend catalog: the "No reranker" row sits first and shows the plain-order score from the rerankers\' baseline', realRerList.indexOf('data-model-id="__none__"') < realRerList.indexOf(`data-model-id="${realRer[0].id}"`) && />Right passage in the top 6: \d+% on our 30-question test</.test(rowOf(realRerList, '__none__')))
      } else {
        check('real backend catalog unavailable: skipped', true)
      }
      check('list: while Find the right passages is Off every Use is disabled and the reason is shown', (renderList({ canUse: false }).match(/disabled=""[^>]*aria-label="Use /g) || []).length === 4 && /Turn on Find the right passages to switch models\./.test(renderList({ canUse: false })))
      const failedList = renderList({ status: { models: { embedding: { 'a/gemma': { state: 'error', downloaded: false } } } }, notes: { 'a/gemma': { tone: 'error', text: 'The download was interrupted. Check your internet connection and try again.' } } })
      check('row failed download: Try again, the friendly sentence beside the buttons, nothing raw', /aria-label="Try again to download EmbeddingGemma[^"]*"[^>]*>Try again</.test(rowOf(failedList, 'a/gemma')) && /settings-model-result settings-model-result-error">The download was interrupted/.test(rowOf(failedList, 'a/gemma')))
      const noteFail = renderList({ notes: { 'a/gemma': { tone: 'error', kind: 'download', text: 'The download was interrupted. Check your internet connection and try again.' } } })
      check('row whose last Download failed (state back to missing) offers Try again, while a failed Test on an installed model does not', /aria-label="Try again to download EmbeddingGemma[^"]*"[^>]*>Try again</.test(rowOf(noteFail, 'a/gemma')) && !/aria-label="Download EmbeddingGemma/.test(rowOf(noteFail, 'a/gemma')) && !/Try again/.test(rowOf(renderList({ notes: { 'a/e5': { tone: 'error', text: 'The test did not pass. Check the model and try again.' } } }), 'a/e5')) && /aria-label="Remove Multilingual E5 Small"/.test(rowOf(renderList({ notes: { 'a/e5': { tone: 'error', text: 'The test did not pass. Check the model and try again.' } } }), 'a/e5')))
      check('row with a test result shows it inline; a removal in progress shows "Removing…"', /settings-model-result">Working · 12 ms</.test(rowOf(renderList({ notes: { 'a/e5': { tone: 'ok', text: 'Working · 12 ms' } } }), 'a/e5')) && />Removing…</.test(rowOf(renderList({ busy: { 'a/e5': 'remove' } }), 'a/e5')))
      check('a switch waiting on a download says so', /Will switch to this model when it is ready\./.test(rowOf(renderList({ pendingUseId: 'a/gemma' }), 'a/gemma')))
      check('loading shows "Loading…" in the slot with no button', />Loading…</.test(rowOf(renderList({ status: { models: { embedding: { 'a/gemma': { state: 'loading', downloaded: true } } } } }), 'a/gemma')) && !/aria-label="(Download|Remove) EmbeddingGemma/.test(rowOf(renderList({ status: { models: { embedding: { 'a/gemma': { state: 'loading', downloaded: true } } } } }), 'a/gemma')))
      const rer = renderList({ stage: 'reranker', allowNone: true, noneActive: true, activeId: null, status: { models: { reranker: {} } } })
      check('reranker list: "No reranker" is the first row, can be In use, and has only a Use button', rer.indexOf('data-model-id="__none__"') > 0 && rer.indexOf('data-model-id="__none__"') < rer.indexOf('data-model-id="a/bge-small"') && /No reranker/.test(rowOf(rer, '__none__')) && />In use</.test(rowOf(rer, '__none__')) && /disabled=""[^>]*aria-label="Use No reranker"/.test(rowOf(rer, '__none__')) && !/aria-label="(Test|Download|Remove)/.test(rowOf(rer, '__none__')))
      check('reranker list: "No reranker" can be chosen when another model is in use', !/disabled=""[^>]*aria-label="Use No reranker"/.test(rowOf(renderList({ stage: 'reranker', allowNone: true, noneActive: false, activeId: 'a/bge-small', status: { models: { reranker: {} } } }), '__none__')))
      check('list: with no status at all (older backend) the model in use still shows its state and others offer Download', />Download</.test(renderList({ status: null })) && !/Remove/.test(renderList({ status: null })))
      check('list: every button, input and region has a name', [lst, failedList, rer].every((h) => {
        const buttons = [...h.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)]
        return buttons.every((m) => /aria-label="[^"]+"/.test(m[1]) || m[2].replace(/<[^>]*>/g, '').trim()) && /aria-label="[^"]+"/.test(h.match(/<input\b[^>]*>/)[0])
      }))

      // every visible control has a name
      const names = (html) => {
        const bad = []
        for (const m of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
          const text = m[2].replace(/<[^>]*>/g, '').trim()
          if (!text && !/aria-label="[^"]+"|aria-labelledby="[^"]+"/.test(m[1])) bad.push(m[0].slice(0, 80))
        }
        for (const m of html.matchAll(/<input\b([^>]*)>/g)) {
          const id = (m[1].match(/\bid="([^"]+)"/) || [])[1]
          const labelled = /aria-label="[^"]+"|aria-labelledby="[^"]+"/.test(m[1]) || (id && html.includes(`for="${id}"`))
          if (!labelled) bad.push(m[0].slice(0, 80))
        }
        return bad
      }
      check('Off, On, Local, on-device defaults and the model list in every state: every button and input has a text label, aria-label, aria-labelledby or <label for>', [off, on, local, dev, devOn, lst, failedList, rer].every((h) => names(h).length === 0), names(off).concat(names(on), names(dev), names(lst), names(failedList), names(rer)).join(' | '))

      try {
        fs.unlinkSync(out)
        fs.unlinkSync(listOut)
      } catch {
        /* temp file */
      }
    }
  }

  // ── 6. The custom rerank server ("Your own rerank server") ──────────────────────────────────────
  {
    const card = S('CustomRerankerCard.jsx')
    const cardVisible = stripComments(card)
    const ui = await esm('customRerankerUi.js')
    const consts = await esm('settingsConstants.js')
    const { SETTINGS_REGISTRY, searchSettings } = await esm('settingsRegistry.js')
    const tabs = await esm('settingsTabs.js')
    const labels = Object.fromEntries(tabs.SETTINGS_TAB_DEFS.map((t) => [t.id, t.label]))
    const crm = require('../lib/retrieval/customReranker.cjs')
    const retrieval = require('../lib/retrieval/index.cjs')
    const { USER_MESSAGES } = require('../lib/retrieval/http.cjs')
    const css = read('renderer/settings/index.css')

    // wiring
    check('the panel renders the card for the custom provider only, in a padded slot that carries the page anchor', /import CustomRerankerCard from '\.\/CustomRerankerCard'/.test(panel) && /rerKind === 'custom' \? \(/.test(panel) && /className="rerank-slot" data-settings-anchor="custom-reranker"/.test(panel) && (panel.match(/<CustomRerankerCard\b/g) || []).length === 1)
    check('providers: custom is its own kind (not hosted, not keyword), listed between NVIDIA and keywords, with its catalog name as the fallback', /if \(id === CUSTOM_PROVIDER \|\| provider\?\.custom === true\) return 'custom'/.test(panel) && /Custom server \(TEI, Infinity, LM Studio\.\.\.\)/.test(panel))
    check('for the custom provider the page shows no Model row, no keywords/hosted note and no second Test row (the card has its own)', /rerKind !== 'keyword' && rerKind !== 'custom' && !showRerList/.test(panel) && /providerNote\(rerKind, providerLabel\(rerProvider, rerProviderId\), 'rank the passages'\)/.test(panel) && /\{rerKind !== 'custom' \? \(\s*<>\s*<SettingsRow label="Test reranker"/.test(panel))
    check('the card is given the saved values, the key presence (never the key), the status and the handlers', /url=\{customUrl\}/.test(panel) && /model=\{customModel\}/.test(panel) && /format=\{customFormat\}/.test(panel) && /keySaved=\{customKeySaved\}/.test(panel) && /custom=\{status\?\.custom\}/.test(panel) && /onSaveKey=\{saveCustomKey\}/.test(panel) && /onTest=\{\(\) => void runCustomTest\(\)\}/.test(panel) && /const customKeySaved = !!keySetMap\?\.customRerankerKey/.test(panel) && !/snap\??\.customRerankerKey/.test(panel + card))
    check('the status is read again when the saved address, format or key changes', /customUrl,\s*customFormat,\s*customKeySaved,?\s*\]\)/.test(panel))
    check('the Test button tests the SAVED server: retrieval:test with the reranker stage only, shown through describeServerTest', /invoke\('retrieval:test', \{ stage: 'reranker' \}\)/.test(panel) && /setCustomTest\(describeServerTest\(r\)\)/.test(panel) && /if \(customTest\?\.state === 'testing'\) return/.test(panel))
    check('a changed setting or key makes an earlier Test result stale; Reset clears it too', /const changeCustom = async[\s\S]{0,200}if \(ok\) setCustomTest\(null\)/.test(panel) && /const saveCustomKey[\s\S]{0,260}setCustomTest\(null\)/.test(panel) && /setTests\(\{\}\)\s*setCustomTest\(null\)/.test(panel))
    check('the key is saved through the shared saveKey path as customRerankerKey; the other three values through the page handler', /onSaveKey\?\.\('customRerankerKey', text\)/.test(panel) && /onChange\('customRerankerUrl', text\)/.test(card) && /onChange\('customRerankerModel', text\)/.test(card) && /onChange\('customRerankerFormat', normalizeFormat\(id\)\)/.test(card))
    check('SETTINGS_DEFAULTS carries the three custom defaults and the card\'s helper agrees', consts.SETTINGS_DEFAULTS.customRerankerUrl === '' && consts.SETTINGS_DEFAULTS.customRerankerModel === '' && consts.SETTINGS_DEFAULTS.customRerankerFormat === 'auto' && JSON.stringify(ui.CUSTOM_DEFAULTS) === JSON.stringify({ customRerankerUrl: '', customRerankerModel: '', customRerankerFormat: 'auto' }))
    check('Reset leaves the saved custom key alone and says so ("Your saved keys")', /Your saved keys and documents are not touched\./.test(panel) && ![...(panel.match(/export const RETRIEVAL_RESET_KEYS = \[([\s\S]*?)\]/) || ['', ''])[1].matchAll(/'(\w+)'/g)].map((m) => m[1]).some((k) => /Key$/.test(k)))

    // search + privacy
    const entry = SETTINGS_REGISTRY.find((e) => e.tab === 'retrieval' && e.section === 'custom-reranker')
    check('search: a "Custom reranker server" entry that opens the provider row when the card is not on screen', !!entry && entry.label === 'Custom reranker server' && entry.via === 'reranker-provider' && /data-settings-anchor="custom-reranker"/.test(panel))
    for (const q of ['custom reranker', 'rerank server', 'tei', 'infinity', 'lm studio', 'server address', 'self hosted']) {
      check(`searching "${q}" shows the Retrieval result`, searchSettings(q, { tabLabels: labels, limit: 8 }).some((e) => e.tab === 'retrieval' && e.section === 'custom-reranker'))
    }
    check('privacy: with a custom reranker server the question and passages are sent to the address you enter', read('renderer/settings/PrivacySettingsPanel.jsx').includes('With a custom reranker server, the question and the best-matching passages are sent to the address you enter.'))

    // CSS
    const cssBlock = css.slice(css.indexOf('/* ── Custom rerank server card'), css.indexOf('/* ── Automatic sending (Connectors tab)')).replace(/\r?\n/g, ' ')
    const stripped = cssBlock.replace(/rgb\(var\(--[a-z-]+\) \/ [0-9.]+\)/g, '')
    check('card CSS: theme tokens only (the tints come from --warning-rgb and --danger-rgb), fields use the stronger border token, the slot pads itself', cssBlock.length > 1500 && !/#[0-9a-fA-F]{3,8}\b/.test(stripped) && !/rgba?\(|hsla?\(/.test(stripped) && /\.rerank-card \.input-shadow,[^{]*\{[^}]*--control-border-hover/.test(cssBlock) && /\.rerank-slot \{[^}]*padding-top: 12px/.test(cssBlock) && /\.rerank-where-warn \{[^}]*--warning-rgb/.test(cssBlock) && !/\.rerank-slot \{[^}]*margin-top/.test(cssBlock))

    // ── the pure helper against the service ─────────────────────────────────────────────────────────
    const addresses = [
      'http://localhost:8080', 'http://localhost', 'https://localhost:8443/', 'http://LOCALHOST:8080', 'http://foo.localhost:3000', 'http://127.0.0.1:8080', 'http://127.1.2.3', 'http://[::1]:8080', 'http://[::ffff:127.0.0.1]:8080',
      'http://192.168.1.20:8080', 'http://192.168.1.20:8080/v1/rerank', 'http://10.0.0.5', 'http://172.16.0.9', 'http://172.31.255.1', 'http://172.32.0.1', 'http://172.15.0.1', 'http://169.254.10.10', 'http://[fe80::1]:8080', 'http://[fd12:3456::1]', 'http://[fc00::1]',
      'http://gpu-box:8080', 'http://nas.local:8080', 'http://rerank.lan', 'http://svc.internal', 'http://nas.local.', 'http://gpu-box.:8080',
      'https://rerank.example.com', 'https://rerank.example.com/v1/rerank', 'https://rerank.example.com/api/', 'https://8.8.8.8/rerank', 'https://[2001:db8::1]/rerank',
      'http://rerank.example.com', 'http://8.8.8.8:8080', 'http://[2001:db8::1]:8080', 'http://example.com:8080/rerank',
      'https://user:pass@rerank.example.com', 'http://user@localhost:8080', 'https://rerank.example.com?key=abc', 'https://rerank.example.com/rerank#top', 'http://localhost:8080/?x=1', 'http://api.example.com?x=1',
      'ftp://rerank.example.com', 'file:///C:/x', 'localhost:8080', 'rerank.example.com', 'javascript:alert(1)', 'http://', 'https:///', 'http://:8080', '://', 'not a url', '', '   ', '  http://localhost:8080  ', 'http://local host', 'http://[::1', 'http://1.2.3.4.5', 'http://999.1.1.1', 'HTTP://LOCALHOST', 'https://xn--bcher-kva.example/rerank',
    ]
    const diffs = []
    for (const a of addresses) {
      const real = crm.normalizeRerankEndpoint(a)
      const mine = ui.classifyServerAddress(a)
      const same = real.ok === mine.ok && (real.ok || real.error === mine.error) && (real.scope ?? null) === (mine.scope ?? null) && (real.host ?? null) === (mine.host ?? null)
      if (!same) diffs.push(`${JSON.stringify(a)}: service ${JSON.stringify({ ok: real.ok, error: real.error, scope: real.scope, host: real.host })} vs card ${JSON.stringify(mine)}`)
    }
    check(`the card's address check agrees with the service on ${addresses.length} addresses (ok, sentence, scope and host)`, diffs.length === 0, diffs.slice(0, 3).join(' | '))
    check('the sentences are the service\'s own, word for word', JSON.stringify(ui.ADDRESS_PROBLEMS) === JSON.stringify(crm.PROBLEMS) && JSON.stringify(ui.SCOPES) === JSON.stringify(crm.SCOPES))
    check('the formats are the service\'s three, "auto" first, with the specified names', JSON.stringify(ui.FORMAT_OPTIONS.map((o) => o.id)) === JSON.stringify(crm.FORMATS) && ui.FORMAT_OPTIONS.map((o) => o.label).join('|') === 'Auto (recommended)|Cohere style (Jina, Infinity)|TEI (Hugging Face)' && ui.normalizeFormat('TEI') === 'tei' && ui.normalizeFormat('nope') === 'auto' && ui.normalizeFormat(undefined) === 'auto')
    const w = (u) => ui.describeWhere(u)
    check('where passages go: this computer and the local network are calm, with the host', w('http://localhost:8080').kind === 'computer' && w('http://localhost:8080').text === 'This computer' && !w('http://localhost:8080').warn && w('http://localhost:8080').host === 'localhost' && w('http://192.168.1.20:8080').text === 'Your local network' && !w('http://192.168.1.20:8080').warn && w('http://gpu-box:8080').kind === 'network')
    check('where passages go: the internet is a prominent warning that says what is sent', w('https://rerank.example.com').kind === 'internet' && w('https://rerank.example.com').warn === true && w('https://rerank.example.com').text === 'The internet: passages from your resume and documents are sent to this address' && w('https://rerank.example.com').host === 'rerank.example.com')
    check('where passages go: a refused address shows the service\'s sentence and is a warning; empty asks for the address', w('http://api.example.com').kind === 'refused' && w('http://api.example.com').text === crm.PROBLEMS.blocked && w('http://api.example.com').warn === true && w('localhost:8080').text === crm.PROBLEMS.scheme && w('').kind === 'empty' && !w('  ').warn && /Enter the server address/.test(w('').text))

    // failed tests: every fixed sentence of the service has server-worded text, nothing raw passes
    const sentences = Object.values(USER_MESSAGES)
    const unmapped = sentences.filter((s) => ui.friendlyServerError(s, 'FALLBACK') === 'FALLBACK' && !['The on-device model is still getting ready', 'Could not download the model. Check your connection.', 'Could not load the model on this device.', 'The on-device model could not run.', 'That model is being downloaded right now.', 'No key is saved for this provider'].includes(s))
    check('every sentence a custom-server test can fail with is shown in words about the server', unmapped.length === 0, unmapped.join(' | '))
    check('server errors never say "provider" and never echo anything raw', sentences.filter((s) => ui.friendlyServerError(s, 'FALLBACK') !== 'FALLBACK').every((s) => !/provider/i.test(ui.friendlyServerError(s))) && ['HTTP 401 {"error":"bad"} http://10.0.0.5:8080/rerank', 'ECONNREFUSED 127.0.0.1:8080', 'x'.repeat(400), '[object Object]'].every((raw) => ui.friendlyServerError(raw, 'FALLBACK') === 'FALLBACK'))
    check('the address problems pass through unchanged', Object.values(crm.PROBLEMS).every((s) => ui.friendlyServerError(s, 'FALLBACK') === s))
    check('a test result: "Works (cohere format) · 59 ms", the format from the service, a bare "Works" for anything else, friendly errors, null is "Not available right now."', ui.describeServerTest({ ok: true, latencyMs: 59, detail: 'Works (cohere format)' }).text === 'Works (cohere format) · 59 ms' && ui.describeServerTest({ ok: true, latencyMs: 1234, detail: 'Works (tei format)' }).text === 'Works (tei format) · 1.2 s' && ui.describeServerTest({ ok: true, latencyMs: 5, detail: 'http://10.0.0.5 said hi' }).text === 'Works · 5 ms' && ui.describeServerTest({ ok: true }).text === 'Works' && ui.describeServerTest({ ok: false, error: USER_MESSAGES.auth }).text === 'The server did not accept the key. Check it and try again.' && ui.describeServerTest(null).text === 'Not available right now.' && ui.describeServerTest({ ok: false, error: 'boom' }).state === 'error')

    // the REAL service, driven through a fake server, and what the card shows for every outcome
    const fakeServer = (mode) => async (url, init) => {
      const body = JSON.parse(init.body)
      const count = (body.documents || body.texts).length
      const scores = Array.from({ length: count }, (_, i) => (i === 0 ? 0.92 : 0.05))
      if (mode === 'auth') return new Response('{}', { status: 401 })
      if (mode === 'net') throw new TypeError('fetch failed')
      if (mode === 'html') return new Response('<html>nope</html>', { status: 200 })
      if (mode === 'tei-only' && body.documents) return new Response('{}', { status: 404 })
      if (body.texts) return new Response(JSON.stringify(scores.map((score, index) => ({ index, score }))), { status: 200 })
      return new Response(JSON.stringify({ results: scores.map((s, index) => ({ index, relevance_score: s })) }), { status: 200 })
    }
    const serviceWith = (mode, settings) => retrieval.createRetrievalService({ getStore: (k) => ({ retrievalEnabled: true, rerankerProvider: 'custom', customRerankerFormat: 'auto', ...settings })[k], fetchImpl: fakeServer(mode) })
    const run = async (mode, settings) => ui.describeServerTest(await serviceWith(mode, settings).test('reranker'))
    const okCohere = await run('ok', { customRerankerUrl: 'http://localhost:8080' })
    const okTei = await run('tei-only', { customRerankerUrl: 'http://localhost:8080' })
    const bad401 = await run('auth', { customRerankerUrl: 'http://localhost:8080', customRerankerKey: 'secret-key-123' })
    const badNet = await run('net', { customRerankerUrl: 'http://localhost:8080' })
    const badHtml = await run('html', { customRerankerUrl: 'http://localhost:8080' })
    const badAddr = await run('ok', { customRerankerUrl: 'http://api.example.com' })
    const noAddr = await run('ok', { customRerankerUrl: '' })
    check('real service + fake server: a cohere-style server passes ("Works (cohere format) · N ms"), a TEI-only one is found by auto ("Works (tei format)")', okCohere.state === 'ok' && /^Works \(cohere format\) · \d+ ms$/.test(okCohere.text) && okTei.state === 'ok' && /^Works \(tei format\)/.test(okTei.text), JSON.stringify([okCohere, okTei]))
    check('real service + fake server: a rejected key, an unreachable server and a reply that is not a rerank result each give one friendly sentence (the key and address never appear)', bad401.state === 'error' && bad401.text === 'The server did not accept the key. Check it and try again.' && badNet.text === 'Could not reach the server. Check the address and that it is running.' && badHtml.state === 'error' && /not a rerank result/.test(badHtml.text) && ![bad401, badNet, badHtml].some((r) => /secret-key|localhost|8080/.test(r.text)), JSON.stringify([bad401, badNet, badHtml]))
    check('real service: a refused or missing saved address is explained by the service\'s own sentence', badAddr.text === crm.PROBLEMS.blocked && noAddr.text === crm.PROBLEMS.missing, JSON.stringify([badAddr, noAddr]))
    const status = (settings, selected = true) => retrieval.createRetrievalService({ getStore: (k) => ({ retrievalEnabled: true, rerankerProvider: selected ? 'custom' : 'local', customRerankerFormat: 'auto', ...settings })[k] }).getStatus().custom
    check('real status.custom has the fields the card reads, and no address, path or key', (() => { const s = status({ customRerankerUrl: 'https://rerank.example.com/secret/path?x=1', customRerankerKey: 'k' }); return ['selected', 'configured', 'host', 'scope', 'format', 'keyPresent', 'problem', 'lastTest'].every((k) => k in s) && !JSON.stringify(s).includes('secret/path') && !/"k"/.test(JSON.stringify(s)) })())
    check('selected but unusable: the service names the problem and the card turns it into one sentence plus what happens meanwhile', (() => { const p = ui.describeSelectedProblem(status({ customRerankerUrl: 'http://api.example.com' })); const e = ui.describeSelectedProblem(status({ customRerankerUrl: '' })); return p === `${crm.PROBLEMS.blocked} Until this works, passages are ranked by keywords on this device.` && e === `${crm.PROBLEMS.missing} Until this works, passages are ranked by keywords on this device.` && ui.describeSelectedProblem(status({ customRerankerUrl: 'http://localhost:8080' })) === '' && ui.describeSelectedProblem(status({ customRerankerUrl: '' }, false)) === '' })())
    check('the last test the service remembers is worded "Last test passed (cohere format) · 59 ms · 2 minutes ago" / "did not pass"', ui.describeLastServerTest({ ok: true, latencyMs: 59, format: 'cohere', at: 1_000_000 - 120000 }, 1_000_000).text === 'Last test passed (cohere format) · 59 ms · 2 minutes ago' && ui.describeLastServerTest({ ok: false, latencyMs: 9, at: 1_000_000 - 5000 }, 1_000_000).text === 'Last test did not pass · just now' && ui.describeLastServerTest(null) === null && ui.describeLastServerTest({ ok: 'yes' }) === null)

    // ── the real card, server-rendered ──────────────────────────────────────────────────────────────
    const esbuild2 = require('esbuild')
    const cacheDir2 = path.join(root, 'node_modules', '.cache', 'retrieval-custom-test')
    fs.mkdirSync(cacheDir2, { recursive: true })
    const cardOut = path.join(cacheDir2, `card-${process.pid}.cjs`)
    const panelOut2 = path.join(cacheDir2, `panel-${process.pid}.cjs`)
    try {
      for (const [entry2, out2] of [['CustomRerankerCard', cardOut], ['RetrievalSettingsPanel', panelOut2]]) {
        esbuild2.buildSync({ entryPoints: [path.join(root, 'renderer', 'settings', `${entry2}.jsx`)], bundle: true, platform: 'node', format: 'cjs', packages: 'external', outfile: out2, loader: { '.jsx': 'jsx', '.js': 'jsx' }, logLevel: 'silent' })
      }
      const React2 = require('react')
      const { renderToStaticMarkup: toMarkup } = require('react-dom/server')
      const Card = require(cardOut).default
      const Panel2 = require(panelOut2).default
      const realErr = console.error
      const show = (el) => {
        console.error = () => {}
        try {
          return toMarkup(el)
        } finally {
          console.error = realErr
        }
      }
      const provider = retrieval.getCatalog().rerankerProviders.find((p) => p.id === 'custom')
      const props = (over = {}) => ({ provider, url: '', model: '', format: 'auto', keySaved: false, custom: undefined, enabled: true, test: null, onChange: async () => true, onSaveKey: async () => true, onTest() {}, now: 1_000_000, ...over })
      const C = (over, preview) => show(React2.createElement(Card, { ...props(over), preview }))
      const txt = (h) => h.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()

      check('real catalog: the custom entry the card reads has four fields and three help lines', !!provider && provider.fields.length === 4 && provider.help.length === 3 && provider.fields.map((f) => f.key).join() === 'customRerankerUrl,customRerankerKey,customRerankerModel,customRerankerFormat')
      const empty = C()
      const t0 = txt(empty)
      check('not configured: titled "Your own rerank server", the three help lines, the TEI link, an empty Server address with the example, and "Enter the server address…" in the where line', /<h4[^>]*>Your own rerank server<\/h4>/.test(empty) && provider.help.every((l) => t0.includes(l)) && /href="https:\/\/github\.com\/huggingface\/text-embeddings-inference" target="_blank" rel="noopener noreferrer"[^>]*aria-label="Open the Text Embeddings Inference documentation"/.test(empty) && />Server address</.test(empty) && /placeholder="http:\/\/localhost:8080"/.test(empty) && /Where passages go Enter the server address to see where passages would go\./.test(t0) && !/rerank-where-warn/.test(empty))
      check('not configured: Test is disabled with the reason, and the note says it saves automatically and tests the saved address', /<button[^>]*disabled=""[^>]*>Test<\/button>/.test(empty) && /Enter the server address to test it\. Saves automatically\. Test uses the saved address\./.test(t0))
      check('fields: Server address, API key (optional), Model name (optional), Request format, in that order, each named', ['Server address', 'API key (optional)', 'Model name (optional)', 'Request format'].every((l, i, arr) => t0.includes(l) && (i === 0 || t0.indexOf(l) > t0.indexOf(arr[i - 1]))) && /<label[^>]*for="[^"]+"[^>]*>Server address<\/label>/.test(empty) && /<label[^>]*for="[^"]+"[^>]*>Model name \(optional\)<\/label>/.test(empty) && /aria-labelledby="[^"]*-format-label [^"]*"/.test(empty))
      check('format select: shows "Auto (recommended)" and says to leave it on Auto unless the test fails', /Auto \(recommended\)/.test(empty) && /Leave this on Auto unless the test fails\./.test(t0))
      const computer = C({ url: 'http://localhost:8080' })
      check('this computer: calm line "This computer" with the host; Test enabled', /Where passages go This computer localhost/.test(txt(computer)) && !/rerank-where-warn/.test(computer) && /rerank-where rerank-where-computer"/.test(computer) && !/<button[^>]*disabled=""[^>]*>Test<\/button>/.test(computer))
      const lan = C({ url: 'http://192.168.1.20:8080' })
      check('local network: calm line "Your local network" with the host', /Where passages go Your local network 192\.168\.1\.20/.test(txt(lan)) && !/rerank-where-warn/.test(lan))
      const net = C({ url: 'https://rerank.example.com/v1' })
      check('the internet: a prominent warning in words (and an icon, hidden from readers), with the host', /Where passages go The internet: passages from your resume and documents are sent to this address rerank\.example\.com/.test(txt(net)) && /rerank-where rerank-where-internet rerank-where-warn"/.test(net) && (net.match(/<svg[^>]*rerank-where-icon[^>]*>/) || [''])[0].includes('aria-hidden="true"'))
      const refused = C({ url: 'http://api.example.com' })
      check('a refused address: the service\'s sentence in the where line, as a warning, and Test is disabled', txt(refused).includes(`Where passages go ${crm.PROBLEMS.blocked}`) && /rerank-where-refused/.test(refused) && /<button[^>]*disabled=""[^>]*>Test<\/button>/.test(refused))
      check('a refused address that is in the field: aria-invalid once the field was left; not before', /aria-invalid="true"/.test(C({ url: 'http://api.example.com' }, { touched: true })) && !/aria-invalid/.test(refused))
      check('Off: the line says nothing is sent yet (not for an empty or refused address)', /Find the right passages is off, so nothing is sent yet\./.test(C({ url: 'https://rerank.example.com', enabled: false })) && !/nothing is sent yet/.test(C({ url: 'https://rerank.example.com', enabled: true })) && !/nothing is sent yet/.test(C({ url: '', enabled: false })))
      check('the where line is tied to the address field (aria-describedby) and is not a live region, so typing is not read out', /<input[^>]*id="([^"]+)-url"[^>]*aria-describedby="\1-where \1-url-help"/.test(empty) && /id="[^"]+-where" class="rerank-where/.test(empty) && !/<div id="[^"]+-where"[^>]*(role|aria-live)/.test(empty))
      const keySaved = C({ url: 'http://localhost:8080', keySaved: true })
      check('key saved: a "Saved" badge, a "Replace" button, dots in the placeholder, nothing else', />Saved</.test(keySaved) && />Replace</.test(keySaved) && !/>Save<\/button>/.test(keySaved) && /placeholder="•{8,}"/.test(keySaved))
      check('no key: a "Save" button and no badge', />Save<\/button>/.test(empty) && !/>Saved</.test(empty) && !/>Replace</.test(empty))
      const secret = 'sk-SUPER-SECRET-0123456789'
      check('the key is never echoed: not in a value, placeholder or text, even when a draft exists only as state', !C({ keySaved: true, url: 'http://localhost:8080' }).includes(secret) && !/<input[^>]*type="password"[^>]*value="[^"]+"/.test(keySaved) && /<input[^>]*type="password"[^>]*autoComplete="off"/.test(keySaved))
      check('an unsaved key draft says "Unsaved changes" and shows no key text in the markup beyond the password value', /Unsaved changes/.test(C({}, { keyDraft: 'abc' })) && !/Unsaved changes/.test(empty))
      check('the key line says it is optional, encrypted on this device and only sent to the server as a bearer key', /Optional\. Stored encrypted on this device and sent only to your server, as a bearer key\./.test(t0))
      check('the model name is optional with an example; the field is length-limited and not auto-corrected', /maxLength="200"/.test(empty) && /Some servers need a model name, for example BAAI\/bge-reranker-base\./.test(t0) && /spellCheck="false"|spellcheck="false"/.test(empty))
      check('the address field: text input with the url keyboard, autocomplete off, no spellcheck', /<input[^>]*inputMode="url"[^>]*>/.test(empty) && /autoComplete="off"/.test(empty) && !/type="url"/.test(empty))
      const tOk = C({ url: 'http://localhost:8080', test: { state: 'ok', text: 'Works (cohere format) · 59 ms' } })
      const tBad = C({ url: 'http://localhost:8080', test: { state: 'error', text: 'Could not reach the server. Check the address and that it is running.' } })
      const tBusy = C({ url: 'http://localhost:8080', test: { state: 'testing' } })
      check('test: success reads "Works (cohere format) · 59 ms" in an always-mounted live region next to the button', /role="status" aria-live="polite"><span class="rerank-test-ok">Works \(cohere format\) · 59 ms<\/span>/.test(tOk) && /class="rerank-test-result" role="status" aria-live="polite"><\/span>/.test(empty))
      check('test: a failure is one friendly sentence in the danger colour class', /rerank-test-error">Could not reach the server\. Check the address and that it is running\./.test(tBad) && !/ECONN|HTTP|undefined/.test(tBad))
      check('test: while testing the button is busy and disabled, and the region says so', /disabled=""[^>]*aria-busy="true"[^>]*>Testing…|aria-busy="true"[^>]*disabled=""[^>]*>Testing…/.test(tBusy) && /Contacting your server…/.test(tBusy))
      const last = C({ url: 'http://localhost:8080', custom: { selected: true, configured: true, lastTest: { ok: true, latencyMs: 59, format: 'cohere', at: 1_000_000 - 120000 } } })
      check('before any Test this session the remembered last test is shown, quietly', /rerank-test-last">Last test passed \(cohere format\) · 59 ms · 2 minutes ago/.test(last) && !/rerank-test-last/.test(tOk))
      const problem = C({ url: 'http://api.example.com', custom: { selected: true, configured: false, problem: crm.PROBLEMS.blocked, lastTest: null } })
      check('selected but unusable: a warning note with the sentence and what happens meanwhile (a note, not an alert)', new RegExp(`class="settings-note settings-note-warning rerank-problem" role="note">${crm.PROBLEMS.blocked.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} Until this works, passages are ranked by keywords on this device\\.`).test(problem) && !/rerank-problem/.test(empty))
      const learned = C({ url: 'http://localhost:8080', custom: { selected: true, configured: true, format: 'tei', lastTest: null } })
      check('format: with Auto and a learned format it says which one Auto is using', /Auto is using the TEI format with your server\./.test(learned) && /Leave this on Auto unless the test fails\./.test(C({ url: 'http://localhost:8080', format: 'cohere', custom: { format: 'tei' } })))
      check('the save note and the "Start with http://" hint are always there; nothing about a save error unless one happened', /Start with http:\/\/ or https:\/\/, for example http:\/\/localhost:8080/.test(t0) && !/Could not save the address/.test(empty) && /role="alert">Could not save the address\. Try again\./.test(C({}, { saveError: 'Could not save the address. Try again.' })))
      // ---- the saved key can be removed ----
      const withClear = (over) => show(React2.createElement(Card, { ...props(over), onClearKey: async () => true }))
      const clearable = withClear({ url: 'http://localhost:8080', keySaved: true })
      check('Remove saved key: offered only while a key is saved and the page supplied a way to remove it', />Remove saved key</.test(clearable) && /aria-label="Remove the saved API key"/.test(clearable) && !/Remove saved key/.test(keySaved) && !/Remove saved key/.test(withClear({ url: 'http://localhost:8080', keySaved: false })))
      check('Remove saved key: it is a text-link button (24px target comes from the shared link style) and never shows or echoes the key', /<button[^>]*class="settings-link-btn"[^>]*>Remove saved key<\/button>/.test(clearable) && !clearable.includes(secret))
      const appSrc = read('renderer/settings/App.jsx')
      check('App: removing a saved secret is its own action (writes an empty value, marks the key not saved) while saveKey still refuses an empty value', /const clearKey = async \(storeKey\) => \{[\s\S]*?await save\(storeKey, ''\)[\s\S]*?\[storeKey\]: false/.test(appSrc) && /const saveKey = async[\s\S]*?if \(!key\) return false/.test(appSrc))
      check('the remove handler is passed App -> tab content -> Retrieval panel -> card, and only for the custom key', /onClearKey=\{clearKey\}/.test(appSrc) && /onClearKey=\{props\.onClearKey\}/.test(read('renderer/settings/SettingsTabContent.jsx')) && /onClearKey\?\.\('customRerankerKey'\)/.test(read('renderer/settings/RetrievalSettingsPanel.jsx')) && /onClearKey \? clearCustomKey : undefined/.test(read('renderer/settings/RetrievalSettingsPanel.jsx')))
      check('the confirm step is written into the card: Remove the saved key? with named Yes / No buttons', /aria-label="Remove the saved API key\?"/.test(read('renderer/settings/CustomRerankerCard.jsx')) && /aria-label="Yes, remove the saved API key"/.test(read('renderer/settings/CustomRerankerCard.jsx')) && /aria-label="No, keep the saved API key"/.test(read('renderer/settings/CustomRerankerCard.jsx')))
      for (const [name, h] of [['not configured', empty], ['computer', computer], ['internet', net], ['refused', refused], ['key saved', keySaved], ['test ok', tOk], ['test error', tBad], ['testing', tBusy], ['problem', problem]]) {
        const bad = []
        for (const m of h.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) if (!m[2].replace(/<[^>]*>/g, '').trim() && !/aria-label="[^"]+"|aria-labelledby="[^"]+"/.test(m[1])) bad.push(m[0].slice(0, 70))
        for (const m of h.matchAll(/<input\b([^>]*)>/g)) { const id = (m[1].match(/\bid="([^"]+)"/) || [])[1]; if (!(/aria-label="[^"]+"|aria-labelledby="[^"]+"/.test(m[1]) || (id && h.includes(`for="${id}"`)))) bad.push(m[0].slice(0, 70)) }
        const ids = [...h.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])
        const missing = [...h.matchAll(/aria-(?:describedby|labelledby)="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)).filter((id) => !ids.includes(id))
        check(`card (${name}): every control is named, ids are unique, every aria reference points at something`, bad.length === 0 && new Set(ids).size === ids.length && missing.length === 0, JSON.stringify({ bad, missing }))
      }

      // the panel with the custom provider selected (no catalog yet, so the fallback wording is used)
      const panelProps = (snap, keys = {}) => show(React2.createElement(Panel2, { snap, keySetMap: keys, onSaveKey: async () => true, onRetrievalChange: async () => true, onSelectTab() {} }))
      const customBase = { retrievalEnabled: true, embeddingProvider: 'onnx', embeddingModel: 'Xenova/bge-small-en-v1.5', embeddingDimensions: 384, rerankerProvider: 'custom', rerankerModel: 'bm25', retrievalFallbackLocal: true, customRerankerUrl: 'http://localhost:8080', customRerankerFormat: 'auto', customRerankerModel: '' }
      const pc = panelProps(customBase)
      check('panel with the custom provider: the card is inside the Reranker section, the page anchor is there, and there is exactly one Reset', pc.indexOf('Your own rerank server') > pc.indexOf('>Reranker<') && /data-settings-anchor="custom-reranker"/.test(pc) && (pc.match(/Reset to default/g) || []).length === 1 && (pc.match(/<h4[^>]*>Your own rerank server<\/h4>/g) || []).length === 1)
      check('panel with the custom provider: no Model row and no Test reranker row for the reranker, no keywords-only note (the embedding note stays)', (pc.match(/>Model</g) || []).length <= 1 && !/>Test reranker</.test(pc) && (pc.match(/Runs on this device\. Nothing is sent anywhere\./g) || []).length === 0 && (pc.match(/Runs on this device\. Downloaded once from Hugging Face/g) || []).length === 1)
      check('panel with the custom provider: the page does not claim hosted document text, and does not ask for a Voyage key', !/Document text is sent to/.test(pc) && !/Voyage AI API key/.test(pc))
      check('panel with the custom provider and a saved key: the key shows as Saved and its text is nowhere in the page', />Saved</.test(panelProps({ ...customBase, customRerankerKey: secret }, { customRerankerKey: true })) && !panelProps({ ...customBase, customRerankerKey: secret }, { customRerankerKey: true }).includes(secret))
      check('panel with another reranker: no card', !/Your own rerank server/.test(panelProps({ ...customBase, rerankerProvider: 'local' })) && !/Your own rerank server/.test(panelProps({ ...customBase, rerankerProvider: 'voyage', rerankerModel: 'rerank-2.5' })))
    } finally {
      try {
        fs.rmSync(cacheDir2, { recursive: true, force: true })
      } catch {
        /* a cache folder */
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
