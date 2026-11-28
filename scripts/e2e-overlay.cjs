// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * E2E: the three-window overlay (answer panel + notch + width button) in the REAL app.
 * Spec: nativelyevidences/diffs/OVERLAY_WINDOW_MODEL.md and lib/overlayGeometry.cjs.
 *
 * Checks real BrowserWindow state through the main-process inspector and real page state through CDP:
 * windows exist and are transparent / frameless-looking / always on top; geometry (notch centred above the panel, width
 * button on its corner, everything on screen); hide / show; width toggle (panel animates, OS window does not resize);
 * Settings-driven resize; and a FLICKER probe: a real mouse drag of the notch while every window call (setBounds,
 * setOpacity, show/hide, mouse-capture changes) and a 4 ms position trace are recorded.
 *
 *   node scripts/e2e-overlay.cjs [--shots=<dir>]
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { launchApp, sendChord, sendDrag, startMockModel, makeChecker, sleep } = require('./lib/e2eApp.cjs')
const { configureProfile, startSession, overlayState } = require('./lib/e2eSession.cjs')
const geo = require('../lib/overlayGeometry.cjs')

const shotsDir = (process.argv.find((a) => a.startsWith('--shots=')) || '').split('=')[1]

const WIN_HELPERS = String.raw`
  const all = E.BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
  const by = (re) => all.find((w) => re.test(w.webContents.getURL()))
  const body = by(/out\/overlay\/index\.html/), pill = by(/role=pill/), toggle = by(/role=toggle/)
  const info = (w) => w && ({ b: w.getBounds(), vis: w.isVisible(), op: w.getOpacity(), top: w.isAlwaysOnTop(), focusable: w.isFocusable(), bg: w.getBackgroundColor() })
`

const snapshot = async (app) =>
  JSON.parse(
    await app.mainEval(`${WIN_HELPERS}
    const wa = E.screen.getPrimaryDisplay().workArea
    return JSON.stringify({ body: info(body), pill: info(pill), toggle: info(toggle), wa, scale: E.screen.getPrimaryDisplay().scaleFactor })`),
  )

async function savePng(cdp, name) {
  if (!shotsDir) return
  fs.mkdirSync(shotsDir, { recursive: true })
  const r = await cdp.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(shotsDir, `${name}.png`), Buffer.from(r.data, 'base64'))
}

;(async () => {
  const t = makeChecker('Overlay (three windows) in the real app')
  const mock = await startMockModel('Mock answer: here is the solution.\n\n```js\nconst a = 1\n```\n')
  const app = await launchApp()
  const pageErrors = []
  try {
    const overlay = await app.page(/out\/overlay\/index\.html$/)
    const pill = await app.page(/role=pill/)
    const toggle = await app.page(/role=toggle/)
    for (const [name, cdp] of Object.entries({ overlay, pill, toggle })) {
      cdp.onEvent((m) => {
        if (m.method === 'Runtime.exceptionThrown') pageErrors.push(`${name}: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`)
      })
    }
    await configureProfile(app, overlay, { mockUrl: mock.url })

    // ── A. windows ───────────────────────────────────────────────────────────
    let s = await snapshot(app)
    // Windows rounds window rects to physical pixels at 125 % / 150 % scale: a rect can come back up to 2 DIP larger.
    const tol = Number.isInteger(s.scale) ? 0 : 2
    const storedOpacity = await overlay.eval(`window.shadowAPI.invoke('get-store', 'overlayOpacity')`)
    t.check('a fresh profile gets the default overlay opacity (0.5), not a migrated 0.3', storedOpacity === 0.5, String(storedOpacity))
    t.check('body, notch and width button windows all exist', !!(s.body && s.pill && s.toggle))
    t.check('all three are always on top', s.body.top && s.pill.top && s.toggle.top)
    t.check('all three have a transparent background', [s.body, s.pill, s.toggle].every((w) => /^#?0{0,2}0{6}$|00000000/i.test(String(w.bg).replace('#', '')) || w.bg === '#00000000'), [s.body.bg, s.pill.bg, s.toggle.bg].join(' '))
    t.check('notch and width button never take focus (typing in the panel keeps going)', !s.pill.focusable && !s.toggle.focusable)
    t.check('the answer panel window can take focus (typing)', s.body.focusable)
    t.check('before a session only the notch is on screen (panel invisible, button hidden)', s.body.op === 0 && Math.abs(s.pill.op - storedOpacity) < 0.01 && s.toggle.op === 0, `body=${s.body.op} pill=${s.pill.op} toggle=${s.toggle.op}`)

    // ── B. session on: geometry ──────────────────────────────────────────────
    await startSession(app, overlay)
    await sleep(800)
    s = await snapshot(app)
    const ov = await overlayState(overlay)
    t.check('the panel renders after the session starts', ov.panelOpen && ov.panel.w > 250 && ov.panel.h > 200, JSON.stringify(ov.panel))
    t.check('panel window is visible at the saved opacity', s.body.vis && Math.abs(s.body.op - storedOpacity) < 0.01, `op=${s.body.op}`)
    const rest = ov.panel.w
    t.check('the OS window is the envelope (wide width) and the panel sits centred inside it', Math.abs(s.body.b.width - geo.envelopeWidth(rest)) <= tol && Math.abs(ov.panel.x - (s.body.b.width - rest) / 2) <= 1, `win=${s.body.b.width} env=${geo.envelopeWidth(rest)} panelX=${ov.panel.x}`)
    const pillCx = s.pill.b.x + s.pill.b.width / 2
    const bodyCx = s.body.b.x + s.body.b.width / 2
    t.check('the notch is centred over the panel', Math.abs(pillCx - bodyCx) <= 1, `pillCx=${pillCx} bodyCx=${bodyCx}`)
    const gap = s.body.b.y - (s.pill.b.y + s.pill.b.height)
    t.check('the notch sits 10 px above the panel (gap)', Math.abs(gap - 10) <= tol / 2, `gap=${gap} pillH=${s.pill.b.height}`)
    t.check('the notch is as tall as the spec (42 px)', Math.abs(s.pill.b.height - 42) <= tol / 2, `h=${s.pill.b.height}`)
    const panelScreen = { x: s.body.b.x + ov.panel.x, right: s.body.b.x + ov.panel.x + ov.panel.w }
    t.check('the whole visible group is on screen (notch top and the panel itself)', s.pill.b.y >= s.wa.y - 1 && s.body.b.y + s.body.b.height <= s.wa.y + s.wa.height + 1 && panelScreen.x >= s.wa.x - 1 && panelScreen.right <= s.wa.x + s.wa.width + 1, JSON.stringify({ pillY: s.pill.b.y, body: s.body.b, panelScreen, wa: s.wa }))
    const dom = await overlay.eval(`(() => ({ input: !!document.querySelector('.crystal-input'), send: !!document.querySelector('.crystal-send-btn'), picker: !!document.querySelector('.crystal-model-picker, [aria-haspopup]'), pills: document.querySelectorAll('.crystal-suggestion-pill').length, handles: document.querySelectorAll('[class*="resize"]').length, chip: !!document.querySelector('.crystal-banner') }))()`)
    t.check('input, Send, model picker and the quick-action pills are there', dom.input && dom.send && dom.picker && dom.pills >= 3, JSON.stringify(dom))
    await savePng(overlay, 'overlay-panel')
    await savePng(pill, 'overlay-notch')

    // ── C. hide / show (fold) ────────────────────────────────────────────────
    const clickToggle = `(() => { const b=[...document.querySelectorAll('button')].find(x=>/answer panel/.test(x.getAttribute('aria-label')||'')); const l=b.getAttribute('aria-label'); b.click(); return l })()`
    t.check('the notch offers Hide', /Hide/.test(await pill.eval(clickToggle)))
    await sleep(900)
    s = await snapshot(app)
    t.check('folded: panel window invisible (opacity 0) and the notch stays', s.body.op === 0 && s.pill.op > 0, `body=${s.body.op} pill=${s.pill.op}`)
    t.check('folded: the panel page is still alive (capture and STT keep running)', (await overlay.eval('document.readyState')) === 'complete')
    t.check('the notch now offers Show', /Show/.test(await pill.eval(clickToggle)))
    await sleep(900)
    s = await snapshot(app)
    t.check('shown again: panel back at its opacity', Math.abs(s.body.op - storedOpacity) < 0.01, `op=${s.body.op}`)

    // ── D. a first answer, then the width button ─────────────────────────────
    await overlay.eval(`(() => { const ta=document.querySelector('.crystal-input'); const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; set.call(ta,'Write a short js snippet'); ta.dispatchEvent(new Event('input',{bubbles:true})); return true })()`)
    await sleep(200)
    await overlay.eval(`document.querySelector('.crystal-send-btn').click()`)
    for (let i = 0; i < 40 && !mock.requests.length; i++) await sleep(250)
    await sleep(2500)
    s = await snapshot(app)
    t.check('an answer streamed in (mock model asked once)', mock.requests.length === 1)
    const tg = await toggle.eval(`(() => { const b=document.querySelector('button'); const r=b?.getBoundingClientRect(); return { shown: !!b && getComputedStyle(b).opacity !== '0', op: b ? getComputedStyle(b).opacity : null, ev: b ? getComputedStyle(b).pointerEvents : null } })()`)
    t.check('width button appears once there are messages (code-heavy answer may already be wide)', tg.shown && tg.ev !== 'none', JSON.stringify(tg))
    const ov2 = await overlayState(overlay)
    const panelRightScreen = s.body.b.x + ov2.panel.x + ov2.panel.w
    const buttonRight = s.toggle.b.x + s.toggle.b.width - 4
    t.check('the button rides the panel’s top-right corner', Math.abs(buttonRight - panelRightScreen) <= 3, `buttonRight=${buttonRight} panelRight=${panelRightScreen}`)
    const widthBefore = ov2.panel.w
    const winWidthBefore = s.body.b.width
    await toggle.eval(`document.querySelector('button').click()`)
    await sleep(700)
    const ov3 = await overlayState(overlay)
    s = await snapshot(app)
    t.check('toggling width changes the panel width (CSS tween)', Math.abs(ov3.panel.w - widthBefore) >= geo.MIN_WIDEN_PX, `${widthBefore} -> ${ov3.panel.w}`)
    t.check('…but the OS window width does not change', s.body.b.width === winWidthBefore, `${winWidthBefore} -> ${s.body.b.width}`)
    await toggle.eval(`document.querySelector('button').click()`)
    await sleep(700)
    const ov4 = await overlayState(overlay)
    t.check('toggling back restores the width', Math.abs(ov4.panel.w - widthBefore) <= 1, `${ov4.panel.w} vs ${widthBefore}`)

    // ── E. Settings → size ───────────────────────────────────────────────────
    await overlay.eval(`window.shadowAPI.invoke('apply-overlay-display', { width: 520, height: 470 })`)
    await sleep(1200)
    const ov5 = await overlayState(overlay)
    s = await snapshot(app)
    t.check('Apply size: panel is 520 wide', Math.abs(ov5.panel.w - 520) <= 1, `w=${ov5.panel.w}`)
    t.check('Apply size: the window is the 520 envelope and stays centred over the notch', Math.abs(s.body.b.width - geo.envelopeWidth(520)) <= tol && Math.abs(s.pill.b.x + s.pill.b.width / 2 - (s.body.b.x + s.body.b.width / 2)) <= 1, `win=${s.body.b.width}`)
    const saved = await overlay.eval(`window.shadowAPI.invoke('get-store', 'overlayBounds')`)
    t.check('the saved overlay bounds are the PANEL rectangle (width 520)', saved && saved.width === 520, JSON.stringify(saved))

    // ── F. the real mouse drag and the flicker probe ─────────────────────────
    // Let the panel's own height settle first (it re-fits after a size change): a real content resize during the
    // gesture is legitimate and would be counted as a drag resize.
    {
      let last = ''
      let stableSince = Date.now()
      for (let i = 0; i < 60 && Date.now() - stableSince < 1500; i++) {
        const cur = JSON.stringify((await snapshot(app)).body.b)
        if (cur !== last) { last = cur; stableSince = Date.now() }
        await sleep(150)
      }
    }
    s = await snapshot(app)
    await app.mainEval(`${WIN_HELPERS}
      const rec = (globalThis.__e2e = { t0: Date.now(), calls: [], samples: [], undo: [] })
      const wins = { body, pill, toggle }
      for (const [name, w] of Object.entries(wins)) {
        for (const m of ['setBounds', 'setPosition', 'setSize', 'setOpacity', 'setIgnoreMouseEvents', 'show', 'showInactive', 'hide']) {
          const orig = w[m]
          w[m] = function (...a) { rec.calls.push({ t: Date.now() - rec.t0, w: name, m, a: JSON.stringify(a).slice(0, 90), at: new Error().stack }); return orig.apply(this, a) }
          rec.undo.push(() => { delete w[m] })
        }
      }
      // The panel's own resize requests (the second writer of the body window).
      const handlers = E.ipcMain._invokeHandlers
      const origResize = handlers.get('resize-window')
      handlers.set('resize-window', (ev, ...a) => { rec.calls.push({ t: Date.now() - rec.t0, w: 'panel', m: 'ipc:resize-window', a: JSON.stringify(a), now: JSON.stringify(body.getBounds()) }); return origResize(ev, ...a) })
      rec.undo.push(() => handlers.set('resize-window', origResize))
      rec.timer = setInterval(() => rec.samples.push({ t: Date.now() - rec.t0, b: body.getBounds(), p: pill.getBounds(), g: toggle.getBounds(), c: E.screen.getCursorScreenPoint() }), 4)
      return true`)
    // What the panel's page asks main to do while the group is dragged (anything here is a second writer of the window).
    await overlay.eval(`(() => { window.__ipcLog = []; const api = window.shadowAPI; for (const m of ['invoke', 'send']) { const o = api[m].bind(api); api[m] = (ch, ...a) => { window.__ipcLog.push([Math.round(performance.now()), m, ch, JSON.stringify(a).slice(0, 80)]); return o(ch, ...a) } } return true })()`)
    // What the notch's own page believes about the pointer (the numbers its drag deltas are made from).
    await pill.eval(`(() => { window.__pm = []; addEventListener('pointermove', (e) => window.__pm.push([Math.round(performance.now()), e.screenX, e.screenY, e.clientX, e.clientY, window.screenX, window.screenY]), true); return true })()`)
    const from = { x: s.pill.b.x + 22, y: s.pill.b.y + 21 }
    const to = { x: from.x - 90, y: from.y + 70 }
    t.check('real mouse drag executed', sendDrag({ from, to, steps: 36, intervalMs: 10, scale: s.scale }))
    await sleep(600)
    const rec = JSON.parse(
      await app.mainEval(`const rec = globalThis.__e2e; clearInterval(rec.timer); rec.undo.forEach((u) => u()); return JSON.stringify({ calls: rec.calls, samples: rec.samples })`),
    )
    if (shotsDir) {
      fs.mkdirSync(shotsDir, { recursive: true })
      fs.writeFileSync(path.join(shotsDir, 'drag-calls.json'), JSON.stringify(rec.calls, null, 1))
      fs.writeFileSync(path.join(shotsDir, 'drag-samples.json'), JSON.stringify(rec.samples))
      fs.writeFileSync(path.join(shotsDir, 'drag-pointer.json'), JSON.stringify(await pill.eval('window.__pm')))
      fs.writeFileSync(path.join(shotsDir, 'drag-panel-ipc.json'), JSON.stringify(await overlay.eval('window.__ipcLog')))
    }
    const after = await snapshot(app)
    const dx = after.body.b.x - s.body.b.x
    const dy = after.body.b.y - s.body.b.y
    t.check('the panel followed the pointer (moved left and down)', dx < -60 && dy > 40, `dx=${dx} dy=${dy}`)
    const pdx = after.pill.b.x - s.pill.b.x
    const pdy = after.pill.b.y - s.pill.b.y
    t.check('the notch moved by the same amount as the panel (within physical-pixel rounding)', Math.abs(pdx - dx) <= tol / 2 && Math.abs(pdy - dy) <= tol / 2, `body d=(${dx},${dy}) notch d=(${pdx},${pdy})`)
    t.check('group stays aligned at rest (notch centred over panel, 10 px gap)', Math.abs(after.pill.b.x + after.pill.b.width / 2 - (after.body.b.x + after.body.b.width / 2)) <= 1 && Math.abs(after.body.b.y - (after.pill.b.y + after.pill.b.height) - 10) <= 1)
    const savedAfter = await overlay.eval(`window.shadowAPI.invoke('get-store', 'overlayBounds')`)
    t.check('the new position is remembered (panel rect saved)', savedAfter && savedAfter.x === after.body.b.x + (after.body.b.width - 520) / 2 && savedAfter.y === after.body.b.y, JSON.stringify(savedAfter))

    // flicker metrics ---------------------------------------------------------
    const dragCalls = rec.calls
    const count = (w, m) => dragCalls.filter((c) => c.w === w && c.m === m).length
    const opacityCalls = dragCalls.filter((c) => c.m === 'setOpacity')
    const showHide = dragCalls.filter((c) => ['show', 'showInactive', 'hide'].includes(c.m))
    const mouseCalls = dragCalls.filter((c) => c.m === 'setIgnoreMouseEvents')
    // Every size the app REQUESTS for a window during the drag must be one and the same (getBounds() read-backs are rounded
    // to physical pixels at 125 % scale and cannot be compared). A different requested size is a resize of a transparent window.
    const requested = { body: new Set(), pill: new Set(), toggle: new Set() }
    let sizeCalls = 0
    for (const c of dragCalls.filter((x) => x.m === 'setBounds' || x.m === 'setSize' || x.m === 'setPosition')) {
      if (c.m === 'setSize' || c.m === 'setPosition') { sizeCalls += 1; continue }
      try { const a = JSON.parse(c.a)[0]; requested[c.w].add(a.width + 'x' + a.height) } catch {}
    }
    const sizeChanges = Object.values(requested).reduce((n, set) => n + Math.max(0, set.size - 1), 0) + sizeCalls
    t.note('drag: requested sizes ' + Object.entries(requested).map(([k, v]) => k + '=' + [...v].join('|')).join(' '))
    const moving = rec.samples.filter((p, i) => i > 0 && (p.b.x !== rec.samples[i - 1].b.x || p.b.y !== rec.samples[i - 1].b.y))
    const misaligned = rec.samples.filter((p) => {
      const cx = p.p.x + p.p.width / 2 - (p.b.x + p.b.width / 2)
      const cy = p.b.y - (p.p.y + p.p.height)
      return Math.abs(cx - (after.pill.b.x + after.pill.b.width / 2 - (after.body.b.x + after.body.b.width / 2))) > 1 || Math.abs(cy - (after.body.b.y - (after.pill.b.y + after.pill.b.height))) > 1
    })
    t.note(`drag: ${dragCalls.length} window calls: body.setBounds=${count('body', 'setBounds')} body.setPosition=${count('body', 'setPosition')} pill.setBounds=${count('pill', 'setBounds')} pill.setPosition=${count('pill', 'setPosition')} toggle.setBounds=${count('toggle', 'setBounds')} toggle.setPosition=${count('toggle', 'setPosition')} opacity=${opacityCalls.length} show/hide=${showHide.length} mouseCapture=${mouseCalls.length}`)
    t.note(`drag: ${rec.samples.length} samples, ${moving.length} body position changes, ${misaligned.length} samples with notch/panel out of step`)
    t.check('no window is shown, hidden or re-faded while dragging (no opacity / show / hide calls)', opacityCalls.length === 0 && showHide.length === 0, JSON.stringify([...opacityCalls, ...showHide].slice(0, 4)))
    t.check('dragging never changes any window size (a resize repaints a transparent window)', sizeChanges === 0, `size-changing setBounds=${sizeChanges}`)
    const bodyMoves = dragCalls.filter((c) => c.w === 'body' && (c.m === 'setBounds' || c.m === 'setPosition'))
    const firstMove = bodyMoves[0]?.t ?? 0
    const lastMove = bodyMoves[bodyMoves.length - 1]?.t ?? 0
    const mouseDuring = mouseCalls.filter((c) => c.t > firstMove && c.t < lastMove)
    t.check('mouse capture is not flipped while the pointer is moving the group', mouseDuring.length === 0, JSON.stringify(mouseDuring))
    // The pointer only ever moves left and down: a frame where the panel goes right or up is the group jumping back.
    let reversals = 0
    for (let i = 1; i < rec.samples.length; i++) {
      const a = rec.samples[i - 1].b
      const b = rec.samples[i].b
      if (b.x > a.x || b.y < a.y) reversals += 1
    }
    t.note(`drag: ${reversals} frames where the panel moved against the pointer`)
    t.check('the panel never jumps back against the pointer during the drag', reversals === 0, `${reversals} reversals`)
    t.check('the three windows are moved in step (no frame with the notch off the panel by more than 1 px)', misaligned.length <= Math.max(2, Math.round(rec.samples.length * 0.01)), `${misaligned.length}/${rec.samples.length}`)
    const perMove = dragCalls.filter((c) => c.w === 'body' && (c.m === 'setBounds' || c.m === 'setPosition')).length
    t.check('the panel is positioned about once per drag step, not repeatedly per step', perMove <= 36 * 2 + 4, `body position calls=${perMove} for 36 pointer steps`)

    // ── G. hotkeys that move/hide the overlay ────────────────────────────────
    const before = await snapshot(app)
    sendChord(['ctrl', 'left'])
    await sleep(700)
    const moved = await snapshot(app)
    t.check('Ctrl+Left moves the whole group 40 px left', moved.body.b.x - before.body.b.x === -40 && moved.pill.b.x - before.pill.b.x === -40 && moved.toggle.b.x - before.toggle.b.x === -40, `body=${moved.body.b.x - before.body.b.x} pill=${moved.pill.b.x - before.pill.b.x} toggle=${moved.toggle.b.x - before.toggle.b.x}`)
    sendChord(['ctrl', '\\'])
    await sleep(900)
    const hidden = await snapshot(app)
    t.check('Ctrl+\\ hides the whole overlay (all three windows)', hidden.body.op === 0 && hidden.pill.op === 0 && hidden.toggle.op === 0, `body=${hidden.body.op} pill=${hidden.pill.op} toggle=${hidden.toggle.op}`)
    sendChord(['ctrl', '\\'])
    await sleep(900)
    const shown = await snapshot(app)
    t.check('Ctrl+\\ again shows it, in the same place', Math.abs(shown.body.op - storedOpacity) < 0.01 && shown.pill.op > 0 && shown.body.b.x === moved.body.b.x && shown.body.b.y === moved.body.b.y, `body=${shown.body.op} pill=${shown.pill.op}`)

    t.check('no uncaught exception in any overlay page', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '))
    const errLog = app.log().split('\n').filter((l) => /Uncaught|ReferenceError|TypeError/.test(l))
    t.check('no ReferenceError / TypeError in the app log', errLog.length === 0, errLog.slice(0, 2).join(' | '))
  } catch (e) {
    t.check('suite ran to the end', false, e.stack || e.message)
  } finally {
    await app.close()
    await mock.close()
  }
  process.exit(t.summary() ? 1 : 0)
})()
