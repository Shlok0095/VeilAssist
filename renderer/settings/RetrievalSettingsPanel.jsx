// Copyright (c) 2026 VeilAssist. All rights reserved.
// Retrieval tab: pick the resume and document passages that answer each question (keyword ranking, then
// embeddings, then an optional reranker) instead of sending whole documents. Off by default. The default
// models run on this PC (downloaded once, nothing leaves the device). A hosted provider receives document
// text, and this page says so next to the choice. Nothing here runs until the tab is open.

import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Box, ListChecks, Search } from './icons'
import { createIpcShim } from '../shared/ipcShim'
import {
  CheckmarkSelect,
  SecretKeyField,
  SettingsNote,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  ToggleSwitch,
} from './SettingsComponents'
import { SETTINGS_DEFAULTS } from './settingsConstants'
import { emitSettingsToast } from './settingsToast'
import {
  describeRetrievalIndex,
  describeRetrievalMethod,
  formatLatency,
  formatModelSize,
  friendlyModelError,
  friendlyRetrievalError,
  humanizeModelName,
  isModelNotReady,
  pluralize,
} from './settingsFormatters'
import OnDeviceModelList from './OnDeviceModelList'
import CustomRerankerCard from './CustomRerankerCard'
import { describeServerTest } from './customRerankerUi.js'
import { anyModelBusy, isInstalledState, modelStateFor } from './modelList.js'

const ipc = createIpcShim()

const NOT_AVAILABLE = 'Not available right now.'
const OFF_REASON = 'Turn on Find the right passages to change this.'
const ON_DEVICE_NOTE = 'Runs on this device. Downloaded once from Hugging Face; nothing you write is sent anywhere.'
const KEYWORD_NOTE = 'Runs on this device. Nothing is sent anywhere.'
const RERANKER_HINT =
  'Optional. The embedding model already finds the right passages; a reranker re-orders them and adds a short delay.'
const INDEX_WAITING = 'Waiting for the model to finish loading.'

/**
 * Everything the page's single Reset to default puts back (the custom server's address, model name and format
 * included). The saved keys (voyageKey and customRerankerKey) are deliberately not listed.
 */
export const RETRIEVAL_RESET_KEYS = [
  'retrievalEnabled',
  'embeddingProvider',
  'embeddingModel',
  'embeddingDimensions',
  'rerankerProvider',
  'rerankerModel',
  'customRerankerUrl',
  'customRerankerModel',
  'customRerankerFormat',
  'retrievalFallbackLocal',
]

// The provider that ranks by keywords alone (no model, nothing downloaded).
const KEYWORD_PROVIDER = 'local'
// The reranker provider that sends passages to a server the user runs.
const CUSTOM_PROVIDER = 'custom'
// Menu order: the on-device model first, hosted providers next, the user's own server, keywords-only last.
const PROVIDER_ORDER = { onnx: 0, voyage: 1, nvidia: 2, [CUSTOM_PROVIDER]: 3, [KEYWORD_PROVIDER]: 4 }
// Names used when the catalog does not say (not loaded yet, or an older backend).
const PROVIDER_NAMES = {
  onnx: 'On this device (AI model)',
  voyage: 'Voyage AI',
  nvidia: 'NVIDIA NIM',
  [CUSTOM_PROVIDER]: 'Custom server (TEI, Infinity, LM Studio...)',
  [KEYWORD_PROVIDER]: 'Keywords only (no model)',
}

const providerName = (id) => PROVIDER_NAMES[id] || String(id || '')

/** The catalog label, except the keyword-only provider is always called what it is. */
function providerLabel(provider, id) {
  const label = provider?.label
  if (id === KEYWORD_PROVIDER && !/keyword/i.test(label || '')) return PROVIDER_NAMES[KEYWORD_PROVIDER]
  return label || providerName(id)
}

/**
 * hosted = sends document text to a vendor (needs a key); device = an AI model that runs on this PC (needs a
 * download); custom = a rerank server the user runs themselves; keyword = keyword ranking only.
 */
function providerKind(provider, id) {
  if (id === KEYWORD_PROVIDER) return 'keyword'
  if (id === CUSTOM_PROVIDER || provider?.custom === true) return 'custom'
  if (id === 'onnx' || provider?.local === true) return 'device'
  if (provider ? provider.hosted !== false : true) return 'hosted'
  return 'keyword'
}

/** A provider or IPC error in plain words; never empty and never the raw text. */
const plainError = (message, fallback) => friendlyRetrievalError(message, fallback) || fallback

/** Accepts only a well-formed catalog; anything else is treated as "not available". */
function normalizeCatalog(raw) {
  if (!raw || typeof raw !== 'object') return null
  const list = (value) =>
    Array.isArray(value)
      ? value
          .filter((p) => p && typeof p === 'object' && typeof p.id === 'string')
          .map((p) => ({ ...p, models: Array.isArray(p.models) ? p.models : [] }))
          .sort((a, b) => (PROVIDER_ORDER[a.id] ?? 9) - (PROVIDER_ORDER[b.id] ?? 9))
      : []
  const embeddingProviders = list(raw.embeddingProviders)
  const rerankerProviders = list(raw.rerankerProviders)
  if (!embeddingProviders.length && !rerankerProviders.length) return null
  return { embeddingProviders, rerankerProviders }
}

const modelDimensions = (model) =>
  Array.isArray(model?.dimensions) ? model.dimensions.filter((d) => Number.isFinite(Number(d))).map(Number) : []

/** "BGE Small (fast) · 35 MB". */
function modelLabel(model) {
  const base = model.label || humanizeModelName(model.id)
  const size = formatModelSize(model.sizeMb)
  return size ? `${base} · ${size}` : base
}

/** Options for a select, always including the saved value so a retired choice is shown honestly. */
function withCurrent(options, currentId, labelFor) {
  if (!currentId || options.some((o) => o.id === currentId)) return options
  return [...options, { id: currentId, label: labelFor(currentId) }]
}

/** The model a provider starts on: the shipped default when it offers it, else a recommended one, else its first. */
function startingModel(provider, defaultId) {
  const models = provider?.models || []
  return models.find((m) => m.id === defaultId) || models.find((m) => m.recommended === true) || models[0] || null
}

/** A button that reads as a link and moves to another settings page. */
function TabLink({ onClick, children }) {
  return (
    <button type="button" className="settings-link-btn" onClick={onClick}>
      {children}
    </button>
  )
}

/**
 * What a finished Test shows. The words are announced by the live region that sits beside the Test button
 * (always mounted, so the change is read out), so this visible copy is hidden from assistive tech to avoid a
 * double reading.
 */
function TestResult({ result }) {
  if (!result || result.state === 'testing') return null
  const tone = result.state === 'error' ? 'settings-note-error' : 'settings-note-info'
  return (
    <p className={`settings-note ${tone}`} aria-hidden="true">
      {result.text}
    </p>
  )
}

/** Rows of one stage out of a `${stage}:${id}` keyed map. */
function forStage(map, stage) {
  const out = {}
  const prefix = `${stage}:`
  for (const key of Object.keys(map)) if (key.startsWith(prefix) && map[key] !== undefined) out[key.slice(prefix.length)] = map[key]
  return out
}

export default function RetrievalSettingsPanel({ snap, keySetMap, onSaveKey, onClearKey, onRetrievalChange, onSelectTab }) {
  // catalog / status: undefined = still loading, null = not available, object = ready.
  const [catalog, setCatalog] = useState(undefined)
  const [status, setStatus] = useState(undefined)
  const [tests, setTests] = useState({})
  // 'test' while the stage's own Test button runs (so the status follows a first-run download).
  const [activity, setActivity] = useState({})
  // On-device model list, keyed by `${stage}:${modelId}`: what is running ('prepare' | 'test' | 'remove') and the
  // last result shown beside the buttons.
  const [modelBusy, setModelBusy] = useState({})
  const [modelNotes, setModelNotes] = useState({})
  // The model that will be switched to as soon as its download finishes, per stage.
  const [pendingUse, setPendingUse] = useState({})
  const pendingUseRef = useRef({})
  const [announce, setAnnounce] = useState({})
  const [reindexing, setReindexing] = useState(false)
  const [keyDraft, setKeyDraft] = useState('')
  // The last Test of the custom rerank server in this session ({ state: 'testing' | 'ok' | 'error', text }).
  const [customTest, setCustomTest] = useState(null)
  /** Embedding | Reranker split (screenshots + extracted-app JU). */
  const [stageTab, setStageTab] = useState('embedding')
  const alive = useRef(true)
  const inflight = useRef(false)

  const enabled = snap?.retrievalEnabled === true
  const embProviderId = String(snap?.embeddingProvider || SETTINGS_DEFAULTS.embeddingProvider)
  const embModelId = String(snap?.embeddingModel || SETTINGS_DEFAULTS.embeddingModel)
  const rerProviderId = String(snap?.rerankerProvider || SETTINGS_DEFAULTS.rerankerProvider)
  const rerModelId = String(snap?.rerankerModel || SETTINGS_DEFAULTS.rerankerModel)
  const savedDimensions = Number(snap?.embeddingDimensions) || SETTINGS_DEFAULTS.embeddingDimensions
  const fallbackLocal = snap?.retrievalFallbackLocal !== false
  const voyageSaved = !!keySetMap?.voyageKey
  const nvidiaSaved = !!keySetMap?.nvidiaKey
  const customUrl = String(snap?.customRerankerUrl ?? SETTINGS_DEFAULTS.customRerankerUrl)
  const customModel = String(snap?.customRerankerModel ?? SETTINGS_DEFAULTS.customRerankerModel)
  const customFormat = String(snap?.customRerankerFormat || SETTINGS_DEFAULTS.customRerankerFormat)
  const customKeySaved = !!keySetMap?.customRerankerKey

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    if (!ipc) {
      setCatalog(null)
      return undefined
    }
    ipc
      .invoke('retrieval:get-catalog')
      .then((c) => {
        if (!cancelled) setCatalog(normalizeCatalog(c))
      })
      .catch(() => {
        if (!cancelled) setCatalog(null)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const refreshStatus = useCallback(async () => {
    if (!ipc) {
      setStatus(null)
      return
    }
    if (inflight.current) return
    inflight.current = true
    try {
      const s = await ipc.invoke('retrieval:get-status')
      if (alive.current) setStatus(s && typeof s === 'object' ? s : null)
    } catch {
      if (alive.current) setStatus(null)
    } finally {
      inflight.current = false
    }
  }, [])

  // The index summary depends on the saved choices and keys, so it is read again when any of them changes.
  useEffect(() => {
    void refreshStatus()
  }, [
    refreshStatus,
    enabled,
    embProviderId,
    embModelId,
    savedDimensions,
    rerProviderId,
    rerModelId,
    fallbackLocal,
    voyageSaved,
    customUrl,
    customFormat,
    customKeySaved,
  ])

  const embProviders = catalog?.embeddingProviders || []
  const rerProviders = catalog?.rerankerProviders || []
  const embProvider = embProviders.find((p) => p.id === embProviderId) || null
  const rerProvider = rerProviders.find((p) => p.id === rerProviderId) || null
  const embModels = embProvider?.models || []
  const rerModels = rerProvider?.models || []
  const embModel = embModels.find((m) => m.id === embModelId) || null
  const rerModel = rerModels.find((m) => m.id === rerModelId) || null
  const dimensionList = modelDimensions(embModel)

  const catalogReady = !!catalog
  const embKind = providerKind(embProvider, embProviderId)
  const rerKind = providerKind(rerProvider, rerProviderId)
  const embHosted = embKind === 'hosted'
  const rerHosted = rerKind === 'hosted'
  const embKeyField = embHosted ? (embProvider ? embProvider.keyField || null : embProviderId === 'nvidia' ? 'nvidiaKey' : 'voyageKey') : null
  const rerKeyField = rerHosted ? (rerProvider ? rerProvider.keyField || null : rerProviderId === 'nvidia' ? 'nvidiaKey' : 'voyageKey') : null
  const voyageName = providerLabel(embProviders.concat(rerProviders).find((p) => p.keyField === 'voyageKey'), 'voyage')
  const keyShared = embKeyField === 'voyageKey' && rerKeyField === 'voyageKey'
  // The Voyage key is entered once, in the first section that needs it.
  const keySection = embKeyField === 'voyageKey' ? 'embedding' : rerKeyField === 'voyageKey' ? 'reranker' : null

  // ── On-device models ────────────────────────────────────────────────────────────────────────
  // The models the list offers: the on-device provider's models, whichever provider is selected right now.
  const onnxEmbModels = (embProviders.find((p) => p.id === 'onnx') || {}).models || []
  const onnxRerModels = (rerProviders.find((p) => p.id === 'onnx') || {}).models || []
  const showEmbList = embKind === 'device' && embModels.length > 0
  const showRerList = (rerKind === 'device' || rerKind === 'keyword') && onnxRerModels.length > 0
  const embActiveId = embKind === 'device' ? embModelId : null
  const rerActiveId = rerKind === 'device' ? rerModelId : null

  // State of the model in use: its per-model entry (where downloaded is the installed flag), or the older
  // status.local fields on a backend that does not send them.
  const activeInfo = (stage, id) => {
    if (status === undefined) return undefined
    const per = modelStateFor(status, stage, id, null)
    if (status?.models?.[stage]?.[id]) return per
    return status?.local?.[stage] ?? null
  }
  const embInfo = activeInfo('embedding', embModelId)

  // While any model downloads or loads, ask for the status about once a second (not while the window is hidden).
  const stateBusy = (stage) => ['downloading', 'loading'].includes(status?.local?.[stage]?.state)
  const listBusy = Object.values(modelBusy).some((kind) => kind === 'prepare' || kind === 'test')
  const needsPoll = !!(activity.embedding || activity.reranker || listBusy || stateBusy('embedding') || stateBusy('reranker') || anyModelBusy(status))
  useEffect(() => {
    if (!needsPoll) return undefined
    let timer = null
    const stop = () => {
      if (timer) window.clearInterval(timer)
      timer = null
    }
    const start = () => {
      if (!timer) timer = window.setInterval(() => void refreshStatus(), 1000)
    }
    const onVisibility = () => {
      if (document.hidden) {
        stop()
      } else {
        void refreshStatus()
        start()
      }
    }
    if (!document.hidden) start()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [needsPoll, refreshStatus])

  const providerOptions = (providers, currentId) =>
    withCurrent(
      catalogReady ? providers.map((p) => ({ id: p.id, label: providerLabel(p, p.id) })) : [],
      currentId,
      providerName,
    )
  const modelOptions = (models, currentId) =>
    withCurrent(
      models.map((m) => ({ id: m.id, label: modelLabel(m), detail: m.note || undefined })),
      currentId,
      humanizeModelName,
    )

  const change = useCallback(
    async (key, value) => {
      try {
        return (await onRetrievalChange?.(key, value)) !== false
      } catch {
        // The failed write is already reported by the shared save tracker.
        return false
      }
    },
    [onRetrievalChange],
  )

  const clearStage = (stage) => {
    setTests((t) => ({ ...t, [stage]: undefined }))
  }

  const pickEmbeddingProvider = async (id) => {
    if (id === embProviderId) return
    const next = embProviders.find((p) => p.id === id)
    const model = startingModel(next, SETTINGS_DEFAULTS.embeddingModel)
    await change('embeddingProvider', id)
    if (model) {
      await change('embeddingModel', model.id)
      const dims = modelDimensions(model)
      if (dims.length) await change('embeddingDimensions', Number(model.defaultDimensions) || dims[0])
    }
    clearStage('embedding')
  }

  const pickEmbeddingModel = async (id) => {
    if (id === embModelId) return
    const next = embModels.find((m) => m.id === id)
    await change('embeddingModel', id)
    const dims = modelDimensions(next)
    if (dims.length && !dims.includes(savedDimensions)) {
      await change('embeddingDimensions', Number(next.defaultDimensions) || dims[0])
    }
    clearStage('embedding')
  }

  const pickRerankerProvider = async (id) => {
    if (id === rerProviderId) return
    const next = rerProviders.find((p) => p.id === id)
    const model = startingModel(next, SETTINGS_DEFAULTS.rerankerModel)
    await change('rerankerProvider', id)
    if (model) await change('rerankerModel', model.id)
    clearStage('reranker')
  }

  const pickRerankerModel = async (id) => {
    if (id === rerModelId) return
    await change('rerankerModel', id)
    clearStage('reranker')
  }

  const saveVoyageKey = async (text) => {
    const ok = await onSaveKey?.('voyageKey', text)
    if (ok !== false) {
      setKeyDraft('')
      void refreshStatus()
    }
    return ok
  }

  const setBusy = (stage, kind) => setActivity((a) => ({ ...a, [stage]: kind }))

  // ── The custom rerank server ────────────────────────────────────────────────────────────────
  /** Saves one of the server's plain settings; a changed setting makes an earlier Test result stale. */
  const changeCustom = async (key, value) => {
    const ok = await change(key, value)
    if (ok) setCustomTest(null)
    return ok
  }

  const saveCustomKey = async (text) => {
    const ok = await onSaveKey?.('customRerankerKey', text)
    if (ok !== false) {
      setCustomTest(null)
      void refreshStatus()
    }
    return ok
  }

  const clearCustomKey = async () => {
    const ok = await onClearKey?.('customRerankerKey')
    if (ok !== false) {
      setCustomTest(null)
      void refreshStatus()
    }
    return ok !== false
  }

  /** Tests the SAVED server: one tiny rerank call; the service answers with fixed sentences only. */
  const runCustomTest = async () => {
    if (customTest?.state === 'testing') return
    setCustomTest({ state: 'testing' })
    let r = null
    try {
      r = ipc ? await ipc.invoke('retrieval:test', { stage: 'reranker' }) : null
    } catch {
      r = null
    }
    if (alive.current) setCustomTest(describeServerTest(r))
    void refreshStatus()
  }

  // ── The on-device model list: download, switch, test, remove ─────────────────────────────────
  const modelKey = (stage, id) => `${stage}:${id}`
  const markModel = (stage, id, kind) =>
    setModelBusy((m) => {
      const next = { ...m }
      if (kind) next[modelKey(stage, id)] = kind
      else delete next[modelKey(stage, id)]
      return next
    })
  const noteModel = (stage, id, note) => setModelNotes((n) => ({ ...n, [modelKey(stage, id)]: note }))
  const say = (stage, text) => setAnnounce((a) => ({ ...a, [stage]: text }))
  const modelsOf = (stage) => (stage === 'embedding' ? onnxEmbModels : onnxRerModels)
  const labelOf = (stage, id) => {
    const m = modelsOf(stage).find((x) => x.id === id)
    return m?.label || humanizeModelName(id)
  }

  /** Download (if needed) and load one model without switching to it. Progress arrives through the status poll. */
  const prepareModel = async (stage, id) => {
    noteModel(stage, id, undefined)
    markModel(stage, id, 'prepare')
    let problem = null
    try {
      const r = ipc ? await ipc.invoke('retrieval:prepare', { stage, model: id }) : null
      if (!r || typeof r !== 'object') problem = NOT_AVAILABLE
      else if (!r.ok) problem = friendlyModelError(r.error)
    } catch (e) {
      problem = friendlyModelError(e?.message, NOT_AVAILABLE)
    }
    if (alive.current) {
      markModel(stage, id, undefined)
      if (problem) {
        noteModel(stage, id, { tone: 'error', kind: 'download', text: problem })
        say(stage, `${labelOf(stage, id)}: ${problem}`)
      }
    }
    void refreshStatus()
    return !problem
  }

  const testModel = async (stage, id) => {
    noteModel(stage, id, undefined)
    markModel(stage, id, 'test')
    let note
    try {
      const r = ipc ? await ipc.invoke('retrieval:test', { stage, model: id }) : null
      if (!r || typeof r !== 'object') {
        note = { tone: 'error', text: NOT_AVAILABLE }
      } else if (r.ok) {
        const ms = formatLatency(r.latencyMs)
        note = { tone: 'ok', text: ms ? `Working · ${ms}` : 'Working' }
      } else {
        note = { tone: 'error', text: friendlyModelError(r.error, 'The test did not pass. Check the model and try again.') }
      }
    } catch (e) {
      note = { tone: 'error', text: friendlyModelError(e?.message, NOT_AVAILABLE) }
    }
    if (alive.current) {
      markModel(stage, id, undefined)
      noteModel(stage, id, note)
      say(stage, `${labelOf(stage, id)}: ${note.text}`)
    }
    void refreshStatus()
  }

  const removeModel = async (stage, id) => {
    noteModel(stage, id, undefined)
    markModel(stage, id, 'remove')
    let note
    try {
      const r = ipc ? await ipc.invoke('retrieval:remove-model', { stage, model: id }) : null
      if (!r || typeof r !== 'object') note = { tone: 'error', text: NOT_AVAILABLE }
      else if (r.ok) note = { tone: 'ok', text: 'Removed' }
      else note = { tone: 'error', text: friendlyModelError(r.error, 'Could not remove the model. Try again.') }
    } catch (e) {
      note = { tone: 'error', text: friendlyModelError(e?.message, 'Could not remove the model. Try again.') }
    }
    if (alive.current) {
      markModel(stage, id, undefined)
      noteModel(stage, id, note)
      say(stage, `${labelOf(stage, id)}: ${note.text}`)
      if (note.tone === 'ok') {
        window.setTimeout(() => {
          if (alive.current) noteModel(stage, id, undefined)
        }, 4000)
      }
    }
    void refreshStatus()
  }

  /** Make a downloaded model the one in use. Switching the embedding model re-indexes the documents. */
  const applyModel = async (stage, model) => {
    if (stage === 'embedding') {
      await change('embeddingProvider', 'onnx')
      await change('embeddingModel', model.id)
      const dims = modelDimensions(model)
      if (dims.length) await change('embeddingDimensions', Number(model.defaultDimensions) || dims[0])
      emitSettingsToast({
        tone: 'success',
        message: `Now using ${model.label || humanizeModelName(model.id)}`,
        detail: 'Your documents are re-indexed with it. This takes a moment.',
        durationMs: 4000,
      })
    } else {
      await change('rerankerProvider', 'onnx')
      await change('rerankerModel', model.id)
    }
    clearStage(stage)
    say(stage, `Now using ${model.label || humanizeModelName(model.id)}`)
  }

  /** Use: switch now when the model is on disk, otherwise download it first and switch when it is ready. */
  const useModel = async (stage, id) => {
    if (!enabled) return
    const model = modelsOf(stage).find((m) => m.id === id)
    if (!model) return
    const activeId = stage === 'embedding' ? embActiveId : rerActiveId
    if (!isInstalledState(modelStateFor(status, stage, id, activeId))) {
      pendingUseRef.current[stage] = id
      setPendingUse((p) => ({ ...p, [stage]: id }))
      const ok = await prepareModel(stage, id)
      // A newer choice replaced this one while it downloaded: leave the choice alone.
      if (pendingUseRef.current[stage] !== id) return
      pendingUseRef.current[stage] = null
      if (alive.current) setPendingUse((p) => ({ ...p, [stage]: null }))
      if (!ok) return
    }
    await applyModel(stage, model)
  }

  const useNoReranker = async () => {
    if (!enabled) return
    pendingUseRef.current.reranker = null
    setPendingUse((p) => ({ ...p, reranker: null }))
    await change('rerankerProvider', SETTINGS_DEFAULTS.rerankerProvider)
    await change('rerankerModel', SETTINGS_DEFAULTS.rerankerModel)
    clearStage('reranker')
    say('reranker', 'Now using no reranker')
  }

  const runTest = async (stage) => {
    if (tests[stage]?.state === 'testing') return
    const keyField = stage === 'embedding' ? embKeyField : rerKeyField
    const keyMissing = keyField && !keySetMap?.[keyField]
    if (keyMissing) {
      setTests((t) => ({ ...t, [stage]: { state: 'error', text: friendlyRetrievalError('missing key') } }))
      return
    }
    const onDevice = (stage === 'embedding' ? embKind : rerKind) === 'device'
    setTests((t) => ({ ...t, [stage]: { state: 'testing' } }))
    // A first run prepares the model (a download), so the status row follows along.
    if (onDevice) setBusy(stage, 'test')
    let result
    try {
      const r = ipc ? await ipc.invoke('retrieval:test', { stage }) : null
      if (!r || typeof r !== 'object') {
        result = { state: 'error', text: NOT_AVAILABLE }
      } else if (r.ok) {
        const ms = formatLatency(r.latencyMs)
        result = { state: 'ok', text: ms ? `Working · ${ms}` : 'Working' }
      } else {
        result = {
          state: 'error',
          text: onDevice
            ? friendlyModelError(r.error, 'The test did not pass. Check the model and try again.')
            : plainError(r.error, 'The test did not pass. Check your key and model, then try again.'),
        }
      }
    } catch (e) {
      result = { state: 'error', text: plainError(e?.message, NOT_AVAILABLE) }
    }
    if (alive.current) {
      setTests((t) => ({ ...t, [stage]: result }))
      if (onDevice) setBusy(stage, undefined)
    }
    void refreshStatus()
  }

  const reindex = async () => {
    if (reindexing) return
    setReindexing(true)
    try {
      const r = ipc ? await ipc.invoke('retrieval:reindex') : null
      if (!r || typeof r !== 'object') {
        emitSettingsToast({ tone: 'error', message: 'Could not re-index', detail: NOT_AVAILABLE })
      } else if (r.ok) {
        const n = Math.floor(Number(r.passages))
        emitSettingsToast({
          tone: 'success',
          message: 'Documents re-indexed',
          detail: Number.isFinite(n) && n >= 0 ? pluralize(n, 'passage', 'passages') : undefined,
          durationMs: 3500,
        })
      } else {
        emitSettingsToast({
          tone: 'error',
          message: 'Could not re-index',
          detail: plainError(r.error, 'Try again in a moment.'),
        })
      }
    } catch (e) {
      emitSettingsToast({ tone: 'error', message: 'Could not re-index', detail: plainError(e?.message, NOT_AVAILABLE) })
    } finally {
      if (alive.current) setReindexing(false)
      void refreshStatus()
    }
  }

  // The page's single "Reset to default". The saved voyageKey stays.
  const resetAll = async () => {
    let allSaved = true
    for (const key of RETRIEVAL_RESET_KEYS) {
      if (!(await change(key, SETTINGS_DEFAULTS[key]))) allSaved = false
    }
    setTests({})
    setCustomTest(null)
    setModelNotes({})
    pendingUseRef.current = {}
    setPendingUse({})
    void refreshStatus()
    // A failed write has already raised its own error toast, so no success toast on top of it.
    return allSaved ? { ok: true } : { ok: false, reported: true }
  }

  const goToAiProvider = () => onSelectTab?.('ai', 'api-key')

  // ── Index text ──────────────────────────────────────────────────────────────────────────────
  // While the embedding model is not ready the index cannot be built: say so instead of showing an error.
  const embNotReady = embKind === 'device' && isModelNotReady(embInfo)
  let indexSummary = 'Checking the index…'
  if (status === null) indexSummary = 'Index details are not available right now.'
  else if (status) indexSummary = embNotReady ? INDEX_WAITING : describeRetrievalIndex(status.corpus)

  const lastMethod = status ? describeRetrievalMethod(status.lastMethod) : ''
  const lastLatency = status ? formatLatency(status.lastLatencyMs) : ''
  const lastRun = [lastMethod, lastLatency].filter(Boolean).join(' · ')
  const lastError = status?.lastError && !embNotReady ? plainError(status.lastError, 'The last request did not work.') : ''

  // ── Pieces shared by both model sections ───────────────────────────────────────────────────
  const providerNote = (kind, label, what) => {
    if (kind === 'hosted') {
      return (
        <SettingsNote>
          {enabled
            ? `Document text is sent to ${label} to ${what}.`
            : `Once Find the right passages is on, document text is sent to ${label} to ${what}.`}
        </SettingsNote>
      )
    }
    return <SettingsNote>{kind === 'device' ? ON_DEVICE_NOTE : KEYWORD_NOTE}</SettingsNote>
  }

  const testHint = (kind) =>
    kind === 'hosted'
      ? 'Sends a small sample to check your key and model.'
      : kind === 'device'
        ? 'Runs a small sample on this device. The first run may take longer while the model loads.'
        : 'Checks that ranking works on this device.'

  const nvidiaNote = (
    <SettingsNote tone={enabled && !nvidiaSaved ? 'warning' : 'info'}>
      {enabled && !nvidiaSaved ? 'No NVIDIA key is saved yet. ' : ''}NVIDIA uses the same key as AI Provider.{' '}
      <TabLink onClick={goToAiProvider}>Open AI Provider</TabLink>
    </SettingsNote>
  )

  const voyageMissingNote =
    enabled && !voyageSaved ? (
      <SettingsNote>
        {`No ${voyageName} key is saved yet, so passages are ranked by keywords on this device until you add one.`}
      </SettingsNote>
    ) : null

  const keyBlock = (
    <div className="settings-advance-flat-row settings-advance-flat-stack" data-settings-anchor="voyage-key">
      <SecretKeyField
        label={`${voyageName} API key`}
        saved={voyageSaved}
        placeholder={`Paste ${voyageName} API key`}
        value={keyDraft}
        onChange={setKeyDraft}
        onSave={saveVoyageKey}
        hint={
          <>
            {keyDraft.trim() ? (
              <p className="settings-unsaved mt-2" role="status">
                <span className="settings-unsaved-dot" aria-hidden="true" />
                Unsaved changes
              </p>
            ) : null}
            <p className="settings-field-hint mt-2">
              Stored encrypted on this device.
              {keyShared ? ' Used for both the embedding model and the reranker.' : ''}
            </p>
          </>
        }
      />
    </div>
  )

  const embStatusChip = !enabled
    ? { label: 'Off', ready: false }
    : embKind === 'hosted' && embKeyField && !keySetMap?.[embKeyField]
      ? { label: 'Needs key', ready: false }
      : embNotReady
        ? { label: 'Loading', ready: false }
        : { label: 'Ready', ready: true }
  const rerStatusChip = !enabled
    ? { label: 'Off', ready: false }
    : rerKind === 'keyword'
      ? { label: 'No reranker', ready: true }
      : rerKind === 'hosted' && rerKeyField && !keySetMap?.[rerKeyField]
        ? { label: 'Needs key', ready: false }
        : { label: 'Ready', ready: true }

  const testControl = (stage, label) => {
    const result = tests[stage]
    const testing = result?.state === 'testing'
    return (
      <div className="flex items-center justify-end">
        <button
          type="button"
          className="btn-ghost px-3.5 py-2 text-xs"
          onClick={() => void runTest(stage)}
          disabled={testing}
          aria-busy={testing || undefined}
          aria-label={label}
        >
          {testing ? 'Testing…' : 'Test'}
        </button>
        <span className="sr-only" role="status" aria-live="polite">
          {result && !testing ? result.text : ''}
        </span>
      </div>
    )
  }

  const embActiveLabel = humanizeModelName(embModel?.label || embModelId) || providerLabel(embProvider, embProviderId)
  const rerActiveLabel = humanizeModelName(rerModel?.label || rerModelId) || providerLabel(rerProvider, rerProviderId)
  const embOnDevice = embKind === 'onnx' || embKind === 'keyword'
  const rerOnDevice = rerKind === 'onnx' || rerKind === 'keyword'

  return (
    <SettingsPage
      title="Retrieval"
      description="The embedding model indexes your documents and finds passages. The reranker picks the ones that answer the question. Changing the embedding model re-indexes your project."
      onReset={resetAll}
      resetDescription="This turns Find the right passages off and puts the models, the custom server settings and the fallback back to their original values. Your saved keys and documents are not touched."
    >
      <SettingsSection title="Smart retrieval" description="Choose which passages go with each question.">
        <div className="retrieval-master-card" data-settings-anchor="retrieval-toggle">
          <div className="retrieval-master-head">
            <span className="intel-master-icon" aria-hidden="true">
              <Search size={18} strokeWidth={2} />
            </span>
            <div className="retrieval-master-copy">
              <p className="retrieval-master-title">Find the right passages</p>
              <p className="retrieval-master-hint">
                Uses only the resume and document passages that answer each question, instead of whole documents. Off keeps the current behaviour.
              </p>
            </div>
            <ToggleSwitch
              checked={enabled}
              onChange={(v) => void change('retrievalEnabled', !!v)}
              aria-label="Find the right passages"
            />
          </div>
          <div className="retrieval-status-line">
            <span className={`retrieval-chip ${enabled ? 'retrieval-chip-ready' : ''}`.trim()}>
              {enabled ? 'On' : 'Off'}
            </span>
            {lastRun ? <span className="retrieval-last">Last ask · {lastRun}</span> : null}
            {lastError ? <span className="retrieval-last retrieval-last-error">{lastError}</span> : null}
          </div>
        </div>
        {catalog === undefined ? (
          <p className="settings-note settings-note-info" role="status">
            Loading models…
          </p>
        ) : null}
        {catalog === null ? (
          <SettingsNote>The model list is not available right now. Your saved choices are kept.</SettingsNote>
        ) : null}
      </SettingsSection>

      <div
        role="tablist"
        aria-label="Retrieval groups"
        className="retrieval-tablist"
        data-settings-anchor="retrieval-stage-tabs"
      >
        {[
          { id: 'embedding', label: 'Embedding', Icon: Box },
          { id: 'reranker', label: 'Reranker', Icon: ListChecks },
        ].map(({ id, label, Icon }) => (
          <button
            key={id}
            id={`retrieval-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={stageTab === id}
            aria-controls={`retrieval-tabpanel-${id}`}
            tabIndex={stageTab === id ? 0 : -1}
            className={`retrieval-tab ${stageTab === id ? 'retrieval-tab-active' : ''}`.trim()}
            onClick={() => setStageTab(id)}
          >
            <Icon size={13} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      <div
        id="retrieval-tabpanel-embedding"
        role="tabpanel"
        aria-labelledby="retrieval-tab-embedding"
        className="retrieval-tabpanel space-y-3"
        hidden={stageTab !== 'embedding'}
      >
          <div className="retrieval-hero-card aip-like-card">
            <div className="retrieval-hero-row">
              <div className="min-w-0 flex-1">
                <p className="retrieval-hero-title">Active Embedding Model</p>
                <p className="retrieval-hero-sub">
                  {embOnDevice ? 'On-device · Included with VeilAssist' : providerLabel(embProvider, embProviderId)}
                </p>
              </div>
              <div className="retrieval-hero-picker shrink-0">
                <CheckmarkSelect
                  value={embKind === 'keyword' ? embProviderId : embModelId || embProviderId}
                  onChange={(id) => {
                    if (embProviders.some((p) => p.id === id)) void pickEmbeddingProvider(id)
                    else void pickEmbeddingModel(id)
                  }}
                  options={
                    showEmbList
                      ? modelOptions(onnxEmbModels.length ? onnxEmbModels : embModels, embModelId)
                      : embKind === 'keyword'
                        ? providerOptions(embProviders, embProviderId)
                        : modelOptions(embModels, embModelId)
                  }
                  disabled={!enabled || !catalogReady}
                  menuMinWidth={220}
                  aria-label="Active Embedding Model"
                />
              </div>
            </div>
          </div>

          <div className="retrieval-stage-card">
            <div className="retrieval-stage-body">
              <SettingsRow label="Provider" anchor="embedding-provider" disabled={!enabled} reason={OFF_REASON}>
                <CheckmarkSelect
                  value={embProviderId}
                  onChange={(id) => void pickEmbeddingProvider(id)}
                  options={providerOptions(embProviders, embProviderId)}
                  disabled={!enabled || !catalogReady}
                  menuMinWidth={260}
                  aria-label="Embedding provider"
                />
              </SettingsRow>
              {embKind !== 'keyword' && !showEmbList ? (
                <SettingsRow
                  label="Model"
                  hint={embModel?.note || undefined}
                  anchor="embedding-model"
                  disabled={!enabled}
                  reason={OFF_REASON}
                >
                  <CheckmarkSelect
                    value={embModelId}
                    onChange={(id) => void pickEmbeddingModel(id)}
                    options={modelOptions(embModels, embModelId)}
                    disabled={!enabled || !catalogReady}
                    menuMinWidth={280}
                    aria-label="Embedding model"
                  />
                </SettingsRow>
              ) : null}
              {showEmbList ? (
                <div className="pb-2 pt-3" data-settings-anchor="embedding-models">
                  <OnDeviceModelList
                    stage="embedding"
                    models={onnxEmbModels}
                    activeId={embActiveId}
                    status={status}
                    busy={forStage(modelBusy, 'embedding')}
                    notes={forStage(modelNotes, 'embedding')}
                    pendingUseId={pendingUse.embedding || null}
                    canUse={enabled}
                    announce={announce.embedding || ''}
                    onUse={(id) => void useModel('embedding', id)}
                    onDownload={(id) => void prepareModel('embedding', id)}
                    onTest={(id) => void testModel('embedding', id)}
                    onRemove={(id) => void removeModel('embedding', id)}
                  />
                </div>
              ) : null}
              {dimensionList.length > 1 ? (
                <SettingsRow
                  label="Dimensions"
                  hint="Larger sizes are more precise but take more space."
                  anchor="embedding-dimensions"
                  disabled={!enabled}
                  reason={OFF_REASON}
                >
                  <CheckmarkSelect
                    value={String(dimensionList.includes(savedDimensions) ? savedDimensions : Number(embModel?.defaultDimensions) || dimensionList[0])}
                    onChange={(v) => void change('embeddingDimensions', Number(v))}
                    options={dimensionList.map((d) => ({ id: String(d), label: String(d) }))}
                    disabled={!enabled}
                    menuMinWidth={140}
                    aria-label="Embedding dimensions"
                  />
                </SettingsRow>
              ) : null}
              {providerNote(embKind, providerLabel(embProvider, embProviderId), 'index and rank it')}
              {embKeyField === 'nvidiaKey' ? nvidiaNote : null}
              {embKeyField === 'voyageKey' ? voyageMissingNote : null}
              {keySection === 'embedding' ? keyBlock : null}
              <SettingsRow label="Test embedding model" hint={testHint(embKind)} anchor="embedding-test">
                {testControl('embedding', 'Test embedding model')}
              </SettingsRow>
              <TestResult result={tests.embedding} />
            </div>
          </div>

          <div className="retrieval-stage-card">
            <div className="retrieval-stage-head">
              <div>
                <p className="retrieval-stage-title">Document index</p>
                <p className="retrieval-stage-summary">{indexSummary}</p>
              </div>
              <span className={`retrieval-chip ${enabled ? 'retrieval-chip-ready' : ''}`.trim()}>
                {enabled ? 'Ready' : 'Off'}
              </span>
            </div>
            <div className="retrieval-stage-body">
              <SettingsRow label="Re-index documents" hint={indexSummary} anchor="reindex" disabled={!enabled} reason={OFF_REASON}>
                <button
                  type="button"
                  className="btn-ghost px-3.5 py-2 text-xs"
                  onClick={() => void reindex()}
                  disabled={reindexing}
                  aria-busy={reindexing || undefined}
                  aria-label="Re-index documents"
                >
                  {reindexing ? 'Re-indexing…' : 'Re-index'}
                </button>
              </SettingsRow>
            </div>
          </div>
      </div>

      <div
        id="retrieval-tabpanel-reranker"
        role="tabpanel"
        aria-labelledby="retrieval-tab-reranker"
        className="retrieval-tabpanel space-y-3"
        hidden={stageTab !== 'reranker'}
      >
          <div className="retrieval-hero-card aip-like-card">
            <div className="retrieval-hero-row">
              <div className="min-w-0 flex-1">
                <p className="retrieval-hero-title">Active Reranker Model</p>
                <p className="retrieval-hero-sub">
                  {rerOnDevice ? 'On-device · Included with VeilAssist' : providerLabel(rerProvider, rerProviderId)}
                </p>
              </div>
              <div className="retrieval-hero-picker shrink-0">
                <CheckmarkSelect
                  value={rerKind === 'keyword' ? KEYWORD_PROVIDER : rerModelId || rerProviderId}
                  onChange={(id) => {
                    if (id === KEYWORD_PROVIDER || rerProviders.some((p) => p.id === id)) void pickRerankerProvider(id)
                    else void pickRerankerModel(id)
                  }}
                  options={
                    showRerList
                      ? [
                          { id: KEYWORD_PROVIDER, label: 'No reranker' },
                          ...modelOptions(onnxRerModels.length ? onnxRerModels : rerModels, rerModelId),
                        ]
                      : rerKind === 'keyword'
                        ? providerOptions(rerProviders, rerProviderId)
                        : modelOptions(rerModels, rerModelId)
                  }
                  disabled={!enabled || !catalogReady}
                  menuMinWidth={220}
                  aria-label="Active Reranker Model"
                />
              </div>
            </div>
          </div>

          <div className="retrieval-hero-card aip-like-card">
            <SettingsRow
              label="Fall back to the local reranker"
              hint="If a hosted reranker fails, rerank on this device instead of keeping the original order."
              anchor="fallback-local"
              disabled={!enabled}
              reason={OFF_REASON}
            >
              <ToggleSwitch
                checked={fallbackLocal}
                onChange={(v) => void change('retrievalFallbackLocal', !!v)}
                aria-label="Fall back to the local reranker"
              />
            </SettingsRow>
            {rerOnDevice ? (
              <p className="retrieval-hero-footnote">
                Your active reranker already runs on this device, so this changes nothing until you choose a hosted one.
              </p>
            ) : null}
          </div>

          <div className="retrieval-stage-card">
            <div className="retrieval-stage-body">
              <SettingsRow
                label="Provider"
                hint={RERANKER_HINT}
                anchor="reranker-provider"
                disabled={!enabled}
                reason={OFF_REASON}
              >
                <CheckmarkSelect
                  value={rerProviderId}
                  onChange={(id) => void pickRerankerProvider(id)}
                  options={providerOptions(rerProviders, rerProviderId)}
                  disabled={!enabled || !catalogReady}
                  menuMinWidth={260}
                  aria-label="Reranker provider"
                />
              </SettingsRow>
              {rerKind !== 'keyword' && rerKind !== 'custom' && !showRerList ? (
                <SettingsRow
                  label="Model"
                  hint={rerModel?.note || undefined}
                  anchor="reranker-model"
                  disabled={!enabled}
                  reason={OFF_REASON}
                >
                  <CheckmarkSelect
                    value={rerModelId}
                    onChange={(id) => void pickRerankerModel(id)}
                    options={modelOptions(rerModels, rerModelId)}
                    disabled={!enabled || !catalogReady}
                    menuMinWidth={280}
                    aria-label="Reranker model"
                  />
                </SettingsRow>
              ) : null}
              {showRerList ? (
                <div className="pb-2 pt-3" data-settings-anchor="reranker-models">
                  <OnDeviceModelList
                    stage="reranker"
                    models={onnxRerModels}
                    activeId={rerActiveId}
                    noneActive={rerKind === 'keyword'}
                    allowNone
                    status={status}
                    busy={forStage(modelBusy, 'reranker')}
                    notes={forStage(modelNotes, 'reranker')}
                    pendingUseId={pendingUse.reranker || null}
                    canUse={enabled}
                    announce={announce.reranker || ''}
                    onUse={(id) => void useModel('reranker', id)}
                    onUseNone={() => void useNoReranker()}
                    onDownload={(id) => void prepareModel('reranker', id)}
                    onTest={(id) => void testModel('reranker', id)}
                    onRemove={(id) => void removeModel('reranker', id)}
                  />
                </div>
              ) : null}
              {rerKind === 'custom' ? (
                <div className="rerank-slot" data-settings-anchor="custom-reranker">
                  <CustomRerankerCard
                    provider={rerProvider}
                    url={customUrl}
                    model={customModel}
                    format={customFormat}
                    keySaved={customKeySaved}
                    custom={status?.custom}
                    enabled={enabled}
                    test={customTest}
                    onChange={changeCustom}
                    onSaveKey={saveCustomKey}
                    onClearKey={onClearKey ? clearCustomKey : undefined}
                    onTest={() => void runCustomTest()}
                  />
                </div>
              ) : (
                providerNote(rerKind, providerLabel(rerProvider, rerProviderId), 'rank the passages')
              )}
              {rerKeyField === 'nvidiaKey' && embKeyField !== 'nvidiaKey' ? nvidiaNote : null}
              {rerKeyField === 'voyageKey' && keySection === 'reranker' ? voyageMissingNote : null}
              {keySection === 'reranker' ? keyBlock : null}
              {rerKind !== 'custom' ? (
                <>
                  <SettingsRow label="Test reranker" hint={testHint(rerKind)} anchor="reranker-test">
                    {testControl('reranker', 'Test reranker')}
                  </SettingsRow>
                  <TestResult result={tests.reranker} />
                </>
              ) : null}
            </div>
          </div>
      </div>

      <p className="sr-only">
        Active models: embedding {embActiveLabel}; reranker {rerActiveLabel}. Status embedding {embStatusChip.label}; reranker{' '}
        {rerStatusChip.label}.
      </p>
    </SettingsPage>
  )
}
