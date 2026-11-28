// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * E2E: Ctrl+Shift+Enter ("capture the full screen and pass it straight into the ask").
 *
 * Runs the REAL app on a throw-away profile against a local mock model, presses the REAL key chord through the OS and
 * checks the whole path: global shortcut registered -> frame captured -> overlay asks -> the screenshot is in the request
 * that reaches the model -> the answer renders. Also checks Ctrl+Enter / Ctrl+H keep their separate roles and that the
 * shortcut is inert while no session runs.
 *
 *   node scripts/e2e-shortcut-screenshot.cjs
 */
const { launchApp, sendChord, startMockModel, makeChecker, sleep } = require('./lib/e2eApp.cjs')
const { configureProfile, startSession, overlayState } = require('./lib/e2eSession.cjs')

;(async () => {
  const t = makeChecker('Ctrl+Shift+Enter screenshot shortcut')
  const mock = await startMockModel('Mock answer: the screen shows a test page.')
  const app = await launchApp()
  try {
    const overlay = await app.page(/out\/overlay\/index\.html$/)
    await configureProfile(app, overlay, { mockUrl: mock.url })

    // 1. registration
    const status = await overlay.eval(`window.shadowAPI.invoke('hotkeys:status')`)
    const reg = status.registration || {}
    for (const action of ['askAI', 'askAINoScreen', 'captureScreenshot', 'captureSelectiveScreenshot']) {
      t.check(`${action} is registered with the OS`, reg[action]?.ok === true, JSON.stringify(reg[action]))
    }
    t.check('askAINoScreen is bound to Ctrl+Shift+Return', /Shift\+Return/i.test(reg.askAINoScreen?.accelerator || ''), reg.askAINoScreen?.accelerator)

    // 2. inert without a session
    let mark = app.mark()
    t.check('chord sent (no session)', sendChord(['ctrl', 'shift', 'enter']))
    await sleep(1500)
    t.check('no capture and no request without a session', !/capture-full-and-ask|\[vision\]/.test(app.logSince(mark)) && mock.requests.length === 0)

    // 3. with a session
    await startSession(app, overlay)
    t.check('session is on', (await overlayState(overlay)).panelOpen === true)
    mark = app.mark()
    const before = mock.requests.length
    t.check('chord sent (session on)', sendChord(['ctrl', 'shift', 'enter']))
    for (let i = 0; i < 40 && mock.requests.length === before; i++) await sleep(250)
    const log = app.logSince(mark)
    t.check('main captured a direct frame', /\[vision\] direct capture \(Ctrl\+Shift\+Enter\)/.test(log), (log.match(/\[vision\][^\n]*/g) || []).join(' / '))
    t.check('no capture-failed warning', !/capture-full-and-ask\] failed|capture failed|direct capture missing/.test(log), (log.match(/\[(?:capture-full-and-ask|vision)\][^\n]*failed[^\n]*/g) || []).join(' / '))
    const req = mock.requests[mock.requests.length - 1]
    t.check('the model received a request', !!req && mock.requests.length > before, `requests=${mock.requests.length}`)
    const images = req ? mock.imagesOf(req) : []
    t.check('the request carries exactly one screenshot', images.length === 1, `images=${images.length}`)
    t.check('the screenshot is a real JPEG/PNG data URL', images.length === 1 && /^data:image\/(jpeg|png);base64,/.test(images[0]) && images[0].length > 5000, images[0] ? `${images[0].slice(0, 30)}… len=${images[0].length}` : 'none')
    await sleep(1500)
    const state = await overlayState(overlay)
    t.check('the answer rendered in the panel', /Mock answer/.test(state.text), state.text.slice(0, 120))
    t.check('the user bubble shows the screen thumbnail', state.bubbleImages >= 1, `bubble images=${state.bubbleImages}`)
    t.check('the shot did NOT join the Ctrl+H queue', state.queuedChip === false)

    // 4. a second press asks again with a fresh frame
    const beforeSecond = mock.requests.length
    sendChord(['ctrl', 'shift', 'enter'])
    for (let i = 0; i < 40 && mock.requests.length === beforeSecond; i++) await sleep(250)
    const second = mock.requests[mock.requests.length - 1]
    t.check('a second press sends a second screenshot', mock.requests.length === beforeSecond + 1 && mock.imagesOf(second).length === 1)

    // 5. Ctrl+H queues, Ctrl+Enter then consumes it (separate roles)
    await sleep(2500)
    mark = app.mark()
    sendChord(['ctrl', 'h'])
    await sleep(2500)
    t.check('Ctrl+H queued a screenshot without asking', /\[captureScreenshot\] queued/.test(app.logSince(mark)) && mock.requests.length === beforeSecond + 1)
    const beforeQueue = mock.requests.length
    sendChord(['ctrl', 'enter'])
    for (let i = 0; i < 40 && mock.requests.length === beforeQueue; i++) await sleep(250)
    const queued = mock.requests[mock.requests.length - 1]
    t.check('Ctrl+Enter then asked with the queued screenshot', mock.requests.length === beforeQueue + 1 && mock.imagesOf(queued).length === 1)
  } catch (e) {
    t.check('suite ran to the end', false, e.stack || e.message)
  } finally {
    await app.close()
    await mock.close()
  }
  process.exit(t.summary() ? 1 : 0)
})()
