// Copyright (c) 2026 VeilAssist. All rights reserved.
// Pure helpers behind the Retrieval page's on-device model list (no React, so Node tests can load it):
// which models are installed or busy, the text on each row, and the filter chips and search box.

import { formatLatency, formatModelSize } from './settingsFormatters.js'

/** Id of the "No reranker" pseudo row (rerankerProvider 'local': keep the embedding order). */
export const NO_RERANKER_ID = '__none__'

/** Filter chips, in display order. */
export const MODEL_FILTER_IDS = ['all', 'installed', 'recommended']

const clampPct = (value) => {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : null
}

const finiteOrNull = (value) => {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/**
 * State of one listed model, read from `status.models[stage][id]`. The model in use falls back to the older
 * `status.local[stage]` fields, so an older backend still shows it correctly. Unknown models are `unknown`.
 */
export function modelStateFor(status, stage, id, activeId) {
  const entry = status?.models?.[stage]?.[id]
  const local = id === activeId ? status?.local?.[stage] : null
  const source = entry && typeof entry === 'object' ? entry : local && local.state && local.state !== 'not-needed' ? local : null
  if (!source) return { state: 'unknown', progress: null, downloaded: false, onDiskMb: null, known: false }
  const state = String(source.state || (source.downloaded ? 'ready' : 'missing'))
  return {
    state,
    progress: clampPct(source.progress),
    downloaded: source.downloaded === true || state === 'ready',
    onDiskMb: finiteOrNull(source.onDiskMb),
    error: typeof source.error === 'string' ? source.error : '',
    known: true,
  }
}

export const isInstalledState = (info) => !!info && (info.downloaded === true || info.state === 'ready')
export const isBusyState = (info) => info?.state === 'downloading' || info?.state === 'loading'

/** True when any listed model, for any stage, is downloading or loading (so the page keeps polling). */
export function anyModelBusy(status) {
  const stages = status?.models
  if (!stages || typeof stages !== 'object') return false
  return Object.values(stages).some(
    (byId) => byId && typeof byId === 'object' && Object.values(byId).some((m) => isBusyState(m)),
  )
}

const LICENSE_NAMES = { mit: 'MIT', 'apache-2.0': 'Apache-2.0', gemma: 'Gemma', 'bsd-3-clause': 'BSD-3-Clause', 'cc-by-4.0': 'CC-BY-4.0' }

/** SPDX ids come in lower case ("apache-2.0"); show them the way people write them. */
export function licenseLabel(license) {
  const raw = String(license || '').trim()
  return LICENSE_NAMES[raw.toLowerCase()] || raw
}

/**
 * "384-dim · 33M params · 35 MB · MIT · English". Missing parts are left out. An installed model shows its real size
 * on disk (`info.onDiskMb`), any other the size of the download.
 */
export function modelMetaLine(model, stage, info) {
  const parts = []
  if (stage === 'embedding') {
    const dims = Array.isArray(model?.dimensions) ? model.dimensions : []
    const dim = finiteOrNull(model?.defaultDimensions) ?? finiteOrNull(dims[0])
    if (dim) parts.push(`${dim}-dim`)
  }
  if (model?.params) parts.push(`${model.params} params`)
  const onDisk = finiteOrNull(info?.onDiskMb)
  const size = formatModelSize(isInstalledState(info) && onDisk && onDisk > 0 ? onDisk : model?.sizeMb)
  if (size) parts.push(size)
  if (model?.license) parts.push(licenseLabel(model.license))
  if (model?.languages) parts.push(String(model.languages))
  return parts.join(' · ')
}

/**
 * The measured lines, or none when the model has no usable benchmark. Embedding models show the score of the real
 * pipeline (keywords plus the model: `hybridTop6`), never the dense-only `top6`. Rerankers show `top6`, the score
 * after re-ranking, and the speed for 12 passages. Nothing is claimed beyond the numbers.
 */
export function modelBenchLines(model, stage) {
  const b = model?.bench
  if (!b || typeof b !== 'object' || b.ok === false) return []
  const lines = []
  const pct = clampPct(stage === 'reranker' ? b.top6 : b.hybridTop6)
  const speed = formatLatency(b.queryMs)
  const perQuestion = stage === 'reranker' ? 'per question, 12 passages' : 'per question'
  if (pct != null) {
    lines.push(`Right passage in the top 6: ${pct}% on our 30-question test${speed ? ` · ${speed} ${perQuestion}` : ''}`)
  } else if (speed) {
    lines.push(`About ${speed} ${perQuestion}`)
  }
  const multi = clampPct(b.multilingualTop6)
  if (multi != null) lines.push(`Non-English questions: ${multi}%`)
  return lines
}

/** What the list order scores with no reranker, taken from the rerankers' own measurements (`baselineTop6`). */
export function baselineBenchLine(models) {
  for (const m of Array.isArray(models) ? models : []) {
    const pct = clampPct(m?.bench?.baselineTop6)
    if (pct != null) return `Right passage in the top 6: ${pct}% on our 30-question test`
  }
  return ''
}

export const isLargeDownload = (model) =>
  model?.tier === 'large' || (Array.isArray(model?.tags) && model.tags.includes('Large download'))

/** Badges for a row. "Large download" is shown as a warning line instead, so it is not repeated here. */
export function modelBadges(model, { inUse = false, installed = false } = {}) {
  const out = []
  if (inUse) out.push({ text: 'In use', kind: 'strong' })
  if (installed) out.push({ text: 'Installed', kind: 'plain' })
  if (model?.recommended === true) out.push({ text: 'Recommended', kind: 'plain' })
  // Gemma is free to use commercially, but its own terms add rules, so say so gently.
  if (/^gemma$/i.test(String(model?.license || ''))) out.push({ text: 'Terms apply', kind: 'plain' })
  for (const tag of Array.isArray(model?.tags) ? model.tags : []) {
    if (tag === 'Large download') continue
    if (!out.some((b) => b.text === tag)) out.push({ text: String(tag), kind: 'tag' })
  }
  return out
}

/** Lower-case text the search box looks in: name, family, languages, tags, licence and size. */
export function modelSearchText(model) {
  const size = formatModelSize(model?.sizeMb)
  return [model?.label, model?.family, model?.languages, ...(Array.isArray(model?.tags) ? model.tags : []), model?.license, size, model?.params, model?.tier]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Every word of the query must appear; a number matches a whole number ("35" finds 35 MB, not 350 MB). */
export function modelMatchesQuery(model, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const hay = modelSearchText(model)
  return words.every((w) =>
    /^\d+(\.\d+)?$/.test(w) ? new RegExp(`(^|[^\\d.])${escapeRegExp(w)}(?![\\d])`).test(hay) : hay.includes(w),
  )
}

/** Models for the chosen chip and the search text. `installedOf(model)` says whether a model is installed. */
export function filterModels(models, filter, query, installedOf) {
  return (Array.isArray(models) ? models : []).filter((m) => {
    if (filter === 'installed' && !installedOf(m)) return false
    if (filter === 'recommended' && m.recommended !== true) return false
    return modelMatchesQuery(m, query)
  })
}

/** Chip counts over the whole list (the search box does not change them). */
export function countModels(models, installedOf) {
  const list = Array.isArray(models) ? models : []
  return {
    all: list.length,
    installed: list.filter((m) => installedOf(m)).length,
    recommended: list.filter((m) => m.recommended === true).length,
  }
}

/** "Best for this PC" label and the hint about this machine, or null when the backend named no model. */
export function bestForLine(models, bestId, system) {
  const model = (Array.isArray(models) ? models : []).find((m) => m.id === bestId)
  if (!model) return null
  const ram = finiteOrNull(system?.ramGb)
  const cpus = finiteOrNull(system?.cpus)
  const bits = []
  if (ram) bits.push(`${Math.round(ram)} GB memory`)
  if (cpus) bits.push(`${Math.round(cpus)} processor cores`)
  return { label: model.label || model.id, hint: bits.length ? `This PC has ${bits.join(' and ')}.` : '' }
}

/** What the "No reranker" row looks like to the list (it is not in the catalog). */
export const NO_RERANKER_ROW = {
  id: NO_RERANKER_ID,
  label: 'No reranker',
  summary: 'Keeps the order the embedding model found. Nothing to download and no extra delay.',
  pseudo: true,
}

/** Whether the "No reranker" row matches the search text (it answers to "none", "keyword" and its own name). */
export function noRerankerMatches(query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const hay = 'no reranker none off keyword keywords bm25 skip'
  return words.every((w) => hay.includes(w))
}
