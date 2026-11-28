// Copyright (c) 2026 VeilAssist. All rights reserved.
// Baseline guard: the speech and AI providers people already use (each with its own saved key), including NVIDIA, must
// stay in the app and stay wired. Nothing built later may silently drop one. A provider can be ADDED freely; removing
// one, or breaking its key, routing or encryption, fails this test.
//
//   node --test scripts/test-provider-baseline.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8')
const providers = require('../lib/providers.js')
const routing = require('../lib/transcriptionRouting.js')
const storeSrc = read('lib', 'store.js')
const preload = read('preload.js')

const STT = {
  groq: 'groqKey',
  openai: 'apiKey',
  nvidia: 'nvidiaKey',
  deepgram: 'deepgramKey',
  elevenlabs: 'elevenLabsKey',
  azure: 'azureSpeechKey',
  google: 'googleSttKey',
  soniox: 'sonioxKey',
}
const STREAMING_STT = ['deepgram', 'elevenlabs', 'azure', 'google', 'soniox']
const CHAT = {
  groq: 'groqKey',
  nvidia: 'nvidiaKey',
  openrouter: 'openrouterKey',
  openai: 'apiKey',
  anthropic: 'anthropicKey',
  google: 'googleKey',
  deepseek: 'deepseekKey',
  custom: 'customOpenaiKey',
}

const encryptedBlock = storeSrc.slice(storeSrc.indexOf('const ENCRYPTED_KEYS = ['), storeSrc.indexOf(']', storeSrc.indexOf('const ENCRYPTED_KEYS = [')))
const inSchema = (key) => new RegExp(`\\n  ${key}: \\{ type: 'string'`).test(storeSrc)

test('every speech provider is still offered, with the same key field, a store entry and encryption at rest', () => {
  const meta = new Map(providers.getSttProviderMetadataForUI().map((m) => [m.id, m]))
  for (const [id, keyField] of Object.entries(STT)) {
    assert.ok(meta.has(id), `STT provider ${id} is offered`)
    assert.equal(meta.get(id).keyField, keyField, `${id} keeps its key field`)
    assert.ok(inSchema(keyField), `${keyField} is a store setting`)
    assert.ok(encryptedBlock.includes(`'${keyField}'`), `${keyField} is encrypted at rest`)
  }
})

test('every AI (chat) provider is still offered, with the same key field, a store entry and encryption at rest', () => {
  const meta = new Map(providers.getProviderMetadataForUI().map((m) => [m.id, m]))
  for (const [id, keyField] of Object.entries(CHAT)) {
    assert.ok(meta.has(id), `AI provider ${id} is offered`)
    assert.equal(meta.get(id).keyField, keyField, `${id} keeps its key field`)
    assert.equal(providers.getApiKeyField(id), keyField)
    assert.ok(inSchema(keyField), `${keyField} is a store setting`)
    assert.ok(encryptedBlock.includes(`'${keyField}'`), `${keyField} is encrypted at rest`)
  }
})

test('speech routing resolves a working configuration for every provider that has a key, and none without one', () => {
  for (const [id, keyField] of Object.entries(STT)) {
    const withKey = routing.resolveSttConfigForProvider(id, (k) => (k === keyField ? 'test-key' : undefined))
    assert.ok(withKey && (withKey.cfg || withKey.sttVendor), `${id} resolves with a key`)
    const without = routing.resolveSttConfigForProvider(id, () => undefined)
    assert.ok(!without || !without.cfg, `${id} gives no configuration without a key`)
  }
})

test('the streaming providers are still streaming providers', () => {
  const meta = new Map(providers.getSttProviderMetadataForUI().map((m) => [m.id, m]))
  for (const id of STREAMING_STT) assert.equal(meta.get(id).streaming === true || meta.get(id).supportsStreaming === true, true, `${id} streams`)
  const router = read('lib', 'streamingSttRouter.js')
  for (const id of STREAMING_STT) assert.ok(router.includes(id), `the streaming router knows ${id}`)
})

test('NVIDIA stays complete: chat models and fallbacks, Parakeet speech over NVCF, its key and its model fields', () => {
  assert.equal(providers.getApiKeyField('nvidia'), 'nvidiaKey')
  const chat = require('../lib/nvidiaChatModels.cjs')
  assert.ok(Object.keys(chat).length > 0, 'the NVIDIA model catalogue module exports something')
  const nim = require('../lib/nvidiaNimStt.js')
  for (const name of ['transcribeWav', 'startListening', 'stopListening', 'writeChunk', 'flushChannel', 'NvidiaStreamingChannel']) assert.equal(typeof nim[name], 'function', `nvidiaNimStt.${name}`)
  assert.equal(nim.DEFAULT_FUNCTION_ID, '71203149-d3b7-4460-8231-1be2543a1fca')
  assert.equal(nim.NVCF_HOST, 'grpc.nvcf.nvidia.com:443')
  for (const key of ['nvidiaKey', 'nvidiaModel', 'nvidiaWhisperModel', 'nvidiaNimFunctionId']) assert.ok(new RegExp(`\\n  ${key}: \\{`).test(storeSrc), `${key} is a store setting`)
  const cfg = routing.resolveSttConfigForProvider('nvidia', (k) => (k === 'nvidiaKey' ? 'k' : undefined))
  assert.equal(cfg.sttVendor, 'nvidia')
  assert.equal(cfg.cfg.sttKind, 'nvidia_nim')
  assert.equal(cfg.cfg.useMainProcessStt, true, 'hosted NVIDIA speech is streamed in the main process')
})

test('local (on-device) speech is still there next to the key-based providers', () => {
  assert.ok(fs.existsSync(path.join(root, 'lib', 'localStt', 'inferenceWorker.mjs')))
  assert.ok(fs.existsSync(path.join(root, 'lib', 'localStt', 'localSttManager.js')))
  for (const ch of ['local-stt:prepare', 'local-stt:stream-start', 'local-stt:flush', 'local-stt:stop', 'local-stt:model-info']) assert.ok(preload.includes(`'${ch}'`), `${ch} reaches the windows`)
})

test('keys are handled the same safe way for every provider: hidden from the window, and saved through the one key path', () => {
  const main = read('main', 'index.js')
  assert.match(main, /if \(ENCRYPTED_KEYS\.includes\(String\(key \|\| ''\)\)\) return ''/, 'get-store never returns a key')
  assert.match(main, /for \(const k of store\.ENCRYPTED_KEYS\) \{\s*if \(all\[k\]\) all\[k\] = '••••configured'/, 'get-all-settings masks every key')
})
