// Copyright (c) 2026 VeilAssist. All rights reserved.
// NVIDIA Parakeet (NVCF) cold-start tolerance: a worker that is still starting must not lose the first sentence.
//
//   node --test scripts/test-nvidia-stt-resilience.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')

const stt = require('../lib/nvidiaNimStt')
const { transcribeWav, NvidiaStreamingChannel, isWorkerLinkError, grpcCallOptions, RECOGNIZE_DEADLINE_MS, RECOGNIZE_MAX_ATTEMPTS, WORKER_LINK_RECONNECT_MS, __testing } = stt

const COLD = Object.assign(new Error('4 DEADLINE_EXCEEDED: reason:"failed to establish link to worker"'), { code: 4 })
const DENIED = Object.assign(new Error('7 PERMISSION_DENIED: bad key'), { code: 7 })

function wav(ms = 200) {
  const pcm = Buffer.alloc(Math.round(16 * ms) * 2)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(16000, 24)
  return Buffer.concat([header, pcm])
}
const args = () => ({ wavBuffer: wav(), apiKey: 'test-key', languageCode: 'en', functionId: 'fn' })
const answer = (text) => ({ results: [{ alternatives: [{ transcript: text }] }] })

/** A fake RivaSpeechRecognition constructor; `script(callNumber)` returns a result or throws an error to deliver. */
function fakeService(script, { delayMs = 0, trace = [] } = {}) {
  let calls = 0
  class Fake {
    Recognize(request, metadata, options, cb) {
      const n = (calls += 1)
      trace.push({ event: 'start', n, at: Date.now(), options })
      setTimeout(() => {
        trace.push({ event: 'end', n, at: Date.now() })
        try {
          cb(null, script(n))
        } catch (err) {
          cb(err)
        }
      }, delayMs)
    }
    close() {}
  }
  Fake.calls = () => calls
  return Fake
}

test.beforeEach(() => {
  __testing.reset()
  __testing.setSleep(async () => {})
})
test.after(() => {
  __testing.reset()
  __testing.setServiceCtor(null)
  __testing.setSleep(null)
})

test('the cold-start error is recognised by its message, not by a status code alone', () => {
  assert.equal(isWorkerLinkError(COLD), true)
  assert.equal(isWorkerLinkError({ details: 'failed to establish link to worker' }), true)
  assert.equal(isWorkerLinkError(Object.assign(new Error('4 DEADLINE_EXCEEDED: Deadline exceeded'), { code: 4 })), false, 'an ordinary deadline is a real timeout')
  assert.equal(isWorkerLinkError(DENIED), false)
  assert.equal(isWorkerLinkError(null), false)
  assert.equal(isWorkerLinkError(undefined), false)
})

test('Recognize is given an absolute deadline about 90 seconds away', async () => {
  const trace = []
  __testing.setServiceCtor(fakeService(() => answer('hello'), { trace }))
  const before = Date.now()
  assert.equal(await transcribeWav(args()), 'hello')
  const opts = trace[0].options
  assert.ok(opts.deadline instanceof Date)
  const ahead = opts.deadline.getTime() - before
  assert.ok(ahead >= RECOGNIZE_DEADLINE_MS - 2000 && ahead <= RECOGNIZE_DEADLINE_MS + 2000, `deadline ${ahead} ms ahead`)
  assert.ok(RECOGNIZE_DEADLINE_MS >= 60000)
  assert.ok(Math.abs(grpcCallOptions(1000).deadline.getTime() - (Date.now() + 1000)) < 500)
})

test('a cold worker is retried and the sentence is not lost', async () => {
  const sleeps = []
  __testing.setSleep(async (ms) => sleeps.push(ms))
  const Fake = fakeService((n) => {
    if (n === 1) throw COLD
    return answer('first sentence')
  })
  __testing.setServiceCtor(Fake)
  assert.equal(await transcribeWav(args()), 'first sentence')
  assert.equal(Fake.calls(), 2)
  assert.deepEqual(sleeps, [WORKER_LINK_RECONNECT_MS], 'it waited the worker-link pause once')
  assert.equal(__testing.isWarm(), true, 'a success marks the worker warm')
})

test('a real error (bad key, unsupported) is thrown at once, never retried', async () => {
  const sleeps = []
  __testing.setSleep(async (ms) => sleeps.push(ms))
  const Fake = fakeService(() => {
    throw DENIED
  })
  __testing.setServiceCtor(Fake)
  await assert.rejects(transcribeWav(args()), /PERMISSION_DENIED/)
  assert.equal(Fake.calls(), 1)
  assert.deepEqual(sleeps, [])
})

test('a worker that never comes up gives up after the attempt limit', async () => {
  const sleeps = []
  __testing.setSleep(async (ms) => sleeps.push(ms))
  const Fake = fakeService(() => {
    throw COLD
  })
  __testing.setServiceCtor(Fake)
  await assert.rejects(transcribeWav(args()), /failed to establish link to worker/)
  assert.equal(Fake.calls(), RECOGNIZE_MAX_ATTEMPTS)
  assert.equal(sleeps.length, RECOGNIZE_MAX_ATTEMPTS - 1)
  assert.equal(__testing.isWarm(), false)
})

test('while the worker is cold two requests run one at a time; once warm they run together', async () => {
  const trace = []
  __testing.setServiceCtor(fakeService(() => answer('ok'), { delayMs: 40, trace }))
  await Promise.all([transcribeWav(args()), transcribeWav(args())])
  const starts = trace.filter((e) => e.event === 'start')
  const ends = trace.filter((e) => e.event === 'end')
  assert.equal(starts.length, 2)
  assert.ok(starts[1].at >= ends[0].at, 'the second cold request waited for the first to finish')

  trace.length = 0
  assert.equal(__testing.isWarm(), true)
  await Promise.all([transcribeWav(args()), transcribeWav(args())])
  const s2 = trace.filter((e) => e.event === 'start')
  const e2 = trace.filter((e) => e.event === 'end')
  assert.ok(s2[1].at < e2[0].at, 'warm requests overlap, so live latency is not doubled')
})

test('one failed request does not block the ones queued behind it', async () => {
  const Fake = fakeService((n) => {
    if (n === 1) throw DENIED
    return answer('second')
  })
  __testing.setServiceCtor(Fake)
  const [a, b] = await Promise.allSettled([transcribeWav(args()), transcribeWav(args())])
  assert.equal(a.status, 'rejected')
  assert.equal(b.status, 'fulfilled')
  assert.equal(b.value, 'second')
})

function fakeChannel(name, opened) {
  const getClient = () => ({
    StreamingRecognize() {
      const call = new EventEmitter()
      call.write = () => true
      call.end = () => {}
      opened.push(name)
      return call
    },
  })
  const ch = new NvidiaStreamingChannel(name, () => ({ apiKey: 'k', languageCode: 'en', functionId: 'fn' }), () => {}, getClient)
  ch.start()
  return ch
}

test('streaming: a worker-link drop backs off longer than an ordinary drop', async () => {
  const opened = []
  const a = fakeChannel('mic', opened)
  await a.connect()
  assert.equal(opened.length, 1)
  const t0 = Date.now()
  a.handleStreamFailure(new Error('stream reset'))
  const ordinary = a.nextReconnectAt - t0
  assert.ok(ordinary >= 1000 && ordinary < 4000, `ordinary back-off ${ordinary}`)

  const b = fakeChannel('system', opened)
  await b.connect()
  const t1 = Date.now()
  b.handleStreamFailure(COLD)
  const cold = b.nextReconnectAt - t1
  assert.ok(cold >= WORKER_LINK_RECONNECT_MS - 200, `worker-link back-off ${cold}`)
  assert.equal(__testing.isWarm(), false)
})

test('streaming: a worker-link failure puts BOTH channels on cool-down (no reconnect storm), and an ordinary failure does not', async () => {
  __testing.reset()
  const opened = []
  const mic = fakeChannel('mic', opened)
  const sys = fakeChannel('system', opened)
  await mic.connect()
  await sys.connect()
  assert.deepEqual(opened, ['mic', 'system'], 'both connect normally')

  mic.handleStreamFailure(COLD)
  assert.ok(__testing.cooldownUntil() > Date.now() + WORKER_LINK_RECONNECT_MS - 500)
  sys.stream = null // the other channel also dropped, and wants to reconnect right now
  await sys.connect()
  assert.deepEqual(opened, ['mic', 'system'], 'the system channel waits out the shared cool-down instead of reconnecting')

  __testing.reset()
  const mic2 = fakeChannel('mic2', opened)
  await mic2.connect()
  mic2.handleStreamFailure(new Error('network blip'))
  assert.equal(__testing.cooldownUntil(), 0, 'an ordinary failure sets no shared cool-down')
})

test('streaming: connects are serialised through one chain, and a failing connect does not break it', async () => {
  __testing.reset()
  const order = []
  const mk = (name, fail) => {
    const ch = new NvidiaStreamingChannel(
      name,
      () => ({ apiKey: 'k', languageCode: 'en' }),
      () => {},
      () => ({
        StreamingRecognize() {
          order.push(name)
          if (fail) throw new Error('boom')
          const call = new EventEmitter()
          call.write = () => true
          return call
        },
      }),
    )
    ch.start()
    return ch
  }
  const a = mk('a', true)
  const b = mk('b', false)
  await Promise.all([a.connect(), b.connect()])
  assert.deepEqual(order, ['a', 'b'], 'connects ran in order')
  assert.ok(b.stream, 'the second channel connected even though the first one threw')
})

// ---- voice-detected audio that comes back empty --------------------------------------------------------------

/** A channel on a fake stream; `events` collects what it delivers. */
function speechChannel({ events, recognizeText = 'what is a closure' } = {}) {
  const call = new EventEmitter()
  call.writes = []
  call.write = (m) => {
    call.writes.push(m)
    return true
  }
  const ch = new NvidiaStreamingChannel(
    'mic',
    () => ({ apiKey: 'k', languageCode: 'en-US' }),
    (text, isFinal) => events.push({ text, isFinal }),
    () => ({ StreamingRecognize: () => call }),
  )
  ch.start()
  __testing.setServiceCtor(fakeService(() => answer(recognizeText)))
  return { ch, call }
}
const pcmMs = (ms) => Buffer.alloc(Math.round(16 * ms) * 2, 1)

test('short real replies are not thrown away: "Okay.", "Thank you.", "I don\'t know.", "written by Google"', async () => {
  const events = []
  const { ch, call } = speechChannel({ events })
  await ch.connect()
  for (const reply of ['Okay.', 'Thank you.', "I don't know.", 'It was written by Google.', 'Yes.']) {
    call.emit('data', { results: [{ alternatives: [{ transcript: reply }], is_final: true }] })
  }
  assert.deepEqual(
    events.map((e) => e.text),
    ['Okay.', 'Thank you.', "I don't know.", 'It was written by Google.', 'Yes.'],
  )
  // What a recogniser can still emit on nothing stays out.
  call.emit('data', { results: [{ alternatives: [{ transcript: '[Music]' }], is_final: true }] })
  call.emit('data', { results: [{ alternatives: [{ transcript: '...' }], is_final: true }] })
  assert.equal(events.length, 5)
  ch.stop()
})

test('an empty final after speech is retried as one request, and the flush waits for it', async () => {
  const events = []
  const { ch, call } = speechChannel({ events })
  await ch.write(pcmMs(1200), 16000)
  const flush = ch.flushAndWait(5000)
  assert.ok(call.writes.some((m) => m.runtime_config?.force_eou === 'true'))
  // the stream ends the utterance with nothing
  call.emit('data', { results: [{ alternatives: [{ transcript: '' }], is_final: true }] })
  const result = await flush
  assert.deepEqual(events, [{ text: 'what is a closure', isFinal: true }], 'the retry delivered the question')
  assert.equal(result.final, true)
  assert.equal(result.fallback, true)
  ch.stop()
})

test('an empty final after speech with no flush waiting is retried too', async () => {
  const events = []
  const { ch, call } = speechChannel({ events })
  await ch.write(pcmMs(1200), 16000)
  ch.notifySpeechEnded()
  call.emit('data', { results: [{ alternatives: [{ transcript: '' }], is_final: true }] })
  await new Promise((r) => setTimeout(r, 30))
  assert.deepEqual(events, [{ text: 'what is a closure', isFinal: true }])
  ch.stop()
})

test('a blip of audio (under half a second) is not worth a retry', async () => {
  const events = []
  const { ch, call } = speechChannel({ events })
  await ch.write(pcmMs(200), 16000)
  ch.notifySpeechEnded()
  call.emit('data', { results: [{ alternatives: [{ transcript: '' }], is_final: true }] })
  await new Promise((r) => setTimeout(r, 30))
  assert.deepEqual(events, [])
  ch.stop()
})

test('a final that has text is never retried (no double transcript)', async () => {
  const events = []
  const { ch, call } = speechChannel({ events, recognizeText: 'SHOULD NOT APPEAR' })
  await ch.write(pcmMs(1200), 16000)
  ch.notifySpeechEnded()
  call.emit('data', { results: [{ alternatives: [{ transcript: 'what is a closure' }], is_final: true }] })
  await new Promise((r) => setTimeout(r, 30))
  assert.deepEqual(events, [{ text: 'what is a closure', isFinal: true }])
  ch.stop()
})