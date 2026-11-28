// Copyright (c) 2026 VeilAssist. All rights reserved.
// STT provider behaviour (fake sockets) + differential checks against Natively's real decision functions.
//   node --test scripts/test-stt-providers.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const NATIVE = path.join(__dirname, '..', 'nativelyevidences', 'sources', 'audio')
const skipNative = fs.existsSync(path.join(NATIVE, 'sttContextTerms.js')) ? false : 'nativelyevidences is not on disk'

const reconnect = require('../lib/sttReconnect.cjs')
const terms = require('../lib/sttContextTerms.cjs')
const { trimToSpeech } = require('../lib/sttSpeechTrim.cjs')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ── fake WebSocket ──────────────────────────────────────────────────────────────────────────────────────────────────
class FakeWS {
  static instances = []
  constructor(url) {
    this.url = url
    this.readyState = 0
    this.sent = []
    this.listeners = {}
    FakeWS.instances.push(this)
  }
  addEventListener(type, fn) {
    ;(this.listeners[type] ||= []).push(fn)
  }
  emit(type, ev = {}) {
    for (const fn of this.listeners[type] || []) fn(ev)
  }
  open() {
    this.readyState = 1
    this.emit('open')
  }
  message(obj) {
    this.emit('message', { data: JSON.stringify(obj) })
  }
  send(data) {
    this.sent.push(data)
  }
  close(code = 1000) {
    if (this.readyState === 3) return
    this.readyState = 3
    this.emit('close', { code })
  }
  serverClose(code) {
    this.readyState = 3
    this.emit('close', { code })
  }
}
const realWS = globalThis.WebSocket
test.before(() => {
  globalThis.WebSocket = FakeWS
})
test.after(() => {
  globalThis.WebSocket = realWS
})
test.beforeEach(() => {
  FakeWS.instances.length = 0
})

function pcm16k(amp, ms) {
  const n = Math.round(16 * ms)
  const b = Buffer.alloc(n * 2)
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(amp * Math.sin(i / 5)), i * 2)
  return b
}

// ── shared reconnect policy vs Natively ─────────────────────────────────────────────────────────────────────────────
test('close/error action tables are identical to Natively (Soniox + ElevenLabs)', { skip: skipNative }, () => {
  const sn = require(path.join(NATIVE, 'SonioxStreamingSTT.js'))
  const en = require(path.join(NATIVE, 'ElevenLabsStreamingSTT.js'))
  for (const should of [true, false]) {
    for (const code of [1000, 1001, 1006, 1011, 4000]) {
      for (const last of [null, 400, 401, 408, 429, 500, 503, 600]) {
        assert.equal(reconnect.sonioxCloseAction(should, code, last), sn.sonioxCloseAction(should, code, last), `soniox ${should} ${code} ${last}`)
      }
      for (const lived of [0, 4999, 5000, 60000]) {
        assert.equal(reconnect.elevenLabsCloseAction(should, code, lived), en.elevenLabsCloseAction(should, code, lived), `el ${should} ${code} ${lived}`)
      }
    }
  }
  for (const t of ['auth_error', 'quota_exceeded', 'unaccepted_terms', 'invalid_request', 'insufficient_audio_activity', 'commit_throttled', 'x', undefined]) {
    assert.equal(reconnect.elevenLabsServerErrorAction(t), en.elevenLabsServerErrorAction(t), String(t))
  }
  assert.deepEqual([...reconnect.ELEVENLABS_TERMINAL_ERRORS].sort(), [...en.ELEVENLABS_TERMINAL_ERRORS].sort())
  assert.equal(reconnect.ELEVENLABS_HEALTHY_SESSION_MS, en.ELEVENLABS_HEALTHY_SESSION_MS)
})

test('reconnect backoff is 1 s doubling to 30 s, capped at 10 attempts, then terminal', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 9].map(reconnect.reconnectDelayMs), [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000])
  const timers = []
  let connects = 0
  let terminal = null
  const r = reconnect.createReconnector({
    connect: () => connects++,
    onTerminal: (e) => (terminal = e),
    setTimer: (fn, ms) => {
      const h = { fn, ms, unref() {} }
      timers.push(h)
      return h
    },
    clearTimer: () => {},
  })
  r.enable()
  const delays = []
  for (let i = 0; i < 10; i++) {
    delays.push(r.schedule())
    const t = timers.pop()
    t.fn()
  }
  assert.equal(delays[0], 1000)
  assert.equal(delays[9], 30000)
  assert.equal(connects, 10)
  assert.equal(r.schedule(), null)
  assert.ok(terminal?.terminal === true, 'terminal error after 10 attempts')
  assert.equal(r.enabled, false)
})

test('an exhausted reconnector revives only after the 15 s cool-down, on resumed audio', () => {
  let now = 1000
  const timers = []
  const r = reconnect.createReconnector({
    connect() {},
    onTerminal() {},
    now: () => now,
    setTimer: (fn) => {
      const h = { fn, unref() {} }
      timers.push(h)
      return h
    },
    clearTimer() {},
  })
  r.enable()
  for (let i = 0; i < 10; i++) {
    assert.notEqual(r.schedule(), null)
    timers.pop().fn()
  }
  assert.equal(r.schedule(), null, 'gives up after 10 attempts')
  assert.equal(r.enabled, false)
  assert.equal(r.exhaustedAt, 1000)
  now += 14000
  assert.equal(r.reviveIfDue(), false, 'too early')
  now += 1000
  assert.equal(r.reviveIfDue(), true, '15 s passed')
  assert.equal(r.enabled, true)
  assert.equal(r.attempts, 0)
  assert.equal(r.reviveIfDue(), false, 'already revived')
})
// ── context terms vs Natively ───────────────────────────────────────────────────────────────────────────────────────
test('context-term sanitising and per-provider shaping are identical to Natively', { skip: skipNative }, () => {
  const n = require(path.join(NATIVE, 'sttContextTerms.js'))
  const inputs = [
    ['Shlok', 'Shlok Patel', ' spaced   out ', 'C++', '.NET', 'x'.repeat(41), '', '   ', 'a/b', '$$$', '日本語', 'Node.js', 'node.js', 'O\u2019Brien', 'Zoë', 42, null],
    Array.from({ length: 130 }, (_, i) => `term${i}`),
    [],
  ]
  for (const list of inputs) assert.deepEqual(terms.sanitizeSttTerms(list), n.sanitizeSttTerms(list))
  assert.deepEqual(terms.nameTerms('  Shlok   Patel '), n.nameTerms('  Shlok   Patel '))
  assert.deepEqual(terms.nameTerms('Shlok'), n.nameTerms('Shlok'))
  assert.deepEqual(terms.nameTerms(''), n.nameTerms(''))
  const sample = ['Shlok', 'Kubernetes']
  for (const model of ['nova-3-general', 'nova-3-medical', 'nova-2-meeting', 'nova-2', 'enhanced', '']) {
    assert.deepEqual(terms.deepgramHintParams(model, sample), n.deepgramHintParams(model, sample), model)
    assert.deepEqual(terms.deepgramHintParams(model, []), n.deepgramHintParams(model, []), `${model} empty`)
  }
  assert.deepEqual(terms.googleSpeechContexts(sample), n.googleSpeechContexts(sample))
  assert.deepEqual(terms.googleSpeechContexts([]), n.googleSpeechContexts([]))
  // Store-fed list = context terms, then dictionary terms, sanitised together.
  n.setSttContextTerms(['Shlok'])
  n.setSttDictionaryTerms(['Kubernetes', 'shlok'])
  const get = (k) => ({ sttContextTerms: 'Shlok', sttDictionaryTerms: 'Kubernetes, shlok' }[k])
  assert.deepEqual(terms.getSttContextTerms(get), n.getSttContextTerms())
})

// ── Deepgram ───────────────────────────────────────────────────────────────────────────────────────────────────────
const dg = require('../lib/deepgramStt.js')

test('Deepgram params: no_delay on, keyterm for Nova-3, keywords for Nova-2, nothing for others', () => {
  const base = { apiKey: 'k', language: 'en', endpointing: 800, utteranceEndMs: 2800 }
  const p3 = dg.buildListenParams({ ...base, model: 'nova-3-general', hints: terms.deepgramHintParams('nova-3-general', ['Shlok', 'Kubernetes']) })
  assert.equal(p3.get('no_delay'), 'true')
  assert.deepEqual(p3.getAll('keyterm'), ['Shlok', 'Kubernetes'])
  assert.equal(p3.has('keywords'), false)
  const p2 = dg.buildListenParams({ ...base, model: 'nova-2', hints: terms.deepgramHintParams('nova-2', ['Shlok']) })
  assert.deepEqual(p2.getAll('keywords'), ['Shlok'])
  assert.equal(p2.has('keyterm'), false)
  const p0 = dg.buildListenParams({ ...base, model: 'nova-3-general' })
  assert.equal(p0.has('keyterm'), false)
  assert.ok(Number(p0.get('utterance_end_ms')) > Number(p0.get('endpointing')))
})

function dgChannel() {
  const out = []
  const ch = new dg.DeepgramChannel('mic', () => ({ apiKey: 'k', model: 'nova-3-general', language: 'en', endpointing: 800, utteranceEndMs: 2800 }), (text, isFinal, meta) =>
    out.push({ text, isFinal, meta }),
  )
  ch.start()
  return { ch, out }
}
const dgResult = (text, isFinal) => ({ type: 'Results', is_final: isFinal, channel: { alternatives: [{ transcript: text }] } })

test('Deepgram: finals are held until UtteranceEnd, then emitted once as one block', () => {
  const { ch, out } = dgChannel()
  ch.handleMessage(dgResult('so tell me about', true))
  ch.handleMessage(dgResult('your experience with kubernetes', true))
  assert.equal(out.filter((o) => o.isFinal).length, 0, 'nothing final yet')
  ch.handleMessage({ type: 'UtteranceEnd' })
  const finals = out.filter((o) => o.isFinal)
  assert.equal(finals.length, 1)
  assert.equal(finals[0].text, 'so tell me about your experience with kubernetes')
  ch.stop()
})

test('Deepgram: an interim that never got its final is promoted at UtteranceEnd, not stranded', () => {
  const { ch, out } = dgChannel()
  ch.handleMessage(dgResult('what is a closure', false))
  ch.handleMessage({ type: 'UtteranceEnd' })
  const finals = out.filter((o) => o.isFinal)
  assert.equal(finals.length, 1)
  assert.equal(finals[0].text, 'what is a closure')
  ch.handleMessage({ type: 'UtteranceEnd' })
  assert.equal(out.filter((o) => o.isFinal).length, 1, 'no duplicate on a second UtteranceEnd')
  ch.stop()
})

test('Deepgram: held text is released on the wall clock when UtteranceEnd never comes (paused audio)', async () => {
  const { ch, out } = dgChannel()
  ch.holdMs = 40
  ch.handleMessage(dgResult('describe a time you led a team', true))
  assert.equal(out.filter((o) => o.isFinal).length, 0)
  await sleep(120)
  const finals = out.filter((o) => o.isFinal)
  assert.equal(finals.length, 1)
  assert.equal(finals[0].text, 'describe a time you led a team')
  ch.stop()
})

test('Deepgram: a dropped socket releases held text and reconnects with backoff; stale sockets are ignored', async () => {
  const { ch, out } = dgChannel()
  const connecting = ch.connect()
  const ws1 = FakeWS.instances.at(-1)
  ws1.open()
  await connecting
  assert.ok(ws1.url.includes('no_delay=true'))
  ch.handleMessage(dgResult('why do you want this role', true))
  ws1.serverClose(1011)
  const finals = out.filter((o) => o.isFinal)
  assert.equal(finals.length, 1, 'held text released when the socket died')
  assert.equal(finals[0].text, 'why do you want this role')
  assert.equal(ch.active, false)
  assert.equal(ch.reconnector.pending, true, 'reconnect scheduled')
  assert.equal(ch.reconnector.attempts, 1)
  // Audio during the outage is buffered, not connecting on every chunk.
  const before = FakeWS.instances.length
  for (let i = 0; i < 20; i++) await ch.write(pcm16k(3000, 100), 16000)
  assert.equal(FakeWS.instances.length, before, 'no connect storm while a retry is pending')
  assert.ok(ch.pendingPcm.length === 20)
  // A late message from the dead socket must not leak in.
  ws1.message(dgResult('ghost text', true))
  ch.handleMessage({ type: 'UtteranceEnd' })
  assert.equal(out.filter((o) => o.isFinal).length, 1, 'stale socket message ignored')
  ch.stop()
  assert.equal(ch.reconnector.pending, false, 'stop cancels the retry')
})

// ── Soniox ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const { SonioxChannel } = require('../lib/sonioxStt.js')

function sxChannel() {
  const out = []
  const ch = new SonioxChannel('sys', () => ({ apiKey: 'k', model: 'stt-rt-v5', languageHints: ['en'], terms: ['Shlok'] }), (text, isFinal) => out.push({ text, isFinal }))
  ch.start()
  return { ch, out }
}
async function sxOpen(ch) {
  const p = ch.connect()
  const ws = FakeWS.instances.at(-1)
  ws.open()
  await p
  return ws
}

test('Soniox: config frame carries context terms; speech-end never sends the end-of-stream frame', async () => {
  const { ch } = sxChannel()
  const ws = await sxOpen(ch)
  const cfg = JSON.parse(ws.sent[0])
  assert.deepEqual(cfg.context, { terms: ['Shlok'] })
  assert.equal(cfg.enable_endpoint_detection, true)
  ch.write(pcm16k(3000, 400), 16000)
  ch.notifySpeechEnded()
  ch.notifySpeechEnded()
  assert.equal(ws.sent.filter((s) => s === '').length, 0, 'an empty frame would end the stream and close the socket')
  assert.equal(ch.active, true)
  ch.stop()
  assert.equal(ws.sent.filter((s) => s === '').length, 1, 'only stop() ends the stream')
})

test('Soniox: <end> closes the turn, <end>/<fin> markers never reach the text, interims show live', async () => {
  const { ch, out } = sxChannel()
  await sxOpen(ch)
  ch.handleMessage({ tokens: [{ text: 'Tell me', is_final: true }, { text: ' about', is_final: false }] })
  ch.handleMessage({ tokens: [{ text: ' about', is_final: true }, { text: ' closures', is_final: true }] })
  assert.equal(out.filter((o) => o.isFinal).length, 0)
  assert.ok(out.some((o) => !o.isFinal && /Tell me about/.test(o.text)), 'live interim')
  ch.handleMessage({ tokens: [{ text: '<end>', is_final: true }] })
  const finals = out.filter((o) => o.isFinal)
  assert.equal(finals.length, 1)
  assert.equal(finals[0].text, 'Tell me about closures')
  assert.ok(!out.some((o) => /<end>|<fin>/.test(o.text)))
  ch.handleMessage({ tokens: [{ text: '<fin>', is_final: true }] })
  assert.equal(out.filter((o) => o.isFinal).length, 1, '<fin> with nothing held emits nothing')
  ch.stop()
})

test('Soniox: manual flush sends {type:"finalize"} and releases the held turn on <fin>', async () => {
  const { ch, out } = sxChannel()
  const ws = await sxOpen(ch)
  ch.handleMessage({ tokens: [{ text: 'what is idempotency', is_final: true }] })
  ch.forceFinalize()
  assert.ok(ws.sent.some((s) => typeof s === 'string' && s.includes('"finalize"')))
  ch.handleMessage({ tokens: [{ text: '<fin>', is_final: true }] })
  assert.equal(out.filter((o) => o.isFinal).length, 1)
  ch.stop()
})

test('Soniox: a socket that dies releases held text and reconnects with backoff; a 408 idle close waits for audio', async () => {
  const a = sxChannel()
  const ws1 = await sxOpen(a.ch)
  a.ch.handleMessage({ tokens: [{ text: 'half a question', is_final: true }] })
  ws1.serverClose(1006)
  assert.equal(a.out.filter((o) => o.isFinal).length, 1, 'held text released on close')
  assert.equal(a.ch.reconnector.pending, true)
  a.ch.stop()

  const b = sxChannel()
  const ws2 = await sxOpen(b.ch)
  b.ch.handleMessage({ error_code: 408, error_message: 'idle' })
  ws2.serverClose(1000)
  assert.equal(b.ch.reconnector.pending, false, '408 -> lazy, no retry timer')
  const before = FakeWS.instances.length
  b.ch.write(pcm16k(3000, 200), 16000)
  assert.equal(FakeWS.instances.length, before + 1, 'next audio reconnects')
  b.ch.stop()
})

test('Soniox: held turn is released on the wall clock if <end> never comes', async () => {
  const { ch, out } = sxChannel()
  await sxOpen(ch)
  ch.holdMs = 40
  ch.handleMessage({ tokens: [{ text: 'walk me through your resume', is_final: true }] })
  await sleep(120)
  assert.equal(out.filter((o) => o.isFinal).length, 1)
  ch.stop()
})

// ── ElevenLabs ─────────────────────────────────────────────────────────────────────────────────────────────────────
const el = require('../lib/elevenLabsStt.js')

test('ElevenLabs: speech-end never commits (commit_throttled would close the socket); audio waits for session_started', async () => {
  const seen = []
  el.setTranscriptCallback((e) => seen.push(e))
  el.setStoreGetter((k) => ({ elevenLabsKey: 'xi' }[k]))
  const started = el.startListening()
  const ws = FakeWS.instances.at(-1)
  ws.open()
  const res = await started
  assert.equal(res.ok, true)
  await el.writeChunk('mic', pcm16k(3000, 400), 16000)
  assert.equal(ws.sent.length, 0, 'audio is held until session_started')
  ws.message({ message_type: 'session_started' })
  assert.ok(ws.sent.length >= 1, 'held audio is sent once the session starts')
  assert.ok(ws.sent.every((s) => !JSON.parse(s).commit), 'no manual commit')
  const before = ws.sent.length
  el.notifySpeechEnded('mic')
  el.notifySpeechEnded('mic')
  assert.ok(ws.sent.slice(before).every((s) => JSON.parse(s).message_type !== 'commit' && !JSON.parse(s).commit), 'speech-end sends no commit')
  // partial -> interim, committed -> final, duplicate commit suppressed
  ws.message({ message_type: 'partial_transcript', text: 'tell me about' })
  ws.message({ message_type: 'committed_transcript', text: 'Tell me about yourself.' })
  ws.message({ message_type: 'committed_transcript_with_timestamps', text: 'Tell me about yourself.' })
  assert.ok(seen.some((e) => e.isFinal === false && e.text === 'tell me about'))
  assert.equal(seen.filter((e) => e.isFinal).length, 1, 'the timestamped duplicate is suppressed')
  el.stopListening()
})

test('ElevenLabs: an unclean close reconnects with backoff; a terminal server error stops retrying', async () => {
  el.setTranscriptCallback(() => {})
  el.setStoreGetter((k) => ({ elevenLabsKey: 'xi' }[k]))
  const started = el.startListening()
  const ws = FakeWS.instances.at(-1)
  ws.open()
  await started
  ws.message({ message_type: 'session_started' })
  ws.serverClose(1006)
  const before = FakeWS.instances.length
  await el.writeChunk('mic', pcm16k(3000, 100), 16000)
  await el.writeChunk('mic', pcm16k(3000, 100), 16000)
  assert.equal(FakeWS.instances.length, before, 'no connect storm; the backoff timer owns the retry')
  el.stopListening()

  const started2 = el.startListening()
  const ws2 = FakeWS.instances.at(-1)
  ws2.open()
  await started2
  ws2.message({ message_type: 'auth_error', error: 'bad key' })
  ws2.serverClose(1008)
  const n = FakeWS.instances.length
  await el.writeChunk('mic', pcm16k(3000, 100), 16000)
  assert.equal(FakeWS.instances.length, n, 'auth error is terminal: no reconnect')
  el.stopListening()
})

// ── Azure / Google: speech only goes up ────────────────────────────────────────────────────────────────────────────
for (const name of ['azure', 'google']) {
  test(`${name}: silence-only audio is never uploaded; speech is trimmed of the quiet around it`, async () => {
    const mod = require(`../lib/${name}Stt.js`)
    const bodies = []
    const realFetch = globalThis.fetch
    globalThis.fetch = async (_url, init) => {
      bodies.push(init.body)
      return {
        ok: true,
        json: async () => (name === 'azure' ? { DisplayText: 'What is a mutex?' } : { results: [{ alternatives: [{ transcript: 'What is a mutex?' }] }] }),
      }
    }
    const finals = []
    mod.setTranscriptCallback((e) => finals.push(e))
    mod.setStoreGetter((k) => ({ azureSpeechKey: 'k', googleSttKey: 'k' }[k]))
    try {
      await mod.startListening()
      // 20 s of near-silence, then flush: nothing to say, nothing uploaded.
      for (let i = 0; i < 200; i++) await mod.writeChunk('mic', pcm16k(5, 100), 16000)
      mod.notifySpeechEnded('mic')
      await sleep(30)
      assert.equal(bodies.length, 0, 'silence is not sent (no phantom text)')
      // 30 s quiet, 1.5 s speech, then flush: one upload, far smaller than everything collected.
      for (let i = 0; i < 300; i++) await mod.writeChunk('mic', pcm16k(5, 100), 16000)
      for (let i = 0; i < 15; i++) await mod.writeChunk('mic', pcm16k(4000, 100), 16000)
      mod.notifySpeechEnded('mic')
      await sleep(60)
      assert.equal(bodies.length, 1)
      const size = Buffer.isBuffer(bodies[0]) ? bodies[0].length : Buffer.from(JSON.parse(bodies[0]).audio.content, 'base64').length
      const seconds = size / 32000
      assert.ok(seconds < 3, `uploaded ${seconds.toFixed(1)} s, expected ~2.3 s (1.5 s speech + pre-roll + tail)`)
      assert.equal(finals.at(-1)?.text, 'What is a mutex?')
    } finally {
      mod.stopListening()
      globalThis.fetch = realFetch
    }
  })
}

test('speech trim: silence and clicks return null; speech keeps pre-roll and tail only', () => {
  assert.equal(trimToSpeech(pcm16k(5, 5000)), null)
  assert.equal(trimToSpeech(Buffer.alloc(0)), null)
  const click = Buffer.concat([pcm16k(5, 2000), pcm16k(6000, 60), pcm16k(5, 2000)])
  assert.equal(trimToSpeech(click), null, 'a 60 ms click is not speech')
  const speech = Buffer.concat([pcm16k(5, 10000), pcm16k(4000, 1000), pcm16k(5, 10000)])
  const trimmed = trimToSpeech(speech)
  const sec = trimmed.length / 32000
  assert.ok(sec > 1.5 && sec < 2.2, `trimmed to ${sec.toFixed(2)} s`)
})

// ── Router + auto mode ─────────────────────────────────────────────────────────────────────────────────────────────
test('router: system/interviewer map to the engines\' sys channel; Stop flushes sys, not mic twice', () => {
  const router = require('../lib/streamingSttRouter.js')
  assert.equal(router.normChannel('system'), 'sys')
  assert.equal(router.normChannel('sys'), 'sys')
  assert.equal(router.normChannel('interviewer'), 'sys')
  assert.equal(router.normChannel('mic'), 'mic')
  assert.equal(router.normChannel(undefined), 'mic')
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'streamingSttRouter.js'), 'utf8')
  assert.match(src, /race\('mic'\), race\('sys'\)/)
  assert.doesNotMatch(src, /race\('system'\)/)
})

test('auto mode: the generation a question was scheduled in is read from its id', () => {
  const { generationFromQuestionId } = require('../lib/simpleAutoAnswerRuntime.cjs')
  assert.equal(generationFromQuestionId('7-q3'), 7)
  assert.equal(generationFromQuestionId('12-q40'), 12)
  assert.equal(generationFromQuestionId('q3'), null)
  assert.equal(generationFromQuestionId(undefined), null)
  const { evaluateAutoAnswerGate } = require('../lib/autoAnswerGate.cjs')
  assert.equal(
    evaluateAutoAnswerGate({ enabled: true, meetingActive: true, generationNow: 8, generationAtSchedule: generationFromQuestionId('7-q3'), lastQuestion: 'q?', engineAccepting: true }).reason,
    'stale_generation',
  )
})
