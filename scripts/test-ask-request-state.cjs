// Copyright (c) 2026 VeilAssist. All rights reserved.
// Overlay and Global Chat must not abort or steal each other's Ask streams.
//
//   node --test scripts/test-ask-request-state.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createAskRequestState } = require('../lib/askRequestState.cjs')
const { buildGlobalChatThreadBlock } = require('../lib/globalChatThread.cjs')
const { createConversationMemoryService } = require('../lib/conversationMemoryService')

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8')

test('beginAsk only aborts the same source', () => {
  const state = createAskRequestState()
  const a = state.beginAsk('overlay')
  const b = state.beginAsk('global_chat')
  assert.equal(a.controller.signal.aborted, false)
  assert.equal(b.controller.signal.aborted, false)
  const a2 = state.beginAsk('overlay')
  assert.equal(a.controller.signal.aborted, true, 'prior overlay ask aborted')
  assert.equal(b.controller.signal.aborted, false, 'global chat untouched')
  assert.equal(a2.controller.signal.aborted, false)
})

test('abortSource is scoped; abortAll clears both', () => {
  const state = createAskRequestState()
  const a = state.beginAsk('overlay')
  const b = state.beginAsk('global_chat')
  assert.equal(state.abortSource('overlay'), true)
  assert.equal(a.controller.signal.aborted, true)
  assert.equal(b.controller.signal.aborted, false)
  state.abortAll()
  assert.equal(b.controller.signal.aborted, true)
})

test('pending vision is overlay-only and consumed once', () => {
  const state = createAskRequestState()
  state.setPendingVision('IMG1')
  assert.equal(state.takePendingVision('global_chat'), null)
  assert.equal(state.peekPendingVision(), 'IMG1')
  assert.equal(state.takePendingVision('overlay'), 'IMG1')
  assert.equal(state.takePendingVision('overlay'), null)
})

test('Global Chat thread block includes earlier turns and stays bounded', () => {
  const memory = createConversationMemoryService()
  memory.record({
    sessionId: 'global_chat',
    userMessage: 'What is RAG?',
    assistantAnswer: 'Retrieval-augmented generation grounds answers in documents.',
  })
  memory.record({
    sessionId: 'global_chat',
    userMessage: 'Give an example.',
    assistantAnswer: 'Search a knowledge base then feed snippets to the model.',
  })
  const block = buildGlobalChatThreadBlock(memory, 'global_chat')
  assert.match(block, /THIS THREAD/)
  assert.match(block, /What is RAG/)
  assert.match(block, /Give an example/)
  assert.ok(block.length < 5000)
  assert.equal(buildGlobalChatThreadBlock(memory, 'overlay'), '')
  assert.equal(buildGlobalChatThreadBlock(createConversationMemoryService(), 'global_chat'), '')
})

test('main wires per-source ask state, Global Chat thread, and abort scoping', () => {
  const main = read('main', 'index.js')
  assert.match(main, /createAskRequestState\(\)/)
  assert.match(main, /askRequestState\.beginAsk\(_askMeta\?\.source\)/)
  assert.match(main, /buildGlobalChatThreadBlock\(conversationMemory, 'global_chat'\)/)
  assert.match(main, /askRequestState\.abortSource\('global_chat'\)/)
  assert.match(main, /askRequestState\.takePendingVision\(askSource\)/)
  assert.match(main, /screenshotQueue\.takeVisionPayloads/)
  assert.doesNotMatch(main, /let currentAbortController = null/)
  assert.doesNotMatch(main, /let pendingAskVisionB64 = null/)
})
