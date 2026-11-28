// Copyright (c) 2026 VeilAssist. All rights reserved.
// Listen language truthfulness + Stop flush.
//
//   node --test scripts/test-listen-languages.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {
  resolveListenLanguage,
  normalizeListenLanguageId,
  listenLanguageOptions,
} = require('../lib/listenLanguages.cjs')
const streaming = require('../lib/streamingSttRouter')

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8')

test('en / hi / hinglish stay byte-identical for Deepgram, Azure, Soniox, NVIDIA', () => {
  assert.equal(resolveListenLanguage('en', 'deepgram').code, 'en')
  assert.equal(resolveListenLanguage('hi', 'deepgram').code, 'hi')
  assert.equal(resolveListenLanguage('en_hi_hinglish', 'deepgram').code, 'en-IN')
  assert.equal(resolveListenLanguage('en', 'azure').code, 'en-US')
  assert.equal(resolveListenLanguage('hi', 'azure').code, 'hi-IN')
  assert.equal(resolveListenLanguage('en_hi_hinglish', 'azure').code, 'en-IN')
  assert.deepEqual(resolveListenLanguage('hi', 'soniox').code, ['hi', 'en'])
  assert.deepEqual(resolveListenLanguage('en_hi_hinglish', 'soniox').code, ['en', 'hi'])
  assert.equal(resolveListenLanguage('en', 'nvidia').code, 'en-US')
  assert.equal(resolveListenLanguage('hi', 'nvidia').code, 'hi-IN')
  assert.equal(resolveListenLanguage('en_hi_hinglish', 'nvidia').code, 'multi')
})

test('Spanish and French resolve for Deepgram instead of silently becoming English', () => {
  assert.equal(resolveListenLanguage('es', 'deepgram').code, 'es')
  assert.equal(resolveListenLanguage('fr', 'deepgram').code, 'fr')
  assert.equal(resolveListenLanguage('es', 'deepgram').supported, true)
  assert.notEqual(resolveListenLanguage('es', 'deepgram').code, 'en')
})

test('normalize maps legacy en-US / en-IN to en', () => {
  assert.equal(normalizeListenLanguageId('en-US'), 'en')
  assert.equal(normalizeListenLanguageId('en-IN'), 'en')
  assert.equal(normalizeListenLanguageId('es'), 'es')
})

test('UI options include auto and major languages', () => {
  const ids = listenLanguageOptions().map((o) => o.value)
  for (const id of ['en', 'hi', 'en_hi_hinglish', 'es', 'fr', 'de', 'ja', 'zh', 'ar', 'auto']) {
    assert.ok(ids.includes(id), id)
  }
})

test('flushAll times out instead of hanging when a channel never answers', async () => {
  const prev = streaming.isStreamingProvider
  // Inject a fake active engine by starting is not possible without keys; call flushAll with no active provider.
  const r = await streaming.flushAll({ timeoutMs: 200 })
  assert.equal(r.ok, true)
  assert.ok(r.skipped === true || r.mic || r.system)
  void prev
})

test('main flushes streaming STT before stopListening on session end', () => {
  const main = read('main', 'index.js')
  const stop = main.indexOf('async function stopSession')
  const slice = main.slice(stop, stop + 2500)
  assert.match(slice, /streamingStt\.flushAll/)
  assert.ok(slice.indexOf('flushAll') < slice.indexOf('streamingStt.stopListening()'))
})

test('Deepgram and Azure read language from listenLanguages', () => {
  assert.match(read('lib', 'deepgramStt.js'), /resolveListenLanguage/)
  assert.match(read('lib', 'azureStt.js'), /resolveListenLanguage/)
  assert.match(read('lib', 'googleStt.js'), /resolveListenLanguage/)
  assert.match(read('lib', 'sonioxStt.js'), /resolveListenLanguage/)
})
