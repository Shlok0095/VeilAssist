// Copyright (c) 2026 VeilAssist. All rights reserved.
// Live check of smart retrieval against the real providers. Runs only when a key is in the environment:
//   VEILASSIST_EVAL_API_KEY  an NVIDIA NIM key (nvapi-...)   -> NVIDIA embeddings + on-device BM25/RRF (NVIDIA has
//                                                               no working reranker, so there is no rerank stage)
//   VOYAGE_API_KEY           a Voyage AI key                  -> Voyage embeddings + reranker
//   VEILASSIST_EVAL_ONNX=1   no key: on-device AI model (downloads Xenova/bge-small-en-v1.5 once into
//                            os.tmpdir()/veilassist-retrieval-test, ~35 MB) -> nothing leaves the PC afterwards
// Optional: VEILASSIST_EVAL_NVIDIA_EMBED_MODEL (default nvidia/nemotron-3.5-embed-1b, or ...-8b).
// Embeds (and, for Voyage, reranks) a tiny corpus, then prints latency and whether the top result is the
// expected one, plus the embedding model and vector size that were used.
// Keys are read from the environment only and are never printed.
const os = require('node:os')
const path = require('node:path')
const { createRetrievalService, buildCorpus, providers } = require('../lib/retrieval/index.cjs')
const C = require('../lib/retrieval/constants.cjs')

const RESUME = {
  id: 'live',
  name: 'Ada Lovelace',
  summary: 'Senior backend engineer with eight years of experience building payment systems.',
  experience: [
    {
      title: 'Staff Engineer',
      company: 'Acme Payments',
      dateRange: 'Jan 2020 - Present',
      bullets: 'Led a team of six engineers. Migrated the monolith to Kubernetes on AWS. Reduced p99 latency by 40%.',
    },
    { title: 'Engineer', company: 'Beta Ledger', dateRange: 'Mar 2015 - Dec 2019', bullets: 'Built Postgres backed ledger services in Go.' },
    { title: 'Barista', company: 'Corner Cafe', dateRange: '2012 - 2014', bullets: 'Opened the shop, trained new hires and handled the morning rush.' },
  ],
  skills: ['Go', 'Postgres', 'Kubernetes', 'AWS', 'Rust'],
  projects: [{ name: 'Tiny DB', tech: 'Rust', description: 'A toy key value store with a write ahead log.' }],
  education: [{ degree: 'BSc Computer Science', details: 'University of London' }],
}

// Each question deliberately shares few keywords with its answer, so the embedding and rerank stages matter.
const CASES = [
  { question: 'Who did you supervise at your current job?', expectContains: 'Led a team of six engineers' },
  { question: 'Have you worked with container orchestration in the cloud?', expectContains: 'Kubernetes on AWS' },
  { question: 'Where did you go to university?', expectContains: 'University of London' },
  { question: 'Tell me about a hobby project you built for fun.', expectContains: 'Tiny DB' },
]

const SETUPS = [
  {
    name: 'On this device (bge-small AI model, no key)',
    envKey: 'VEILASSIST_EVAL_ONNX',
    onDevice: true,
    store: () => ({
      embeddingProvider: 'onnx',
      embeddingModel: C.ONNX_DEFAULT_EMBED_MODEL,
      embeddingDimensions: C.ONNX_DEFAULT_DIMENSIONS,
      rerankerProvider: 'local',
    }),
  },
  {
    name: 'NVIDIA NIM (embeddings + on-device BM25/RRF)',
    envKey: 'VEILASSIST_EVAL_API_KEY',
    store: (key) => ({
      embeddingProvider: 'nvidia',
      embeddingModel: process.env.VEILASSIST_EVAL_NVIDIA_EMBED_MODEL || C.NVIDIA_EMBED_MODEL,
      rerankerProvider: 'local',
      nvidiaKey: key,
    }),
  },
  {
    name: 'Voyage AI',
    envKey: 'VOYAGE_API_KEY',
    store: (key) => ({
      embeddingProvider: 'voyage',
      embeddingModel: 'voyage-4',
      embeddingDimensions: 1024,
      rerankerProvider: 'voyage',
      rerankerModel: 'rerank-2.5',
      voyageKey: key,
    }),
  },
]

function buildService(values) {
  const store = { retrievalEnabled: true, retrievalFallbackLocal: true, ...values }
  return createRetrievalService({ getStore: (k) => store[k], modelDir: path.join(os.tmpdir(), 'veilassist-retrieval-test') })
}

async function runSetup(setup, key) {
  console.log(`\n== ${setup.name} ==`)
  let failures = 0
  const svc = buildService(setup.store(key))
  const status = svc.getStatus()
  console.log(
    `embedding: ${status.embedding.provider} / ${status.embedding.model}  configured dimensions: ${status.embedding.dimensions ?? 'n/a'}\n` +
      `reranker: ${status.reranker.hosted ? `${status.reranker.provider} / ${status.reranker.model}` : 'none (on-device BM25 + rank fusion)'}`,
  )
  if (setup.onDevice) {
    const t = Date.now()
    const prepared = await svc.prepare('embedding')
    console.log(`model prepare: ${prepared.ok ? 'OK' : 'FAILED'}  ${Date.now() - t} ms${prepared.error ? `  -> ${prepared.error}` : ''}`)
    if (!prepared.ok) {
      svc.dispose()
      return 1
    }
  }
  // One direct call to report the vector size the provider really returns for this model.
  try {
    if (setup.onDevice) throw Object.assign(new Error('skip'), { skip: true })
    const [vector] = await providers[status.embedding.provider].embed({
      apiKey: key,
      model: status.embedding.model,
      texts: ['vector size probe'],
      inputType: 'query',
      dimensions: status.embedding.dimensions,
    })
    console.log(`embedding vector size returned by the API: ${vector.length}`)
    if (status.embedding.dimensions && vector.length !== status.embedding.dimensions) {
      console.log(`  (differs from the configured ${status.embedding.dimensions})`)
      failures += 1
    }
  } catch (err) {
    if (!(err && err.skip)) {
      console.log(`embedding vector size probe failed: ${err && err.message ? err.message : 'unknown error'}`)
      failures += 1
    }
  }

  for (const stage of status.reranker.hosted ? ['embedding', 'reranker'] : ['embedding']) {
    const res = await svc.test(stage)
    console.log(`test(${stage}): ${res.ok ? 'OK' : 'FAILED'}  ${res.latencyMs} ms${res.error ? `  -> ${res.error}` : ''}`)
    if (!res.ok) failures += 1
  }

  const corpus = buildCorpus({ resume: RESUME })
  const t0 = Date.now()
  const indexed = await svc.indexCorpus(corpus)
  console.log(`indexCorpus: ${indexed.indexed}/${indexed.passages} passages in ${Date.now() - t0} ms${indexed.degraded ? `  (degraded: ${indexed.degraded})` : ''}`)
  if (indexed.degraded || indexed.indexed !== indexed.passages) failures += 1

  for (const item of CASES) {
    const result = await svc.search({ query: item.question, corpus, topK: 3, budgetMs: 10000 })
    const top = result.passages[0]
    const hit = Boolean(top && top.text.includes(item.expectContains))
    if (!hit || result.degraded) failures += 1
    console.log(
      `${hit ? 'PASS' : 'FAIL'}  ${String(result.latencyMs).padStart(5)} ms  method=${result.method}${result.degraded ? `  degraded=${result.degraded}` : ''}\n` +
        `      Q: ${item.question}\n` +
        `      top: ${top ? top.id : '(none)'}  expected passage containing "${item.expectContains}"`,
    )
  }
  const after = svc.getStatus()
  if (after.lastError) console.log(`lastError: ${after.lastError}`)
  svc.dispose()
  return failures
}

async function main() {
  const active = SETUPS.filter((s) => String(process.env[s.envKey] || '').trim())
  for (const s of SETUPS) {
    if (!active.includes(s)) console.log(`SKIPPED ${s.name}: ${s.envKey} is not set`)
  }
  if (!active.length) {
    console.log('SKIPPED: set VEILASSIST_EVAL_ONNX=1, VEILASSIST_EVAL_API_KEY (NVIDIA) and/or VOYAGE_API_KEY to run the live retrieval check.')
    return 0
  }
  let failures = 0
  for (const setup of active) failures += await runSetup(setup, String(process.env[setup.envKey]).trim())
  console.log(failures ? `\n${failures} check(s) did not pass.` : '\nAll live checks passed.')
  return failures ? 1 : 0
}

main().then(
  (code) => {
    process.exitCode = code
  },
  () => {
    console.log('Live retrieval check stopped unexpectedly.')
    process.exitCode = 1
  },
)
