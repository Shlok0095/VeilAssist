// Copyright (c) 2026 VeilAssist. All rights reserved.
// Retrieval ports stay separate and use the stores this app already has.

const test = require('node:test')
const assert = require('node:assert/strict')
const { gatherRetrievalPorts } = require('../lib/retrievalPorts.cjs')

function storeWith(values) {
  const data = {
    intelligenceRoutingEnabled: true,
    retrievalEnabled: false,
    longTermMemoryEnabled: true,
    vectorMemoryEnabled: true,
    doNotSaveMeetingsEnabled: false,
    hindsightProvider: 'local',
    referenceVectorIndexEnabled: true,
    contextIndexMeta: {},
    ...values,
  }
  return {
    get(key) {
      return data[key]
    },
    set(key, value) {
      data[key] = value
    },
  }
}

test('ports keep profile, meeting, transcript, and screen in that order', async () => {
  const block = await gatherRetrievalPorts({
    query: 'kubernetes rollout failed yesterday',
    store: storeWith({ retrievalEnabled: true }),
    transcript: 'Interviewer: the kubernetes rollout failed in staging\nMe: ok',
    screenText: 'Dashboard\nkubernetes rollout failed on the board',
    resume: { name: 'Ada' },
    retrievalService: {
      buildCorpus() {
        return [{ id: 'p1', text: 'Led the kubernetes platform migration', source: 'resume' }]
      },
      async search() {
        return { passages: [{ text: 'Led the kubernetes platform migration' }] }
      },
    },
    vectorMemory: {
      async searchPastMeetings() {
        return [{ text: 'Yesterday the kubernetes rollout failed during the standup' }]
      },
    },
    meetingSessions: [],
  })
  const profileAt = block.indexOf('### Profile')
  const meetingAt = block.indexOf('### Meeting memory')
  const liveAt = block.indexOf('### Live transcript')
  const screenAt = block.indexOf('### Screen')
  assert.ok(profileAt >= 0 && meetingAt > profileAt && liveAt > meetingAt && screenAt > liveAt)
  assert.match(block, /Do not reorder one port above another/)
})

test('a coding follow-up does not pull the profile port', async () => {
  const block = await gatherRetrievalPorts({
    query: 'second largest in a list',
    store: storeWith({ retrievalEnabled: true }),
    resume: { name: 'Ada' },
    skipProfile: true,
    retrievalService: {
      buildCorpus() {
        return [{ id: 'p1', text: 'resume fact' }]
      },
      async search() {
        return { passages: [{ text: 'resume fact that must stay out' }] }
      },
    },
    meetingSessions: [],
  })
  assert.doesNotMatch(block, /resume fact/)
})

test('external recall is queried only when that provider is selected', async () => {
  let calls = 0
  const hindsight = {
    async recall() {
      calls += 1
      return [{ text: 'bank memory about kubernetes' }]
    },
  }
  const off = await gatherRetrievalPorts({
    query: 'what did we decide about kubernetes',
    store: storeWith({ hindsightProvider: 'local' }),
    hindsight,
    meetingSessions: [],
  })
  assert.equal(calls, 0)
  assert.doesNotMatch(off, /bank memory/)
  const on = await gatherRetrievalPorts({
    query: 'what did we decide about kubernetes',
    store: storeWith({ hindsightProvider: 'hindsight' }),
    hindsight,
    meetingSessions: [],
  })
  assert.equal(calls, 1)
  assert.match(on, /### External recall/)
  assert.match(on, /bank memory about kubernetes/)
})

test('routing off returns nothing', async () => {
  const block = await gatherRetrievalPorts({
    query: 'kubernetes rollout',
    store: storeWith({ intelligenceRoutingEnabled: false }),
    transcript: 'kubernetes rollout failed',
    meetingSessions: [],
  })
  assert.equal(block, '')
})
