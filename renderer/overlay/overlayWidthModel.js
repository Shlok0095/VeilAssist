// Copyright (c) 2026 VeilAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.
//
// The overlay has two widths: the one it rests at (the width set in Settings or dragged) and a wider one it opens to
// when there is code to read, or when the reader presses the width button. Pure rules, no DOM and no timers of its
// own, so each can be tested on its own.
//
//   - The wide width is the resting width stretched by the same ratio Natively uses (614 -> 732), never past the
//     largest overlay.
//   - A press of the width button pins the width it picked. While it is pinned, code does not move the width.
//   - Without a pin, code in view widens the overlay and no code in view narrows it, after the state has held for a
//     moment, so scrolling past a block does not make it flutter.
//   - A code fence starting to stream widens it at once, and holds it until the real block is on screen.
//   - "Keep overlay size" (on by default): the width stays through the next answers, whatever the code does. Off: the
//     pin is let go at the next answer and the overlay narrows again when no code is in view.
//   - A new meeting, or a cleared chat, starts from the resting width.

// Shared with the main process (it sizes the overlay's window from the same numbers): lib/overlayGeometry.cjs.
export { WIDE_RATIO, MAX_OVERLAY_WIDTH, MIN_WIDEN_PX, wideWidthFor, canWiden } from '../../lib/overlayGeometry.js'

/** A code block must hold its new state this long before the width follows (Natively STABILITY_MS). */
export const CODE_STABILITY_MS = 120

/** How long the panel takes to animate between its two widths (the CSS transition on the panel). */
export const WIDTH_TWEEN_MS = 220

/** Which icon the button shows: past the midpoint of the two widths counts as wide, mid-move included. */
export function isWideWidth(currentWidth, restWidth, wideWidth) {
  if (!(wideWidth > restWidth)) return false
  return currentWidth >= (restWidth + wideWidth) / 2
}

/** Ease-out for the width move. */
export function easeWidth(t) {
  const x = Math.min(1, Math.max(0, t))
  return 1 - (1 - x) ** 3
}

/** One frame of a width move. */
export function widthAt(from, to, elapsedMs, durationMs = WIDTH_TWEEN_MS) {
  if (!(durationMs > 0)) return to
  return Math.round(from + (to - from) * easeWidth(elapsedMs / durationMs))
}

/** Does this streamed text contain an opening code fence? */
export function hasOpeningCodeFence(text) {
  return /(^|\n)[ \t]*(```|~~~)/.test(String(text ?? ''))
}

/**
 * The decisions, with the timer injected. `onTarget('rest' | 'wide')` is called when the width should move.
 *
 * @param {object} p
 * @param {(target: 'rest' | 'wide') => void} p.onTarget
 * @param {() => boolean} [p.keepSize]   "Keep overlay size"
 * @param {(fn: () => void, ms: number) => unknown} [p.setTimer]
 * @param {(id: unknown) => void} [p.clearTimer]
 */
export function createWidthController({
  onTarget,
  keepSize = () => true,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
} = {}) {
  let target = 'rest'
  let manual = null
  let eagerHold = false
  let pending = null
  let timer = null

  const cancelPending = () => {
    pending = null
    if (timer != null) {
      clearTimer(timer)
      timer = null
    }
  }
  const move = (next) => {
    if (next === target) return
    target = next
    onTarget?.(next)
  }

  return {
    target: () => target,
    pinned: () => manual,
    /** The width button. `currentIsWide` is what the reader sees now, which may be mid-move. */
    toggle(currentIsWide) {
      cancelPending()
      const next = currentIsWide ? 'rest' : 'wide'
      manual = next
      // Always report, even when it equals `target`: the reader asked, and a move may be half done.
      target = next
      onTarget?.(next)
    },
    /** Code in the visible part of the answer changed. `hasCodeElements` is whether any block exists at all. */
    codeVisibility({ visible, hasCodeElements }) {
      if (manual !== null) return
      if (hasCodeElements) eagerHold = false
      const want = eagerHold && !visible ? true : Boolean(visible)
      if (want === (target === 'wide')) {
        cancelPending()
        return
      }
      if (pending === want) return
      pending = want
      if (timer != null) clearTimer(timer)
      timer = setTimer(() => {
        timer = null
        const next = pending
        pending = null
        if (next === null) return
        if (next === (target === 'wide')) return
        if (next === false && keepSize()) return
        move(next ? 'wide' : 'rest')
      }, CODE_STABILITY_MS)
    },
    /** A code fence just started streaming. */
    eagerExpand() {
      eagerHold = true
      if (manual === null && target !== 'wide') {
        cancelPending()
        move('wide')
      }
    },
    /** A new answer started. A pin only lasts for the answer it was set on, unless the size is kept. */
    streamStart() {
      if (manual !== null && !keepSize()) manual = null
      eagerHold = false
    },
    /** The reader dragged the window to a width: that is the resting width now, and it is theirs. */
    adoptDragged() {
      cancelPending()
      eagerHold = false
      target = 'rest'
      manual = 'rest'
    },
    /** A new meeting, a cleared chat, or a new width from Settings. */
    reset({ silent = false } = {}) {
      cancelPending()
      manual = null
      eagerHold = false
      if (silent) {
        target = 'rest'
        return
      }
      move('rest')
    },
    dispose: cancelPending,
  }
}
