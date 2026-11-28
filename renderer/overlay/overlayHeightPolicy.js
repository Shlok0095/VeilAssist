// Overlay height policy. Pure functions, ported from Natively 3.2.1 (NativelyInterface-*.js) so the panel expands the
// same way: the visible panel owns its height and animates, while the OS window leads it.
//
//   discrete change (new message, attachment, answer lands)  -> 300 ms ease-out tween, window grows AHEAD of the panel
//   streaming text                                            -> panel snaps with the text, window commits in 96 px steps
//   user drags a resize handle                                -> panel snaps with the drag
//
// Natively source names: yh = planHeightChange, th = planStreamCommit, bh = shouldReportDuringTween,
// m2 = screenHeightCap, FY (Cu) = scrollLimits, wh = tween (300 ms, cubic-bezier .22 1 .36 1).

/** Answer scroller never grows past this (Natively CY expanded maxHeight). It scrolls inside beyond it. */
export const SCROLL_MAX_PX = 560
/** Tween length for a discrete height change (Natively Vl). */
export const HEIGHT_TWEEN_MS = 300
/** Window reports stay suppressed this long after a tween ends (Natively Rl). */
export const SETTLE_MS = 320
/** Window runs this far ahead of streaming text (Natively Hr). */
export const STREAM_BUFFER_PX = 96
/** Streaming settles to the exact height this long after the last growth (Natively 400). */
export const STREAM_SETTLE_MS = 400
/** Throttle for window reports while a shrink tween runs (Natively bh intervalMs). */
export const REPORT_INTERVAL_MS = 33
/** The ack the window gets before a growth tween starts (Natively setTimeout 80). */
export const GROW_ACK_MS = 80
/** Share of the screen's available height the overlay may use, minus a safety margin (Natively m2). */
export const HEIGHT_BUDGET_RATIO = 0.9
export const SAFETY_MARGIN_PX = 8
export const MIN_SCROLL_PX = 120
export const TWEEN_EASE = [0.22, 1, 0.36, 1]

/** Natively m2: the tallest the scroller may be on this screen, given the chrome around it. */
export function screenHeightCap({
  availHeight,
  chromeHeight,
  budgetRatio = HEIGHT_BUDGET_RATIO,
  safetyMargin = SAFETY_MARGIN_PX,
  minScroll = MIN_SCROLL_PX,
}) {
  if (!Number.isFinite(availHeight) || availHeight <= 0 || !Number.isFinite(chromeHeight) || chromeHeight < 0) {
    return Infinity
  }
  const room = Math.floor(availHeight * budgetRatio) - safetyMargin
  return Math.max(room - chromeHeight, minScroll)
}

/** Natively Bq: the pinned height itself is capped at 90 % of the screen (never above 2560). */
function pinnedCeilingPx(availHeight) {
  if (!Number.isFinite(availHeight) || availHeight <= 0) return 2560
  return Math.min(Math.max(Math.floor(availHeight * HEIGHT_BUDGET_RATIO), 216), 2560)
}

/**
 * Natively FY/Cu + Gc/Kc: the scroller's max-height and min-height.
 * - nothing pinned: grows with its content up to min(560, screen cap), min 0.
 * - pinned as a CEILING (a bottom-edge drag): fixed at pinned - chrome.
 * - pinned as a FLOOR (after the next answer starts): at least pinned - chrome, still grows to the screen cap.
 */
export function scrollLimits({ pinnedHeight, pinIsCeiling, chromeHeight, availHeight, maxScroll = SCROLL_MAX_PX }) {
  const cap = Math.min(maxScroll, screenHeightCap({ availHeight, chromeHeight }))
  const none = { maxHeight: cap, minHeight: 0, ceiling: false }
  if (!Number.isFinite(pinnedHeight) || pinnedHeight === null || pinnedHeight <= 0) return none
  if (!Number.isFinite(chromeHeight) || chromeHeight < 0) return none
  const pinned = Math.min(Math.round(pinnedHeight), pinnedCeilingPx(availHeight))
  const room = Math.max(0, pinned - Math.ceil(chromeHeight))
  if (pinIsCeiling) return { maxHeight: room, minHeight: room, ceiling: true }
  return { maxHeight: Math.max(cap, room), minHeight: room, ceiling: false }
}

/** Natively yh: what to do when the scroller's height changes. */
export function planHeightChange({ from, to, streamingWithText, resizing, reducedMotion }) {
  const height = Math.max(0, Math.round(to))
  if (from === null || from === undefined) return { action: 'snap', height, reason: 'first-measure' }
  if (Math.abs(height - from) <= 1) return { action: 'none', height: from, reason: 'noise' }
  if (resizing) return { action: 'snap', height, reason: 'resize-drag' }
  if (streamingWithText) return { action: 'snap', height, reason: 'streaming' }
  if (reducedMotion) return { action: 'snap', height, reason: 'reduced-motion' }
  return { action: 'tween', height, reason: 'discrete' }
}

/**
 * Natively th: window height while an answer streams. Text grows the window in 96 px steps ahead of the text, so the
 * panel never waits on an OS resize. Before any text arrives the window follows the panel exactly.
 */
export function planStreamCommit({ streamId, lastStreamId, committedHeight, measuredHeight, hasText, bufferPx = STREAM_BUFFER_PX }) {
  const none = { action: 'none', height: committedHeight, nextStreamId: lastStreamId, nextCommittedHeight: committedHeight }
  if (!(measuredHeight > 0)) return none
  if (!hasText) return { ...none, action: 'exact', height: measuredHeight }
  if (streamId !== lastStreamId) {
    const height = measuredHeight + bufferPx
    return { action: 'commit', height, nextStreamId: streamId, nextCommittedHeight: height }
  }
  if (measuredHeight <= committedHeight) return none
  const height = measuredHeight + bufferPx
  return { action: 'commit', height, nextStreamId: streamId, nextCommittedHeight: height }
}

/** Natively bh: report a changed height to the window, at most every 33 ms. */
export function shouldReportDuringTween({ now, lastReportAt, lastReported, height, intervalMs = REPORT_INTERVAL_MS }) {
  if (!(height > 0) || Math.round(height) === lastReported) return false
  return now - lastReportAt >= intervalMs
}

/** The window is never shorter than a pinned height, and carries 1 px so the panel's bottom radius is not clipped. */
export function windowHeightFor({ stackHeight, pinnedHeight }) {
  const natural = Math.ceil(stackHeight) + 1
  if (Number.isFinite(pinnedHeight) && pinnedHeight > 0) return Math.max(Math.round(pinnedHeight), natural)
  return natural
}

/** Standard cubic-bezier easing (same solver as CSS). */
export function cubicBezier(x1, y1, x2, y2) {
  const cx = 3 * x1
  const bx = 3 * (x2 - x1) - cx
  const ax = 1 - cx - bx
  const cy = 3 * y1
  const by = 3 * (y2 - y1) - cy
  const ay = 1 - cy - by
  const sampleX = (t) => ((ax * t + bx) * t + cx) * t
  const sampleY = (t) => ((ay * t + by) * t + cy) * t
  const slopeX = (t) => (3 * ax * t + 2 * bx) * t + cx
  return (x) => {
    if (x <= 0) return 0
    if (x >= 1) return 1
    let t = x
    for (let i = 0; i < 8; i += 1) {
      const err = sampleX(t) - x
      if (Math.abs(err) < 1e-5) return sampleY(t)
      const slope = slopeX(t)
      if (Math.abs(slope) < 1e-6) break
      t -= err / slope
    }
    let lo = 0
    let hi = 1
    t = x
    while (lo < hi) {
      const v = sampleX(t)
      if (Math.abs(v - x) < 1e-5) break
      if (x > v) lo = t
      else hi = t
      const next = (hi - lo) / 2 + lo
      if (next === t) break
      t = next
    }
    return sampleY(t)
  }
}

export const easeHeight = cubicBezier(...TWEEN_EASE)
