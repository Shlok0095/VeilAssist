#!/usr/bin/env node
// Copyright (c) 2026 VeilAssist. All rights reserved.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {
  canProviderDiarize,
  shouldDiarize,
  voiceIdFromLabel,
  voiceIdFromDeepgramIndex,
  runsByVoice,
  createGapSpeakerTracker,
  DIARIZING_STT_PROVIDERS,
} = require('../lib/sttDiarization.cjs')
const {
  createElevenLabsShadowProbe,
  buildElevenLabsProbeUrl,
} = require('../lib/elevenLabsShadowProbe.cjs')

let n = 0
function ok(name, cond) {
  assert.ok(cond, name)
  n += 1
  console.log(`  PASS  ${name}`)
}

async function main() {
  console.log('\n── sttDiarization ──')
  ok('deepgram+soniox can diarize', canProviderDiarize('deepgram') && canProviderDiarize('soniox'))
  ok('parakeet/nvidia cannot provider-diarize', !canProviderDiarize('nvidia'))
  ok('set has deepgram+soniox only', [...DIARIZING_STT_PROVIDERS].sort().join(',') === 'deepgram,soniox')
  ok('sys diarize when remoteFlag', shouldDiarize('sys', { remoteFlag: true }) === true)
  ok('mic diarize only roomSpeakers', shouldDiarize('mic', { remoteFlag: true }) === false)
  ok('voiceIdFromLabel 1', voiceIdFromLabel('1') === 'speaker_1')
  ok('deepgram 0-based', voiceIdFromDeepgramIndex(0) === 'speaker_1')

  const runs = runsByVoice(
    [
      { t: 'Hello ', sp: '1' },
      { t: 'there. ', sp: '1' },
      { t: 'Hi', sp: '2' },
    ],
    (p) => p.t,
    (p) => p.sp,
  )
  ok('runsByVoice splits', runs.length === 2 && runs[0].speakerId === 'speaker_1')

  let t = 0
  const gap = createGapSpeakerTracker({ gapMs: 1000, now: () => t })
  const a = gap.noteFinal('sys', true)
  t = 500
  const b = gap.noteFinal('sys', true)
  t = 2000
  const c = gap.noteFinal('sys', true)
  ok('gap keeps same speaker inside window', a.epoch === b.epoch)
  ok('gap bumps after silence', c.epoch === a.epoch + 1)
  ok('mic gap → me', gap.noteFinal('mic', true).speakerId === 'me')

  console.log('\n── elevenLabs shadow probe ──')
  ok('probe url', /speech-to-text\/realtime/.test(buildElevenLabsProbeUrl('scribe_v2_realtime')))

  let probes = 0
  let clock = 0
  const probe = createElevenLabsShadowProbe({
    silenceWatchdogMs: 1000,
    shadowProbeTimeoutMs: 50,
    maxShadowProbes: 2,
    now: () => clock,
    openProbeWebSocket: (_cfg, handlers) => {
      probes += 1
      const ws = { close() {} }
      setTimeout(() => handlers.onMessage?.({ data: '{}' }), 5)
      return ws
    },
  })
  probe.start()
  clock = 100
  probe.notePcm()
  clock = 1200
  probe.notePcm()
  const p = probe.tick(() => ({ apiKey: 'x', model: 'scribe_v2_realtime' }), () => true)
  assert.ok(p && typeof p.then === 'function')
  const result = await p
  ok('shadow probe ran', probes === 1 && result?.ok === true)
  probe.noteActivity()
  clock = 1500
  probe.notePcm()
  const none = probe.tick(() => ({ apiKey: 'x' }), () => true)
  ok('no probe while active', none == null)

  const panel = fs.readFileSync(path.join(__dirname, '../renderer/settings/SpeechSettingsPanel.jsx'), 'utf8')
  ok('settings pause UI', /transcription:set-paused/.test(panel) && /Pause transcription/.test(panel))
  ok('settings speaker labels for cloud', /Speaker labels/.test(panel))
  const soniox = fs.readFileSync(path.join(__dirname, '../lib/sonioxStt.js'), 'utf8')
  ok('soniox enable_speaker_diarization', /enable_speaker_diarization/.test(soniox))
  const el = fs.readFileSync(path.join(__dirname, '../lib/elevenLabsStt.js'), 'utf8')
  ok('elevenlabs wires shadow probe', /createElevenLabsShadowProbe/.test(el))

  console.log(`\n── ${n} assertions passed ──\n`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
