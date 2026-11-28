// Copyright (c) 2026 VeilAssist. All rights reserved.
// Release check for the on-device retrieval models INSIDE a packaged build (the dev tests cannot see packaging bugs:
// the worker runs from app.asar.unpacked and has to find @huggingface/transformers through app.asar).
//
//   1. Build an unpacked app:   node node_modules/electron-builder/cli.js --win dir --config.directories.output=<dir>
//      (code signing may fail at the very end; the app.asar and app.asar.unpacked folders are already written)
//   2. Run it with the packaged Electron binary in node mode (downloads the default model, ~35 MB, once):
//      set ELECTRON_RUN_AS_NODE=1
//      <dir>\win-unpacked\VeilAssist.exe scripts\e2e-retrieval-packed.cjs <dir>\win-unpacked\resources
//
// Exit code 0 = the model downloaded, loaded in the worker and a search answered with method 'onnx'.

const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')

const resources = process.argv[2]
if (!resources) {
  // Needs a packaged build, so it cannot run in an ordinary test sweep: say loudly that nothing was checked.
  console.log('SKIPPED: no packaged build given, nothing was checked.')
  console.log('usage: <packaged exe> e2e-retrieval-packed.cjs <path to the resources folder that holds app.asar>')
  process.exit(0)
}
if (!fs.existsSync(path.join(resources, 'app.asar'))) {
  console.error(`FAIL: no app.asar in ${resources}`)
  process.exit(64)
}

const modelDir = fs.mkdtempSync(path.join(os.tmpdir(), 'veilassist-packed-retrieval-'))
const lib = (...p) => path.join(resources, 'app.asar', 'lib', 'retrieval', ...p)
const { createRetrievalService } = require(lib('index.cjs'))
const { defaultWorkerPath } = require(lib('onnxRunner.cjs'))

const settings = {
  embeddingProvider: 'onnx',
  embeddingModel: 'Xenova/bge-small-en-v1.5',
  embeddingDimensions: 384,
  rerankerProvider: 'local',
  rerankerModel: 'bm25',
  retrievalEnabled: true,
  retrievalFallbackLocal: true,
}
const svc = createRetrievalService({ getStore: (k) => settings[k], modelDir })

async function main() {
  const workerPath = defaultWorkerPath()
  console.log('worker path:', workerPath)
  if (!workerPath.includes('app.asar.unpacked')) throw new Error('the worker must run from app.asar.unpacked')

  const t0 = Date.now()
  const prepared = await svc.prepare('embedding')
  console.log('prepare:', JSON.stringify(prepared), `${Date.now() - t0} ms`)
  if (!prepared.ok) throw new Error('model did not load inside the packaged app')

  const corpus = svc.buildCorpus({
    documents: [
      {
        title: 'Plan',
        sections: [
          { heading: 'Launch', text: 'Launch date: 14 October, after the beta closes on 3 October.' },
          { heading: 'Pricing', text: 'Pricing: free tier with 50 requests per day; Pro at $29 per user per month.' },
          { heading: 'Risks', text: 'The vendor contract renews on 1 November before the migration completes.' },
        ],
      },
    ],
  })
  const result = await svc.search({ query: 'When are we going live?', corpus, topK: 2, budgetMs: 2000 })
  console.log('search:', result.method, result.degraded || 'ok', `${result.latencyMs} ms`, JSON.stringify(result.passages.map((p) => p.title || p.text.slice(0, 24))))
  if (result.method !== 'onnx') throw new Error(`expected method onnx, got ${result.method}`)
  if (!/launch/i.test(`${result.passages[0]?.title} ${result.passages[0]?.text}`)) throw new Error('the launch passage should rank first')
  console.log('PASS')
}

main()
  .then(() => {
    svc.dispose()
    process.exit(0)
  })
  .catch((err) => {
    console.error('FAIL:', err && err.message)
    svc.dispose()
    process.exit(1)
  })
