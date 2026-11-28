// Copyright (c) 2026 VeilAssist. All rights reserved.
// Smart retrieval wiring: settings keys, IPC contract, the Ask path, and the guarantees around it.
//
//   node --test scripts/test-retrieval-wiring.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8')
const main = read('main', 'index.js')
const preload = read('preload.js')
const store = read('lib', 'store.js')

const CHANNELS = ['retrieval:get-catalog', 'retrieval:get-status', 'retrieval:prepare', 'retrieval:remove-model', 'retrieval:test', 'retrieval:reindex']

test('every retrieval IPC channel is both allowed by the preload and handled in main', () => {
  for (const ch of CHANNELS) {
    assert.ok(preload.includes(`'${ch}'`), `${ch} in the preload allowlist`)
    assert.ok(main.includes(`ipcMain.handle('${ch}'`), `${ch} handled in main`)
  }
})

test('settings: off by default, safe defaults, and the Voyage key is stored encrypted', () => {
  assert.match(store, /retrievalEnabled: \{ type: 'boolean', default: false \}/)
  assert.match(store, /retrievalFallbackLocal: \{ type: 'boolean', default: true \}/)
  // Defaults need no key and send nothing anywhere: an on-device embedding model, no model rerank.
  assert.match(store, /embeddingProvider: \{ type: 'string', default: 'onnx' \}/)
  assert.match(store, /embeddingModel: \{ type: 'string', default: 'Xenova\/bge-small-en-v1\.5' \}/)
  assert.match(store, /embeddingDimensions: \{ type: 'number', default: 384 \}/)
  assert.match(store, /rerankerProvider: \{ type: 'string', default: 'local' \}/)
  assert.match(store, /rerankerModel: \{ type: 'string', default: 'bm25' \}/)
  const encrypted = store.slice(store.indexOf('const ENCRYPTED_KEYS = ['), store.indexOf(']', store.indexOf('const ENCRYPTED_KEYS = [')))
  assert.ok(encrypted.includes("'voyageKey'"), 'voyageKey encrypted at rest')
})

test('the Ask path applies retrieval only when switched on, to the profile block, never touching the original on failure', () => {
  assert.match(main, /if \(store\.get\('retrievalEnabled'\) === true && !skipAsyncReferenceRetrieval\) \{\s*const retrieved = await applyRetrievalToContext\(\{/)
  assert.match(main, /contextAppendix = retrieved\.appendix/)
  assert.match(main, /out \+= contextAppendix/)
  assert.match(main, /const profileQuery = followUp\?\.turn \? routingQuery : currentQuestion \|\| retrievalQuery/)
})

test('changing a retrieval setting clears the cached profile block and schedules a re-index', () => {
  assert.match(main, /const RETRIEVAL_SETTING_KEYS = new Set\(\[[^\]]*'voyageKey'[^\]]*\]\)/)
  assert.match(main, /if \(RETRIEVAL_SETTING_KEYS\.has\(key\)\) \{\s*profileContextCache\.clear\(\)\s*scheduleRetrievalReindex\(\)\s*\}/)
  assert.match(main, /if \(store\.get\('retrievalEnabled'\) === true\) void reindexRetrieval\(\)/)
})

test('the service reads keys only through the store getter, and no key can reach a log line', () => {
  assert.match(main, /createRetrievalService\(\{\s*getStore: \(k\) => store\.get\(k\),/)
  const logs = main.match(/console\.(?:log|warn)\([^\n]*retriev[^\n]*/gi) || []
  for (const line of logs) assert.doesNotMatch(line, /Key|apiKey|secret/i, line)
})

test('the retired vector/embedding stack is still not loaded by the Ask path', () => {
  assert.match(main, /require\(['"]\.\.\/lib\/vectorMemory/)
  assert.match(main, /require\(['"]\.\.\/lib\/hindsightAdapter/)
  assert.doesNotMatch(main, /require\(['"]\.\.\/lib\/hindsightClient/)
  assert.doesNotMatch(main, /require\(['"]\.\.\/lib\/embedding\//)
  assert.doesNotMatch(main, /embeddingClient|hybridRecall|retrieveProfileEvidence/)
  assert.doesNotMatch(read('package.json'), /sqlite-vec/)
})

test('retrieval modules do not depend on the Electron app or the store (pure, testable)', () => {
  for (const f of ['retrievalContext.cjs']) assert.doesNotMatch(read('lib', f), /require\(['"]electron['"]\)|require\(['"]\.\/store/)
})

test('on-device models: cached under the user data folder, prepared over IPC, unpacked from the asar, warmed at startup', () => {
  assert.match(main, /modelDir: path\.join\(app\.getPath\('userData'\), 'models', 'retrieval'\)/)
  assert.match(main, /ipcMain\.handle\('retrieval:prepare', \(_, payload\) => retrievalService\.prepare\(retrievalStageOf\(payload\), retrievalModelOf\(payload\)\)\)/)
  assert.match(main, /ipcMain\.handle\('retrieval:remove-model', async \(_, payload\) => retrievalService\.removeModel\(retrievalStageOf\(payload\), retrievalModelOf\(payload\)\)\)/)
  assert.match(main, /ipcMain\.handle\('retrieval:test', async \(_, payload\) => retrievalService\.test\(retrievalStageOf\(payload\), retrievalModelOf\(payload\)\)\)/)
  assert.match(main, /const retrievalModelOf = \(payload\) => \(typeof payload\?\.model === 'string' && payload\.model\.length <= 200/)
  assert.match(read('package.json'), /"lib\/retrieval\/onnxWorker\.mjs"/)
  assert.match(main, /if \(store\.get\('retrievalEnabled'\) === true\) \{\s*void retrievalService\.prepare\?\.\('embedding'\)/)
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'lib', 'retrieval', 'onnxWorker.mjs')), 'the worker file shipped in asarUnpack exists')
})

test('retrieval never holds the answer up: the Ask budget is short', () => {
  assert.match(read('lib', 'retrievalContext.cjs'), /topK: 6, budgetMs: 700 \}/)
})

test('packaged app: the worker accepts both module shapes of the library (the require fallback returns the CommonJS build)', () => {
  const worker = read('lib', 'retrieval', 'onnxWorker.mjs')
  assert.match(worker, /function libraryExports\(mod\)/)
  assert.match(worker, /mod\.default && typeof mod\.default\.pipeline === 'function'/)
  assert.match(worker, /return libraryExports\(await import\('@huggingface\/transformers'\)\)/)
  assert.match(worker, /return libraryExports\(await import\(pathToFileURL\(req\.resolve\('@huggingface\/transformers'\)\)\.href\)\)/)
  // the release check that exercises a real packaged build exists
  assert.ok(fs.existsSync(path.join(__dirname, 'e2e-retrieval-packed.cjs')))
})
