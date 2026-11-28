// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * E2E: every global shortcut, the Settings window, and settings persistence across a restart, in the real app.
 * Real key chords (keybd_event) are sent to the OS; effects are read from the app (window state, store, clipboard,
 * requests the mock model received).
 *
 *   node scripts/e2e-hotkeys-settings.cjs
 */
const { launchApp, sendChord, startMockModel, makeChecker, sleep, getJson } = require('./lib/e2eApp.cjs')
const { configureProfile, startSession, overlayState } = require('./lib/e2eSession.cjs')

const WIN = String.raw`
  const all = E.BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
  const by = (re) => all.find((w) => re.test(w.webContents.getURL()))
  const body = by(/out\/overlay\/index\.html/), pill = by(/role=pill/), toggle = by(/role=toggle/)
`
const snap = async (app) =>
  JSON.parse(await app.mainEval(`${WIN} const f = (w) => ({ b: w.getBounds(), op: w.getOpacity(), focused: w.isFocused() }); return JSON.stringify({ body: f(body), pill: f(pill), toggle: f(toggle) })`))

async function ask(overlay, mock, text) {
  const before = mock.requests.length
  await overlay.eval(`(() => { const ta=document.querySelector('.crystal-input'); const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; set.call(ta,${JSON.stringify(text)}); ta.dispatchEvent(new Event('input',{bubbles:true})); return true })()`)
  await sleep(200)
  await overlay.eval(`document.querySelector('.crystal-send-btn').click()`)
  for (let i = 0; i < 40 && mock.requests.length === before; i++) await sleep(250)
  await sleep(1800)
}

;(async () => {
  const t = makeChecker('Shortcuts, Settings and persistence in the real app')
  const mock = await startMockModel('Mock answer: use a hash map for O(n).')
  let app = await launchApp()
  const profile = app.profile
  try {
    let overlay = await app.page(/out\/overlay\/index\.html$/)
    await configureProfile(app, overlay, { mockUrl: mock.url })

    // ── 1. registration of every shortcut ────────────────────────────────────
    const status = await overlay.eval(`window.shadowAPI.invoke('hotkeys:status')`)
    const reg = status.registration || {}
    const actions = Object.keys(reg)
    t.check(`all ${actions.length} shortcuts are known to the app`, actions.length >= 17, actions.join(','))
    const failed = actions.filter((a) => reg[a]?.ok !== true)
    t.check('every shortcut is registered with the OS (no conflicts)', failed.length === 0, failed.map((a) => `${a}: ${JSON.stringify(reg[a])}`).join(' | '))

    await startSession(app, overlay)
    await sleep(600)
    await ask(overlay, mock, 'Explain two-sum briefly')
    t.check('a first answer is on screen', /hash map/.test((await overlayState(overlay)).text))

    // ── 2. moving the group ──────────────────────────────────────────────────
    for (const [chord, dx, dy, name] of [
      [['ctrl', 'right'], 40, 0, 'Ctrl+Right'],
      [['ctrl', 'down'], 0, 40, 'Ctrl+Down'],
      [['ctrl', 'up'], 0, -40, 'Ctrl+Up'],
      [['ctrl', 'left'], -40, 0, 'Ctrl+Left'],
    ]) {
      const a = await snap(app)
      sendChord(chord)
      await sleep(700)
      const b = await snap(app)
      const d = { body: [b.body.b.x - a.body.b.x, b.body.b.y - a.body.b.y], pill: [b.pill.b.x - a.pill.b.x, b.pill.b.y - a.pill.b.y] }
      t.check(`${name} moves panel and notch together by (${dx},${dy})`, d.body[0] === dx && d.body[1] === dy && d.pill[0] === dx && d.pill[1] === dy, JSON.stringify(d))
    }

    // ── 3. Ctrl+4 follow-up, Ctrl+Shift+C copy, Ctrl+R clear ─────────────────
    let n = mock.requests.length
    sendChord(['ctrl', '4'])
    for (let i = 0; i < 30 && mock.requests.length === n; i++) await sleep(250)
    await sleep(1500)
    t.check('Ctrl+4 (follow-up) sends a request to the model', mock.requests.length === n + 1)

    await app.mainEval(`E.clipboard.writeText('SENTINEL'); return true`)
    sendChord(['ctrl', 'shift', 'c'])
    await sleep(1000)
    const clip = await app.mainEval(`return E.clipboard.readText()`)
    t.check('Ctrl+Shift+C copies the answer to the clipboard', /hash map/.test(clip), String(clip).slice(0, 80))

    sendChord(['ctrl', 'r'])
    await sleep(1200)
    t.check('Ctrl+R clears the chat', !/hash map/.test((await overlayState(overlay)).text))

    // ── 4. focus the input, passthrough, settings ────────────────────────────
    await app.mainEval(`${WIN} body.blur(); return true`)
    sendChord(['ctrl', 'shift', 't'])
    await sleep(1200)
    const focus = await overlay.eval(`({ active: document.activeElement?.className || '', hasFocus: document.hasFocus() })`)
    t.check('Ctrl+Shift+T focuses the ask box', /crystal-input/.test(focus.active), JSON.stringify(focus))

    const pt0 = await overlay.eval(`window.shadowAPI.invoke('get-store', 'overlayMousePassthroughEnabled')`)
    sendChord(['ctrl', 'shift', 'p'])
    await sleep(900)
    const pt1 = await overlay.eval(`window.shadowAPI.invoke('get-store', 'overlayMousePassthroughEnabled')`)
    t.check('Ctrl+Shift+P toggles mouse pass-through', (pt0 === true) !== (pt1 === true), `${pt0} -> ${pt1}`)
    sendChord(['ctrl', 'shift', 'p'])
    await sleep(900)
    t.check('…and toggles it back', (await overlay.eval(`window.shadowAPI.invoke('get-store', 'overlayMousePassthroughEnabled')`)) === (pt0 === true))

    sendChord(['ctrl', 'shift', 's'])
    let settingsTarget = null
    for (let i = 0; i < 30 && !settingsTarget; i++) {
      settingsTarget = (await getJson(`http://127.0.0.1:${app.port}/json`)).find((x) => /settings\/index\.html/.test(x.url))
      if (!settingsTarget) await sleep(300)
    }
    t.check('Ctrl+Shift+S opens the Settings window', !!settingsTarget)
    if (settingsTarget) {
      await sleep(1500)
      const settings = await app.page(/settings\/index\.html/)
      const probe = await settings.eval(`({ text: document.body.innerText.length, nav: document.querySelectorAll('button, [role=tab]').length })`)
      t.check('the Settings window renders content', probe.text > 200 && probe.nav > 5, JSON.stringify(probe))
    }

    // ── 5. session toggle and hide/show keys ─────────────────────────────────
    sendChord(['ctrl', 'shift', '\\'])
    await sleep(2500)
    const off = await overlayState(overlay)
    t.check('Ctrl+Shift+\\ ends the session', off.panelOpen === false || off.panel === null, JSON.stringify(off.panel))
    sendChord(['ctrl', 'shift', '\\'])
    await sleep(3000)
    t.check('Ctrl+Shift+\\ starts it again', (await overlayState(overlay)).panelOpen === true)

    const hidden0 = await snap(app)
    await overlay.eval(`window.shadowAPI.invoke('hotkeys:invoke', 'hideOverlay')`).catch(() => {})
    await sleep(900)
    const hidden1 = await snap(app)
    t.check('the hide-overlay action hides every window', hidden1.body.op === 0 && hidden1.pill.op === 0, JSON.stringify([hidden1.body.op, hidden1.pill.op]))
    sendChord(['ctrl', '\\'])
    await sleep(1000)
    const shown = await snap(app)
    t.check('Ctrl+\\ brings it back where it was', shown.body.op > 0 && shown.body.b.x === hidden0.body.b.x && shown.body.b.y === hidden0.body.b.y)

    // ── 6. settings persist across a restart ─────────────────────────────────
    const wanted = { overlayOpacity: 0.8, overlayFontSize: 'large', answerStyle: 'detailed', ambientChatEnabled: true }
    await overlay.eval(`window.shadowAPI.invoke('apply-overlay-display', ${JSON.stringify({ ...wanted, width: 540, height: 480 })})`)
    await sleep(1500)
    const movedTo = await snap(app)
    await app.close({ keepProfile: true })
    await sleep(1500)

    app = await launchApp({ userData: profile })
    overlay = await app.page(/out\/overlay\/index\.html$/)
    const read = async (k) => overlay.eval(`window.shadowAPI.invoke('get-store', ${JSON.stringify(k)})`)
    for (const [k, v] of Object.entries(wanted)) t.check(`${k} survived the restart`, (await read(k)) === v, String(await read(k)))
    const bounds = await read('overlayBounds')
    t.check('the panel size survived the restart (540 wide)', bounds && bounds.width === 540, JSON.stringify(bounds))
    const after = await snap(app)
    t.check('the window opened with the saved opacity', Math.abs(after.pill.op - 0.8) < 0.01, `pill=${after.pill.op}`)
    const wa = JSON.parse(await app.mainEval(`return JSON.stringify(E.screen.getPrimaryDisplay().workArea)`))
    t.note(`before restart: body ${JSON.stringify(movedTo.body.b)} pill ${JSON.stringify(movedTo.pill.b)} | after: body ${JSON.stringify(after.body.b)} pill ${JSON.stringify(after.pill.b)} | saved ${JSON.stringify(bounds)} | work area ${JSON.stringify(wa)}`)
    const centre = (w) => w.b.x + w.b.width / 2
    t.check('the panel opened on the same spot (same centre, same top)', Math.abs(centre(after.body) - centre(movedTo.body)) <= 2 && Math.abs(after.body.b.y - movedTo.body.b.y) <= 2)
    t.check('the notch is centred over the panel after the restart', Math.abs(centre(after.pill) - centre(after.body)) <= 1)
    const hk = (await overlay.eval(`window.shadowAPI.invoke('hotkeys:status')`)).registration || {}
    t.check('every shortcut is registered again after the restart', Object.values(hk).every((x) => x?.ok === true))

    t.check('no ReferenceError / TypeError in the app log', !/ReferenceError|TypeError/.test(app.log()))
  } catch (e) {
    t.check('suite ran to the end', false, e.stack || e.message)
  } finally {
    await app.close()
    await mock.close()
  }
  process.exit(t.summary() ? 1 : 0)
})()
