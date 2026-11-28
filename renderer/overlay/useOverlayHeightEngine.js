// Overlay expansion engine — the mechanism Natively uses (NativelyInterface-*.js: Oo / Oe / ze / Zc / je).
//
// The visible panel owns its height; the OS window only has to be at least as tall. A `viewport box` wraps the answer
// scroller and carries an explicit, animated height. The scroller itself is as tall as its content, up to a cap.
//
//   scroller resizes  -> planHeightChange: tween (discrete) | snap (streaming, drag, first measure) | none
//   tween, growing    -> window is resized to the FINAL height first, then the box eases up inside it
//   tween, shrinking  -> the box eases down; the window follows, throttled to 33 ms
//   streaming         -> box snaps with the text; window commits in 96 px steps ahead; settles 400 ms after the end
//   pinned (drag)     -> bottom-edge drag pins a ceiling; the next answer turns it into a floor
//
// Everything below is imperative (refs + style writes) so a token flush never re-renders the overlay.

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { getStreamPreview } from './streamPreviewStore.js'
import {
  GROW_ACK_MS,
  HEIGHT_TWEEN_MS,
  SETTLE_MS,
  STREAM_SETTLE_MS,
  easeHeight,
  planHeightChange,
  planStreamCommit,
  scrollLimits,
  shouldReportDuringTween,
  windowHeightFor,
} from './overlayHeightPolicy.js'

function prefersReducedMotion() {
  try {
    return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  } catch (_) {
    return false
  }
}

/**
 * @param {object} p
 * @param {boolean} p.active            expanded panel is mounted and revealed
 * @param {boolean} p.isThinking        an answer is streaming
 * @param {React.MutableRefObject<boolean>} p.panelResizingRef  a resize handle is being dragged
 * @param {React.RefObject<HTMLElement>} p.stackRef     root of notch + panel (natural height)
 * @param {React.RefObject<HTMLElement>} p.viewportRef  box around the scroller (explicit, animated height)
 * @param {React.RefObject<HTMLElement>} p.scrollRef    the answer scroller
 * @param {(height:number)=>Promise<void>} p.reportWindowHeight  resizes the OS window (resolves when applied)
 * @param {React.MutableRefObject<{height:number}|null>} p.windowBoundsRef
 * @param {React.MutableRefObject<number|null>} p.pinnedHeightRef   user-dragged window height, or null
 * @param {React.MutableRefObject<boolean>} p.pinIsCeilingRef
 * @param {*} p.refitKey                changes whenever the conversation changes
 * @param {React.MutableRefObject<boolean>} [p.keepSizeRef]  Settings > Overlay > Keep overlay size
 */
export function useOverlayHeightEngine({
  active,
  isThinking,
  panelResizingRef,
  stackRef,
  viewportRef,
  scrollRef,
  reportWindowHeight,
  windowBoundsRef,
  pinnedHeightRef,
  pinIsCeilingRef,
  refitKey,
  keepSizeRef,
}) {
  const activeRef = useRef(active)
  activeRef.current = active
  const reportRef = useRef(reportWindowHeight)
  reportRef.current = reportWindowHeight

  const st = useRef({
    vh: null, // committed (target) viewport height — Natively Hn
    tween: null, // rAF handle
    tweenTarget: null, // Natively un
    suppressUntil: 0, // Natively fe
    committed: 0, // Natively cs: window height already committed for the stream
    lastStreamId: null,
    streamId: null,
    streamCounter: 0,
    settleTimer: null,
    scrollRaf: null,
    stackRaf: null,
  }).current

  const stackHeight = () => stackRef.current?.offsetHeight || 0
  const chromeHeight = () => {
    const stack = stackRef.current
    const box = viewportRef.current
    return stack && box ? Math.max(0, stack.offsetHeight - box.offsetHeight) : 0
  }
  const availHeight = () => (typeof window !== 'undefined' ? window.screen?.availHeight ?? 0 : 0)

  /** Natively ze: cap the scroller by the screen and by a pinned height. */
  const applyLimits = useCallback(() => {
    const scroll = scrollRef.current
    if (!scroll) return
    const limits = scrollLimits({
      pinnedHeight: pinnedHeightRef.current,
      pinIsCeiling: pinIsCeilingRef.current,
      chromeHeight: chromeHeight(),
      availHeight: availHeight(),
    })
    scroll.style.maxHeight = Number.isFinite(limits.maxHeight) ? `${Math.round(limits.maxHeight)}px` : ''
    scroll.style.minHeight = limits.minHeight > 0 ? `${Math.round(limits.minHeight)}px` : '0px'
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const afterReport = useCallback(
    (promise) => {
      // Main may have capped the window (screen bottom): a pinned height follows what was actually applied.
      Promise.resolve(promise)
        .then(() => {
          const pinned = pinnedHeightRef.current
          const applied = windowBoundsRef?.current?.height
          if (pinned && applied && applied < pinned - 1) {
            pinnedHeightRef.current = applied
            applyLimits()
          }
        })
        .catch(() => {})
      return promise
    },
    [applyLimits, pinnedHeightRef, windowBoundsRef],
  )

  const report = useCallback(
    (height) => afterReport(reportRef.current(Math.round(height))),
    [afterReport],
  )

  /** Natively Oe: tell the window the exact height (never while a tween, a drag or the settle window is running). */
  const reportExact = useCallback(() => {
    if (!activeRef.current || panelResizingRef.current || Date.now() < st.suppressUntil) return
    const height = stackHeight()
    if (height <= 0) return
    report(windowHeightFor({ stackHeight: height, pinnedHeight: pinnedHeightRef.current }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report])

  const setViewportHeight = (px) => {
    const box = viewportRef.current
    if (!box) return
    const next = Math.max(0, Math.round(px))
    box.style.height = `${next}px`
  }

  const stopTween = () => {
    if (st.tween != null) cancelAnimationFrame(st.tween)
    st.tween = null
    st.tweenTarget = null
  }

  const scheduleSettle = useCallback(() => {
    if (st.settleTimer != null) clearTimeout(st.settleTimer)
    st.settleTimer = window.setTimeout(() => {
      st.settleTimer = null
      if (!activeRef.current || panelResizingRef.current) return
      if (st.streamId !== null || Date.now() < st.suppressUntil) {
        scheduleSettle()
        return
      }
      applyLimits()
      reportExact()
    }, STREAM_SETTLE_MS)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyLimits, reportExact])

  /** Natively Zc: while text streams the window runs 96 px ahead, committed in steps. */
  const commitStreamHeight = useCallback(() => {
    const plan = planStreamCommit({
      streamId: st.streamId,
      lastStreamId: st.lastStreamId,
      committedHeight: st.committed,
      measuredHeight: stackHeight(),
      hasText: getStreamPreview().length > 0,
    })
    st.lastStreamId = plan.nextStreamId
    st.committed = plan.nextCommittedHeight
    if (plan.action === 'none') return
    report(windowHeightFor({ stackHeight: plan.height, pinnedHeight: pinnedHeightRef.current }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report])

  /** Natively Oo: the scroller's height changed — tween, snap or ignore. */
  const onScrollResize = useCallback(() => {
    if (!activeRef.current) return
    applyLimits()
    const scroll = scrollRef.current
    const box = viewportRef.current
    if (!scroll || !box) return
    const to = scroll.offsetHeight
    const streamingWithText = st.streamId !== null && getStreamPreview().length > 0
    const plan = planHeightChange({
      from: st.vh,
      to,
      streamingWithText,
      resizing: panelResizingRef.current === true,
      reducedMotion: prefersReducedMotion(),
    })
    if (plan.action === 'none') return

    if (plan.action === 'snap') {
      const wasAnimating = st.tween != null
      stopTween()
      st.vh = plan.height
      setViewportHeight(plan.height)
      if (wasAnimating && !panelResizingRef.current) {
        // An interrupted tween suppressed the window; hand it the real height now.
        st.suppressUntil = 0
        requestAnimationFrame(() => {
          applyLimits()
          reportExact()
        })
      }
      return
    }

    // tween
    if (st.tweenTarget === plan.height) return
    st.vh = plan.height
    st.tweenTarget = plan.height
    st.suppressUntil = Math.max(st.suppressUntil, Date.now() + HEIGHT_TWEEN_MS + SETTLE_MS)
    const from = box.offsetHeight
    const grow = plan.height > from
    const chrome = chromeHeight()
    let lastAt = 0
    let lastReported = -1
    let retries = 0
    let ahead = null
    if (grow && chrome > 0) {
      // The window leads: it is already the final size while the panel is still easing up.
      lastReported = windowHeightFor({ stackHeight: chrome + plan.height, pinnedHeight: pinnedHeightRef.current })
      lastAt = Date.now()
      ahead = report(lastReported)
    }

    const target = plan.height
    const onFrameUpdate = () => {
      const y = windowHeightFor({ stackHeight: stackHeight(), pinnedHeight: pinnedHeightRef.current })
      if (grow && lastReported > 0 && y <= lastReported) {
        // Window must actually be tall enough before the panel grows into it; re-send a few times if main was slow.
        if (window.innerHeight >= lastReported || retries >= 4) return
        retries += 1
        lastAt = Date.now()
        report(lastReported)
        return
      }
      const now = Date.now()
      if (shouldReportDuringTween({ now, lastReportAt: lastAt, lastReported, height: y })) {
        lastAt = now
        lastReported = Math.round(y)
        report(y)
      }
    }
    const onDone = () => {
      st.tween = null
      st.tweenTarget = null
      st.suppressUntil = 0
      applyLimits()
      const y = stackHeight()
      if (y > 0) report(windowHeightFor({ stackHeight: y, pinnedHeight: pinnedHeightRef.current }))
    }
    const startTween = () => {
      const t0 = performance.now()
      const step = (now) => {
        const p = Math.min(1, (now - t0) / HEIGHT_TWEEN_MS)
        setViewportHeight(from + (target - from) * easeHeight(p))
        onFrameUpdate()
        if (p < 1) st.tween = requestAnimationFrame(step)
        else {
          setViewportHeight(target)
          onDone()
        }
      }
      st.tween = requestAnimationFrame(step)
    }

    if (ahead) {
      let started = false
      const go = () => {
        if (started) return
        started = true
        if (st.tweenTarget === target) startTween()
      }
      ahead.then(go, go)
      window.setTimeout(go, GROW_ACK_MS)
    } else {
      startTween()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyLimits, report, reportExact])

  /** Natively: the whole stack changed (chrome, answer, anything). */
  const onStackResize = useCallback(() => {
    if (!activeRef.current) return
    applyLimits()
    if (panelResizingRef.current || Date.now() < st.suppressUntil) return
    if (st.streamId !== null) {
      commitStreamHeight()
      scheduleSettle()
      return
    }
    reportExact()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyLimits, commitStreamHeight, scheduleSettle, reportExact])

  // Observers live while the panel is shown.
  useLayoutEffect(() => {
    if (!active) {
      stopTween()
      st.vh = null
      st.suppressUntil = 0
      st.committed = 0
      st.lastStreamId = null
      if (st.settleTimer != null) {
        clearTimeout(st.settleTimer)
        st.settleTimer = null
      }
      const box = viewportRef.current
      if (box) box.style.height = ''
      return undefined
    }
    const scroll = scrollRef.current
    const stack = stackRef.current
    if (!scroll || !stack || typeof ResizeObserver === 'undefined') return undefined

    const scheduleScroll = () => {
      if (st.scrollRaf != null) return
      st.scrollRaf = requestAnimationFrame(() => {
        st.scrollRaf = null
        onScrollResize()
      })
    }
    const scheduleStack = () => {
      if (st.stackRaf != null) return
      st.stackRaf = requestAnimationFrame(() => {
        st.stackRaf = null
        onStackResize()
      })
    }
    const scrollObserver = new ResizeObserver(scheduleScroll)
    const stackObserver = new ResizeObserver(scheduleStack)
    scrollObserver.observe(scroll)
    stackObserver.observe(stack)
    // First measure happens now, before paint: limits first, then the viewport box takes the scroller's height.
    applyLimits()
    onScrollResize()
    scheduleStack()

    return () => {
      scrollObserver.disconnect()
      stackObserver.disconnect()
      if (st.scrollRaf != null) cancelAnimationFrame(st.scrollRaf)
      if (st.stackRaf != null) cancelAnimationFrame(st.stackRaf)
      st.scrollRaf = null
      st.stackRaf = null
      stopTween()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  // A conversation change measures again right away (the observers also catch it; this just skips a frame).
  useEffect(() => {
    if (!active) return undefined
    const raf = requestAnimationFrame(() => {
      applyLimits()
      onScrollResize()
    })
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, refitKey])

  // Stream lifecycle: a new answer turns a pinned ceiling into a floor; the end settles to the exact height.
  useEffect(() => {
    if (isThinking) {
      st.streamCounter += 1
      st.streamId = st.streamCounter
      // Keep overlay size (on by default): a height the reader dragged stays the ceiling for the next answers too.
      // Off: the next answer relaxes it to a floor, so it can grow the overlay to show itself.
      if (pinIsCeilingRef.current && keepSizeRef?.current === false) {
        pinIsCeilingRef.current = false
        applyLimits()
      }
      return undefined
    }
    if (st.streamId !== null) {
      st.streamId = null
      scheduleSettle()
    }
    return undefined
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isThinking])

  useEffect(
    () => () => {
      stopTween()
      if (st.settleTimer != null) clearTimeout(st.settleTimer)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  /** A bottom-edge drag pins the height as a ceiling (Natively: pin on drag, floor after the next answer). */
  const pinHeight = useCallback(
    (height) => {
      pinnedHeightRef.current = Math.round(height)
      pinIsCeilingRef.current = true
      applyLimits()
    },
    [applyLimits, pinnedHeightRef, pinIsCeilingRef],
  )

  const clearPin = useCallback(() => {
    pinnedHeightRef.current = null
    pinIsCeilingRef.current = false
    applyLimits()
    reportExact()
  }, [applyLimits, reportExact, pinnedHeightRef, pinIsCeilingRef])

  /** True while a height tween / settle window is open (Natively transitionInFlight for scroll interrupt). */
  const isTransitionInFlight = useCallback(
    () => panelResizingRef.current === true || Date.now() < st.suppressUntil,
    [panelResizingRef, st],
  )

  return { pinHeight, clearPin, refit: onScrollResize, isTransitionInFlight }
}
