// Copyright (c) 2026 VeilAssist. All rights reserved.
// The overlay's two widths (resting / wide), the width button, "Keep overlay size", and the rule that an answer
// nobody asked for (Auto Answer) never pulls a reader back down after they scrolled up by hand.
//
//   node --test scripts/test-overlay-width.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const root = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')
const esm = (...p) => import(pathToFileURL(path.join(root, ...p)).href)
const model = () => esm('renderer', 'overlay', 'overlayWidthModel.js')

const app = read('renderer', 'overlay', 'App.jsx')
const panel = read('renderer', 'overlay', 'components', 'ResponsePanel.jsx')

// ---- the pure width rules ---------------------------------------------------------------------------------

test('wide width: Natively\'s 614 -> 732 ratio, never past the largest overlay, never below the resting width', async () => {
  const { wideWidthFor, canWiden, WIDE_RATIO, MAX_OVERLAY_WIDTH } = await model()
  assert.equal(WIDE_RATIO, 732 / 614)
  assert.equal(wideWidthFor(614), 732)
  assert.equal(wideWidthFor(480), Math.round(480 * (732 / 614)))
  assert.equal(wideWidthFor(800), MAX_OVERLAY_WIDTH, 'capped at the largest overlay')
  assert.equal(wideWidthFor(860), 860)
  assert.equal(wideWidthFor(0), 0)
  assert.equal(canWiden(480), true)
  assert.equal(canWiden(860), false, 'already at the largest: the button has nothing to do')
  assert.equal(canWiden(850), false, 'less than a few pixels of room is not worth a button')
})

test('isWideWidth: the icon flips at the midpoint, mid-move included', async () => {
  const { isWideWidth } = await model()
  assert.equal(isWideWidth(480, 480, 572), false)
  assert.equal(isWideWidth(525, 480, 572), false)
  assert.equal(isWideWidth(526, 480, 572), true)
  assert.equal(isWideWidth(572, 480, 572), true)
  assert.equal(isWideWidth(500, 480, 480), false, 'no room to widen means never wide')
})

test('widthAt eases out from one width to the other and lands exactly on it', async () => {
  const { widthAt, WIDTH_TWEEN_MS } = await model()
  assert.equal(widthAt(480, 572, 0), 480)
  assert.equal(widthAt(480, 572, WIDTH_TWEEN_MS), 572)
  assert.equal(widthAt(480, 572, WIDTH_TWEEN_MS * 5), 572)
  const mid = widthAt(480, 572, WIDTH_TWEEN_MS / 2)
  assert.ok(mid > 480 + 92 / 2, 'ease-out is past halfway at half the time')
  assert.equal(widthAt(572, 480, WIDTH_TWEEN_MS), 480, 'works downward too')
})

test('hasOpeningCodeFence sees a fence at the start of a line, not inline backticks', async () => {
  const { hasOpeningCodeFence } = await model()
  assert.equal(hasOpeningCodeFence('Here:\n```js\nconst a = 1'), true)
  assert.equal(hasOpeningCodeFence('```py'), true)
  assert.equal(hasOpeningCodeFence('~~~\ncode'), true)
  assert.equal(hasOpeningCodeFence('use `foo` inline'), false)
  assert.equal(hasOpeningCodeFence('no code at all'), false)
  assert.equal(hasOpeningCodeFence(undefined), false)
})

// ---- the controller (fake timers) -------------------------------------------------------------------------

function rig({ keep = true } = {}) {
  const targets = []
  const timers = []
  let keepSize = keep
  return {
    targets,
    timers,
    setKeep: (v) => {
      keepSize = v
    },
    flush() {
      while (timers.length) timers.shift().fn()
    },
    make: async () => {
      const { createWidthController } = await model()
      return createWidthController({
        onTarget: (t) => targets.push(t),
        keepSize: () => keepSize,
        setTimer: (fn) => {
          const t = { fn }
          timers.push(t)
          return t
        },
        clearTimer: (t) => {
          const i = timers.indexOf(t)
          if (i >= 0) timers.splice(i, 1)
        },
      })
    },
  }
}

test('the width button flips between the two widths and pins the pick', async () => {
  const r = rig()
  const c = await r.make()
  c.toggle(false)
  assert.deepEqual(r.targets, ['wide'])
  assert.equal(c.pinned(), 'wide')
  c.toggle(true)
  assert.deepEqual(r.targets, ['wide', 'rest'])
  assert.equal(c.pinned(), 'rest')
})

test('a pinned width ignores code: code in view does not move it', async () => {
  const r = rig()
  const c = await r.make()
  c.toggle(false)
  c.codeVisibility({ visible: false, hasCodeElements: true })
  c.codeVisibility({ visible: true, hasCodeElements: true })
  r.flush()
  assert.deepEqual(r.targets, ['wide'])
})

test('code in view widens only after it has held for a moment; scrolling past a block does not flutter', async () => {
  const r = rig({ keep: false })
  const c = await r.make()
  c.codeVisibility({ visible: true, hasCodeElements: true })
  assert.deepEqual(r.targets, [], 'not at once')
  // gone again before the gate opens: nothing happened
  c.codeVisibility({ visible: false, hasCodeElements: true })
  r.flush()
  assert.deepEqual(r.targets, [])
  c.codeVisibility({ visible: true, hasCodeElements: true })
  r.flush()
  assert.deepEqual(r.targets, ['wide'])
  c.codeVisibility({ visible: false, hasCodeElements: true })
  r.flush()
  assert.deepEqual(r.targets, ['wide', 'rest'], 'with Keep overlay size off, no code in view narrows it again')
})

test('Keep overlay size on: the width stays when code leaves the view', async () => {
  const r = rig({ keep: true })
  const c = await r.make()
  c.codeVisibility({ visible: true, hasCodeElements: true })
  r.flush()
  c.codeVisibility({ visible: false, hasCodeElements: true })
  r.flush()
  assert.deepEqual(r.targets, ['wide'], 'it never narrows by itself')
})

test('an opening code fence widens at once and holds until the real block is on screen', async () => {
  const r = rig({ keep: false })
  const c = await r.make()
  c.eagerExpand()
  assert.deepEqual(r.targets, ['wide'], 'no waiting for the gate')
  // the block is not rendered yet: no code elements, so the hold keeps it wide
  c.codeVisibility({ visible: false, hasCodeElements: false })
  r.flush()
  assert.deepEqual(r.targets, ['wide'])
  // the block arrives and is in view; then it leaves: the hold is over
  c.codeVisibility({ visible: true, hasCodeElements: true })
  c.codeVisibility({ visible: false, hasCodeElements: true })
  r.flush()
  assert.deepEqual(r.targets, ['wide', 'rest'])
})

test('a new answer lets go of a pin unless the size is kept; the first token is where it is decided', async () => {
  const off = rig({ keep: false })
  const c1 = await off.make()
  c1.toggle(false)
  c1.streamStart()
  assert.equal(c1.pinned(), null, 'Keep overlay size off: the pin ends with its answer')
  const on = rig({ keep: true })
  const c2 = await on.make()
  c2.toggle(false)
  c2.streamStart()
  assert.equal(c2.pinned(), 'wide', 'Keep overlay size on: the pick stays')
})

test('a dragged width is the resting width and is the reader\'s own', async () => {
  const r = rig()
  const c = await r.make()
  c.toggle(false)
  c.adoptDragged()
  assert.equal(c.target(), 'rest')
  assert.equal(c.pinned(), 'rest')
  c.codeVisibility({ visible: true, hasCodeElements: true })
  r.flush()
  assert.deepEqual(r.targets, ['wide'], 'only the button moved it; code does not after a drag')
})

test('a new meeting or cleared chat starts from the resting width; Settings can reset silently', async () => {
  const r = rig()
  const c = await r.make()
  c.toggle(false)
  c.reset()
  assert.deepEqual(r.targets, ['wide', 'rest'])
  assert.equal(c.pinned(), null)
  c.toggle(false)
  const before = r.targets.length
  c.reset({ silent: true })
  assert.equal(r.targets.length, before, 'silent: main already moved the window')
  assert.equal(c.target(), 'rest')
})

// ---- the wiring ---------------------------------------------------------------------------------------------

test('the width button is a window of its own beside the panel, and never takes focus', () => {
  const button = read('renderer', 'overlay', 'components', 'WidthToggle.jsx')
  const aux = read('renderer', 'overlay-aux', 'App.jsx')
  // Drawn by the aux page; a press goes to main as an action and comes back to the panel's page, which owns the width.
  assert.match(aux, /<WidthToggle[\s\S]{0,200}onToggle=\{\(\) => ipc\?\.send\('overlay-ui-action', \{ type: 'toggle-width' \}\)\}/)
  assert.match(app, /action\?\.type === 'toggle-width'\) onToggleWidth\(\)/)
  assert.match(app, /toggleWanted: showWidthToggle/, 'the panel says when the button should exist')
  assert.doesNotMatch(app, /<WidthToggle|widthToggleRef/, 'the panel page no longer draws it')
  assert.match(button, /aria-label=\{wide \? 'Collapse panel width' : 'Expand panel width'\}/)
  assert.match(button, /aria-pressed=\{wide\}/)
  assert.match(button, /onMouseDown=\{\(e\) => e\.preventDefault\(\)\}/)
  assert.match(button, /Maximize2/)
  assert.match(button, /Minimize2/)
})

test('a width move animates the panel inside a fixed-width window; a drag or Settings width takes over', () => {
  // No window tween any more: the body window is the envelope, the panel's width is a CSS transition.
  assert.doesNotMatch(app, /cancelWidthTween|widthTweenRef|syncOverlayWindowSize\(w, heightNow\(\)\)/)
  const move = app.slice(app.indexOf('const moveWidthTo = useCallback('), app.indexOf('const moveWidthToRef'))
  assert.match(move, /setIsWide\(target === 'wide' && canWiden\(liveWidthRef\.current\)\)/)
  assert.doesNotMatch(move, /resize-window|syncOverlayWindowSize/, 'the window does not change size for it')
  assert.match(app, /const panelWidthPx = isWide \? wideWidthFor\(restWidth\) : restWidth/)
  assert.match(app, /widthCtlRef\.current\?\.adoptDragged\(\)/)
  assert.match(app, /widthCtlRef\.current\?\.reset\(\{ silent: true \}\)/)
  const css = read('renderer', 'overlay', 'index.css')
  assert.match(css, /\.crystal-panel-shell[\s\S]{0,400}transition:[^;]*width/)
})
test('the width resets with a new meeting, and the heard-code fence opens it at once', () => {
  const onStatus = app.slice(app.indexOf('const onStatus = (_, active) => {'), app.indexOf("const unsub = ipc.on('session-status'"))
  assert.match(onStatus, /widthCtlRef\.current\?\.reset\(\)/)
  assert.match(app, /hasOpeningCodeFence\(/)
  assert.match(app, /widthCtlRef\.current\?\.eagerExpand\(\)/)
  assert.match(app, /widthCtlRef\.current\?\.streamStart\(\)/)
})

test('the panel reports code blocks in view, and the app hands them to the width controller', () => {
  assert.match(panel, /querySelectorAll\('\.crystal-code-block'\)/)
  assert.match(panel, /onCodeVisibility\(\{ visible, hasCodeElements: blocks\.length > 0 \}\)/)
  assert.match(app, /onCodeVisibility=\{onCodeVisibility\}/)
})

// ---- Keep overlay size: every place the setting has to exist ---------------------------------------------

test('Keep overlay size exists end to end, on by default', () => {
  assert.match(read('lib', 'store.js'), /keepOverlaySize: \{ type: 'boolean', default: true \}/)
  assert.match(read('lib', 'dataExport.cjs'), /'keepOverlaySize'/)
  assert.match(read('renderer', 'settings', 'settingsConstants.js'), /keepOverlaySize: true/)
  const main = read('main', 'index.js')
  assert.match(main, /key === 'keepOverlaySize'[\s\S]{0,200}overlay-display-update', \{ keepOverlaySize: v \}/)
  assert.match(main, /opts\.keepOverlaySize != null/)
  const settings = read('renderer', 'settings', 'App.jsx')
  assert.match(settings, /apply-overlay-display', \{ keepOverlaySize/)
  const ui = read('renderer', 'settings', 'OverlaySettingsPanel.jsx')
  assert.match(ui, /label="Keep overlay size"/)
  assert.match(ui, /onKeepOverlaySizeChange\?\.\(SETTINGS_DEFAULTS\.keepOverlaySize\)/, 'part of Reset to default')
  assert.match(read('renderer', 'settings', 'settingsRegistry.js'), /section: 'keep-overlay-size'/)
  // the overlay reads it at start and on every change
  assert.match(app, /get-store', 'keepOverlaySize'/)
  assert.match(app, /p\?\.keepOverlaySize != null/)
})

test('Answer history reads as a thread: "Full thread" is the default, "Latest exchange" hides but does not delete', () => {
  const ui = read('renderer', 'settings', 'OverlaySettingsPanel.jsx')
  const opts = ui.slice(ui.indexOf('const HISTORY_OPTS = ['), ui.indexOf('const OPACITY_PRESETS'))
  assert.ok(opts.indexOf("id: 'history'") < opts.indexOf("id: 'latest'"), 'the default is listed first')
  assert.match(opts, /label: 'Full thread'/)
  assert.match(opts, /label: 'Latest exchange'/)
  assert.match(opts, /hidden, not deleted/)
  assert.doesNotMatch(ui, /Latest only|Full history/)
  assert.doesNotMatch(ui, /Newest answers appear at the top/, 'the thread is newest-at-the-bottom now')
})

// ---- Auto Answer after a hand scroll ----------------------------------------------------------------------

function fakeHost({ scrollHeight = 1000, clientHeight = 300 } = {}) {
  const state = { scrollTop: 0, scrollHeight, clientHeight, pill: false }
  return {
    state,
    metrics: () => ({ scrollTop: state.scrollTop, scrollHeight: state.scrollHeight, clientHeight: state.clientHeight }),
    setScrollTop: (v) => {
      state.scrollTop = Math.max(0, Math.min(v, state.scrollHeight - state.clientHeight))
    },
    onPill: (v) => {
      state.pill = v
    },
  }
}

/** What ResponsePanel does when messages or the press counter change. */
function panelStep(flow, c, state) {
  const decision = flow.decideMessagesFollow(state)
  if (decision === 'reset') c.reset()
  else if (decision === 'to-latest') c.toLatest()
  else c.contentChanged({ streaming: true })
  return decision
}

test('decideMessagesFollow: only a press sends the thread back down', async () => {
  const flow = await esm('renderer', 'overlay', 'overlayFlow.js')
  assert.equal(flow.decideMessagesFollow({ messageCount: 0, pressChanged: false }), 'reset')
  assert.equal(flow.decideMessagesFollow({ messageCount: 0, pressChanged: true }), 'reset')
  assert.equal(flow.decideMessagesFollow({ messageCount: 3, pressChanged: true }), 'to-latest')
  assert.equal(flow.decideMessagesFollow({ messageCount: 3, pressChanged: false }), 'content')
})

test('scrolled up by hand: an auto answer arrives and the view does not move; the pill appears', async () => {
  const flow = await esm('renderer', 'overlay', 'overlayFlow.js')
  const host = fakeHost()
  const c = flow.createFollowController(host)
  c.contentChanged({ streaming: false })
  assert.equal(host.state.scrollTop, 700)

  // the reader scrolls up by hand (wheel)
  host.state.scrollTop = 420
  c.wheel(-60, 0, { streaming: false })
  assert.equal(c.isFollowing(), false)

  // an auto answer streams in: new messages, no press
  host.state.scrollHeight = 1400
  panelStep(flow, c, { messageCount: 4, pressChanged: false })
  host.state.scrollHeight = 1700
  panelStep(flow, c, { messageCount: 4, pressChanged: false })
  assert.equal(host.state.scrollTop, 420, 'the reader stays where they were')
  assert.equal(c.isFollowing(), false)
  assert.equal(host.state.pill, true, '"Jump to latest" is on screen')
})

test('after that, any press (typed send, quick action, Speak) or the pill brings the thread back down', async () => {
  const flow = await esm('renderer', 'overlay', 'overlayFlow.js')
  const host = fakeHost()
  const c = flow.createFollowController(host)
  c.contentChanged({ streaming: false })
  host.state.scrollTop = 420
  c.wheel(-60, 0, { streaming: false })
  host.state.scrollHeight = 1700
  panelStep(flow, c, { messageCount: 4, pressChanged: false })
  assert.equal(c.isFollowing(), false)

  // a press: the counter changed
  assert.equal(panelStep(flow, c, { messageCount: 4, pressChanged: true }), 'to-latest')
  assert.equal(c.isFollowing(), true)
  assert.equal(host.state.scrollTop, 1400, 'at the newest text')
  assert.equal(host.state.pill, false)

  // and the pill route
  host.state.scrollTop = 200
  c.wheel(-60, 0, { streaming: true })
  assert.equal(c.isFollowing(), false)
  c.resume()
  assert.equal(c.isFollowing(), true)
})

test('only handleAsk presses move the token; an auto ask never does', () => {
  const handleAsk = app.slice(app.indexOf('lastAskWasAutoRef.current = isAuto'), app.indexOf('const hasSpeechBuff ='))
  assert.match(handleAsk, /if \(!isAuto\) setAskPressCount\(/)
  assert.match(app, /followResumeToken=\{askPressCount\}/)
  assert.match(panel, /followResumeToken !== resumeTokenRef\.current/)
  assert.match(panel, /decideMessagesFollow\(\{ messageCount: messages\.length, pressChanged: pressed \}\)/)
})

test('Move overlay to places the panel by its resting width and re-anchors the group', () => {
  const main = read('main', 'index.js')
  const handler = main.slice(main.indexOf("ipcMain.handle('set-overlay-position-preset'"), main.indexOf("ipcMain.on('overlay-resize-start'"))
  assert.match(handler, /const live = overlayWindow\.getBounds\(\)/)
  assert.match(handler, /const top = m \+ overlayGeometry\.GROUP_TOP/, 'the notch sits above the panel')
  assert.match(handler, /placeFor\(overlayRestWidth, live\.height\)/)
  assert.match(handler, /placeOverlayPanel\(/)
  
})