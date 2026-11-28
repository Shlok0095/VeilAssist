// Copyright (c) 2026 VeilAssist. All rights reserved.
// Keyboard scrolling with momentum for the answer panel, on both axes.
//
// Why: the overlay is often click-through or unfocused, so the wheel never reaches it and scrolling is driven by global
// shortcuts. A global shortcut fires as one discrete event per key press (and the OS does not auto-repeat it with a
// modifier held), so scrolling by a fixed step per press is stuttery. Each press instead adds velocity, and one
// animation loop integrates position with friction: a lone tap glides and settles, rapid taps build speed.
// Same behaviour as Natively's answer panel (Ctrl+Up / Down vertical, Ctrl+Alt+Left / Right for code blocks).

/** Velocity added by one key press, px/s. */
export const KICK_VELOCITY = 900
/** Speed cap, px/s. */
export const TERMINAL_VELOCITY = 3200
/** Seconds for the speed to halve once nothing is pushing. */
export const FRICTION_HALF_LIFE = 0.16
/** Below this speed the motion stops, px/s. */
export const MIN_VELOCITY = 8
/** A hitched frame (throttled window) must not teleport the view. */
export const MAX_FRAME_DT = 0.05

/** One press: add velocity in `direction` (-1 / +1). A press against the current motion starts from rest. */
export function kickAxis(axis, target, direction, opts = {}) {
  const kick = opts.kick ?? KICK_VELOCITY
  const cap = opts.cap ?? TERMINAL_VELOCITY
  const next = { ...axis }
  if (next.target !== target || Math.sign(next.vel) === -direction) {
    next.vel = 0
    next.frac = 0
  }
  next.target = target
  next.vel = Math.max(-cap, Math.min(cap, next.vel + direction * kick))
  return next
}

/**
 * Advance one axis by `dtSec`. Returns { axis, delta, active }: `delta` is the whole number of pixels to scroll this
 * frame (the fraction is carried so slow motion is not lost to rounding).
 */
export function stepAxis(axis, dtSec, opts = {}) {
  const halfLife = opts.halfLife ?? FRICTION_HALF_LIFE
  const minV = opts.minVelocity ?? MIN_VELOCITY
  if (!axis.target || Math.abs(axis.vel) < minV) {
    return { axis: { vel: 0, frac: 0, target: null }, delta: 0, active: false }
  }
  const move = axis.vel * dtSec + axis.frac
  const delta = Math.trunc(move)
  return {
    axis: { target: axis.target, frac: move - delta, vel: axis.vel * Math.pow(0.5, dtSec / halfLife) },
    delta,
    active: true,
  }
}

/**
 * The code block a horizontal key press should move: among the wide scrollers (a `pre`, or the wrapper around it that
 * actually overflows) that are on screen inside `container`, the one nearest its vertical centre. null when there is
 * none, so the press does nothing instead of nudging the whole panel sideways.
 */
export function findHorizontalTarget(container) {
  if (!container || typeof container.querySelectorAll !== 'function') return null
  const box = container.getBoundingClientRect()
  const centre = (box.top + box.bottom) / 2
  let best = null
  let bestDistance = Infinity
  container.querySelectorAll('pre').forEach((pre) => {
    let scroller = pre
    while (scroller && scroller !== container) {
      if (scroller.scrollWidth > scroller.clientWidth + 1) break
      scroller = scroller.parentElement
    }
    if (!scroller || scroller === container) return
    if (scroller.scrollWidth <= scroller.clientWidth + 1) return
    const rect = scroller.getBoundingClientRect()
    if (rect.bottom < box.top || rect.top > box.bottom) return
    const distance = Math.abs((rect.top + rect.bottom) / 2 - centre)
    if (distance < bestDistance) {
      bestDistance = distance
      best = scroller
    }
  })
  return best
}

/**
 * The controller the panel owns. `getContainer` returns the vertical scroller. `raf` / `caf` are injectable for tests.
 */
export function createInertialScroller({
  getContainer,
  raf = (fn) => requestAnimationFrame(fn),
  caf = (id) => cancelAnimationFrame(id),
} = {}) {
  let vert = { vel: 0, frac: 0, target: null }
  let horiz = { vel: 0, frac: 0, target: null }
  let rafId = null
  let lastTs = 0

  function tick(ts) {
    if (lastTs === 0) lastTs = ts
    const dt = Math.min((ts - lastTs) / 1000, MAX_FRAME_DT)
    lastTs = ts
    const v = stepAxis(vert, dt)
    vert = v.axis
    if (v.delta && vert.target) vert.target.scrollTop += v.delta
    const h = stepAxis(horiz, dt)
    horiz = h.axis
    if (h.delta && horiz.target) horiz.target.scrollLeft += h.delta
    if (v.active || h.active) {
      rafId = raf(tick)
    } else {
      rafId = null
      lastTs = 0
    }
  }

  /** @param {'vert' | 'horiz'} axis @param {-1 | 1} direction @returns {boolean} false when there was nothing to move */
  function kick(axis, direction) {
    const container = getContainer?.()
    if (!container) return false
    const target = axis === 'vert' ? container : findHorizontalTarget(container)
    if (!target) return false
    if (axis === 'vert') vert = kickAxis(vert, target, direction)
    else horiz = kickAxis(horiz, target, direction)
    if (rafId === null) {
      lastTs = 0
      rafId = raf(tick)
    }
    return true
  }

  function dispose() {
    if (rafId !== null) caf(rafId)
    rafId = null
    vert = { vel: 0, frac: 0, target: null }
    horiz = { vel: 0, frac: 0, target: null }
  }

  return { kick, dispose }
}
