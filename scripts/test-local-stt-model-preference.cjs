// Copyright (c) 2026 VeilAssist. All rights reserved.
// Local speech model preference (Settings, Audio, Local model):
//   1. the live stream (and the one-shot feed) honour the saved preference, not just prepare();
//   2. the model catalog main advertises, the Settings option list and resolveLocalModel agree
//      (Whisper Tiny is an automatic Hindi / Hinglish choice, never an explicit one).
//
//   node --test scripts/test-local-stt-model-preference.cjs
//
// No model is downloaded: the worker client and the streaming session are replaced with fakes.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8')

const modelConfig = require('../lib/localStt/modelConfig')
const { MOONSHINE_BASE, MOONSHINE_TINY, WHISPER_TINY, resolveLocalModel, buildModelCatalog, LOCAL_MODEL_CHOICES } = modelConfig

// ---- fakes wired in before the manager is loaded ---------------------------------------------------------

const workerCalls = { prepare: [], transcribe: [] }
const fakeWorkerClient = {
  async prepare(modelId) {
    workerCalls.prepare.push(modelId)
  },
  async transcribePcm(modelId, pcm, opts) {
    workerCalls.transcribe.push({ modelId, opts })
    return 'tell me about your last project'
  },
  shutdown() {},
}

const createdSessions = []
class FakeStreamingSession {
  constructor(opts) {
    this.channel = opts.channel
    this.spec = opts.spec
    this.transcribeFn = opts.transcribeFn
    this.active = false
    createdSessions.push(this)
  }
  start() {
    this.active = true
  }
  stop() {
    this.active = false
  }
  async stopAndDrain() {
    this.active = false
  }
  writePcm() {}
  notifySpeechEnded() {}
  async flushAndDrain() {}
}

function installFake(relPath, exports) {
  const resolved = require.resolve(relPath)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports }
}
installFake('../lib/localStt/inferenceWorkerClient', fakeWorkerClient)
installFake('../lib/localStt/streamingSession', { StreamingSession: FakeStreamingSession })

const manager = require('../lib/localStt/localSttManager')

const PCM = Buffer.alloc(6400, 1) // above MIN_PCM_BYTES

function reset() {
  manager.stopListening()
  workerCalls.prepare.length = 0
  workerCalls.transcribe.length = 0
  createdSessions.length = 0
}

// ---- resolveLocalModel -----------------------------------------------------------------------------------

test('resolveLocalModel: an explicit Moonshine preference wins over the listen language', () => {
  for (const lang of ['en', 'hi', 'en_hi_hinglish']) {
    assert.equal(resolveLocalModel(lang, 'moonshine-tiny').modelId, MOONSHINE_TINY)
    assert.equal(resolveLocalModel(lang, 'moonshine-base').modelId, MOONSHINE_BASE)
    assert.equal(resolveLocalModel(lang, 'moonshine-tiny').family, 'moonshine')
  }
})

test('resolveLocalModel: auto follows the language and Whisper Tiny is only an automatic Hindi / Hinglish choice', () => {
  assert.equal(resolveLocalModel('en', 'auto').modelId, MOONSHINE_BASE)
  assert.equal(resolveLocalModel('en').modelId, MOONSHINE_BASE)
  for (const lang of ['hi', 'en_hi_hinglish']) {
    const spec = resolveLocalModel(lang, 'auto')
    assert.equal(spec.modelId, WHISPER_TINY)
    assert.equal(spec.family, 'whisper')
    assert.equal(spec.language, lang)
  }
})

test('resolveLocalModel: an unknown or retired preference (whisper-tiny) falls back to auto', () => {
  assert.deepEqual(resolveLocalModel('en', 'whisper-tiny'), resolveLocalModel('en', 'auto'))
  assert.deepEqual(resolveLocalModel('hi', 'whisper-tiny'), resolveLocalModel('hi', 'auto'))
  assert.deepEqual(resolveLocalModel('en', 'nonsense'), resolveLocalModel('en', 'auto'))
  assert.deepEqual(resolveLocalModel('en', ''), resolveLocalModel('en', 'auto'))
  assert.deepEqual(resolveLocalModel('en', null), resolveLocalModel('en', 'auto'))
})

// ---- the live stream honours the preference --------------------------------------------------------------

test('live stream: the streaming session is built with the saved Moonshine Tiny preference', async () => {
  reset()
  manager.setModelPreferenceGetter(() => 'moonshine-tiny')
  await manager.startListening('en')
  assert.equal(createdSessions.length, 1)
  assert.equal(createdSessions[0].spec.modelId, MOONSHINE_TINY)

  // The function that actually transcribes the audio must call the worker with that same model.
  workerCalls.transcribe.length = 0
  await createdSessions[0].transcribeFn(PCM)
  assert.equal(workerCalls.transcribe.length, 1)
  assert.equal(workerCalls.transcribe[0].modelId, MOONSHINE_TINY)
  assert.equal(workerCalls.transcribe[0].opts.family, 'moonshine')
  reset()
})

test('live stream: the system-audio session created lazily by writeChunk honours the preference too', async () => {
  reset()
  manager.setModelPreferenceGetter(() => 'moonshine-tiny')
  manager.writeChunk('sys', PCM, 16000)
  assert.equal(createdSessions.length, 1)
  assert.equal(createdSessions[0].channel, 'sys')
  assert.equal(createdSessions[0].spec.modelId, MOONSHINE_TINY)
  reset()
})

test('live stream: auto keeps the language default and a changed preference applies to the next Listen', async () => {
  reset()
  manager.setModelPreferenceGetter(() => 'auto')
  await manager.startListening('en')
  assert.equal(createdSessions[0].spec.modelId, MOONSHINE_BASE)
  manager.stopListening()

  manager.setModelPreferenceGetter(() => 'moonshine-tiny')
  await manager.startListening('en')
  assert.equal(createdSessions[1].spec.modelId, MOONSHINE_TINY)
  manager.stopListening()

  manager.setModelPreferenceGetter(() => 'auto')
  await manager.startListening('hi')
  assert.equal(createdSessions[2].spec.modelId, WHISPER_TINY)
  assert.equal(createdSessions[2].spec.family, 'whisper')
  reset()
})

test('live stream: a throwing or missing preference getter degrades to auto', async () => {
  reset()
  manager.setModelPreferenceGetter(() => {
    throw new Error('store unavailable')
  })
  await manager.startListening('en')
  assert.equal(createdSessions[0].spec.modelId, MOONSHINE_BASE)
  reset()
  manager.setModelPreferenceGetter(undefined)
  await manager.startListening('en')
  assert.equal(createdSessions[0].spec.modelId, MOONSHINE_BASE)
  reset()
})

// ---- the one-shot feed path behaves the same -------------------------------------------------------------

test('feedPcm (one-shot) transcribes with the saved preference, like the live stream does', async () => {
  reset()
  manager.setModelPreferenceGetter(() => 'moonshine-tiny')
  const out = await manager.feedPcm('mic', PCM, 'en')
  assert.equal(out.ok, true)
  assert.ok(workerCalls.prepare.includes(MOONSHINE_TINY))
  assert.equal(workerCalls.transcribe.length, 1)
  assert.equal(workerCalls.transcribe[0].modelId, MOONSHINE_TINY)

  workerCalls.transcribe.length = 0
  manager.setModelPreferenceGetter(() => 'auto')
  await manager.feedPcm('mic', PCM, 'en')
  assert.equal(workerCalls.transcribe[0].modelId, MOONSHINE_BASE)
  reset()
})

test('the live stream and the one-shot path pick the same model for every choice and language', async () => {
  for (const choice of LOCAL_MODEL_CHOICES) {
    for (const lang of ['en', 'hi', 'en_hi_hinglish']) {
      reset()
      manager.setModelPreferenceGetter(() => choice.id)
      await manager.startListening(lang)
      const live = createdSessions[0].spec.modelId
      manager.stopListening()
      workerCalls.transcribe.length = 0
      await manager.feedPcm('mic', PCM, lang)
      assert.equal(workerCalls.transcribe[0].modelId, live, `${choice.id} / ${lang}`)
      assert.equal(live, resolveLocalModel(lang, choice.id).modelId, `${choice.id} / ${lang} resolver`)
    }
  }
  reset()
})

test('source: the manager never resolves a model without the preference', () => {
  const src = read('lib', 'localStt', 'localSttManager.js')
  const calls = src.match(/resolveLocalModel\(([^)]*\([^)]*\)[^)]*|[^)]*)\)/g) || []
  const realCalls = calls.filter((c) => !c.includes('require'))
  assert.ok(realCalls.length >= 3, 'prepare, ensureSession and feedPcm each resolve a model')
  for (const c of realCalls) {
    assert.match(c, /,\s*currentModelPreference\(\)/, `missing preference in: ${c}`)
  }
})

// ---- catalog / UI / resolver agree -----------------------------------------------------------------------

function uiOptionIds() {
  const panel = read('renderer', 'settings', 'SpeechSettingsPanel.jsx')
  const block = panel.match(/const LOCAL_STT_MODEL_OPTIONS = \[([\s\S]*?)\n\]/)
  assert.ok(block, 'LOCAL_STT_MODEL_OPTIONS found in SpeechSettingsPanel.jsx')
  return [...block[1].matchAll(/id:\s*'([^']+)'/g)].map((m) => m[1])
}

test('the Settings option list, the catalog and the resolver offer the same choices', () => {
  const ui = uiOptionIds()
  assert.deepEqual(ui, ['auto', 'moonshine-base', 'moonshine-tiny'])
  for (const lang of ['en', 'hi', 'en_hi_hinglish']) {
    const catalog = buildModelCatalog(lang)
    assert.deepEqual(catalog.map((c) => c.id), ui, `catalog ids for ${lang}`)
    for (const entry of catalog) {
      assert.equal(entry.modelId, resolveLocalModel(lang, entry.id).modelId, `${entry.id} resolves to its advertised model`)
      assert.ok(entry.label && typeof entry.label === 'string')
    }
  }
})

test('no selectable choice is silently ignored by the resolver (each non-auto choice really selects its own model)', () => {
  const picked = LOCAL_MODEL_CHOICES.filter((c) => c.id !== 'auto').map((c) => resolveLocalModel('hi', c.id).modelId)
  assert.deepEqual(picked, [MOONSHINE_BASE, MOONSHINE_TINY])
  assert.ok(!LOCAL_MODEL_CHOICES.some((c) => /whisper/i.test(c.id)))
})

test('main builds the advertised catalog from the shared helper and no longer lists Whisper Tiny', () => {
  const main = read('main', 'index.js')
  const handler = main.slice(main.indexOf("ipcMain.handle('local-stt:model-info'"), main.indexOf("streamingStt.setStoreGetter"))
  assert.ok(handler.length > 50 && handler.length < 2000, 'model-info handler located')
  assert.match(handler, /buildModelCatalog\(lang\)/)
  assert.doesNotMatch(handler, /whisper-tiny/i)
  assert.doesNotMatch(handler, /WHISPER_TINY/)
})
