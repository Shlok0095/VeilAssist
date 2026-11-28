// Real-window check of the overlay expansion engine (the Natively model), no mouse and no network.
//
// It bundles the REAL useOverlayHeightEngine hook into a harness page shaped like the overlay, opens a real transparent
// Electron window (off screen) that is resized the way the overlay resizes, and samples the window and the panel on every
// animation frame. It asserts what the user sees:
//   - a discrete change eases the panel over ~300 ms while the window is ALREADY the final height (it leads);
//   - streaming text snaps the panel with the text and the window runs ~96 px ahead in steps, then settles exactly;
//   - shrinking eases down; a huge answer stops at the 560 px cap and scrolls; a dragged height pins, and the next
//     answer releases it.
//
//   node node_modules/electron/cli.js scripts/e2e-overlay-height-engine.cjs     (with ELECTRON_RUN_AS_NODE unset)
const fs = require('fs')
const os = require('os')
const path = require('path')

if (!process.versions.electron) {
  console.log('SKIPPED: run it with Electron: node node_modules/electron/cli.js scripts/e2e-overlay-height-engine.cjs')
  process.exit(0)
}

const { app, BrowserWindow, ipcMain } = require('electron')
const ROOT = path.join(__dirname, '..')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Hidden/occluded windows throttle animation frames; this window is off screen on purpose.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-background-timer-throttling')

async function buildHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-height-harness-'))
  await require('esbuild').build({
    entryPoints: [path.join(ROOT, 'scripts', 'fixtures', 'overlay-height-harness.jsx')],
    bundle: true,
    outfile: path.join(dir, 'bundle.js'),
    format: 'iife',
    platform: 'browser',
    jsx: 'transform',
    loader: { '.js': 'jsx' },
    define: { 'process.env.NODE_ENV': '"development"' },
    logLevel: 'silent',
  })
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    '<!doctype html><html><body style="margin:0;height:100vh;overflow:hidden;background:transparent"><div id="root" style="height:100%"></div><script src="bundle.js"></script></body></html>',
  )
  fs.writeFileSync(
    path.join(dir, 'preload.cjs'),
    "const { contextBridge, ipcRenderer } = require('electron')\ncontextBridge.exposeInMainWorld('harnessBridge', { resize: (h) => ipcRenderer.invoke('h:resize', h) })\n",
  )
  return dir
}

app.whenReady().then(async () => {
  let failed = 0
  const check = (name, ok, detail = '') => {
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' - ' + detail : ''}`)
    if (!ok) failed += 1
  }

  const dir = await buildHarness()
  const WIDTH = 480
  const win = new BrowserWindow({
    width: WIDTH,
    height: 43,
    x: -6000,
    y: 100,
    frame: false,
    transparent: true,
    show: true,
    skipTaskbar: true,
    focusable: false,
    webPreferences: { preload: path.join(dir, 'preload.cjs'), contextIsolation: true, backgroundThrottling: false },
  })
  const resizes = []
  ipcMain.handle('h:resize', (_e, h) => {
    const height = Math.max(43, Math.min(940, Math.round(h)))
    resizes.push({ t: Date.now(), h: height })
    win.setSize(WIDTH, height)
    const b = win.getBounds()
    return { width: b.width, height: b.height }
  })
  await win.loadFile(path.join(dir, 'index.html'))
  const js = (code) => win.webContents.executeJavaScript(code, true)

  await js(`
    window.__samples = []
    window.__t0 = performance.now()
    const tick = () => {
      const n = window.__h ? window.__h.nodes() : {}
      window.__samples.push({
        t: performance.now() - window.__t0,
        box: n.box ? n.box.offsetHeight : 0,
        scroll: n.scroll ? n.scroll.offsetHeight : 0,
        scrollContent: n.scroll ? n.scroll.scrollHeight : 0,
        stack: n.stack ? n.stack.offsetHeight : 0,
        inner: window.innerHeight,
      })
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    true
  `)
  const mark = () => js('window.__samples.length')
  const since = (i) => js(`window.__samples.slice(${i})`)
  const settle = async (ms = 1000) => sleep(ms)
  const last = async () => (await js('window.__samples[window.__samples.length - 1]'))

  try {
    // 1. open: first measure snaps to the content, the window is fitted to the stack.
    await settle(900)
    let s = await last()
    check('open: the panel takes the content height with no animation (150 px hint)', s.box === 150, `box ${s.box}`)
    check('open: the window fits the stack (+1 px)', Math.abs(s.inner - (s.stack + 1)) <= 1, `inner ${s.inner}, stack ${s.stack}`)

    // 2. a discrete change (an answer lands): eases over ~300 ms, window leads.
    let m = await mark()
    const fromBox = s.box
    await js(`window.__h.setBlocks([{ id: 'hint', h: 150 }, { id: 'a', h: 260 }]); true`)
    await settle(1100)
    let run = await since(m)
    const grown = run.filter((x) => x.box > fromBox && x.box < fromBox + 260)
    const finalSample = run[run.length - 1]
    const finalInner = finalSample.stack + 1
    check('grow: the panel reaches the new height', finalSample.box === 410, `box ${finalSample.box}`)
    check('grow: it eases (many intermediate frames, not one jump)', grown.length >= 6, `${grown.length} frames between`)
    const boxes = run.map((x) => x.box)
    check('grow: monotonic, no overshoot', boxes.every((v, i) => i === 0 || v >= boxes[i - 1]) && Math.max(...boxes) === 410)
    const tFull = run.find((x) => x.inner >= finalInner - 1)
    const tHalf = run.find((x) => x.box >= fromBox + 130)
    check('grow: the window is already full height when the panel is only halfway (it leads)', !!tFull && !!tHalf && tFull.t <= tHalf.t, `window full at ${tFull && tFull.t.toFixed(0)} ms, panel half at ${tHalf && tHalf.t.toFixed(0)} ms`)
    const tStart = run.find((x) => x.box > fromBox)
    const tEnd = run.find((x) => x.box === 410)
    check('grow: the ease takes roughly 300 ms', !!tStart && !!tEnd && tEnd.t - tStart.t > 150 && tEnd.t - tStart.t < 450, `${tStart && tEnd ? (tEnd.t - tStart.t).toFixed(0) : '?'} ms`)
    check('grow: window settles exactly to the stack (+1 px)', Math.abs(finalSample.inner - finalInner) <= 1, `inner ${finalSample.inner}, want ${finalInner}`)

    // 3. streaming: panel snaps with the text; window runs ahead in steps; settles exactly afterwards.
    m = await mark()
    await js(`window.__h.setIsThinking(true); window.__h.setStreamPreviewText('x'); true`)
    await sleep(120)
    for (let i = 1; i <= 16; i += 1) {
      await js(`window.__h.setBlocks([{ id: 'hint', h: 150 }, { id: 'a', h: ${260 + 14 * i} }]); true`)
      await sleep(70)
    }
    run = await since(m)
    const afterFirst = run.filter((x) => x.t > 250)
    // Natively renews the lead only when the text outgrows the committed height, so a re-arm can lag one OS round trip.
    const behind = afterFirst.filter((x) => x.inner < x.stack)
    check('stream: the window is never shorter than the panel for more than a frame or two per re-arm', behind.length <= 4, `${behind.length} frames behind`)
    const maxLead = Math.max(...run.map((x) => x.inner - x.stack))
    check('stream: the window leads the text by about 96 px when streaming starts', maxLead >= 90 && maxLead <= 110, `max lead ${maxLead} px`)
    const distinct = new Set(run.map((x) => x.inner)).size
    check('stream: window commits in steps, not on every token (<= 5 distinct heights for 16 growths)', distinct <= 5, `${distinct} heights`)
    const follow = afterFirst.filter((x) => Math.abs(x.box - x.scroll) <= 1).length / Math.max(1, afterFirst.length)
    check('stream: the panel snaps with the text (no easing lag)', follow > 0.9, `${(follow * 100).toFixed(0)} % in step`)
    await js(`window.__h.setIsThinking(false); window.__h.clearStreamPreview(); true`)
    await settle(1100)
    s = await last()
    check('stream end: the lead buffer is removed, window = stack (+1 px)', Math.abs(s.inner - (s.stack + 1)) <= 1, `inner ${s.inner}, stack ${s.stack}`)

    // 4. shrink: eases down, window never shorter than the panel, ends exact.
    m = await mark()
    const shrinkFrom = s.box
    await js(`window.__h.setBlocks([{ id: 'hint', h: 150 }]); true`)
    await settle(1100)
    run = await since(m)
    const shrinking = run.filter((x) => x.box < shrinkFrom && x.box > 150)
    const sb = run.map((x) => x.box)
    check('shrink: the panel eases down through intermediate heights', shrinking.length >= 6, `${shrinking.length} frames between`)
    check('shrink: monotonic', sb.every((v, i) => i === 0 || v <= sb[i - 1]))
    check('shrink: the window never cuts into the panel', run.every((x) => x.inner >= x.stack - 1), `${run.filter((x) => x.inner < x.stack - 1).length} frames clipped`)
    s = await last()
    check('shrink: window ends exactly at the stack (+1 px)', Math.abs(s.inner - (s.stack + 1)) <= 1, `inner ${s.inner}, stack ${s.stack}`)

    // 5. a huge answer stops at the 560 px cap and scrolls inside.
    await js(`window.__h.setBlocks([{ id: 'hint', h: 150 }, { id: 'big', h: 2000 }]); true`)
    await settle(1100)
    s = await last()
    // Natively m2: min(560, floor(screen.availHeight * 0.9) - 8 - chrome); chrome = the panel without its scroller.
    const avail = await js('window.screen.availHeight')
    const chrome = 358 - 150
    const cap = Math.min(560, Math.max(Math.floor(avail * 0.9) - 8 - chrome, 120))
    check(`cap: the scroller is held at min(560, screen cap) = ${cap} px`, s.scroll === cap && s.box === cap, `scroll ${s.scroll}, box ${s.box}, avail ${avail}`)
    check('cap: the rest scrolls inside', s.scrollContent > 560)
    check('cap: window fits the capped stack', Math.abs(s.inner - (s.stack + 1)) <= 1, `inner ${s.inner}, stack ${s.stack}`)

    // 6. a bottom-edge drag pins a ceiling; the next answer turns it into a floor and the panel may grow again.
    await js(`window.__h.engine.pinHeight(700); true`)
    await settle(1100)
    s = await last()
    check('pin: the panel is held at the dragged height (ceiling)', s.stack >= 698 && s.stack <= 702, `stack ${s.stack}`)
    check('pin: window is at least the dragged height', s.inner >= 700, `inner ${s.inner}`)
    await js(`window.__h.setIsThinking(true); true`)
    await settle(1100)
    s = await last()
    check('pin: a new answer releases the ceiling (panel grows back to the cap)', s.scroll === cap && s.scroll > 700 - chrome, `scroll ${s.scroll}, stack ${s.stack}`)
    await js(`window.__h.setIsThinking(false); true`)
    await settle(600)

    // 7. close and reopen: the engine starts clean.
    await js(`window.__h.setActive(false); true`)
    await settle(300)
    await js(`window.__h.setBlocks([{ id: 'hint', h: 150 }]); window.__h.pinnedHeightRef.current = null; window.__h.pinIsCeilingRef.current = false; window.__h.setActive(true); true`)
    await settle(1000)
    s = await last()
    check('reopen: first measure snaps again (no stale animation)', s.box === 150 && Math.abs(s.inner - (s.stack + 1)) <= 1, `box ${s.box}, inner ${s.inner}, stack ${s.stack}`)
  } catch (e) {
    console.log('  FAIL  harness error: ' + (e && e.stack ? e.stack : e))
    failed += 1
  }

  console.log(failed ? `\n${failed} failed` : '\nall passed')
  win.destroy()
  app.exit(failed ? 1 : 0)
})
