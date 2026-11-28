// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * Tiny Electron E2E toolkit: launches the REAL app (dev build from out/), then drives it over two debug ports.
 *   - renderer pages (overlay, notch, width button, settings...) through CDP on --remote-debugging-port
 *   - the main process through the Node inspector on --inspect (real BrowserWindow state, no mocks)
 * No test framework: scripts call check(name, ok, evidence) and the process exits non-zero on any FAIL.
 */
const { spawn, spawnSync } = require('node:child_process')
const http = require('node:http')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

const ROOT = path.join(__dirname, '..', '..')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function getJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let data = ''
        res.on('data', (c) => (data += c))
        res.on('end', () => {
          try {
            resolve(JSON.parse(data))
          } catch (e) {
            reject(e)
          }
        })
      })
      .on('error', reject)
  })
}

class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl
    this.id = 0
    this.pending = new Map()
    this.events = []
    this.listeners = []
  }
  async open() {
    this.ws = new WebSocket(this.wsUrl)
    this.ws.onmessage = (m) => {
      const msg = JSON.parse(m.data)
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(msg.error.message))
        else resolve(msg.result)
      } else if (msg.method) {
        this.events.push(msg)
        for (const l of this.listeners) l(msg)
      }
    }
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve
      this.ws.onerror = reject
    })
    return this
  }
  send(method, params = {}, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const id = ++this.id
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  onEvent(fn) {
    this.listeners.push(fn)
  }
  /** Evaluate an expression (awaits promises) and return its JSON-able value. Throws when the page throws. */
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'evaluate failed')
    }
    return res.result.value
  }
  close() {
    try {
      this.ws.close()
    } catch {}
  }
}

/** Stop one launched app (and its renderer / GPU children). Never touches an Electron the user started themselves. */
function stopApp(pid) {
  if (!pid) return
  spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
}

async function launchApp({ port = 9444, inspect = 9230, env = {}, args = [], userData } = {}) {
  const profile = userData || fs.mkdtempSync(path.join(os.tmpdir(), 'veil-e2e-'))
  const exe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
  let log = ''
  const childEnv = { ...process.env, VEILASSIST_E2E_USER_DATA: profile, ...env }
  delete childEnv.ELECTRON_RUN_AS_NODE
  const proc = spawn(exe, ['.', `--remote-debugging-port=${port}`, `--inspect=${inspect}`, '--enable-logging', ...args], {
    cwd: ROOT,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: false,
  })
  proc.stdout.on('data', (c) => (log += c.toString()))
  proc.stderr.on('data', (c) => (log += c.toString()))

  const app = {
    profile,
    proc,
    port,
    inspect,
    log: () => log,
    logSince: (mark) => log.slice(mark),
    mark: () => log.length,
    pages: {},
    main: null,
  }

  // Wait for the overlay page. A fresh profile first shows the legal consent window (and onboarding); clear them the way
  // the user would, through the app's own IPC, so the rest of the run starts from a normal, ready app.
  const deadline = Date.now() + 60000
  let consented = false
  while (Date.now() < deadline) {
    try {
      const targets = await getJson(`http://127.0.0.1:${port}/json`)
      if (targets.some((t) => /out\/overlay\/index\.html/.test(t.url))) break
      const consent = targets.find((t) => /consent\/index\.html/.test(t.url))
      if (consent && !consented) {
        consented = true
        const c = await new Cdp(consent.webSocketDebuggerUrl).open()
        await c.send('Runtime.enable')
        // The window closes itself when accepted, so its answer never comes back: do not wait for it.
        c.send('Runtime.evaluate', { expression: `window.shadowAPI.invoke('consent:complete', { c1: true, c2: true, c3: true, c4: true })` }).catch(() => {})
        await sleep(800)
        c.close()
      }
      const onboarding = targets.find((t) => /onboarding\/index\.html/.test(t.url))
      if (onboarding) {
        const o = await new Cdp(onboarding.webSocketDebuggerUrl).open()
        await o.send('Runtime.enable')
        o.send('Runtime.evaluate', { expression: `window.shadowAPI.send('complete-onboarding')` }).catch(() => {})
        await sleep(800)
        o.close()
      }
    } catch {}
    await sleep(500)
  }
  await sleep(2000)

  app.page = async (match) => {
    const re = match instanceof RegExp ? match : new RegExp(match)
    const targets = await getJson(`http://127.0.0.1:${port}/json`)
    const t = targets.find((x) => x.type === 'page' && re.test(x.url))
    if (!t) return null
    const key = t.id
    if (app.pages[key]) return app.pages[key]
    const cdp = await new Cdp(t.webSocketDebuggerUrl).open()
    await cdp.send('Runtime.enable')
    await cdp.send('Log.enable').catch(() => {})
    app.pages[key] = cdp
    return cdp
  }

  // main-process inspector
  const mainTargets = await getJson(`http://127.0.0.1:${inspect}/json`)
  app.main = await new Cdp(mainTargets[0].webSocketDebuggerUrl).open()
  await app.main.send('Runtime.enable')
  /** Evaluate in the main process. `E` is the electron module, `R` is require. */
  app.mainEval = (expr) =>
    app.main.eval(
      `(async () => { const R = process.getBuiltinModule('module').createRequire(process.cwd() + '/main/index.js'); const E = R('electron'); ${expr} })()`,
    )

  /** `keepProfile`: stop the app but leave its profile on disk, to relaunch it (restart / persistence tests). */
  app.close = async ({ keepProfile = false } = {}) => {
    for (const p of Object.values(app.pages)) p.close()
    app.pages = {}
    app.main?.close()
    stopApp(proc.pid)
    await sleep(800)
    if (keepProfile) return
    try {
      fs.rmSync(profile, { recursive: true, force: true })
    } catch {}
  }
  return app
}

/** Real keyboard chord through the OS (SendInput via keybd_event): exercises Electron's global shortcut registration. */
function sendChord(keys) {
  const codes = { ctrl: 0x11, shift: 0x10, alt: 0x12, enter: 0x0d, escape: 0x1b, '\\': 0xdc, left: 0x25, right: 0x27, up: 0x26, down: 0x28 }
  for (let i = 0; i < 26; i++) codes[String.fromCharCode(97 + i)] = 0x41 + i // a-z
  for (let i = 0; i < 10; i++) codes[String(i)] = 0x30 + i // 0-9
  const seq = keys.map((k) => codes[k.toLowerCase()])
  if (seq.some((c) => c === undefined)) throw new Error(`sendChord: unknown key in ${JSON.stringify(keys)}`)
  const down = seq.map((c) => `[K]::keybd_event(${c},0,0,[UIntPtr]::Zero)`).join(';')
  const up = [...seq].reverse().map((c) => `[K]::keybd_event(${c},0,2,[UIntPtr]::Zero)`).join(';')
  const script = `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class K{[DllImport("user32.dll")]public static extern void keybd_event(byte b,byte s,uint f,UIntPtr e);}'; ${down}; Start-Sleep -Milliseconds 80; ${up}`
  const r = spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' })
  return r.status === 0
}

/**
 * A real mouse drag through the OS (SetCursorPos + mouse_event), in DIP screen coordinates. `scale` is the display's
 * scale factor (the script is DPI aware and works in physical pixels). One PowerShell run does the whole gesture so the
 * pointer moves at a steady cadence, like a hand.
 */
function sendDrag({ from, to, steps = 30, intervalMs = 8, scale = 1, holdMs = 120 }) {
  const px = (v) => Math.round(v * scale)
  const script = `
Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class M{[DllImport("user32.dll")]public static extern bool SetProcessDPIAware();[DllImport("user32.dll")]public static extern bool SetCursorPos(int x,int y);[DllImport("user32.dll")]public static extern void mouse_event(uint f,uint dx,uint dy,uint d,UIntPtr e);}'
[M]::SetProcessDPIAware() | Out-Null
[M]::SetCursorPos(${px(from.x)}, ${px(from.y)}) | Out-Null
Start-Sleep -Milliseconds 150
[M]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
Start-Sleep -Milliseconds ${holdMs}
for ($i = 1; $i -le ${steps}; $i++) {
  $x = [int](${px(from.x)} + (${px(to.x)} - ${px(from.x)}) * $i / ${steps})
  $y = [int](${px(from.y)} + (${px(to.y)} - ${px(from.y)}) * $i / ${steps})
  [M]::SetCursorPos($x, $y) | Out-Null
  Start-Sleep -Milliseconds ${intervalMs}
}
Start-Sleep -Milliseconds ${holdMs}
[M]::mouse_event(4,0,0,0,[UIntPtr]::Zero)`
  return spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).status === 0
}

/**
 * OpenAI-compatible stand-in for the model. It records every chat request (so a test can prove a screenshot really
 * arrived and what text came with it) and streams back a short fixed answer. Nothing leaves the machine.
 */
function startMockModel(answer = 'Mock answer: ok.') {
  const requests = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      if (req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'mock-vision' }] }))
        return
      }
      let json = null
      try {
        json = JSON.parse(body)
      } catch {}
      requests.push({ url: req.url, body: json, at: Date.now() })
      const id = 'chatcmpl-mock'
      if (json?.stream === false) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id, choices: [{ index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' }] }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      res.write(chunk({ role: 'assistant', content: '' }))
      for (const word of answer.split(/(?<= )/)) res.write(chunk({ content: word }))
      res.write(chunk({}, 'stop'))
      res.end('data: [DONE]\n\n')
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        url: `http://127.0.0.1:${port}/v1`,
        requests,
        /** Image parts (data URLs) of a recorded request's user turn. */
        imagesOf: (req) => {
          const out = []
          for (const m of req?.body?.messages || []) {
            if (Array.isArray(m.content)) for (const p of m.content) if (p?.type === 'image_url') out.push(p.image_url?.url || '')
          }
          return out
        },
        close: () => new Promise((r) => server.close(r)),
      })
    })
  })
}

function makeChecker(title) {
  const rows = []
  let failed = 0
  console.log(`\n== ${title} ==`)
  return {
    rows,
    check(name, ok, evidence = '') {
      rows.push({ name, ok, evidence })
      if (!ok) failed += 1
      const ev = evidence ? `  | ${String(evidence).replace(/\s+/g, ' ').slice(0, 220)}` : ''
      console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${ev}`)
    },
    note(text) {
      console.log(`  NOTE  ${text}`)
    },
    get failed() {
      return failed
    },
    summary() {
      console.log(`\n${rows.length - failed}/${rows.length} passed${failed ? `, ${failed} FAILED` : ''}`)
      return failed
    },
  }
}

module.exports = { ROOT, sleep, getJson, Cdp, launchApp, stopApp, sendChord, sendDrag, startMockModel, makeChecker }
