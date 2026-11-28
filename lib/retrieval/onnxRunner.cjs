// Copyright (c) 2026 VeilAssist. All rights reserved.
// Main-thread side of the on-device models: owns the worker thread (onnxWorker.mjs), turns its messages into
// per-model readiness state, and exposes
//   embed(model, texts, type, opts?)        -> number[][]      opts.ephemeral: run a model once without keeping it
//   rerank(model, query, passages, opts?)   -> number[]
//   prepare(stage, model, onProgress, opts?) -> Promise<void>  download if missing, load, resolve when ready;
//                                                              opts.keep === false: verify only, do not keep it loaded
//   release(stage, model)                   -> Promise<void>   unload from the worker (files stay on disk)
//   remove(stage, model)                    -> Promise<void>   release + delete the model folder inside modelDir
//   getState(stage, model)                  -> { state, progress, downloaded, onDiskMb, error? }
//   restart()                               -> Promise<void>   replace the worker thread with a fresh one
//   dispose()
// The worker is spawned on first use (never when this file is required), restarted once if it crashes while an
// operation is in flight, and terminated by dispose(). The worker keeps one model per stage in memory; using a
// different model of the same stage replaces it. Every error is one of the fixed RetrievalError sentences.

const os = require('node:os')
const path = require('node:path')
const { getOnnxModelSpec } = require('./catalog.cjs')
const { RetrievalError } = require('./http.cjs')
const files = require('./modelFiles.cjs')

/** A path inside app.asar -> the same path in app.asar.unpacked (worker threads cannot start from inside an archive). */
function toUnpackedPath(file) {
  return String(file).replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked')
}

/** Works from a packaged app too: the worker file is unpacked from the asar archive. */
function defaultWorkerPath() {
  return toUnpackedPath(path.join(__dirname, 'onnxWorker.mjs'))
}

function defaultCreateWorker(file, workerData) {
  const { Worker } = require('node:worker_threads')
  return new Worker(file, { workerData })
}

/**
 * @param {{
 *   modelDir?: string,
 *   workerPath?: string,
 *   createWorker?: (file: string, workerData: object) => object,
 *   debug?: boolean,
 * }} [options]
 */
function createOnnxRunner(options = {}) {
  const modelDir = options.modelDir || path.join(os.tmpdir(), 'veilassist-retrieval-models')
  const workerPath = options.workerPath || defaultWorkerPath()
  const createWorker = options.createWorker || defaultCreateWorker
  const debug = options.debug === true || process.env.VEILASSIST_RETRIEVAL_DEBUG === '1'
  const appRoot = path.resolve(__dirname, '..', '..')
  const fallbackRoots = [...new Set([appRoot, appRoot.replace(/app\.asar\.unpacked/, 'app.asar')])]

  const states = new Map() // 'stage|model' -> { state, progress, error }
  const listeners = new Map() // 'stage|model' -> Set<fn>
  const pending = new Map() // request id -> { resolve, reject }
  const preparing = new Map() // 'stage|model' -> { promise, keep }
  let worker = null
  let nextId = 1

  const keyOf = (stage, model) => `${stage}|${model}`

  function setState(stage, model, patch) {
    const key = keyOf(stage, model)
    const next = { ...(states.get(key) || { state: 'missing', progress: 0 }), ...patch }
    if (patch.error === undefined && 'error' in next && patch.state && patch.state !== 'error') delete next.error
    states.set(key, next)
    const set = listeners.get(key)
    if (set) for (const fn of set) safeCall(fn, { state: next.state, progress: next.progress })
  }

  function safeCall(fn, arg) {
    try {
      fn(arg)
    } catch {
      // a progress listener must never break the runner
    }
  }

  function onMessage(msg) {
    if (!msg || typeof msg !== 'object') return
    if (msg.type === 'progress') {
      const current = states.get(keyOf(msg.stage, msg.model))
      if (!current || current.state !== 'downloading') return
      // Small files (config, tokenizer) finish first and can read as 100%; stay below 100 until prepare() resolves
      // and never move backwards while the larger weights file starts.
      const progress = Math.max(current.progress || 0, Math.min(99, Math.max(0, Number(msg.progress) || 0)))
      setState(msg.stage, msg.model, { state: 'downloading', progress })
      return
    }
    const entry = pending.get(msg.id)
    if (!entry) return
    pending.delete(msg.id)
    syncRef()
    if (msg.ok) {
      entry.resolve(msg.result)
      return
    }
    const failure = new RetrievalError(msg.error === 'download' || msg.error === 'load' ? msg.error : 'inference')
    if (debug && msg.detail) failure.detail = String(msg.detail).slice(0, 300) // developer tooling only, never in a message
    entry.reject(failure)
  }

  function failAll(reason) {
    for (const [id, entry] of pending) {
      pending.delete(id)
      entry.reject(reason)
    }
  }

  function handleCrash(w) {
    if (worker !== w) return
    worker = null
    failAll(Object.assign(new Error('worker stopped'), { crash: true }))
    for (const [key, st] of states) {
      if (st.state === 'ready' || st.state === 'loading' || st.state === 'downloading') states.set(key, { state: 'missing', progress: 0 })
    }
  }

  function ensureWorker() {
    if (worker) return worker
    const w = createWorker(workerPath, { modelDir, fallbackRoots, debug })
    w.on('message', onMessage)
    w.on('error', () => handleCrash(w))
    w.on('exit', () => handleCrash(w))
    worker = w
    syncRef()
    return w
  }

  /** The worker keeps the process alive only while a request is in flight; an idle worker never blocks exit. */
  function syncRef() {
    if (!worker) return
    const method = pending.size > 0 ? 'ref' : 'unref'
    if (typeof worker[method] === 'function') worker[method]()
  }

  function send(payload) {
    return new Promise((resolve, reject) => {
      let w
      try {
        w = ensureWorker()
      } catch {
        reject(new RetrievalError('load'))
        return
      }
      const id = nextId
      nextId += 1
      pending.set(id, { resolve, reject })
      syncRef()
      try {
        w.postMessage({ id, ...payload })
      } catch {
        pending.delete(id)
        syncRef()
        reject(Object.assign(new Error('worker stopped'), { crash: true }))
      }
    })
  }

  /** One automatic restart: if the worker dies under an operation, the operation runs once more on a new worker. */
  async function call(payload) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await send(payload)
      } catch (err) {
        if (!(err && err.crash)) throw err
        if (attempt >= 1 || err.disposed) throw new RetrievalError('inference')
      }
    }
  }

  function specFor(stage, model) {
    const spec = getOnnxModelSpec(stage, model)
    if (!spec) throw new RetrievalError('load')
    return { dtype: spec.dtype, pooling: spec.pooling }
  }

  /** `model` is now the stage's loaded model: any other model of that stage was replaced in the worker. */
  function markResident(stage, model) {
    setState(stage, model, { state: 'ready', progress: 100 })
    for (const [key, st] of states) {
      if (key.startsWith(`${stage}|`) && key !== keyOf(stage, model) && st.state === 'ready') {
        states.set(key, { state: 'missing', progress: 0 })
      }
    }
  }

  function prepare(stage, model, onProgress, opts = {}) {
    let spec
    try {
      spec = specFor(stage, model)
    } catch (err) {
      return Promise.reject(err)
    }
    const keep = opts.keep !== false
    const key = keyOf(stage, model)
    if (typeof onProgress === 'function') {
      if (!listeners.has(key)) listeners.set(key, new Set())
      listeners.get(key).add(onProgress)
    }
    const running = preparing.get(key)
    if (running) {
      if (keep && !running.keep) return running.promise.then(() => prepare(stage, model, onProgress, opts))
      return running.promise
    }
    const known = states.get(key)
    if (known && known.state === 'ready') {
      if (typeof onProgress === 'function') safeCall(onProgress, { state: 'ready', progress: 100 })
      listeners.delete(key)
      return Promise.resolve()
    }
    // Weights already on disk (even without a completion marker) only need loading; otherwise this is a download.
    const cached = files.hasWeights(modelDir, getOnnxModelSpec(stage, model))
    setState(stage, model, { state: cached ? 'loading' : 'downloading', progress: cached ? 100 : 0, error: undefined })
    const job = call({ op: 'prepare', stage, model, spec, keep }).then(
      () => {
        if (keep) markResident(stage, model)
        else setState(stage, model, { state: 'missing', progress: 0 }) // verified and unloaded again: on disk only
      },
      (err) => {
        const failure = err instanceof RetrievalError ? err : new RetrievalError('load')
        setState(stage, model, { state: 'error', progress: 0, error: failure.message })
        throw failure
      },
    )
    const done = job.finally(() => {
      preparing.delete(key)
      listeners.delete(key)
    })
    preparing.set(key, { promise: done, keep })
    return done
  }

  async function embed(model, texts, type, opts = {}) {
    const spec = specFor('embedding', model)
    const out = await call({ op: 'embed', stage: 'embedding', model, spec, texts, type, ephemeral: opts.ephemeral === true })
    if (!Array.isArray(out) || out.length !== texts.length) throw new RetrievalError('inference')
    if (opts.ephemeral !== true) markResident('embedding', model)
    return out
  }

  async function rerank(model, query, passages, opts = {}) {
    const spec = specFor('reranker', model)
    const out = await call({ op: 'rerank', stage: 'reranker', model, spec, query, passages, ephemeral: opts.ephemeral === true })
    if (!Array.isArray(out) || out.length !== passages.length) throw new RetrievalError('inference')
    if (opts.ephemeral !== true) markResident('reranker', model)
    return out
  }

  /** Unload a model from the worker's memory. Its files stay on disk. */
  async function release(stage, model) {
    const spec = specFor(stage, model)
    if (worker) await call({ op: 'release', stage, model, spec })
    const key = keyOf(stage, model)
    const current = states.get(key)
    if (current && current.state !== 'downloading') states.set(key, { state: 'missing', progress: 0 })
  }

  /** Unload a model and delete its folder. Refuses while it is downloading; never touches anything outside modelDir. */
  async function remove(stage, model) {
    const spec = specFor(stage, model)
    const key = keyOf(stage, model)
    if (preparing.has(key)) throw new RetrievalError('busy')
    if (!files.modelPath(modelDir, spec && model)) throw new RetrievalError('load')
    await release(stage, model)
    if (!files.removeModelFolder(modelDir, model)) throw new RetrievalError('load')
    states.delete(key)
  }

  function getState(stage, model) {
    const st = states.get(keyOf(stage, model))
    const spec = getOnnxModelSpec(stage, model)
    // "Downloaded" means a verified, complete model: never while this runner is still downloading or loading it.
    const inFlight = st && (st.state === 'downloading' || st.state === 'loading')
    const downloaded = !inFlight && files.isDownloaded(modelDir, spec)
    const out = {
      state: st ? st.state : 'missing',
      progress: st ? (st.progress ?? 0) : 0,
      downloaded,
      onDiskMb: downloaded ? files.diskMb(modelDir, model) : 0,
    }
    if (st && st.error) out.error = st.error
    return out
  }

  /**
   * Replace the worker thread with a new one. Whatever the old worker had loaded is unloaded (those models read as
   * "missing" until prepared again) and requests still in flight run again once on the new worker. Used to recover
   * cleanly after a model failed to load: a retry in the same worker thread can trip over the failed attempt's
   * leftovers (a half-written weights file that is still being streamed), a fresh thread cannot.
   */
  async function restart() {
    const w = worker
    if (!w) return
    handleCrash(w)
    try {
      const result = w.terminate()
      if (result && typeof result.then === 'function') await result.catch(() => {})
    } catch {
      // already gone
    }
  }

  function dispose() {
    const w = worker
    worker = null
    failAll(Object.assign(new Error('worker stopped'), { crash: true, disposed: true }))
    states.clear()
    preparing.clear()
    listeners.clear()
    if (w) {
      try {
        const result = w.terminate()
        if (result && typeof result.catch === 'function') result.catch(() => {})
      } catch {
        // already gone
      }
    }
  }

  return { embed, rerank, prepare, release, remove, restart, getState, dispose, modelDir, workerPath }
}

module.exports = { createOnnxRunner, defaultWorkerPath, toUnpackedPath }
