// Copyright (c) 2026 VeilAssist. All rights reserved.
// Developer tool (run by hand, not part of any test sweep): downloads and benchmarks every on-device retrieval
// model in lib/retrieval/modelRegistry.cjs with the REAL runner and worker, and writes the results to
// lib/retrieval/modelBench.json, which the catalog merges into each model as `bench`.
//
//   node scripts/bench-retrieval-models.cjs                 every model
//   node scripts/bench-retrieval-models.cjs --only Xenova/gte-small,Xenova/e5-small-v2
//   node scripts/bench-retrieval-models.cjs --stage reranker
//   node scripts/bench-retrieval-models.cjs --timeout-min 10 --dir D:/models --no-write
//
// Models are cached in os.tmpdir()/veilassist-retrieval-bench between runs (needs >= 4 GB free). One model at a
// time, 5 minutes each by default; a model that fails to download, load or run is recorded as ok:false and the
// run goes on.
//
// What is measured (all numbers on this machine, so treat them as relative):
//   embedders  dense top-6 % and MRR, hybrid top-6 % and MRR (BM25 + dense fused with rrfFuse exactly like the
//              service), multilingual top-6 % (dense only), median ms for one query embedding, load times, size on disk. (Memory use is not recorded: the model lives
//              in a worker thread and process RSS from the main thread is too noisy to mean anything.)
//   rerankers  the default stack's top-12 candidates (BM25 + bge-small dense, fused) are re-scored; top-6 % and MRR
//              after the rerank, next to the default stack's own numbers; multilingual top-6 % from re-scoring
//              all 34 passages for each non-English question; median ms to re-score 12 passages.
// Fixtures: scripts/fixtures/retrieval-eval.json (34 passages, 30 questions) and
// scripts/fixtures/retrieval-eval-multilingual.json (12 non-English questions over the same passages).

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { createOnnxRunner } = require('../lib/retrieval/onnxRunner.cjs')
const onnxProvider = require('../lib/retrieval/providers/onnx.cjs')
const { bm25Rank } = require('../lib/retrieval/bm25.cjs')
const { rrfFuse, cosine } = require('../lib/retrieval/fusion.cjs')
const C = require('../lib/retrieval/constants.cjs')
const files = require('../lib/retrieval/modelFiles.cjs')

const OUT_FILE = path.join(__dirname, '..', 'lib', 'retrieval', 'modelBench.json')
const DEFAULT_DIR = path.join(os.tmpdir(), 'veilassist-retrieval-bench')
const MIN_FREE_BYTES = 4e9
const TOP_K = 6
const RERANK_POOL = 12
const BATCH = 16

function parseArgs(argv) {
  const args = { only: null, stage: null, timeoutMin: 5, dir: DEFAULT_DIR, write: true }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--only') args.only = String(argv[(i += 1)] || '').split(',').map((s) => s.trim()).filter(Boolean)
    else if (a === '--stage') args.stage = argv[(i += 1)]
    else if (a === '--timeout-min') args.timeoutMin = Number(argv[(i += 1)]) || 5
    else if (a === '--dir') args.dir = path.resolve(argv[(i += 1)])
    else if (a === '--no-write') args.write = false
  }
  return args
}

const args = parseArgs(process.argv.slice(2))
const fixture = require('./fixtures/retrieval-eval.json')
const multilingual = require('./fixtures/retrieval-eval-multilingual.json')
const corpus = fixture.passages.map((p) => ({ id: p.id, text: p.text }))
const idIndex = new Map(corpus.map((p, i) => [p.id, i]))

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0
}

const round = (n, places = 1) => Math.round(n * 10 ** places) / 10 ** places
const percent = (hits, total) => round((hits / total) * 100, 1)

function sanitize(text) {
  return String(text || '')
    .split(os.homedir()).join('~')
    .split(os.tmpdir()).join('<tmp>')
    .replace(/\s+/g, ' ')
    .slice(0, 160)
}

function freeBytes(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const s = fs.statfsSync(dir)
  return s.bavail * s.bsize
}

/** Rank (1-based) of the relevant passage in an ordered list of corpus indexes, 0 when absent. */
function rankOf(order, relIndex) {
  const at = order.indexOf(relIndex)
  return at < 0 ? 0 : at + 1
}

function scoreRankings(rankings, relIndexes) {
  let hits = 0
  let rr = 0
  rankings.forEach((order, i) => {
    const rank = rankOf(order, relIndexes[i])
    if (rank > 0 && rank <= TOP_K) hits += 1
    if (rank > 0) rr += 1 / rank
  })
  return { top6: percent(hits, rankings.length), mrr: round(rr / rankings.length, 3) }
}

function withTimeout(promise, ms, onTimeout) {
  let timer
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try {
        onTimeout()
      } catch {
        // already stopped
      }
      reject(Object.assign(new Error('timeout'), { code: 'timeout' }))
    }, ms)
  })
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer))
}

// ---------------------------------------------------------------------------------------------------------

let defaultStack = null // { candidates: number[][], result } from the default embedder

async function embedAll(runner, spec, texts, inputType) {
  const out = []
  for (let i = 0; i < texts.length; i += BATCH) {
    out.push(...(await onnxProvider.embed({ runner, model: spec.id, texts: texts.slice(i, i + BATCH), inputType })))
  }
  return out
}

async function benchEmbedder(spec, state) {
  const result = { ok: false }
  const wasDownloaded = files.hasWeights(args.dir, spec)
  let runner = createOnnxRunner({ modelDir: args.dir, debug: true })
  state.runner = runner
  try {
    const t0 = Date.now()
    await runner.prepare('embedding', spec.id)
    result.firstLoadMs = Date.now() - t0
    result.downloadedNow = !wasDownloaded
    runner.dispose()

    runner = createOnnxRunner({ modelDir: args.dir, debug: true })
    state.runner = runner
    const t1 = Date.now()
    await runner.prepare('embedding', spec.id)
    result.loadMs = Date.now() - t1

    const docVecs = await embedAll(runner, spec, corpus.map((p) => p.text), 'document')
    result.dims = docVecs[0].length

    // two warm-up queries, then one query at a time like the app does
    for (const q of fixture.queries.slice(0, 2)) await onnxProvider.embed({ runner, model: spec.id, texts: [q.q], inputType: 'query' })
    const times = []
    const queryVecs = []
    for (const item of fixture.queries) {
      const started = process.hrtime.bigint()
      const [vec] = await onnxProvider.embed({ runner, model: spec.id, texts: [item.q], inputType: 'query' })
      times.push(Number(process.hrtime.bigint() - started) / 1e6)
      queryVecs.push(vec)
    }
    result.queryMs = round(median(times), 1)

    const denseOrder = (qv) =>
      docVecs
        .map((v, i) => ({ i, s: cosine(qv, v) }))
        .sort((a, b) => b.s - a.s || a.i - b.i)
        .map((x) => x.i)
    const rel = fixture.queries.map((q) => idIndex.get(q.rel))
    const dense = queryVecs.map(denseOrder)
    Object.assign(result, scoreRankings(dense, rel))

    // hybrid: the same fusion the service uses (BM25 top 40 + dense top 20, RRF k=60)
    const fused = fixture.queries.map((q, i) => {
      const bm = bm25Rank(q.q, corpus, { limit: C.BM25_TOP }).map((r) => r.index)
      return rrfFuse([bm, dense[i].slice(0, C.DENSE_TOP)], { k: C.RRF_K }).map((f) => f.id)
    })
    const hybrid = scoreRankings(fused, rel)
    result.hybridTop6 = hybrid.top6
    result.hybridMrr = hybrid.mrr

    // non-English questions over the same passages, dense only (keyword ranking cannot help there)
    const mlVecs = []
    for (const item of multilingual.queries) {
      const [vec] = await onnxProvider.embed({ runner, model: spec.id, texts: [item.q], inputType: 'query' })
      mlVecs.push(vec)
    }
    const mlRel = multilingual.queries.map((q) => idIndex.get(q.rel))
    result.multilingualTop6 = scoreRankings(mlVecs.map(denseOrder), mlRel).top6

    result.diskMb = files.diskMb(args.dir, spec.id)
    result.ok = true
    if (spec.id === C.ONNX_DEFAULT_EMBED_MODEL) {
      defaultStack = { candidates: fused.map((order) => order.slice(0, RERANK_POOL)), result: { ...result } }
    }
  } finally {
    runner.dispose()
  }
  return result
}

async function ensureDefaultStack() {
  if (defaultStack) return defaultStack
  const spec = C.ONNX_EMBED_MODELS.find((m) => m.id === C.ONNX_DEFAULT_EMBED_MODEL)
  console.log(`  (building the default stack candidates with ${spec.id})`)
  const state = { runner: null }
  await withTimeout(benchEmbedder(spec, state), args.timeoutMin * 60000, () => state.runner && state.runner.dispose())
  return defaultStack
}

async function benchReranker(spec, state) {
  const result = { ok: false }
  const stack = await ensureDefaultStack()
  const wasDownloaded = files.hasWeights(args.dir, spec)
  let runner = createOnnxRunner({ modelDir: args.dir, debug: true })
  state.runner = runner
  try {
    const t0 = Date.now()
    await runner.prepare('reranker', spec.id)
    result.firstLoadMs = Date.now() - t0
    result.downloadedNow = !wasDownloaded
    runner.dispose()

    runner = createOnnxRunner({ modelDir: args.dir, debug: true })
    state.runner = runner
    const t1 = Date.now()
    await runner.prepare('reranker', spec.id)
    result.loadMs = Date.now() - t1

    const run = async (query, indexes) => {
      const ranked = await onnxProvider.rerank({ runner, model: spec.id, query, documents: indexes.map((i) => corpus[i].text) })
      return ranked.map((r) => indexes[r.index])
    }
    // warm-up on the first question, then time each question's 12 candidates
    await run(fixture.queries[0].q, stack.candidates[0])
    const times = []
    const orders = []
    for (let i = 0; i < fixture.queries.length; i += 1) {
      const started = process.hrtime.bigint()
      orders.push(await run(fixture.queries[i].q, stack.candidates[i]))
      times.push(Number(process.hrtime.bigint() - started) / 1e6)
    }
    result.queryMs = round(median(times), 1)
    const rel = fixture.queries.map((q) => idIndex.get(q.rel))
    Object.assign(result, scoreRankings(orders, rel))
    result.baselineTop6 = stack.result.hybridTop6
    result.baselineMrr = stack.result.hybridMrr
    // multilingual: re-score every passage for each non-English question
    const everything = corpus.map((_, i) => i)
    const mlOrders = []
    for (const item of multilingual.queries) mlOrders.push(await run(item.q, everything))
    result.multilingualTop6 = scoreRankings(mlOrders, multilingual.queries.map((q) => idIndex.get(q.rel))).top6
    result.diskMb = files.diskMb(args.dir, spec.id)
    result.ok = true
  } finally {
    runner.dispose()
  }
  return result
}

// ---------------------------------------------------------------------------------------------------------

function loadExisting() {
  try {
    return JSON.parse(fs.readFileSync(OUT_FILE, 'utf8'))
  } catch {
    return null
  }
}

function save(doc) {
  if (args.write) fs.writeFileSync(OUT_FILE, `${JSON.stringify(doc, null, 2)}\n`)
}

async function main() {
  const free = freeBytes(args.dir)
  if (free < MIN_FREE_BYTES) {
    console.log(`Not enough free disk space for the model cache (${(free / 1e9).toFixed(1)} GB free, 4 GB needed): ${args.dir}`)
    process.exitCode = 1
    return
  }
  const cpus = os.cpus().length
  const doc = loadExisting() || { models: {} }
  doc.measuredOn = `${new Date().toISOString().slice(0, 10)}, ${cpus} threads, ${Math.round(os.totalmem() / 2 ** 30)} GB RAM, Node ${process.versions.node}`
  doc.set = '30 authored questions, 34 passages'
  doc.multilingualSet = '12 non-English questions over the same passages'
  doc.models = doc.models || {}

  const jobs = [
    ...C.ONNX_EMBED_MODELS.map((spec) => ({ stage: 'embedding', spec })),
    ...C.ONNX_RERANK_MODELS.map((spec) => ({ stage: 'reranker', spec })),
  ].filter((j) => (!args.only || args.only.includes(j.spec.id)) && (!args.stage || args.stage === j.stage))
  // the default embedder first: its candidate lists feed every reranker
  jobs.sort((a, b) => Number(b.spec.id === C.ONNX_DEFAULT_EMBED_MODEL) - Number(a.spec.id === C.ONNX_DEFAULT_EMBED_MODEL))

  console.log(`Benchmarking ${jobs.length} model(s) into ${args.dir} (${(free / 1e9).toFixed(1)} GB free)\n`)
  for (const { stage, spec } of jobs) {
    const started = Date.now()
    console.log(`[${stage}] ${spec.id} (${spec.sizeMb} MB listed, ${spec.dtype})`)
    const state = { runner: null }
    let result
    try {
      const work = stage === 'embedding' ? benchEmbedder(spec, state) : benchReranker(spec, state)
      result = await withTimeout(work, args.timeoutMin * 60000, () => state.runner && state.runner.dispose())
    } catch (err) {
      result = { ok: false, error: (err && err.code) || 'failed', reason: sanitize((err && (err.detail || err.message)) || '') }
    }
    result.stage = stage
    doc.models[spec.id] = result
    save(doc)
    const seconds = ((Date.now() - started) / 1000).toFixed(1)
    if (result.ok) {
      const quality = stage === 'embedding' ? `dense ${result.top6}% hybrid ${result.hybridTop6}% mrr ${result.mrr}` : `rerank top-6 ${result.top6}% (stack ${result.baselineTop6}%) mrr ${result.mrr}`
      console.log(`   ok  ${seconds}s  load ${result.loadMs} ms (first ${result.firstLoadMs} ms)  ${result.queryMs} ms/query  ${quality}  multilingual ${result.multilingualTop6}%  disk ${result.diskMb} MB\n`)
    } else {
      console.log(`   FAILED (${result.error})  ${result.reason || ''}  after ${seconds}s\n`)
    }
  }
  console.log(args.write ? `Results written to ${path.relative(process.cwd(), OUT_FILE)}` : 'Done (--no-write).')
}

main().catch((err) => {
  console.log(`Benchmark stopped: ${sanitize(err && err.message)}`)
  process.exitCode = 1
})
