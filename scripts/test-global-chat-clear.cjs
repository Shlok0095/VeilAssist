// Copyright (c) 2026 VeilAssist. All rights reserved.
// Global Chat "Clear" must stop a streaming answer and make the main process forget the thread.
//
//   node --test scripts/test-global-chat-clear.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const { createConversationMemoryService } = require('../lib/conversationMemoryService')

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8')
const loadHelper = () => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'global-chat', 'clearChat.js')).href)

function fakeIpc(replies = {}) {
  const calls = []
  return {
    calls,
    invoke(channel) {
      calls.push(channel)
      const r = replies[channel]
      if (r instanceof Error) return Promise.reject(r)
      return Promise.resolve(r)
    },
  }
}

test('while an answer is streaming, Clear stops it first and then asks main to forget the thread', async () => {
  const { stopAndForgetChat } = await loadHelper()
  const ipc = fakeIpc({ 'abort-ai': { ok: true }, 'global-chat:clear': { ok: true } })
  const out = await stopAndForgetChat(ipc, { thinking: true })
  assert.deepEqual(ipc.calls, ['abort-ai', 'global-chat:clear'], 'stop is sent first, then forget')
  assert.deepEqual(out, { aborted: true, cleared: true })
})

test('when nothing is streaming, Clear does not abort (it must not stop an unrelated overlay answer)', async () => {
  const { stopAndForgetChat } = await loadHelper()
  const ipc = fakeIpc({ 'global-chat:clear': { ok: true } })
  const out = await stopAndForgetChat(ipc, { thinking: false })
  assert.deepEqual(ipc.calls, ['global-chat:clear'])
  assert.deepEqual(out, { aborted: false, cleared: true })
  const again = fakeIpc({ 'global-chat:clear': { ok: true } })
  await stopAndForgetChat(again)
  assert.deepEqual(again.calls, ['global-chat:clear'], 'default state is not streaming')
})

test('both requests go out in the same tick, so a question typed right after Clear cannot be the one stopped', async () => {
  const { stopAndForgetChat } = await loadHelper()
  const ipc = fakeIpc({ 'abort-ai': { ok: true }, 'global-chat:clear': { ok: true } })
  const pending = stopAndForgetChat(ipc, { thinking: true })
  // Nothing has been awaited yet: both invokes must already have been issued.
  assert.deepEqual(ipc.calls, ['abort-ai', 'global-chat:clear'])
  await pending
})

test('a failing IPC call never rejects and never blocks the other call', async () => {
  const { stopAndForgetChat } = await loadHelper()
  const ipc = fakeIpc({ 'abort-ai': new Error('boom'), 'global-chat:clear': { ok: true } })
  const out = await stopAndForgetChat(ipc, { thinking: true })
  assert.deepEqual(out, { aborted: false, cleared: true })

  const throwing = {
    invoke() {
      throw new Error('sync boom')
    },
  }
  assert.deepEqual(await stopAndForgetChat(throwing, { thinking: true }), { aborted: false, cleared: false })
  assert.deepEqual(await stopAndForgetChat(null, { thinking: true }), { aborted: false, cleared: false })
})

test('main: forgetting the global_chat thread leaves the overlay conversation alone', () => {
  const memory = createConversationMemoryService()
  const turn = (sessionId, q) => ({ sessionId, userMessage: q, assistantAnswer: `answer to ${q}`, timestamp: Date.now() })
  memory.record(turn('global_chat', 'What is a closure?'))
  memory.record(turn('overlay', 'Explain Kubernetes'))
  assert.equal(memory.getRecentTurns('global_chat', 5).length, 1)
  memory.clearSession('global_chat')
  assert.equal(memory.getRecentTurns('global_chat', 5).length, 0)
  assert.equal(memory.getRecentTurns('overlay', 5).length, 1)
})

test('wiring: the channel is allowed by the preload, handled in main, and used by the Clear button', () => {
  const preload = read('preload.js')
  const main = read('main', 'index.js')
  const app = read('renderer', 'global-chat', 'App.jsx')
  const invoke = preload.slice(preload.indexOf('const INVOKE_CHANNELS'), preload.indexOf('const SEND_CHANNELS'))
  assert.ok(invoke.includes("'global-chat:clear'"), 'preload invoke allowlist')
  assert.ok(invoke.includes("'abort-ai'"), 'abort-ai is already allowed')

  const at = main.indexOf("ipcMain.handle('global-chat:clear'")
  assert.ok(at > 0, 'main handles it')
  const body = main.slice(at, main.indexOf('\n  })', at))
  assert.match(body, /conversationMemory\.clearSession\('global_chat'\)/)

  assert.match(app, /import \{ stopAndForgetChat \} from '\.\/clearChat'/)
  const click = app.slice(app.indexOf('className="gc-clear"'), app.indexOf('Clear\r\n        </button>') > 0 ? app.indexOf('Clear\r\n        </button>') : app.indexOf('Clear\n        </button>'))
  assert.match(click, /stopAndForgetChat\(ipc, \{ thinking \}\)/)
  assert.match(click, /setMessages\(\[\]\)/)
  assert.match(click, /setThinking\(false\)/)
  assert.match(click, /resetStreamDom\(\)/)
})

test('asks are handled as before: Global Chat still asks with source global_chat and no screen', () => {
  const app = read('renderer', 'global-chat', 'App.jsx')
  assert.match(app, /ipc\?\.invoke\('ask-ai-with-transcript', q, '', \{\s*source: 'global_chat',\s*noScreen: true,/)
})
