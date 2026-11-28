// Copyright (c) 2026 VeilAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.
//
// How the overlay conversation flows, as pure functions (no DOM, no React) so each rule can be tested on its own.
//
//   - Every press leaves a question card behind it, so an answer never appears without a question above it.
//   - A press that is refused (the same action is still running) says so with one quiet line instead of doing nothing.
//   - An ask that produced nothing leaves one quiet note, not an empty answer and not an error.
//   - A typed question may be sent while an answer streams: it replaces that answer.
//   - The thread follows the newest text, until the reader scrolls up; then it holds still and offers "Jump to latest".

/** Question-card text for presses that carry no typed text. */
export const QUICK_ACTION_LABELS = Object.freeze({
  what_to_answer: 'What should I say?',
  clarify: 'Clarify',
  recap: 'Recap',
  follow_up: 'Follow-up questions',
  speak: 'What should I say?',
  screen: 'What should I say?',
})

/** The one quiet line shown when a press is refused because the same thing is still being answered. */
export const CHAT_HINTS = Object.freeze({
  ask: 'Still finishing the previous answer…',
})

/** Quiet notes about an answer (drawn at footnote size, never as the answer itself). */
export const CHAT_NOTES = Object.freeze({
  stopped: 'Stopped before it finished',
  superseded: 'Replaced by your next question',
  noneYet: 'No answer yet. Wait a few seconds after speech, then try again.',
})

/** How long the same typed text counts as a double press. */
export const SUBMIT_DEDUPE_MS = 5000

/** Typed text compared without case-insensitive tricks: only surrounding and repeated whitespace is ignored. */
export function normalizeSubmitText(text) {
  return String(text ?? '')
    .trim()
    .replace(/\s+/g, ' ')
}

/** True when the same text was sent a moment ago (a double Enter, a double click on Send). */
export function shouldDedupeTypedSubmit({ text, lastText, lastAtMs, nowMs, windowMs = SUBMIT_DEDUPE_MS }) {
  const norm = normalizeSubmitText(text)
  if (!norm) return false
  if (lastText == null || lastAtMs == null) return false
  if (nowMs - lastAtMs > windowMs) return false
  return normalizeSubmitText(lastText) === norm
}

// ---------------------------------------------------------------------------------------------------------------
// Messages

/** The quiet "still working" line, once however many times the key is pressed. */
export function withHint(messages, key, makeId) {
  const list = Array.isArray(messages) ? messages : []
  if (list.some((m) => m.hint === key)) return list
  return [...list, { role: 'hint', hint: key, text: CHAT_HINTS[key] || '', id: makeId() }]
}

/** The hint leaves with the answer it was waiting on. */
export function withoutHints(messages) {
  const list = Array.isArray(messages) ? messages : []
  return list.some((m) => m.role === 'hint') ? list.filter((m) => m.role !== 'hint') : list
}

/** A quiet note as its own row (no answer to attach it to). */
export function withNote(messages, kind, makeId, extra = {}) {
  const list = Array.isArray(messages) ? messages : []
  return [...list, { role: 'note', noteKind: kind, text: CHAT_NOTES[kind] || '', id: makeId(), ...extra }]
}

/** Does this list end with a question card that no answer has followed yet? */
export function endsWithOpenQuestion(messages) {
  const list = Array.isArray(messages) ? messages : []
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i]
    if (m.role === 'hint') continue
    return m.role === 'user' || m.role === 'heard'
  }
  return false
}

/**
 * Should this ask put a question card in the thread before the answer?
 * Typed text and chips already do (their own text is the card). A skill without text does too. What is left is the
 * press with nothing typed: it reads the screen, or what was just heard. A heard question draws its own card when the
 * answer starts, so a card is added only when there is nothing heard or a screenshot is going out with it.
 */
export function needsLabelCard({ hasText, hasSkill, isAuto, hasSpeech, hasQueuedShots }) {
  if (hasText || hasSkill || isAuto) return false
  if (hasQueuedShots) return true
  return !hasSpeech
}

/** Main's "nothing to answer" replies are not failures: nothing was asked yet, so they read as a quiet note. */
export function isNothingToAnswerMessage(message) {
  return /^Nothing to (answer|analyse) yet/i.test(String(message ?? '').trim())
}

// ---------------------------------------------------------------------------------------------------------------
// Following the newest text

export const REARM_DISTANCE_PX = 28

/** A scroll event: did the reader move up (stop following) or back down to the end (follow again)? */
export function decideScrollInterrupt({
  delta,
  distanceFromBottom,
  alreadySuppressed,
  transitionInFlight = false,
  viewportResized = false,
  rearmDistancePx = REARM_DISTANCE_PX,
}) {
  // Going up is the reader — unless the viewport itself just changed height, in which case the browser clamped
  // scrollTop by itself and that is not a gesture.
  if (delta < 0 && !alreadySuppressed && !viewportResized) return 'arm'
  // Coming back needs both direction (down) and nearness, so a small upward nudge cannot undo itself.
  if (delta > 0 && distanceFromBottom <= rearmDistancePx && !transitionInFlight) return 're-arm'
  return 'none'
}

/** A wheel tick that means "let me read above": upward, mostly vertical, with something above to see. */
export function shouldArmFromWheel({ deltaX = 0, deltaY, scrollTop, scrollHeight, clientHeight }) {
  if (!(deltaY < 0)) return false
  if (Math.abs(deltaX) > Math.abs(deltaY)) return false
  if (scrollHeight - clientHeight <= 1) return false
  return scrollTop > 0
}

/** scrollTop sits above where our own last write left it: someone else moved it. */
export function detectExternalUpwardScroll({ scrollTop, lastScrollTop, maxScroll, tolerancePx = 2, viewportResized = false }) {
  if (viewportResized) return false
  return scrollTop < Math.min(lastScrollTop, maxScroll) - tolerancePx
}

/** There is content above the viewport (Natively canScrollUp — used before arming a keyboard kick). */
export function canScrollUp({ scrollTop, tolerancePx = 1 } = {}) {
  return Number(scrollTop) > tolerancePx
}

/** Natively scrollToLatest settle delay after the first pin (layout catch-up). */
export const SCROLL_TO_LATEST_SETTLE_MS = 50

/**
 * What the thread does when its messages (or the press counter) change.
 *   'reset'     the thread was cleared
 *   'to-latest' a press that starts an answer on purpose (send, quick action, hotkey): sit at the newest text again
 *   'content'   anything else, including an auto answer nobody asked for: follow only if still following
 */
export function decideMessagesFollow({ messageCount, pressChanged }) {
  if (!(messageCount > 0)) return 'reset'
  return pressChanged ? 'to-latest' : 'content'
}

/**
 * The follow state of one scroll container. It writes scrollTop only while following, notices the reader leaving, and
 * says when the way back ("Jump to latest") should be on screen. `host` is anything with the metrics and a setter, so
 * tests can drive it without a DOM.
 *
 *   host.metrics() -> { scrollTop, scrollHeight, clientHeight }
 *   host.setScrollTop(n)
 *   host.onPill(visible)
 *   host.setSpacerHeight?.(px)   // Natively scrollSpacerRef — headroom while suppressed
 *   host.now?.()                 // injectable clock for settle tests (defaults to Date.now)
 *   host.schedule?.(fn, ms)      // injectable timer (defaults to setTimeout)
 *   host.cancel?.(id)            // injectable clearTimeout
 */
export function createFollowController(host) {
  let suppressed = false
  /** Sticky-bottom intent for width/height transitions (Natively wasAtBottomRef). */
  let wasAtBottom = true
  let lastTop = 0
  let lastClientHeight = null
  /** clientHeight when first armed — baseline for the headroom spacer. */
  let clientHeightAtInterrupt = 0
  let pill = false
  let settleTimer = null

  const now = () => (typeof host.now === 'function' ? host.now() : Date.now())
  const schedule = (fn, ms) => (typeof host.schedule === 'function' ? host.schedule(fn, ms) : setTimeout(fn, ms))
  const cancel = (id) => {
    if (id == null) return
    if (typeof host.cancel === 'function') host.cancel(id)
    else clearTimeout(id)
  }

  const setPill = (visible) => {
    if (pill === visible) return
    pill = visible
    host.onPill?.(visible)
  }
  const maxScroll = (m) => Math.max(0, m.scrollHeight - m.clientHeight)
  const viewportResized = (m) => {
    const resized = lastClientHeight !== null && m.clientHeight !== lastClientHeight
    lastClientHeight = m.clientHeight
    return resized
  }
  const writeBottom = () => {
    const m = host.metrics()
    host.setScrollTop(maxScroll(m))
    lastTop = host.metrics().scrollTop
    wasAtBottom = true
  }
  const clearSettle = () => {
    if (settleTimer != null) {
      cancel(settleTimer)
      settleTimer = null
    }
  }

  const arm = (streaming) => {
    const already = suppressed
    suppressed = true
    wasAtBottom = false
    // Snapshot once per gesture (Natively clientHeightAtInterruptRef).
    if (!already) clientHeightAtInterrupt = host.metrics().clientHeight
    // The pill promises live text the reader is not seeing; with nothing streaming there is none yet.
    if (streaming) setPill(true)
  }
  const resume = () => {
    suppressed = false
    wasAtBottom = true
    setPill(false)
    clientHeightAtInterrupt = 0
    host.setSpacerHeight?.(0)
  }

  /** Grow the trailing spacer so a taller viewport cannot clamp a held reader's scrollTop (Natively reserveScrollHeadroom). */
  const reserveHeadroomIfNeeded = () => {
    if (!suppressed || typeof host.setSpacerHeight !== 'function') return
    const m = host.metrics()
    const growth = m.clientHeight - clientHeightAtInterrupt
    host.setSpacerHeight(growth > 0 ? growth : 0)
  }

  const api = {
    isFollowing: () => !suppressed,
    pillVisible: () => pill,
    wasAtBottom: () => wasAtBottom,
    /** The reader (or a key) scrolled up. */
    arm,
    /** Control goes back to following: a send, a press, the pill, reaching the end by hand. */
    resume,
    /**
     * Resume and sit at the end now (a new question was sent).
     * Natively scrollToLatest: pin immediately, then settle again after SCROLL_TO_LATEST_SETTLE_MS for layout catch-up.
     */
    toLatest() {
      resume()
      writeBottom()
      clearSettle()
      settleTimer = schedule(() => {
        settleTimer = null
        if (!suppressed) writeBottom()
      }, SCROLL_TO_LATEST_SETTLE_MS)
    },
    /**
     * Re-pin while following during a width/height transition frame (Natively pinScrollBottomIfNeeded).
     * No-op when the reader has scrolled away.
     */
    pinBottomIfNeeded() {
      if (!wasAtBottom || suppressed) return false
      writeBottom()
      return true
    },
    reserveHeadroomIfNeeded,
    /** A wheel tick over the thread. */
    wheel(deltaY, deltaX, { streaming = false, transitionInFlight = false } = {}) {
      const m = host.metrics()
      if (deltaY < 0) {
        if (shouldArmFromWheel({ deltaX, deltaY, ...m })) arm(streaming)
        return
      }
      if (deltaY > 0 && maxScroll(m) - m.scrollTop <= REARM_DISTANCE_PX && !transitionInFlight) resume()
    },
    /** A scroll event (covers scrollbar drags and keyboard scrolling, which fire no wheel events). */
    scrolled({ streaming = false, transitionInFlight = false } = {}) {
      const m = host.metrics()
      const delta = m.scrollTop - lastTop
      lastTop = m.scrollTop
      const decision = decideScrollInterrupt({
        delta,
        distanceFromBottom: maxScroll(m) - m.scrollTop,
        alreadySuppressed: suppressed,
        transitionInFlight,
        viewportResized: viewportResized(m),
      })
      if (decision === 'arm') arm(streaming)
      else if (decision === 're-arm') resume()
    },
    /** The content changed (a token, a new row). Follow it, or leave the reader where they are. */
    contentChanged({ streaming = false } = {}) {
      const m = host.metrics()
      if (
        !suppressed &&
        detectExternalUpwardScroll({
          scrollTop: m.scrollTop,
          lastScrollTop: lastTop,
          maxScroll: maxScroll(m),
          viewportResized: viewportResized(m),
        })
      ) {
        arm(streaming)
      }
      if (suppressed) {
        // Something arrived while the reader is elsewhere: leave the view alone, grow headroom, put the way back on screen.
        reserveHeadroomIfNeeded()
        setPill(true)
        return false
      }
      writeBottom()
      return true
    },
    /**
     * Per-paint follow (Natively followStreamBottom): same rules as contentChanged; named for the streaming ticker.
     */
    followStreamBottom(opts) {
      return api.contentChanged(opts)
    },
    /**
     * Any layout change (viewport or content size): pin if following, else grow headroom.
     * Covers width tweens that grow scrollHeight without changing clientHeight.
     */
    layoutChanged({ streaming = false } = {}) {
      if (suppressed) {
        reserveHeadroomIfNeeded()
        setPill(!!streaming || pill)
        return false
      }
      if (!wasAtBottom) return false
      writeBottom()
      return true
    },
    /** Reset (a cleared thread). */
    reset() {
      clearSettle()
      suppressed = false
      wasAtBottom = true
      lastTop = 0
      lastClientHeight = null
      clientHeightAtInterrupt = 0
      host.setSpacerHeight?.(0)
      setPill(false)
    },
  }
  return api
}
