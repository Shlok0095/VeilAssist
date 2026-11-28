// Copyright (c) 2026 VeilAssist. All rights reserved.
// Smart retrieval service: picks the passages of the active resume / documents / JD that answer a question.
//   lexical prefilter (BM25) -> embeddings (on-device model or hosted) fused by RRF -> reranker (optional)
// Hosted keys are read from the store at call time, sent only in the Authorization header, and never stored,
// logged or copied into any status or error text. On-device models (provider 'onnx') need no key: they run in a
// worker thread and search() never waits for a download or a load. search() never throws: any failure returns
// the best result so far.

const C = require('./constants.cjs')
const { getCatalog, resolveEmbedding, resolveReranker, getOnnxModelSpec, bestFor } = require('./catalog.cjs')
const { tokenize, bm25Rank } = require('./bm25.cjs')
const { cosine, rrfFuse } = require('./fusion.cjs')
const chunkers = require('./chunkers.cjs')
const { sha1, embeddingCacheKey, createLruCache } = require('./cache.cjs')
const { RetrievalError, toRetrievalError, USER_MESSAGES } = require('./http.cjs')
const modelFiles = require('./modelFiles.cjs')
const customReranker = require('./customReranker.cjs')
const customRerank = require('./providers/customRerank.cjs')
const voyage = require('./providers/voyage.cjs')
const nvidia = require('./providers/nvidia.cjs')
const onnx = require('./providers/onnx.cjs')
const { createOnnxRunner } = require('./onnxRunner.cjs')

const os = require('node:os')

const PROVIDERS = { voyage, nvidia }
const NOT_IN_LIST = 'That model is not in the list.'
const HEAL_CODES = new Set(['download', 'load', 'inference'])
const IN_USE = 'This model is in use. Choose another one first.'
const STAGE_LABEL = { embedding: 'Embeddings', reranker: 'Reranker' }
const LOCAL_STATES = new Set(['missing', 'downloading', 'loading', 'ready', 'error'])

function clamp(value, min, max, fallback) {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function normalizeCorpus(corpus) {
  if (!Array.isArray(corpus)) return []
  const out = []
  corpus.forEach((p, i) => {
    if (!p || typeof p !== 'object') return
    const text = typeof p.text === 'string' ? p.text : ''
    if (!text.trim()) return
    const passage = {
      id: p.id != null && String(p.id) ? String(p.id) : `p${i}`,
      text,
      source: typeof p.source === 'string' && p.source ? p.source : 'document',
    }
    if (p.title) passage.title = String(p.title)
    out.push(passage)
  })
  return out
}

/** Hosted providers that implement rerank() (NVIDIA has no working reranker), an on-device reranker or a custom server. */
function canRerank(info) {
  if (info.onDevice || info.custom) return true
  const prov = PROVIDERS[info.provider]
  return Boolean(info.hosted && prov && typeof prov.rerank === 'function')
}

function documentKey(passage) {
  return String(passage.id).split(':').slice(0, 2).join(':') || passage.source
}

function countDocuments(passages) {
  return new Set(passages.map(documentKey)).size
}

/** Settle with `promise`, or reject with a timeout error as soon as `signal` aborts (the work itself keeps going). */
function raceSignal(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) {
    promise.catch(() => {})
    return Promise.reject(new RetrievalError('timeout'))
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new RetrievalError('timeout'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

/**
 * @param {{
 *   getStore: (key: string) => any,
 *   fetchImpl?: typeof fetch,
 *   now?: () => number,
 *   cache?: { get(k: string): any, set(k: string, v: any): void },
 *   sleep?: (ms: number) => Promise<void>,
 *   retryDelayMs?: number | ((attempt: number) => number),
 *   timeouts?: Partial<typeof C.STAGE_TIMEOUT_MS>,
 *   modelDir?: string,
 *   runner?: { embed, rerank, prepare, getState, release?, remove?, dispose? },
 *   system?: { ramGb: number, cpus: number } | (() => { ramGb: number, cpus: number }),
 *   onProgress?: (event: { stage: string, model: string, state: string, progress?: number }) => void,
 * }} options
 */
function createRetrievalService({
  getStore,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  cache,
  sleep,
  retryDelayMs,
  timeouts,
  modelDir,
  runner: injectedRunner,
  onProgress,
  system: systemOverride,
} = {}) {
  const vectors =
    cache && typeof cache.get === 'function' && typeof cache.set === 'function' ? cache : createLruCache(C.CACHE_MAX_ENTRIES)
  const stageTimeout = { ...C.STAGE_TIMEOUT_MS, ...(timeouts || {}) }
  const state = { lastError: null, lastLatencyMs: null, lastMethod: null, corpus: [] }
  // In memory only: the request format that worked for the saved server address, and the last Test result.
  const customMemory = { endpoint: null, format: null, lastTest: null }
  const hashMemo = new Map()
  const warming = new Map() // 'stage|model' -> Promise<{ ok, error?, code? }>
  const lastFailure = new Map() // 'stage|model' -> timestamp of the last failed prepare
  let runner = injectedRunner || null

  function store(key, fallback) {
    try {
      const value = typeof getStore === 'function' ? getStore(key) : undefined
      return value === undefined || value === null ? fallback : value
    } catch {
      return fallback
    }
  }

  function textHash(text) {
    let h = hashMemo.get(text)
    if (!h) {
      if (hashMemo.size > 8000) hashMemo.clear()
      h = sha1(text)
      hashMemo.set(text, h)
    }
    return h
  }

  function customSettings() {
    return customReranker.resolveCustomConfig({
      url: store('customRerankerUrl', ''),
      key: store('customRerankerKey', ''),
      model: store('customRerankerModel', ''),
      format: store('customRerankerFormat', 'auto'),
    })
  }

  function config() {
    const custom = customSettings()
    const reranker = resolveReranker(store('rerankerProvider', C.LOCAL_PROVIDER), store('rerankerModel', ''), custom.configured)
    if (reranker.custom) reranker.model = custom.model
    return {
      custom,
      // The real store always has values (defaults live in lib/store.js); a missing value means "no model, no network".
      embedding: resolveEmbedding(store('embeddingProvider', C.LOCAL_PROVIDER), store('embeddingModel', ''), store('embeddingDimensions', 0)),
      reranker,
      fallbackLocal: store('retrievalFallbackLocal', true) !== false,
    }
  }

  function keyFor(info) {
    if (!info.keyField) return ''
    const value = store(info.keyField, '')
    return typeof value === 'string' ? value.trim() : ''
  }

  function vectorKey(emb, inputType, text) {
    return embeddingCacheKey(emb.provider, emb.model, emb.dimensions, inputType, textHash(text))
  }

  function requestOptions(signal, timeoutMs) {
    return { fetchImpl, signal, timeoutMs, retryDelayMs, sleep }
  }

  function failureText(stage, info, err) {
    const where = info.onDevice ? 'On this device' : info.custom ? 'Custom server' : info.label
    return `${STAGE_LABEL[stage]} (${where}): ${String(err.message).replace(/\.+$/, '')}.`
  }

  // ---------- on-device models ----------

  function getRunner() {
    if (!runner) runner = createOnnxRunner({ modelDir })
    return runner
  }

  function runnerState(stage, model) {
    try {
      const s = getRunner().getState(stage, model)
      if (s && typeof s === 'object' && typeof s.state === 'string') return s
    } catch {
      // fall through
    }
    return { state: 'missing', progress: 0 }
  }

  function emitProgress(stage, info, event) {
    if (typeof onProgress !== 'function' || !event) return
    try {
      onProgress({ stage, model: info.model, state: event.state, progress: event.progress })
    } catch {
      // a listener must never break retrieval
    }
  }

  /**
   * Download (if needed) and load a model in the background. One call per stage+model at a time; never rejects.
   * keep:false downloads and checks a model without making it the loaded one (the loaded model stays in memory)
   * and keeps a failure out of the status line, because the caller gets the error back directly.
   */
  function warm(stage, info, { keep = true } = {}) {
    const key = `${stage}|${info.model}${keep ? '' : '|probe'}`
    if (warming.has(key)) return warming.get(key)
    const job = (async () => {
      try {
        await prepareWithHealing(stage, info, keep)
        if (keep) lastFailure.delete(key)
        return { ok: true }
      } catch (err) {
        const e = err instanceof RetrievalError ? err : new RetrievalError('load')
        if (keep) {
          lastFailure.set(key, now())
          state.lastError = failureText(stage, info, e)
        }
        return { ok: false, error: e.message, code: e.code }
      } finally {
        warming.delete(key)
      }
    })()
    warming.set(key, job)
    return job
  }

  /** The folder all models live in: the modelDir option, or the one the runner uses. null when neither is known. */
  function modelRoot() {
    if (typeof modelDir === 'string' && modelDir) return modelDir
    try {
      const own = getRunner().modelDir
      return typeof own === 'string' && own ? own : null
    } catch {
      return null
    }
  }

  /**
   * runner.prepare() with the on-disk guarantees around it:
   *  - success writes the completion marker, so only a downloaded AND loaded model is ever reported as installed;
   *  - a failure for a model WITHOUT a valid marker means whatever is in its folder may be a truncated download:
   *    the folder (and nothing else) is deleted, a load / inference failure is retried once from scratch, and a
   *    second failure leaves no half folder behind; a network failure only cleans up so a retry starts clean;
   *  - a model with a valid marker that fails keeps its files (the problem is not a bad download).
   */
  async function prepareWithHealing(stage, info, keep) {
    const run = () => getRunner().prepare(stage, info.model, (event) => emitProgress(stage, info, event), keep ? undefined : { keep: false })
    const root = modelRoot()
    const spec = getOnnxModelSpec(stage, info.model)
    const canHeal = Boolean(root && spec)
    const discard = async (freshWorker) => {
      if (freshWorker) {
        // A retry in the same worker thread can trip over the failed attempt's leftovers, so start a clean one.
        try {
          if (typeof runner.restart === 'function') await runner.restart()
          else if (typeof runner.release === 'function') await runner.release(stage, info.model)
        } catch {
          // nothing loaded, nothing to unload
        }
      }
      try {
        modelFiles.removeModelFolder(root, spec.id)
      } catch {
        // the folder could not be removed right now; the next attempt will try again
      }
    }
    try {
      await run()
    } catch (err) {
      const e = err instanceof RetrievalError ? err : new RetrievalError('load')
      if (!canHeal || !HEAL_CODES.has(e.code) || modelFiles.isDownloaded(root, spec)) throw err
      await discard(e.code !== 'download')
      if (e.code === 'download') throw err
      try {
        await run()
      } catch (again) {
        await discard(false) // keep the runner's error state; nothing is loaded after a failed load
        throw again
      }
    }
    if (canHeal) modelFiles.writeMarker(root, spec)
  }

  /** The settings of a catalog on-device model as the pipeline sees it, or null when the id is not in the list. */
  function catalogInfo(stage, modelId) {
    const spec = typeof modelId === 'string' ? getOnnxModelSpec(stage, modelId) : null
    return spec ? { provider: C.ONNX_PROVIDER, label: 'On this device (AI model)', model: spec.id, onDevice: true } : null
  }

  function activeInfo(stage) {
    const cfg = config()
    return stage === 'embedding' ? cfg.embedding : stage === 'reranker' ? cfg.reranker : null
  }

  function systemInfo() {
    try {
      const given = typeof systemOverride === 'function' ? systemOverride() : systemOverride
      if (given && typeof given === 'object') return { ramGb: Number(given.ramGb), cpus: Number(given.cpus) }
    } catch {
      // fall back to the real machine
    }
    return { ramGb: Math.round((os.totalmem() / 2 ** 30) * 10) / 10, cpus: os.cpus().length }
  }

  /** Drop every cached vector of one on-device model (its files are gone or it is no longer wanted). */
  function forgetVectors(model) {
    if (typeof vectors.keys !== 'function' || typeof vectors.delete !== 'function') return
    const prefix = `${C.ONNX_PROVIDER}|${model}|`
    for (const key of [...vectors.keys()]) if (String(key).startsWith(prefix)) vectors.delete(key)
  }

  /**
   * Throws unless the on-device model is loaded: 'warming' while it downloads/loads (a background prepare is
   * started if none is running), or the model's own failure. Never waits.
   */
  function requireReady(stage, info) {
    const st = runnerState(stage, info.model)
    if (st.state === 'ready') return
    const key = `${stage}|${info.model}`
    const recentFailure = lastFailure.has(key) && now() - lastFailure.get(key) < C.ONNX_RETRY_MS
    if (!warming.has(key) && !recentFailure) warm(stage, info)
    if (st.state === 'error') throw new RetrievalError(st.error === USER_MESSAGES.download ? 'download' : 'load')
    throw new RetrievalError('warming')
  }

  /** Rerank passages with the user's own server; remembers which request format worked (in memory only). */
  async function rerankWithCustomServer(custom, query, documents, signal, timeoutMs) {
    const out = await customRerank.rerank({
      endpoint: custom.endpoint,
      apiKey: custom.apiKey,
      model: custom.model,
      format: custom.format,
      hint: customMemory.endpoint === custom.endpoint ? customMemory.format : null,
      query,
      documents,
      fetchImpl,
      signal,
      timeoutMs,
    })
    customMemory.endpoint = custom.endpoint
    customMemory.format = out.format
    return out.ranked
  }

  /** Vectors for `texts` (same order); only texts missing from the cache go to the provider, in batches. */
  async function embedTexts({ emb, apiKey, texts, inputType, signal, timeoutMs }) {
    const onDevice = emb.onDevice
    const prov = onDevice ? onnx : PROVIDERS[emb.provider]
    const result = new Array(texts.length)
    const pending = new Map() // cache key -> { text, slots: number[] }
    texts.forEach((text, i) => {
      const key = vectorKey(emb, inputType, text)
      const hit = vectors.get(key)
      if (hit) {
        result[i] = hit
        return
      }
      const entry = pending.get(key)
      if (entry) entry.slots.push(i)
      else pending.set(key, { text, slots: [i] })
    })
    const entries = [...pending.entries()]
    const limit = onDevice ? C.ONNX_EMBED_BATCH : C.EMBED_BATCH
    const batchSize = Math.max(1, Math.min(limit, prov.maxEmbedBatch || limit))
    for (let start = 0; start < entries.length; start += batchSize) {
      const batch = entries.slice(start, start + batchSize)
      const batchTexts = batch.map(([, e]) => e.text)
      const job = onDevice
        ? onnx.embed({ runner: getRunner(), model: emb.model, texts: batchTexts, inputType })
        : prov.embed({
            apiKey,
            model: emb.model,
            texts: batchTexts,
            inputType,
            dimensions: emb.dimensions,
            ...requestOptions(signal, timeoutMs),
          })
      // Keep the vectors even when the caller already gave up on its budget: the next search finds them cached.
      job.then(
        (embedded) => batch.forEach(([key], k) => vectors.set(key, embedded[k])),
        () => {},
      )
      const embedded = await raceSignal(job, signal)
      batch.forEach(([, e], k) => {
        for (const slot of e.slots) result[slot] = embedded[k]
      })
    }
    return result
  }

  // ---------- public: catalog / status ----------

  function localStage(stage, info) {
    if (!info.onDevice) return { state: 'not-needed' }
    const st = runnerState(stage, info.model)
    const out = { state: LOCAL_STATES.has(st.state) ? st.state : 'missing' }
    if (out.state === 'downloading') out.progress = clamp(st.progress, 0, 100, 0)
    const spec = getOnnxModelSpec(stage, info.model)
    if (spec) out.sizeMb = spec.sizeMb
    if (out.state === 'error') out.error = typeof st.error === 'string' && st.error ? st.error.slice(0, 200) : USER_MESSAGES.load
    if (typeof st.downloaded === 'boolean') out.downloaded = st.downloaded
    return out
  }

  function modelStates(stage) {
    const list = stage === 'reranker' ? C.ONNX_RERANK_MODELS : C.ONNX_EMBED_MODELS
    const out = {}
    for (const spec of list) {
      const st = runnerState(stage, spec.id)
      out[spec.id] = {
        state: LOCAL_STATES.has(st.state) ? st.state : 'missing',
        progress: clamp(st.progress, 0, 100, 0),
        downloaded: st.downloaded === true,
        onDiskMb: Number.isFinite(Number(st.onDiskMb)) ? Number(st.onDiskMb) : 0,
      }
    }
    return out
  }

  /** Where the passages would go and how the saved server is set up. Never the address path, query or key. */
  function customStatus(cfg) {
    const c = cfg.custom
    const selected = String(store('rerankerProvider', '')).trim().toLowerCase() === 'custom'
    const learned = customMemory.endpoint && customMemory.endpoint === c.endpoint ? customMemory.format : null
    const lastTest = customMemory.lastTest && customMemory.lastTest.endpoint === c.endpoint ? customMemory.lastTest : null
    return {
      selected,
      configured: c.configured,
      host: c.configured ? c.host : null,
      scope: c.configured ? c.scope : null,
      format: c.format === 'auto' && learned ? learned : c.format,
      keyPresent: c.keyPresent,
      problem: c.problem || (selected && !c.configured && !String(store('customRerankerUrl', '')).trim() ? customReranker.PROBLEMS.missing : null),
      lastTest: lastTest ? { ok: lastTest.ok, latencyMs: lastTest.latencyMs, format: lastTest.format, at: lastTest.at } : null,
    }
  }

  function getStatus() {
    const cfg = config()
    const emb = cfg.embedding
    const rer = cfg.reranker
    let indexed = 0
    if (emb.hosted || emb.onDevice) {
      for (const p of state.corpus) if (vectors.get(vectorKey(emb, 'document', p.text)) !== undefined) indexed += 1
    }
    const system = systemInfo()
    return {
      enabled: store('retrievalEnabled', false) === true,
      embedding: {
        provider: emb.provider,
        model: emb.model,
        dimensions: emb.dimensions,
        keyPresent: Boolean(keyFor(emb)),
        hosted: emb.hosted,
      },
      reranker: {
        provider: rer.provider,
        model: rer.model,
        keyPresent: Boolean(keyFor(rer)),
        hosted: rer.hosted,
      },
      local: {
        embedding: localStage('embedding', emb),
        reranker: localStage('reranker', rer),
      },
      models: { embedding: modelStates('embedding'), reranker: modelStates('reranker') },
      custom: customStatus(cfg),
      system,
      bestFor: bestFor(system),
      fallbackLocal: cfg.fallbackLocal,
      corpus: { documents: countDocuments(state.corpus), passages: state.corpus.length, indexed },
      lastError: state.lastError,
      lastLatencyMs: state.lastLatencyMs,
      lastMethod: state.lastMethod,
    }
  }

  /**
   * Make an on-device model ready (download + load). Without modelId it prepares the active model (and resolves
   * { ok: true } at once for any other provider). With a catalog modelId it downloads and checks THAT model
   * without changing the active one: the model that is in use stays loaded.
   */
  async function prepare(stage, modelId) {
    try {
      const active = activeInfo(stage)
      if (!active) return { ok: false, error: 'Unknown stage' }
      if (modelId === undefined || modelId === null || modelId === '') {
        if (!active.onDevice) return { ok: true }
        const done = await warm(stage, active)
        return done.ok ? { ok: true } : { ok: false, error: done.error }
      }
      const info = catalogInfo(stage, modelId)
      if (!info) return { ok: false, error: NOT_IN_LIST }
      const done = await warm(stage, info, { keep: active.onDevice && active.model === info.model })
      return done.ok ? { ok: true } : { ok: false, error: done.error }
    } catch {
      return { ok: false, error: USER_MESSAGES.unknown }
    }
  }

  /**
   * Delete one downloaded on-device model: unload it from the worker, remove its folder (always inside modelDir),
   * reset its state and forget its cached vectors. Refuses the model that is in use right now.
   * @returns {Promise<{ ok: boolean, error?: string, code?: 'in-use' | 'unknown-model' }>}
   */
  async function removeModel(stage, modelId) {
    try {
      const active = activeInfo(stage)
      if (!active) return { ok: false, error: 'Unknown stage' }
      const info = catalogInfo(stage, modelId)
      if (!info) return { ok: false, error: NOT_IN_LIST, code: 'unknown-model' }
      if (active.onDevice && active.model === info.model) return { ok: false, error: IN_USE, code: 'in-use' }
      const runnerInstance = getRunner()
      if (typeof runnerInstance.remove !== 'function') return { ok: false, error: USER_MESSAGES.unknown }
      await runnerInstance.remove(stage, info.model)
      if (stage === 'embedding') forgetVectors(info.model)
      lastFailure.delete(`${stage}|${info.model}`)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: toRetrievalError(err).message }
    }
  }

  /** Send the saved server one tiny rerank and check it prefers the right passage. */
  async function testCustomServer(custom, started) {
    const elapsed = () => Math.max(0, now() - started)
    try {
      const out = await customRerank.rerank({
        endpoint: custom.endpoint,
        apiKey: custom.apiKey,
        model: custom.model,
        format: custom.format,
        hint: customMemory.endpoint === custom.endpoint ? customMemory.format : null,
        query: 'capital of France',
        documents: ['Paris is the capital of France.', 'Bananas are rich in potassium.'],
        fetchImpl,
        timeoutMs: stageTimeout.customTest,
      })
      const scoreOf = (index) => out.ranked.find((r) => r.index === index).score
      if (!(scoreOf(0) > scoreOf(1))) throw new RetrievalError('bad-scores')
      customMemory.endpoint = custom.endpoint
      customMemory.format = out.format
      const latencyMs = elapsed()
      customMemory.lastTest = { endpoint: custom.endpoint, ok: true, latencyMs, format: out.format, at: now() }
      return { ok: true, latencyMs, detail: `Works (${out.format} format)` }
    } catch (err) {
      const latencyMs = elapsed()
      customMemory.lastTest = { endpoint: custom.endpoint, ok: false, latencyMs, format: custom.format, at: now() }
      return { ok: false, latencyMs, error: toRetrievalError(err).message }
    }
  }

  /**
   * One tiny real call with the configured provider, model and key (on-device: prepare, then one tiny run).
   * With a catalog modelId it tests that on-device model instead; a model that is not the active one is loaded for
   * the call only, so the active model stays in memory.
   */
  async function test(stage, modelId) {
    const started = now()
    const elapsed = () => Math.max(0, now() - started)
    try {
      if (stage === 'reranker' && (modelId === undefined || modelId === null || modelId === '')) {
        const cfg = config()
        const selected = String(store('rerankerProvider', '')).trim().toLowerCase() === 'custom'
        if (selected && !cfg.custom.configured) {
          return { ok: false, latencyMs: 0, error: cfg.custom.problem || customReranker.PROBLEMS.missing }
        }
        if (cfg.reranker.custom) return await testCustomServer(cfg.custom, started)
      }
      const active = activeInfo(stage)
      let info = active
      let transient = false
      if (active && modelId !== undefined && modelId !== null && modelId !== '') {
        info = catalogInfo(stage, modelId)
        if (!info) return { ok: false, latencyMs: 0, error: NOT_IN_LIST }
        transient = !(active.onDevice && active.model === info.model)
      }
      if (!info) return { ok: false, latencyMs: 0, error: 'Unknown test' }
      if (info.onDevice) {
        const ready = await warm(stage, info, { keep: !transient })
        if (!ready.ok) return { ok: false, latencyMs: elapsed(), error: ready.error }
        const t0 = now()
        if (stage === 'embedding') {
          const out = await onnx.embed({ runner: getRunner(), model: info.model, texts: ['VeilAssist connection test'], inputType: 'query', ephemeral: transient })
          if (!out.length || !out[0].length) throw new RetrievalError('bad-response')
        } else {
          const out = await onnx.rerank({
            runner: getRunner(),
            model: info.model,
            query: 'What is the capital of France?',
            documents: ['Paris is the capital of France.', 'Bananas are rich in potassium.'],
            ephemeral: transient,
          })
          if (!out.length) throw new RetrievalError('bad-response')
        }
        return { ok: true, latencyMs: Math.max(0, now() - t0) }
      }
      if (!info.hosted || (stage === 'reranker' && !canRerank(info))) return { ok: true, latencyMs: 0 }
      const apiKey = keyFor(info)
      if (!apiKey) return { ok: false, latencyMs: 0, error: `Add your ${info.label} key first` }
      const prov = PROVIDERS[info.provider]
      const opts = requestOptions(undefined, stageTimeout.test)
      if (stage === 'embedding') {
        const out = await prov.embed({
          apiKey,
          model: info.model,
          texts: ['VeilAssist connection test'],
          inputType: 'query',
          dimensions: info.dimensions,
          ...opts,
        })
        if (!out.length || !out[0].length) throw new RetrievalError('bad-response')
      } else {
        const out = await prov.rerank({
          apiKey,
          model: info.model,
          query: 'What is the capital of France?',
          documents: ['Paris is the capital of France.', 'Bananas are rich in potassium.'],
          topK: 2,
          ...opts,
        })
        if (!out.length) throw new RetrievalError('bad-response')
      }
      return { ok: true, latencyMs: elapsed() }
    } catch (err) {
      return { ok: false, latencyMs: elapsed(), error: toRetrievalError(err).message }
    }
  }

  // ---------- public: corpus ----------

  function buildCorpus(input) {
    let passages = []
    try {
      passages = chunkers.buildCorpus(input || {})
    } catch {
      passages = []
    }
    state.corpus = passages
    return passages
  }

  /**
   * Embed every passage (cached). For an on-device model this first waits for the model to be ready (it may
   * download), so call it in the background, never on the Ask path.
   */
  async function indexCorpus(passages) {
    const list = normalizeCorpus(passages)
    state.corpus = list
    const total = list.length
    const countIndexed = (emb) => list.reduce((n, p) => n + (vectors.get(vectorKey(emb, 'document', p.text)) !== undefined ? 1 : 0), 0)
    const ctl = new AbortController()
    let timer = null
    try {
      const cfg = config()
      const emb = cfg.embedding
      if (!(emb.hosted || emb.onDevice) || !total) return { passages: total, indexed: 0 }
      let apiKey = ''
      if (emb.onDevice) {
        const ready = await warm('embedding', emb)
        if (!ready.ok) return { passages: total, indexed: countIndexed(emb), degraded: ready.code || 'load' }
      } else {
        apiKey = keyFor(emb)
        if (!apiKey) {
          state.lastError = `${STAGE_LABEL.embedding} (${emb.label}): ${USER_MESSAGES['no-key']}.`
          return { passages: total, indexed: 0, degraded: 'no-key' }
        }
      }
      timer = setTimeout(() => ctl.abort(), C.INDEX_BUDGET_MS)
      try {
        await embedTexts({
          emb,
          apiKey,
          texts: list.map((p) => p.text),
          inputType: 'document',
          signal: ctl.signal,
          timeoutMs: stageTimeout.index,
        })
        state.lastError = null
        return { passages: total, indexed: countIndexed(emb) }
      } catch (err) {
        const e = toRetrievalError(err)
        state.lastError = failureText('embedding', emb, e)
        return { passages: total, indexed: countIndexed(emb), degraded: e.code }
      }
    } catch (err) {
      return { passages: total, indexed: 0, degraded: toRetrievalError(err).code }
    } finally {
      if (timer) clearTimeout(timer)
      ctl.abort()
    }
  }

  // ---------- public: search ----------

  async function runSearch({ query, corpus, topK, budgetMs }, started) {
    const q = String(query ?? '').trim()
    const list = normalizeCorpus(corpus)
    const k = clamp(topK, 1, 50, C.DEFAULT_TOP_K)
    const budget = clamp(budgetMs, 1, 120000, C.DEFAULT_BUDGET_MS)
    state.corpus = list
    const base = { passages: [], method: 'lexical', latencyMs: 0 }
    if (!q) return { ...base, degraded: 'empty-query' }
    if (!list.length) return base

    const cfg = config()
    const bm = bm25Rank(q, list, { limit: C.BM25_TOP })
    const lexicalOrder = bm.map((r) => ({ index: r.index, score: r.score }))
    let order = lexicalOrder
    let method = 'lexical'
    let degraded = null
    let degradedStage = null
    let errorText = null
    let failed = false // a model stage did not complete (missing key and "still warming up" count)

    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), budget)

    const degrade = (stage, info, err) => {
      failed = true
      if (degraded) return
      const e = toRetrievalError(err)
      degraded = e.code
      degradedStage = stage
      if (e.code === 'warming') errorText = null // not an error: the model is simply not ready yet
      else if (e.code === 'no-key') {
        errorText = `${STAGE_LABEL[stage]} (${info.label}): ${USER_MESSAGES['no-key']}, so ranking stayed on this device.`
      } else errorText = failureText(stage, info, e)
    }

    try {
      // ---- stage 2: embeddings + reciprocal rank fusion ----
      const emb = cfg.embedding
      if (emb.hosted || emb.onDevice) {
        const apiKey = emb.onDevice ? '' : keyFor(emb)
        if (!emb.onDevice && !apiKey) {
          degrade('embedding', emb, new RetrievalError('no-key'))
        } else {
          try {
            if (emb.onDevice) requireReady('embedding', emb)
            const keys = list.map((p) => vectorKey(emb, 'document', p.text))
            const bmSet = new Set(bm.map((r) => r.index))
            let missing = []
            keys.forEach((key, i) => {
              if (vectors.get(key) === undefined) missing.push(i)
            })
            if (list.length > C.ON_DEMAND_EMBED_MAX) missing = missing.filter((i) => bmSet.has(i))
            const timeoutMs = Math.min(stageTimeout.embedding, budget)
            const [queryVecs] = await Promise.all([
              embedTexts({ emb, apiKey, texts: [q], inputType: 'query', signal: ctl.signal, timeoutMs }),
              missing.length
                ? embedTexts({ emb, apiKey, texts: missing.map((i) => list[i].text), inputType: 'document', signal: ctl.signal, timeoutMs })
                : Promise.resolve([]),
            ])
            const qVec = queryVecs[0]
            const dense = []
            keys.forEach((key, i) => {
              const v = vectors.get(key)
              // Vectors of another size can only come from another model; never compare them.
              if (v && v.length === qVec.length) dense.push({ index: i, score: cosine(qVec, v) })
            })
            dense.sort((a, b) => b.score - a.score || a.index - b.index)
            const denseTop = dense.slice(0, C.DENSE_TOP)
            const fused = rrfFuse([bm.map((r) => r.index), denseTop.map((r) => r.index)], { k: C.RRF_K })
            if (fused.length) {
              order = fused.map((f) => ({ index: f.id, score: f.score }))
              method = emb.provider
            }
          } catch (err) {
            degrade('embedding', emb, err)
          }
        }
      }

      // ---- stage 3: reranker (hosted, or an optional on-device cross-encoder) ----
      const rer = cfg.reranker
      if (canRerank(rer) && (cfg.fallbackLocal || !failed)) {
        let blocked = null
        let apiKey = ''
        if (rer.onDevice) {
          try {
            requireReady('reranker', rer)
          } catch (err) {
            blocked = err
          }
        } else if (!rer.custom) {
          // a custom server needs no key: it was already checked as a usable address
          apiKey = keyFor(rer)
          if (!apiKey) blocked = new RetrievalError('no-key')
        }
        if (blocked) {
          degrade('reranker', rer, blocked)
        } else if (ctl.signal.aborted) {
          degrade('reranker', rer, new RetrievalError('timeout'))
        } else {
          const maxCandidates = rer.onDevice ? C.RERANK_CANDIDATES_ONNX : rer.custom ? C.RERANK_CANDIDATES_CUSTOM : C.RERANK_CANDIDATES
          const candidates = order.length
            ? order.slice(0, maxCandidates).map((o) => o.index)
            : list.slice(0, maxCandidates).map((_, i) => i)
          if (candidates.length >= 2) {
            try {
              const documents = candidates.map((i) => list[i].text)
              const ranked = rer.onDevice
                ? await raceSignal(onnx.rerank({ runner: getRunner(), model: rer.model, query: q, documents }), ctl.signal)
                : rer.custom
                  ? await rerankWithCustomServer(cfg.custom, q, documents, ctl.signal, Math.min(stageTimeout.customReranker, budget))
                  : await PROVIDERS[rer.provider].rerank({
                      apiKey,
                      model: rer.model,
                      query: q,
                      documents,
                      topK: Math.min(k, candidates.length),
                      ...requestOptions(ctl.signal, Math.min(stageTimeout.reranker, budget)),
                    })
              const reranked = ranked.map((r) => ({ index: candidates[r.index], score: r.score }))
              if (rer.onDevice || rer.custom) {
                // Only the shortlist is reordered; everything after it keeps its fused position.
                const used = new Set(reranked.map((r) => r.index))
                order = reranked.concat(order.filter((o) => !used.has(o.index)))
              } else {
                order = reranked
              }
              method = rer.provider
            } catch (err) {
              degrade('reranker', rer, err)
            }
          }
        }
      }

      // Without local fallback a failed model stage leaves the plain lexical order (still flagged as degraded).
      if (failed && !cfg.fallbackLocal) {
        order = lexicalOrder
        method = 'lexical'
      }
      if (!order.length && !degraded) {
        degraded = 'no-match'
        degradedStage = 'lexical'
      }
    } catch (err) {
      if (!degraded) {
        degraded = toRetrievalError(err).code
        degradedStage = 'search'
      }
    } finally {
      clearTimeout(timer)
      ctl.abort()
    }

    const passages = order.slice(0, k).map(({ index, score }) => {
      const p = list[index]
      const out = { id: p.id, text: p.text, source: p.source }
      if (p.title) out.title = p.title
      out.score = score
      return out
    })
    if (degraded !== 'warming') state.lastError = errorText
    const result = { passages, method, latencyMs: Math.max(0, now() - started) }
    if (degraded) {
      result.degraded = degraded
      result.degradedStage = degradedStage
    }
    return result
  }

  /**
   * @returns {Promise<{ passages: object[], method: 'onnx'|'voyage'|'nvidia'|'lexical', latencyMs: number, degraded?: string }>}
   * degraded 'warming' = the on-device model is still downloading/loading (lexical result returned at once).
   */
  async function search(args) {
    const started = now()
    let result
    try {
      const input = args && typeof args === 'object' ? args : {}
      result = await runSearch(
        {
          query: input.query,
          corpus: input.corpus,
          topK: input.topK === undefined ? C.DEFAULT_TOP_K : input.topK,
          budgetMs: input.budgetMs === undefined ? C.DEFAULT_BUDGET_MS : input.budgetMs,
        },
        started,
      )
    } catch {
      result = { passages: [], method: 'lexical', latencyMs: Math.max(0, now() - started), degraded: 'unknown' }
      state.lastError = 'Ranking failed unexpectedly.'
    }
    result.latencyMs = Math.max(0, now() - started)
    state.lastLatencyMs = result.latencyMs
    state.lastMethod = result.method
    return result
  }

  /**
   * Forget everything derived from the user's documents: the indexed passages, every cached vector and the text
   * hashes. Downloaded model files are NOT touched (they hold no personal data). Used by "Delete all my data".
   */
  function clearCaches() {
    try {
      if (typeof vectors.clear === 'function') vectors.clear()
    } catch {
      // nothing to clear
    }
    hashMemo.clear()
    state.corpus = []
    state.lastError = null
    customMemory.lastTest = null
  }

  /** Stop the on-device worker thread (if one was started). Safe to call more than once. */
  function dispose() {
    warming.clear()
    if (runner && typeof runner.dispose === 'function') {
      try {
        runner.dispose()
      } catch {
        // nothing left to stop
      }
    }
  }

  return {
    getCatalog,
    getStatus,
    test,
    prepare,
    removeModel,
    buildCorpus,
    indexCorpus,
    search,
    clearCaches,
    dispose,
  }
}

module.exports = {
  createRetrievalService,
  getCatalog,
  createOnnxRunner,
  // pure pieces
  tokenize,
  bm25Rank,
  cosine,
  rrfFuse,
  chunkers,
  buildCorpus: chunkers.buildCorpus,
  splitText: chunkers.splitText,
  chunkResume: chunkers.chunkResume,
  chunkDocument: chunkers.chunkDocument,
  chunkJd: chunkers.chunkJd,
  chunkReference: chunkers.chunkReference,
  createLruCache,
  embeddingCacheKey,
  RetrievalError,
  constants: C,
  classifyCustomHost: customReranker.classifyCustomHost,
  customReranker,
  providers: { voyage, nvidia, onnx, customRerank },
}
