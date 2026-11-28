/**
 * Answer panel scrolling + code block: keyboard momentum on both axes, finding the wide code block, the code chip /
 * gutter / edge-fade helpers, and the wiring (ipc channels, hotkeys, component) that makes them reachable.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const ROOT = path.join(__dirname, '..')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
const load = (...p) => import(pathToFileURL(path.join(ROOT, ...p)).href)

let failed = 0
async function test(name, fn) {
  try {
    await fn()
    console.log(`  ok  ${name}`)
  } catch (err) {
    failed++
    console.log(`  FAIL ${name}\n${err.stack}`)
  }
}

const fakeEl = (o = {}) => ({
  scrollWidth: 100,
  clientWidth: 100,
  scrollTop: 0,
  scrollLeft: 0,
  parentElement: null,
  rect: { top: 0, bottom: 100 },
  getBoundingClientRect() {
    return this.rect
  },
  ...o,
})

function fakeContainer(pres) {
  const container = fakeEl({ rect: { top: 0, bottom: 400 }, clientWidth: 300, scrollWidth: 300 })
  pres.forEach((p) => {
    if (!p.parentElement) p.parentElement = container
  })
  container.querySelectorAll = (sel) => (sel === 'pre' ? pres : [])
  return container
}

;(async () => {
  const S = await load('renderer', 'overlay', 'inertialScroll.js')
  const V = await load('renderer', 'overlay', 'codeBlockView.js')

  await test('a press adds velocity, repeated presses build speed up to the cap', () => {
    const el = {}
    let a = S.kickAxis({ vel: 0, frac: 0, target: null }, el, 1)
    assert.equal(a.vel, S.KICK_VELOCITY)
    for (let i = 0; i < 20; i++) a = S.kickAxis(a, el, 1)
    assert.equal(a.vel, S.TERMINAL_VELOCITY)
  })

  await test('a press against the motion (or on a different target) starts from rest', () => {
    const el = {}
    const moving = S.kickAxis(S.kickAxis({ vel: 0, frac: 0, target: null }, el, 1), el, 1)
    const reversed = S.kickAxis(moving, el, -1)
    assert.equal(reversed.vel, -S.KICK_VELOCITY)
    const other = S.kickAxis(moving, {}, 1)
    assert.equal(other.vel, S.KICK_VELOCITY)
  })

  await test('friction halves the speed per half-life, the fraction carries, and motion stops under the minimum', () => {
    const el = {}
    const a0 = { vel: 800, frac: 0, target: el }
    const r = S.stepAxis(a0, S.FRICTION_HALF_LIFE)
    assert.ok(Math.abs(r.axis.vel - 400) < 1e-6)
    assert.equal(r.active, true)
    // 10 px/s over 1/60 s is 0.166 px: nothing moves yet, nothing is lost
    let axis = { vel: 10, frac: 0, target: el }
    let total = 0
    for (let i = 0; i < 13; i++) {
      const s = S.stepAxis(axis, 1 / 60, { halfLife: 1e9 })
      total += s.delta
      axis = s.axis
    }
    assert.equal(total, 2)
    const stopped = S.stepAxis({ vel: S.MIN_VELOCITY - 1, frac: 0.4, target: el }, 0.016)
    assert.deepEqual(stopped, { axis: { vel: 0, frac: 0, target: null }, delta: 0, active: false })
  })

  await test('a lone tap glides a sensible distance and then settles', () => {
    let axis = S.kickAxis({ vel: 0, frac: 0, target: null }, {}, 1)
    let distance = 0
    let frames = 0
    for (; frames < 600; frames++) {
      const s = S.stepAxis(axis, 1 / 60)
      distance += s.delta
      axis = s.axis
      if (!s.active) break
    }
    assert.ok(distance > 120 && distance < 600, `distance ${distance}`)
    assert.ok(frames < 120, `settled in ${frames} frames`)
  })

  await test('horizontal target: the nearest on-screen overflowing code block; none when nothing overflows', () => {
    const narrow = fakeEl({ rect: { top: 0, bottom: 80 } })
    const wideFar = fakeEl({ scrollWidth: 900, clientWidth: 300, rect: { top: 20, bottom: 120 } })
    const wideNear = fakeEl({ scrollWidth: 900, clientWidth: 300, rect: { top: 180, bottom: 260 } })
    const offscreen = fakeEl({ scrollWidth: 900, clientWidth: 300, rect: { top: 700, bottom: 800 } })
    assert.equal(S.findHorizontalTarget(fakeContainer([narrow])), null)
    assert.equal(S.findHorizontalTarget(fakeContainer([narrow, offscreen])), null)
    assert.equal(S.findHorizontalTarget(fakeContainer([wideFar, wideNear, narrow])), wideNear)
    assert.equal(S.findHorizontalTarget(null), null)
  })

  await test('horizontal target: a wrapper that overflows stands in for a pre that does not', () => {
    const wrapper = fakeEl({ scrollWidth: 900, clientWidth: 300, rect: { top: 100, bottom: 200 } })
    const pre = fakeEl({ rect: { top: 100, bottom: 200 }, parentElement: wrapper })
    const container = fakeContainer([pre])
    wrapper.parentElement = container
    assert.equal(S.findHorizontalTarget(container), wrapper)
  })

  await test('controller: vertical press scrolls the container over frames; horizontal press moves the code block', () => {
    const wide = fakeEl({ scrollWidth: 900, clientWidth: 300, rect: { top: 150, bottom: 250 } })
    const container = fakeContainer([wide])
    const frames = []
    let t = 0
    const sc = S.createInertialScroller({
      getContainer: () => container,
      raf: (fn) => {
        frames.push(fn)
        return frames.length
      },
      caf: () => {},
    })
    assert.equal(sc.kick('vert', 1), true)
    assert.equal(sc.kick('horiz', 1), true)
    for (let i = 0; i < 90 && frames.length; i++) {
      const fn = frames.shift()
      t += 16.7
      fn(t)
    }
    assert.ok(container.scrollTop > 100, `scrollTop ${container.scrollTop}`)
    assert.ok(wide.scrollLeft > 100, `scrollLeft ${wide.scrollLeft}`)
    assert.equal(frames.length, 0, 'the loop stops by itself')
    // up
    sc.kick('vert', -1)
    for (let i = 0; i < 90 && frames.length; i++) frames.shift()((t += 16.7))
    assert.ok(container.scrollTop < 60, 'a press upward moves back')
  })

  await test('controller: a horizontal press with no wide code block does nothing and starts no loop', () => {
    const container = fakeContainer([fakeEl()])
    let raf = 0
    const sc = S.createInertialScroller({ getContainer: () => container, raf: () => ++raf, caf: () => {} })
    assert.equal(sc.kick('horiz', 1), false)
    assert.equal(raf, 0)
    assert.equal(S.createInertialScroller({ getContainer: () => null }).kick('vert', 1), false)
  })

  await test('controller: dispose cancels the pending frame', () => {
    let cancelled = null
    const sc = S.createInertialScroller({ getContainer: () => fakeContainer([]), raf: () => 7, caf: (id) => (cancelled = id) })
    sc.kick('vert', 1)
    sc.dispose()
    assert.equal(cancelled, 7)
  })

  await test('code chip names the language properly', () => {
    assert.equal(V.displayLanguageName('python'), 'Python')
    assert.equal(V.displayLanguageName('JS'), 'JavaScript')
    assert.equal(V.displayLanguageName('cpp'), 'C++')
    assert.equal(V.displayLanguageName('sql'), 'SQL')
    assert.equal(V.displayLanguageName('zig'), 'Zig')
    assert.equal(V.displayLanguageName(''), 'Code')
    assert.equal(V.displayLanguageName(undefined), 'Code')
  })

  await test('line-number gutter has one number per line and ignores one trailing newline', () => {
    assert.equal(V.codeLineNumbers('a\nb\nc'), '1\n2\n3')
    assert.equal(V.codeLineNumbers('a\nb\nc\n'), '1\n2\n3')
    assert.equal(V.codeLineNumbers(''), '1')
    assert.equal(V.codeLineNumbers(null), '1')
    assert.equal(V.codeLineNumbers('x'), '1')
  })

  await test('edge fades follow the scroll position and vanish when nothing overflows', () => {
    assert.deepEqual(V.codeOverflowSides(0, 300, 300), { left: false, right: false })
    assert.deepEqual(V.codeOverflowSides(0, 300, 900), { left: false, right: true })
    assert.deepEqual(V.codeOverflowSides(250, 300, 900), { left: true, right: true })
    assert.deepEqual(V.codeOverflowSides(600, 300, 900), { left: true, right: false })
    assert.deepEqual(V.codeOverflowSides(1, 300, 301), { left: false, right: false })
  })

  await test('wiring: hotkeys, main handlers, preload channel, panel and CSS are all connected', () => {
    const hk = read('lib', 'hotkeys.js')
    assert.match(hk, /scrollCodeLeft: 'CommandOrControl\+Alt\+Left'/)
    assert.match(hk, /scrollCodeRight: 'CommandOrControl\+Alt\+Right'/)
    const main = read('main', 'index.js')
    assert.match(main, /sendToOverlay\('scroll-code', -1\)/)
    assert.match(main, /sendToOverlay\('scroll-code', 1\)/)
    assert.match(read('preload.js'), /'scroll', 'scroll-code'/)
    const panel = read('renderer', 'overlay', 'components', 'ResponsePanel.jsx')
    assert.match(panel, /ipc\.on\('scroll-code'/)
    assert.match(panel, /ipc\.on\('scroll', /)
    assert.match(panel, /createInertialScroller/)
    assert.match(panel, /crystal-code-chrome/)
    assert.match(panel, /crystal-code-gutter/)
    assert.match(panel, /data-more-right/)
    assert.match(panel, /Jump to latest/)
    assert.match(panel, /createFollowController/, 'the thread follows the stream through the shared follow controller')
    assert.match(panel, /follow\.toLatest\(\)/, 'Jump / Send re-pin through the controller (keeps lastTop in sync)')
    assert.match(panel, /follow\.pinBottomIfNeeded/, 'viewport/content growth pins like Natively pinScrollBottomIfNeeded')
    assert.match(panel, /follow\.followStreamBottom/, 'per-paint / grow path uses followStreamBottom')
    assert.match(panel, /stepReveal/, 'Natively-style typewriter reveal drives live paint')
    assert.match(panel, /snapRevealForCodeStream/, 'code stream snaps to fence block ends (Natively zu)')
    assert.match(panel, /crystal-thinking-label/, 'empty stream shows Thinking, not a Generating chip')
    assert.match(panel, /spacerRef/, 'scroll spacer for suppressed headroom')
    assert.match(panel, /getTransitionInFlight/, 'transitionInFlight wired for re-arm gating')
    assert.match(panel, /autoAnswerStream \|\| !follow\.isFollowing\(\)/, 'user-started stream re-pins; Auto Answer does not')
    assert.ok(!/const followStream = false/.test(panel), 'the old "never follow" switch is gone')
    assert.ok(!/crystal-code-header/.test(panel), 'the always-visible code header is gone')
    const css = read('renderer', 'overlay', 'index.css')
    assert.match(css, /\.crystal-code-block:hover \.crystal-code-chrome/)
    assert.match(css, /\.code-scroll-x\[data-more-right='true'\]/)
  })

  if (failed) {
    console.log(`\n${failed} failed`)
    process.exit(1)
  }
  console.log('\nanswer panel scroll tests passed')
})()
