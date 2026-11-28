// Copyright (c) 2026 VeilAssist. All rights reserved.
// Live check of the on-device retrieval models: the REAL worker thread, the real models (downloaded once into
// os.tmpdir()/veilassist-retrieval-test) and the retrieval eval set in scripts/fixtures/retrieval-eval.json.
// Skips itself when VEILASSIST_SKIP_MODEL_DOWNLOAD=1, or when offline and the default model is not cached.
//
// Asserts, on this machine:
//   - the default embedding model downloads, loads and embeds
//   - default stack (BM25 + bge-small, RRF): the right passage is in the top 6 for >= 85% of the queries
//   - one query embedding takes < 150 ms once the model is loaded
//   - with the mxbai-xsmall reranker the top 6 reaches >= 90%
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { createRetrievalService } = require('../lib/retrieval/index.cjs')
const fixture = require('./fixtures/retrieval-eval.json')

const MODEL_DIR = path.join(os.tmpdir(), 'veilassist-retrieval-test')
const EMBED_MODEL = 'Xenova/bge-small-en-v1.5'
const RERANK_MODEL = 'mixedbread-ai/mxbai-rerank-xsmall-v1'
const TOP_K = 6
const LONG = { timeout: 15 * 60 * 1000 }

const ctx = { skip: null, online: false }
const services = []

function modelCached(model) {
  try {
    return fs.readdirSync(path.join(MODEL_DIR, ...model.split('/'), 'onnx')).some((f) => f.endsWith('.onnx'))
  } catch {
    return false
  }
}

async function isOnline() {
  try {
    const res = await fetch(`https://huggingface.co/${EMBED_MODEL}/resolve/main/config.json`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(6000),
    })
    return res.status < 500
  } catch {
    return false
  }
}

function makeService(over, extra = {}) {
  const values = {
    retrievalEnabled: true,
    retrievalFallbackLocal: true,
    embeddingProvider: 'onnx',
    embeddingModel: EMBED_MODEL,
    embeddingDimensions: 384,
    rerankerProvider: 'local',
    rerankerModel: 'bm25',
    ...over,
  }
  const svc = createRetrievalService({ getStore: (k) => values[k], modelDir: MODEL_DIR, ...extra })
  services.push(svc)
  return svc
}

const corpus = fixture.passages.map((p) => ({ id: p.id, text: p.text, source: 'document' }))

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

/** Run every eval query; returns the top-K hit rate (0-1) plus per-query latency. */
async function evaluate(svc) {
  let hits = 0
  const latencies = []
  const problems = []
  for (const item of fixture.queries) {
    const res = await svc.search({ query: item.q, corpus, topK: TOP_K, budgetMs: 5000 })
    latencies.push(res.latencyMs)
    if (res.degraded) problems.push(`${res.degraded}: ${item.q}`)
    if (res.passages.some((p) => p.id === item.rel)) hits += 1
  }
  return { hits, total: fixture.queries.length, rate: hits / fixture.queries.length, latencies, problems }
}

test.before(async () => {
  if (process.env.VEILASSIST_SKIP_MODEL_DOWNLOAD === '1') {
    ctx.skip = 'VEILASSIST_SKIP_MODEL_DOWNLOAD=1'
    return
  }
  ctx.online = await isOnline()
  if (!ctx.online && !modelCached(EMBED_MODEL)) ctx.skip = 'offline and the default model is not cached'
})

test.after(() => {
  for (const svc of services) svc.dispose()
})

test('on-device: the benchmark file covers every shipped model and nothing else', () => {
  const catalog = createRetrievalService({ getStore: () => undefined }).getCatalog()
  const shipped = [
    ...catalog.embeddingProviders.find((p) => p.id === 'onnx').models,
    ...catalog.rerankerProviders.find((p) => p.id === 'onnx').models,
  ]
  const bench = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'lib', 'retrieval', 'modelBench.json'), 'utf8'))
  for (const m of shipped) {
    assert.ok(bench.models[m.id] && bench.models[m.id].ok === true, `no successful benchmark result for ${m.id}`)
    assert.ok(m.bench && m.bench.top6 >= 0, `${m.id} has no merged bench`)
  }
  const shippedIds = new Set(shipped.map((m) => m.id))
  const stale = Object.keys(bench.models).filter((id) => !shippedIds.has(id))
  assert.deepEqual(stale, [], 'modelBench.json lists models that are not shipped')
})

test('on-device: the default embedding model downloads, loads and embeds', LONG, async (t) => {
  if (ctx.skip) return t.skip(ctx.skip)
  const svc = makeService({})
  const cachedBefore = modelCached(EMBED_MODEL)
  assert.equal(svc.getStatus().local.embedding.state, 'missing')
  const started = Date.now()
  const prepared = await svc.prepare('embedding')
  const loadMs = Date.now() - started
  assert.deepEqual(prepared, { ok: true })
  const status = svc.getStatus()
  assert.equal(status.local.embedding.state, 'ready')
  assert.equal(status.local.embedding.sizeMb, 35)
  const probe = await svc.test('embedding')
  assert.equal(probe.ok, true, probe.error)
  console.log(`  default model ${cachedBefore ? 'loaded from disk' : 'downloaded + loaded'} in ${loadMs} ms; tiny embed ${probe.latencyMs} ms`)
})

test('on-device: default stack (BM25 + bge-small, RRF) finds the right passage in the top 6 for >= 85% of queries', LONG, async (t) => {
  if (ctx.skip) return t.skip(ctx.skip)
  const svc = makeService({})
  assert.deepEqual(await svc.prepare('embedding'), { ok: true })
  const indexStart = Date.now()
  const indexed = await svc.indexCorpus(corpus)
  const indexMs = Date.now() - indexStart
  assert.deepEqual(indexed, { passages: corpus.length, indexed: corpus.length })

  // Embedding quality baseline: how often does keyword ranking alone find it?
  const lexical = makeService({ embeddingProvider: 'local', rerankerProvider: 'local' })
  const lexicalResult = await evaluate(lexical)

  const result = await evaluate(svc)
  assert.deepEqual(result.problems, [], 'no query may degrade once the model is loaded')
  console.log(
    `  top-${TOP_K}: ${result.hits}/${result.total} = ${Math.round(result.rate * 100)}% (BM25 alone ${Math.round(lexicalResult.rate * 100)}%); ` +
      `indexing ${corpus.length} passages ${indexMs} ms; search median ${median(result.latencies)} ms, max ${Math.max(...result.latencies)} ms`,
  )
  assert.ok(result.rate >= 0.85, `top-${TOP_K} was ${Math.round(result.rate * 100)}%, expected at least 85%`)
  assert.ok(result.rate > lexicalResult.rate, 'the embedding model must beat keyword ranking alone')

  // A single query embedding, once loaded.
  const embedTimes = []
  for (let i = 0; i < 7; i += 1) {
    const probe = await svc.test('embedding')
    assert.equal(probe.ok, true)
    embedTimes.push(probe.latencyMs)
  }
  console.log(`  single query embedding: median ${median(embedTimes)} ms, max ${Math.max(...embedTimes)} ms`)
  assert.ok(median(embedTimes) < 150, `query embedding median ${median(embedTimes)} ms`)
  assert.ok(median(result.latencies) < 150, `search median ${median(result.latencies)} ms`)
})

test('on-device: with the mxbai-xsmall reranker the top 6 reaches >= 90%', LONG, async (t) => {
  if (ctx.skip) return t.skip(ctx.skip)
  if (!ctx.online && !modelCached(RERANK_MODEL)) return t.skip('offline and the mxbai reranker is not cached')
  const svc = makeService({ rerankerProvider: 'onnx', rerankerModel: RERANK_MODEL })
  assert.deepEqual(await svc.prepare('embedding'), { ok: true })
  const started = Date.now()
  assert.deepEqual(await svc.prepare('reranker'), { ok: true })
  const rerankerLoadMs = Date.now() - started
  assert.equal(svc.getStatus().local.reranker.state, 'ready')
  const probe = await svc.test('reranker')
  assert.equal(probe.ok, true, probe.error)
  assert.deepEqual(await svc.indexCorpus(corpus), { passages: corpus.length, indexed: corpus.length })

  const base = await evaluate(makeService({}))
  const result = await evaluate(svc)
  assert.deepEqual(result.problems, [])
  const rerankMs = median(result.latencies) - median(base.latencies)
  console.log(
    `  with reranker: top-${TOP_K} ${result.hits}/${result.total} = ${Math.round(result.rate * 100)}%; reranker load ${rerankerLoadMs} ms; ` +
      `tiny rerank ${probe.latencyMs} ms; search median ${median(result.latencies)} ms (about ${Math.max(0, rerankMs)} ms for 12 passages)`,
  )
  assert.ok(result.rate >= 0.9, `top-${TOP_K} with the reranker was ${Math.round(result.rate * 100)}%, expected at least 90%`)
})

test('on-device: a truncated download heals itself (real MiniLM: weights cut in half, marker removed)', LONG, async (t) => {
  if (ctx.skip) return t.skip(ctx.skip)
  const healDir = path.join(os.tmpdir(), 'veilassist-retrieval-heal-test')
  const mini = 'Xenova/all-MiniLM-L6-v2'
  const folder = path.join(healDir, 'Xenova', 'all-MiniLM-L6-v2')
  const weights = path.join(folder, 'onnx', 'model_quantized.onnx')
  const marker = path.join(folder, '.veilassist-complete')
  const store = { embeddingModel: mini, embeddingDimensions: 384 }
  const state = (svc) => svc.getStatus().models.embedding[mini]
  fs.rmSync(healDir, { recursive: true, force: true })
  try {
    // 1) a normal download leaves a verified model behind
    const first = makeService(store, { modelDir: healDir })
    assert.deepEqual(await first.prepare('embedding'), { ok: true })
    assert.equal(state(first).downloaded, true)
    assert.ok(state(first).onDiskMb > 20, 'real size on disk is reported for a complete model')
    assert.ok(fs.existsSync(marker), 'the completion marker was written')
    const fullSize = fs.statSync(weights).size
    first.dispose()

    // 2) damage it the way a dropped connection would: weights cut in half, no marker
    fs.truncateSync(weights, Math.floor(fullSize / 2))
    fs.rmSync(marker)
    const second = makeService(store, { modelDir: healDir })
    assert.deepEqual([state(second).downloaded, state(second).onDiskMb], [false, 0], 'a truncated model is not shown as installed')
    const started = Date.now()
    assert.deepEqual(await second.prepare('embedding'), { ok: true }, 'prepare removes the broken folder and downloads it again')
    console.log(`  self-heal (delete + re-download + load) took ${Date.now() - started} ms`)
    assert.equal(fs.statSync(weights).size, fullSize, 'the model is whole again')
    assert.ok(fs.existsSync(marker))
    assert.equal(state(second).downloaded, true)
    const hit = await second.search({ query: fixture.queries[0].q, corpus, topK: 6, budgetMs: 5000 })
    assert.equal(hit.method, 'onnx')
    assert.equal(hit.degraded, undefined)
    assert.ok(hit.passages.length > 0)
    second.dispose()

    // 3) the marker survives but the file is short (e.g. disk trouble): same outcome
    fs.truncateSync(weights, Math.floor(fullSize / 3))
    const third = makeService(store, { modelDir: healDir })
    assert.equal(state(third).downloaded, false, 'size does not match the marker')
    assert.deepEqual(await third.prepare('embedding'), { ok: true })
    assert.equal(fs.statSync(weights).size, fullSize)
    assert.equal(state(third).downloaded, true)
    third.dispose()
  } finally {
    fs.rmSync(healDir, { recursive: true, force: true })
  }
})
