// Copyright (c) 2026 VeilAssist. All rights reserved.
// Shared E2E steps: configure a throw-away profile, start a listening session, read what the overlay shows.
const { sleep } = require('./e2eApp.cjs')

/**
 * Use the real vision-capable `openai` provider with a dummy key and send its traffic to a local mock model
 * (the provider's base URL is swapped in the running main process; nothing is changed on disk or in the app's code).
 * Every setting goes through the app's own set-store IPC.
 */
async function configureProfile(app, overlay, { mockUrl, extra = {} } = {}) {
  const keyField = await app.mainEval(`return R('../lib/providers.js').getApiKeyField('openai')`)
  await app.mainEval(`
    const providers = R('../lib/providers.js')
    if (!providers.__e2eOriginalResolve) {
      providers.__e2eOriginalResolve = providers.resolveBaseURL
      providers.resolveBaseURL = (p, g) => (p === 'openai' ? ${JSON.stringify(mockUrl)} : providers.__e2eOriginalResolve(p, g))
    }
    return true`)
  const settings = {
    hasCompletedOnboarding: true,
    provider: 'openai',
    [keyField]: 'sk-e2e-test-key',
    // No real capture / STT in these tests unless a test turns it on.
    audioEnabled: false,
    sttMode: 'cloud',
    ...extra,
  }
  for (const [k, v] of Object.entries(settings)) {
    await overlay.eval(`window.shadowAPI.invoke('set-store', ${JSON.stringify(k)}, ${JSON.stringify(v)})`)
  }
}

/** Press the notch's listen switch, accept the first-run audio consent card, wait for the panel. */
async function startSession(app, overlay) {
  const pill = await app.page(/role=pill/)
  await pill.eval(`document.querySelector('[role=switch]').click()`)
  for (let i = 0; i < 20; i++) {
    const clicked = await overlay.eval(`(() => { const b=[...document.querySelectorAll('button')].find(x=>/I understand/.test(x.innerText)); if(b){b.click();return true} return false })()`)
    if (clicked) break
    if (await overlay.eval(`!!document.querySelector('.crystal-panel')`)) break
    await sleep(250)
  }
  for (let i = 0; i < 40; i++) {
    if (await overlay.eval(`!!document.querySelector('.crystal-panel')`)) break
    await sleep(250)
  }
  await sleep(500)
}

async function overlayState(overlay) {
  return overlay.eval(`(() => {
    const q = (s) => document.querySelector(s)
    const rect = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) } }
    const panel = q('.crystal-panel')
    return {
      panelOpen: !!panel,
      panel: rect(panel),
      text: (panel?.innerText || ''),
      bubbleImages: document.querySelectorAll('.crystal-panel img[src^="data:image"]').length,
      queuedChip: !!q('.crystal-screenshot-chip'),
      win: [innerWidth, innerHeight],
    }
  })()`)
}

module.exports = { configureProfile, startSession, overlayState }
