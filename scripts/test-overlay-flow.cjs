// Copyright (c) 2026 VeilAssist. All rights reserved.
// How the overlay conversation flows: question cards, refused presses, quiet notes, typed replace/dedupe,
// the follow-the-stream controller, the notch's Hide/Show and the Ambient notice.
//
//   node --test scripts/test-overlay-flow.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const root = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')
const esm = (...p) => import(pathToFileURL(path.join(root, ...p)).href)

const app = read('renderer', 'overlay', 'App.jsx')
const panel = read('renderer', 'overlay', 'components', 'ResponsePanel.jsx')
const input = read('renderer', 'overlay', 'components', 'InputBar.jsx')
const status = read('renderer', 'overlay', 'components', 'StatusBar.jsx')

let n = 0
const makeId = () => `id${(n += 1)}`

// ---- messages ----------------------------------------------------------------------------------------------

test('a refused press adds one hint line, however many times it is pressed, and the hint leaves with the answer', async () => {
  const { withHint, withoutHints, CHAT_HINTS } = await esm('renderer', 'overlay', 'overlayFlow.js')
  assert.equal(CHAT_HINTS.ask, 'Still finishing the previous answer…')
  let list = [{ role: 'user', text: 'q', id: 'u' }]
  list = withHint(list, 'ask', makeId)
  const again = withHint(list, 'ask', makeId)
  assert.equal(again, list, 'a second press changes nothing')
  assert.equal(list.filter((m) => m.role === 'hint').length, 1)
  assert.equal(withoutHints(list).some((m) => m.role === 'hint'), false)
  const clean = [{ role: 'user', text: 'q', id: 'u' }]
  assert.equal(withoutHints(clean), clean, 'nothing to remove returns the same list')
})

test('a note is its own row with the fixed words', async () => {
  const { withNote, CHAT_NOTES } = await esm('renderer', 'overlay', 'overlayFlow.js')
  const list = withNote([], 'noneYet', makeId)
  assert.equal(list.length, 1)
  assert.deepEqual([list[0].role, list[0].noteKind, list[0].text], ['note', 'noneYet', CHAT_NOTES.noneYet])
  assert.equal(CHAT_NOTES.superseded, 'Replaced by your next question')
})

test('needsLabelCard: a press with nothing typed leaves a card unless something heard will draw its own', async () => {
  const { needsLabelCard } = await esm('renderer', 'overlay', 'overlayFlow.js')
  const base = { hasText: false, hasSkill: false, isAuto: false, hasSpeech: false, hasQueuedShots: false }
  assert.equal(needsLabelCard(base), true, 'nothing typed, nothing heard: the label card')
  assert.equal(needsLabelCard({ ...base, hasSpeech: true }), false, 'a heard question is its own card')
  assert.equal(needsLabelCard({ ...base, hasSpeech: true, hasQueuedShots: true }), true, 'a screenshot goes out with it')
  assert.equal(needsLabelCard({ ...base, hasText: true }), false)
  assert.equal(needsLabelCard({ ...base, hasSkill: true }), false)
  assert.equal(needsLabelCard({ ...base, isAuto: true }), false, 'an automatic answer is not a press')
})

test('"nothing to answer yet" from main reads as a quiet note, other errors do not', async () => {
  const { isNothingToAnswerMessage } = await esm('renderer', 'overlay', 'overlayFlow.js')
  assert.equal(isNothingToAnswerMessage('Nothing to answer yet. Listen first.'), true)
  assert.equal(isNothingToAnswerMessage('  Nothing to analyse yet'), true)
  assert.equal(isNothingToAnswerMessage('Request failed (401)'), false)
  assert.equal(isNothingToAnswerMessage(undefined), false)
})

// ---- typed submit -------------------------------------------------------------------------------------------

test('the same typed text within five seconds is a double press; different text, or later, is not', async () => {
  const { shouldDedupeTypedSubmit } = await esm('renderer', 'overlay', 'overlayFlow.js')
  const at = (nowMs, text = 'what is a   mutex', lastText = 'What is a mutex') =>
    shouldDedupeTypedSubmit({ text, lastText: lastText.toLowerCase(), lastAtMs: 1000, nowMs })
  assert.equal(at(2000), true)
  assert.equal(at(6001), false, 'after the window')
  assert.equal(at(2000, 'what is a semaphore'), false)
  assert.equal(shouldDedupeTypedSubmit({ text: '   ', lastText: '', lastAtMs: 1, nowMs: 2 }), false)
  assert.equal(shouldDedupeTypedSubmit({ text: 'x', lastText: null, lastAtMs: null, nowMs: 2 }), false)
})

test('handleAsk: typed text replaces a streaming answer, other presses are refused with the hint; retries are not deduped', () => {
  const guard = app.slice(app.indexOf('const busy ='), app.indexOf('const busy =') + 4200)
  assert.match(guard, /shouldDedupeTypedSubmit\(/)
  assert.match(guard, /!opts\.afterSupersede && !opts\.retry/, 'the re-ask after a replace and the Retry button are never deduped')
  assert.match(guard, /supersedeNextAbortRef\.current = true/)
  assert.match(guard, /invoke\('abort-ai', \{ source: 'overlay' \}\)/)
  assert.match(guard, /afterSupersede: true/)
  assert.match(guard, /withHint\(m, 'ask'/)
  assert.match(app, /retry: true/, 'the Retry button asks as a retry')
})

test('the quick actions stay pressable while an answer streams, and a refused press does not light up', () => {
  assert.match(app, /return accepted !== false\n    \},\n    \[handleAsk, openPanel\],/, 'the chip handler does not depend on isThinking')
  assert.match(app, /if \(handleActionChip\(chip\)\) setActiveFooterAction\(actionId\)\n    \},\n    \[handleActionChip\],/)
  assert.match(app, /openPanel\(\)\n  \}, \[handleAsk, openPanel\]\)/, 'Speak does not depend on isThinking')
  assert.doesNotMatch(app, /if \(!chip \|\| isThinking\) return/)
  assert.doesNotMatch(app, /if \(!sessionOnRef\.current \|\| isThinking\) return/)
  assert.doesNotMatch(input, /disabled=\{!sessionOn \|\| isThinking\}/)
})

test('the composer: an empty send does nothing unless a screenshot is queued', () => {
  assert.match(input, /hasShots/)
  assert.match(input, /disabled=\{!sessionOn \|\| \(!value\.trim\(\) && !hasShots\)\}/)
})

test('an ask that produced nothing leaves the quiet note, not a red bubble', () => {
  const onError = app.slice(app.indexOf('const onError = (_, msg) => {'), app.indexOf('const onNoOutput = () => {') + 900)
  assert.match(onError, /isNothingToAnswerMessage\(/)
  assert.match(onError, /withNote\(withoutHints\(m\), 'noneYet'/)
  assert.match(app, /const onNoOutput =/)
})

// ---- following the stream ----------------------------------------------------------------------------------

function fakeHost({ scrollHeight = 1000, clientHeight = 300 } = {}) {
  const state = {
    scrollTop: 0,
    scrollHeight,
    clientHeight,
    pill: false,
    writes: 0,
    spacer: 0,
    now: 0,
    timers: [],
  }
  return {
    state,
    metrics: () => ({ scrollTop: state.scrollTop, scrollHeight: state.scrollHeight, clientHeight: state.clientHeight }),
    setScrollTop: (v) => {
      state.writes += 1
      state.scrollTop = Math.max(0, Math.min(v, state.scrollHeight - state.clientHeight))
    },
    setSpacerHeight: (px) => {
      state.spacer = Math.max(0, Math.round(px))
    },
    now: () => state.now,
    schedule: (fn, ms) => {
      const id = { due: state.now + ms, fn }
      state.timers.push(id)
      return id
    },
    cancel: (id) => {
      state.timers = state.timers.filter((t) => t !== id)
    },
    onPill: (v) => {
      state.pill = v
    },
    flushTimers() {
      const due = state.timers.filter((t) => t.due <= state.now)
      state.timers = state.timers.filter((t) => t.due > state.now)
      for (const t of due) t.fn()
    },
  }
}

test('following: new text keeps the view at the end; scrolling up holds it still and raises the pill', async () => {
  const { createFollowController } = await esm('renderer', 'overlay', 'overlayFlow.js')
  const host = fakeHost()
  const c = createFollowController(host)
  c.contentChanged({ streaming: true })
  assert.equal(host.state.scrollTop, 700)
  host.state.scrollHeight = 1200
  c.contentChanged({ streaming: true })
  assert.equal(host.state.scrollTop, 900, 'follows growth')

  // reader moves up
  host.state.scrollTop = 500
  c.scrolled({ streaming: true })
  assert.equal(c.isFollowing(), false)
  assert.equal(host.state.pill, true)
  const writes = host.state.writes
  host.state.scrollHeight = 1500
  assert.equal(c.contentChanged({ streaming: true }), false)
  assert.equal(host.state.writes, writes, 'no write while the reader is elsewhere')
  assert.equal(host.state.scrollTop, 500)
})

test('following: scrolling back near the end, or a send, resumes; an arriving answer alone does not', async () => {
  const { createFollowController } = await esm('renderer', 'overlay', 'overlayFlow.js')
  const host = fakeHost()
  const c = createFollowController(host)
  c.contentChanged()
  host.state.scrollTop = 400
  c.scrolled({ streaming: true })
  assert.equal(c.isFollowing(), false)
  // down, but not near enough
  host.state.scrollTop = 500
  c.scrolled({ streaming: true })
  assert.equal(c.isFollowing(), false)
  // within 28px of the end
  host.state.scrollTop = 690
  c.scrolled({ streaming: true })
  assert.equal(c.isFollowing(), true)
  assert.equal(host.state.pill, false)

  // up again, then the user sends: back to the end
  host.state.scrollTop = 100
  c.scrolled({ streaming: true })
  assert.equal(c.isFollowing(), false)
  c.toLatest()
  assert.equal(c.isFollowing(), true)
  assert.equal(host.state.scrollTop, 700)
})

test('following: the pill only promises live text while something is streaming; a resized viewport is not a gesture', async () => {
  const { createFollowController } = await esm('renderer', 'overlay', 'overlayFlow.js')
  const host = fakeHost()
  const c = createFollowController(host)
  c.contentChanged()
  c.arm(false)
  assert.equal(host.state.pill, false, 'nothing streaming, nothing to jump to')
  c.resume()
  // the window grows: the browser clamps scrollTop by itself
  host.state.clientHeight = 600
  host.state.scrollTop = 300
  c.scrolled({ streaming: true })
  assert.equal(c.isFollowing(), true, 'a viewport resize never counts as the reader leaving')
})

test('wheel: up arms only with something above; down near the end resumes', async () => {
  const { createFollowController, shouldArmFromWheel } = await esm('renderer', 'overlay', 'overlayFlow.js')
  assert.equal(shouldArmFromWheel({ deltaY: -10, scrollTop: 0, scrollHeight: 1000, clientHeight: 300 }), false)
  assert.equal(shouldArmFromWheel({ deltaY: -10, scrollTop: 50, scrollHeight: 1000, clientHeight: 300 }), true)
  assert.equal(shouldArmFromWheel({ deltaY: -2, deltaX: 30, scrollTop: 50, scrollHeight: 1000, clientHeight: 300 }), false)
  assert.equal(shouldArmFromWheel({ deltaY: -10, scrollTop: 50, scrollHeight: 300, clientHeight: 300 }), false)
  const host = fakeHost()
  const c = createFollowController(host)
  c.contentChanged()
  c.wheel(-40, 0, { streaming: true })
  assert.equal(c.isFollowing(), false)
  host.state.scrollTop = 695
  c.wheel(40, 0, { streaming: true })
  assert.equal(c.isFollowing(), true)
})

test('the panel wires the controller, the Jump to latest pill and the end-of-thread stream', () => {
  assert.match(panel, /createFollowController/)
  assert.match(panel, /crystal-jump-latest/)
  assert.match(panel, /follow\.wheel\(/)
  assert.match(panel, /follow\.scrolled\(/)
  // the stream is drawn after the turns, so the newest text is at the bottom
  assert.ok(panel.indexOf('visibleTurns.map(') < panel.indexOf('<ActiveStreamBlock'))
  assert.match(panel, /role="status"/, 'the hint row is announced politely')
  // Jump uses the controller (keeps lastTop in sync); soft scrollTo left lastTop stale.
  assert.match(panel, /jumpToLatest[\s\S]{0,400}follow\.toLatest\(\)/)
  // Natively pinScrollBottomIfNeeded + followStreamBottom + spacer + transitionInFlight.
  assert.match(panel, /follow\.pinBottomIfNeeded/)
  assert.match(panel, /follow\.followStreamBottom/)
  assert.match(panel, /follow\.reserveHeadroomIfNeeded/)
  assert.match(panel, /spacerRef/)
  assert.match(panel, /getTransitionInFlight/)
  assert.match(panel, /transitionInFlight: transitionInFlight\(\)/)
  assert.match(panel, /scrollTop > 1\) follow\.arm/, 'keyboard up arms only when canScrollUp')
  assert.match(panel, /requestAnimationFrame\(tick\)/, 'reveal + layout pin RAF while streaming')
  assert.match(panel, /snapRevealForCodeStream/, 'react-code snaps reveal through fence blocks')
  assert.match(panel, /follow\.pinBottomIfNeeded\(\)/, 'Fo-style pin while height settles after paint')
  assert.match(panel, /overlay-usage-thumb-hero|hero=\{attachments\.length === 1\}/, 'Natively-sized ask screenshot')
  // User-started stream re-pins after the live block mounts; Auto Answer must not.
  assert.match(panel, /autoAnswerStream \|\| !follow\.isFollowing\(\)/)
  assert.match(app, /getTransitionInFlight=\{getTransitionInFlight\}/)
  assert.match(app, /heightEngine\.isTransitionInFlight/)
})

test('following: toLatest settles again after 50ms; spacer grows while held; pinBottom respects wasAtBottom', async () => {
  const { createFollowController, SCROLL_TO_LATEST_SETTLE_MS, canScrollUp } = await esm(
    'renderer',
    'overlay',
    'overlayFlow.js',
  )
  assert.equal(SCROLL_TO_LATEST_SETTLE_MS, 50)
  assert.equal(canScrollUp({ scrollTop: 0 }), false)
  assert.equal(canScrollUp({ scrollTop: 2 }), true)

  const host = fakeHost()
  const c = createFollowController(host)
  c.contentChanged({ streaming: true })
  assert.equal(host.state.scrollTop, 700)

  host.state.scrollTop = 200
  c.scrolled({ streaming: true })
  assert.equal(c.isFollowing(), false)
  host.state.clientHeight = 400
  c.reserveHeadroomIfNeeded()
  assert.equal(host.state.spacer, 100, 'headroom = clientHeight growth since interrupt')

  host.state.scrollHeight = 1400
  c.toLatest()
  assert.equal(c.isFollowing(), true)
  assert.equal(host.state.spacer, 0)
  assert.equal(host.state.scrollTop, 1000)
  const writes = host.state.writes
  host.state.scrollHeight = 1600
  host.state.now = SCROLL_TO_LATEST_SETTLE_MS
  host.flushTimers()
  assert.equal(host.state.scrollTop, 1200, 'settle re-pins after layout catch-up')
  assert.ok(host.state.writes > writes)

  // pinBottomIfNeeded only while wasAtBottom and following
  assert.equal(c.pinBottomIfNeeded(), true)
  host.state.scrollTop = 50
  c.arm(true)
  assert.equal(c.wasAtBottom(), false)
  assert.equal(c.pinBottomIfNeeded(), false)
})

test('following: transitionInFlight blocks re-arm near the bottom; followStreamBottom matches contentChanged', async () => {
  const { createFollowController } = await esm('renderer', 'overlay', 'overlayFlow.js')
  const host = fakeHost()
  const c = createFollowController(host)
  c.contentChanged({ streaming: true })
  host.state.scrollTop = 100
  c.scrolled({ streaming: true })
  assert.equal(c.isFollowing(), false)

  host.state.scrollTop = 690
  c.scrolled({ streaming: true, transitionInFlight: true })
  assert.equal(c.isFollowing(), false, 'layout tween must not resume follow')
  c.wheel(40, 0, { streaming: true, transitionInFlight: true })
  assert.equal(c.isFollowing(), false)

  // Downward delta near the end (lastTop was 690) resumes once the tween is done.
  host.state.scrollTop = 695
  c.scrolled({ streaming: true, transitionInFlight: false })
  assert.equal(c.isFollowing(), true)

  host.state.scrollHeight = 1300
  assert.equal(c.followStreamBottom({ streaming: true }), true)
  assert.equal(host.state.scrollTop, 1000)
})

test('the answer view defaults to the full history, with Pin answers to top off', () => {
  assert.match(read('lib', 'store.js'), /overlayAnswerView: \{ type: 'string', default: 'history' \}/)
  assert.match(read('lib', 'store.js'), /overlayAnswerPinToTop: \{ type: 'boolean', default: false \}/)
  assert.match(app, /useState\('history'\)/)
})

// ---- the notch and the Ambient notice -----------------------------------------------------------------------

test('the notch has a Hide / Show chip that folds the panel and keeps the answers', () => {
  assert.match(status, /onTogglePanel/)
  assert.match(status, /panelOpen \? 'Hide' : 'Show'/)
  assert.match(status, /sessionOn && onTogglePanel/, 'only while a session is on')
  assert.match(status, /aria-expanded=\{panelOpen\}/)
  // The notch is its own window: it is told whether the panel is open, and its Hide / Show click comes back as an action.
  assert.match(app, /ipc\?\.send\('overlay-ui-state', \{[\s\S]{0,200}panelOpen: expanded && panelRevealed/)
  assert.match(app, /action\?\.type === 'toggle-panel'\) togglePanelRef\.current\(\)/)
  assert.match(read('renderer', 'overlay-aux', 'App.jsx'), /onTogglePanel=\{\(\) => ipc\?\.send\('overlay-ui-action', \{ type: 'toggle-panel' \}\)\}/)
  const toggle = app.slice(app.indexOf('const togglePanel = useCallback('), app.indexOf('const quitApp = useCallback('))
  assert.match(toggle, /setExpanded\(false\)/)
  assert.doesNotMatch(toggle, /setMessages/, 'hiding never clears the thread')
})

test('Ambient AI Chat says the mic is off, and "Turn on mic" leaves ambient and starts capture', () => {
  assert.match(app, /data-banner="ambient-mic"/)
  assert.match(app, /sessionOn && ambientChatOn && !ambientNoticeDismissed/)
  const turnOn = app.slice(app.indexOf('const turnOnMicFromAmbient = useCallback('), app.indexOf('const togglePanel = useCallback('))
  assert.match(turnOn, /set-store', 'ambientChatEnabled', false/)
  assert.match(turnOn, /isListening\.current = false/, 'the "already listening" shortcut would otherwise skip the start')
  assert.match(turnOn, /startMicRef\.current/)
})
