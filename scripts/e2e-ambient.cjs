// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * E2E: Ambient AI Chat, judged by what it DOES, not by what it shows.
 *
 * Ambient on  = the session runs without opening any audio capture, says so, and Ask still works.
 * "Turn on mic" = capture really starts (getUserMedia is called), the notice goes, the setting is turned off.
 * The overlay page's getUserMedia / getDisplayMedia are wrapped to count real capture attempts and to hand back a
 * synthetic tone, so no microphone or screen share is needed.
 *
 *   node scripts/e2e-ambient.cjs
 */
const { launchApp, startMockModel, makeChecker, sleep } = require('./lib/e2eApp.cjs')
const { configureProfile, startSession } = require('./lib/e2eSession.cjs')

const HOOK = `(() => {
  window.__gum = []
  const md = navigator.mediaDevices
  const tone = async () => {
    const ctx = new AudioContext(); const o = ctx.createOscillator(); const d = ctx.createMediaStreamDestination()
    o.connect(d); o.start(); return d.stream
  }
  md.getUserMedia = async (c) => { window.__gum.push('gum ' + JSON.stringify(c).slice(0, 100)); return tone() }
  md.getDisplayMedia = async (c) => { window.__gum.push('display ' + JSON.stringify(c).slice(0, 100)); return tone() }
  return true
})()`

;(async () => {
  const t = makeChecker('Ambient AI Chat in the real app')
  const mock = await startMockModel('Ambient answer: use a hash map.')
  const app = await launchApp()
  try {
    const overlay = await app.page(/out\/overlay\/index\.html$/)
    await configureProfile(app, overlay, { mockUrl: mock.url, extra: { audioEnabled: true, ambientChatEnabled: true, sttMode: 'cloud' } })
    await sleep(500)
    await overlay.eval(HOOK)

    const gum = () => overlay.eval('window.__gum.length')
    const banner = () => overlay.eval(`(() => { const b = document.querySelector('[data-banner="ambient-mic"]'); return b ? b.innerText : null })()`)
    const store = (k) => overlay.eval(`window.shadowAPI.invoke('get-store', ${JSON.stringify(k)})`)

    // ── ambient ON: a session starts, nothing is captured ────────────────────
    await startSession(app, overlay)
    await sleep(3500)
    t.check('the setting is on', (await store('ambientChatEnabled')) === true)
    t.check('the session is on (panel open)', await overlay.eval(`!!document.querySelector('.crystal-panel')`))
    t.check('NO audio capture was opened (getUserMedia / getDisplayMedia never called)', (await gum()) === 0, JSON.stringify(await overlay.eval('window.__gum')))
    const b1 = await banner()
    t.check('the panel says the mic is off', !!b1 && /Mic is off/i.test(b1), String(b1))
    t.check('the notice offers “Turn on mic”', await overlay.eval(`!![...document.querySelectorAll('[data-banner="ambient-mic"] button')].find((x) => /Turn on mic/i.test(x.innerText))`))

    // ── Ask still works with no audio ────────────────────────────────────────
    await overlay.eval(`(() => { const ta=document.querySelector('.crystal-input'); const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; set.call(ta,'Explain two-sum'); ta.dispatchEvent(new Event('input',{bubbles:true})); return true })()`)
    await sleep(200)
    await overlay.eval(`document.querySelector('.crystal-send-btn').click()`)
    for (let i = 0; i < 40 && !mock.requests.length; i++) await sleep(250)
    await sleep(1500)
    t.check('typed Ask reaches the model while the mic is off', mock.requests.length === 1)
    t.check('…and the answer is shown', /hash map/.test(await overlay.eval(`document.querySelector('.crystal-panel')?.innerText || ''`)))
    t.check('asking did not open any capture either', (await gum()) === 0)

    // ── “Turn on mic” ─────────────────────────────────────────────────────────
    await overlay.eval(`[...document.querySelectorAll('[data-banner="ambient-mic"] button')].find((x) => /Turn on mic/i.test(x.innerText)).click()`)
    for (let i = 0; i < 24 && (await gum()) === 0; i++) await sleep(250)
    await sleep(800)
    t.check('Turn on mic starts a real capture (getUserMedia called)', (await gum()) >= 1, JSON.stringify(await overlay.eval('window.__gum')))
    t.check('the notice goes away', (await banner()) === null)
    t.check('the Ambient setting is switched off (it was a one-way exit)', (await store('ambientChatEnabled')) === false)

    // ── Settings turns it back on while a session runs ────────────────────────
    const before = await gum()
    await overlay.eval(`window.shadowAPI.invoke('set-store', 'ambientChatEnabled', true)`)
    await sleep(800)
    t.check('turning Ambient on again shows the notice again', /Mic is off/i.test((await banner()) || ''))
    t.check('…and stays stored', (await store('ambientChatEnabled')) === true)

    // ── a new session with ambient on opens no new capture ────────────────────
    const pill = await app.page(/role=pill/)
    await pill.eval(`document.querySelector('[role=switch]').click()`)
    await sleep(2500)
    await pill.eval(`document.querySelector('[role=switch]').click()`)
    await sleep(3500)
    t.check('restarting the session with Ambient on opens no capture', (await gum()) === before, `before=${before} after=${await gum()}`)
    t.check('no ReferenceError / TypeError in the app log', !/ReferenceError|TypeError/.test(app.log()))
  } catch (e) {
    t.check('suite ran to the end', false, e.stack || e.message)
  } finally {
    await app.close()
    await mock.close()
  }
  process.exit(t.summary() ? 1 : 0)
})()
