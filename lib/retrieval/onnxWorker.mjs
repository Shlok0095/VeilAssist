// Copyright (c) 2026 VeilAssist. All rights reserved.
// Worker thread for on-device retrieval models (ONNX through @huggingface/transformers).
// Spawned lazily by onnxRunner.cjs, never at require time. Everything heavy happens here so the main process
// never blocks on a model download, a model load or an inference.
//
// Requests  { id, op: 'prepare' | 'embed' | 'rerank' | 'release', stage, model, spec, texts?, query?, passages?,
//             keep?, ephemeral? }
// Replies   { id, ok: true, result } | { id, ok: false, error: 'download' | 'load' | 'inference' }
//           { type: 'progress', stage, model, progress }   (0-100 while files download)
// Errors are reduced to a code on purpose: no message, path or URL ever leaves this file (workerData.debug adds a
// short `detail` for the benchmark tool only).
//
// Memory policy: at most ONE model stays loaded per stage (embedding / reranker). Using a different model of the
// same stage releases the previous one, so two large models are never resident together. `prepare` with
// keep:false downloads and verifies a model without making it the resident one (it is released again), and
// `ephemeral` embed/rerank calls run a non-resident model once and release it.

import { parentPort, workerData } from 'node:worker_threads'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const SESSION_OPTIONS = { intraOpNumThreads: 2, interOpNumThreads: 1 }
const RERANK_MAX_LENGTH = 384
const NETWORK_ERROR = /fetch|network|ENOTFOUND|ECONN|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|getaddrinfo|Could not locate|Unauthorized|offline|socket|certificate|404|401|403|429|5\d\d/i

let libPromise = null

/**
 * The library as an object with env / pipeline / AutoTokenizer. Importing the ES build gives that directly; the
 * require fallback resolves the CommonJS build, whose exports arrive under `default`.
 */
function libraryExports(mod) {
  return mod.default && typeof mod.default.pipeline === 'function' && typeof mod.pipeline !== 'function' ? mod.default : mod
}

async function importLibrary() {
  try {
    return libraryExports(await import('@huggingface/transformers'))
  } catch (firstError) {
    // Packaged app: the worker lives in app.asar.unpacked, the library may only be reachable through the asar.
    for (const root of workerData.fallbackRoots || []) {
      try {
        const req = createRequire(path.join(root, 'package.json'))
        return libraryExports(await import(pathToFileURL(req.resolve('@huggingface/transformers')).href))
      } catch {
        // try the next root
      }
    }
    throw firstError
  }
}

function loadLibrary() {
  if (!libPromise) {
    libPromise = importLibrary().then((tf) => {
      tf.env.cacheDir = workerData.modelDir
      tf.env.allowLocalModels = false
      tf.env.allowRemoteModels = true
      return tf
    })
    libPromise.catch(() => {
      libPromise = null
    })
  }
  return libPromise
}

/** One progress number for all files of a model (config, tokenizer, weights). */
function progressReporter(stage, model) {
  const files = new Map()
  let last = -1
  return (event) => {
    if (!event || !event.file) return
    if (event.status === 'progress' && Number.isFinite(event.total) && event.total > 0) {
      files.set(event.file, { loaded: event.loaded || 0, total: event.total })
    } else if (event.status === 'done') {
      const known = files.get(event.file)
      if (known) known.loaded = known.total
    } else {
      return
    }
    let loaded = 0
    let total = 0
    for (const f of files.values()) {
      loaded += f.loaded
      total += f.total
    }
    const progress = total > 0 ? Math.min(100, Math.floor((loaded / total) * 100)) : 0
    if (progress !== last) {
      last = progress
      parentPort.postMessage({ type: 'progress', stage, model, progress })
    }
  }
}

function loadFailure(err) {
  const text = String((err && (err.message || err.code)) || '')
  const failure = Object.assign(new Error('load'), { code: NETWORK_ERROR.test(text) ? 'download' : 'load' })
  failure.detail = text.slice(0, 300)
  return failure
}

// stage -> Map(model|dtype -> Promise<loaded model object>); `resident` is the one the stage keeps.
const loaded = { embedding: new Map(), reranker: new Map() }
const resident = { embedding: null, reranker: null }

function modelKey(msg) {
  return `${msg.model}|${msg.spec.dtype}`
}

async function disposeLoaded(job) {
  try {
    const obj = await job
    if (obj && typeof obj.dispose === 'function') await obj.dispose()
    else if (obj && obj.model && typeof obj.model.dispose === 'function') await obj.model.dispose()
  } catch {
    // a model that failed to load has nothing to release
  }
}

async function releaseKey(stage, key) {
  const job = loaded[stage].get(key)
  if (!job) return
  loaded[stage].delete(key)
  if (resident[stage] === key) resident[stage] = null
  await disposeLoaded(job)
}

/** Make `key` the stage's only loaded model. */
async function makeResident(stage, key) {
  resident[stage] = key
  for (const other of [...loaded[stage].keys()]) if (other !== key) await releaseKey(stage, other)
}

function createJob(msg) {
  const { stage, model, spec } = msg
  const key = modelKey(msg)
  const job = (async () => {
    const tf = await loadLibrary()
    const progress_callback = progressReporter(stage, model)
    if (stage === 'reranker') {
      const tokenizer = await tf.AutoTokenizer.from_pretrained(model, { progress_callback })
      const net = await tf.AutoModelForSequenceClassification.from_pretrained(model, {
        dtype: spec.dtype,
        session_options: SESSION_OPTIONS,
        progress_callback,
      })
      return { tokenizer, model: net }
    }
    return tf.pipeline('feature-extraction', model, {
      dtype: spec.dtype,
      session_options: SESSION_OPTIONS,
      progress_callback,
    })
  })().catch((err) => {
    if (loaded[stage].get(key) === job) loaded[stage].delete(key)
    throw loadFailure(err)
  })
  return job
}

/**
 * Load (or reuse) the model. mode 'resident': becomes the stage's only loaded model. mode 'transient': used once;
 * released afterwards unless it was already loaded.
 */
async function withModel(msg, mode, run) {
  const stage = msg.stage
  const key = modelKey(msg)
  const wasLoaded = loaded[stage].has(key)
  if (!wasLoaded) loaded[stage].set(key, createJob(msg))
  const obj = await loaded[stage].get(key)
  if (mode === 'resident') await makeResident(stage, key)
  try {
    return await run(obj)
  } finally {
    if (mode === 'transient' && !wasLoaded) await releaseKey(stage, key)
  }
}

function modeFor(msg) {
  if (msg.ephemeral) return 'transient'
  if (msg.keep === false) return 'transient'
  return 'resident'
}

async function embed(msg) {
  return withModel(msg, modeFor(msg), async (extractor) => {
    const output = await extractor(msg.texts, { pooling: msg.spec.pooling, normalize: true })
    return output.tolist()
  })
}

async function rerank(msg) {
  return withModel(msg, modeFor(msg), async ({ tokenizer, model }) => {
    const inputs = tokenizer(new Array(msg.passages.length).fill(msg.query), {
      text_pair: msg.passages,
      padding: true,
      truncation: true,
      max_length: RERANK_MAX_LENGTH,
    })
    const { logits } = await model(inputs)
    return logits.tolist().map((row) => (Array.isArray(row) ? row[row.length - 1] : row))
  })
}

parentPort.on('message', async (msg) => {
  const { id, op } = msg || {}
  try {
    let result = true
    if (op === 'prepare') {
      await withModel(msg, msg.keep === false ? 'transient' : 'resident', async () => true)
    } else if (op === 'embed') {
      result = await embed(msg)
    } else if (op === 'rerank') {
      result = await rerank(msg)
    } else if (op === 'release') {
      await releaseKey(msg.stage, modelKey(msg))
    } else {
      throw Object.assign(new Error('unknown'), { code: 'inference' })
    }
    parentPort.postMessage({ id, ok: true, result })
  } catch (err) {
    const code = err && (err.code === 'download' || err.code === 'load') ? err.code : 'inference'
    const reply = { id, ok: false, error: code }
    if (workerData.debug) reply.detail = String((err && (err.detail || err.message)) || '').slice(0, 300)
    parentPort.postMessage(reply)
  }
})
