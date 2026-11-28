// Copyright (c) 2026 VeilAssist. All rights reserved.
// Feedback for screenshots (Ctrl+H): a small chip that says what just happened, then goes away by itself.
// Pure logic, no React and no Electron, so it can be tested with fake timers.

export const SCREENSHOT_CHIP_MS = 2500
export const SCREENSHOT_CHANNELS = Object.freeze(['screenshot:queued', 'screenshot:error', 'screenshot:queue-cleared'])

/** @returns {number} total queued attachments (screen + phone). */
export function queueAttachmentTotal(payload) {
  const screen = Number(payload?.queueSize)
  const extra = Number(payload?.extraQueueSize)
  const fromParts =
    (Number.isFinite(screen) && screen >= 0 ? Math.floor(screen) : 0) +
    (Number.isFinite(extra) && extra >= 0 ? Math.floor(extra) : 0)
  if (fromParts > 0) return fromParts
  const size = Number(payload?.queueSize)
  if (Number.isFinite(size) && size >= 1) return Math.floor(size)
  const previews = payload?.queuePreviews
  if (Array.isArray(previews) && previews.length > 0) return previews.length
  return 0
}

/** @returns {{ text: string, tone: 'ok' | 'error' } | null} */
export function screenshotChipFor(channel, payload, queuedCount = 0) {
  if (channel === 'screenshot:queued') {
    const selective = !!(payload && payload.selective)
    const noun = selective ? 'Area screenshot' : 'Screenshot'
    return {
      text: queuedCount >= 1 ? `${noun} added (${queuedCount})` : `${noun} added`,
      tone: 'ok',
    }
  }
  // Fixed wording on purpose: an error message from the capture code can hold file paths.
  if (channel === 'screenshot:error') return { text: 'Screenshot failed', tone: 'error' }
  if (channel === 'screenshot:queue-cleared') return { text: 'Screenshots cleared', tone: 'ok' }
  return null
}

/**
 * Subscribes to the three screenshot events and reports the chip to show (or null to hide it).
 *
 * "Cleared" is only worth saying when the user had screenshots waiting: main also announces an empty queue after
 * every finished answer, and a chip after each of those would be noise.
 *
 * @param {{
 *   subscribe: (channel: string, listener: (payload?: any) => void) => (() => void) | void,
 *   onChip: (chip: { id: number, text: string, tone: 'ok' | 'error' } | null) => void,
 *   schedule?: (fn: () => void, ms: number) => unknown,
 *   cancel?: (handle: unknown) => void,
 *   ms?: number,
 * }} opts
 * @returns {() => void} dispose
 */
export function createScreenshotChipController({ subscribe, onChip, schedule = setTimeout, cancel = clearTimeout, ms = SCREENSHOT_CHIP_MS }) {
  let disposed = false
  let timer = null
  let nextId = 1
  let waiting = 0

  const clearTimer = () => {
    if (timer !== null) {
      cancel(timer)
      timer = null
    }
  }

  const waitingTotal = (payload) => {
    const total = queueAttachmentTotal(payload)
    return total > 0 ? total : null
  }

  const show = (channel, payload) => {
    if (disposed) return
    if (channel === 'screenshot:queued') {
      const total = waitingTotal(payload)
      waiting = total != null ? total : waiting + 1
      return
    } else if (channel === 'screenshot:queue-cleared') {
      const hadWaiting = waiting > 0
      waiting = 0
      if (!hadWaiting) return
    }
    const chip = screenshotChipFor(channel, payload, waiting)
    if (!chip) return
    clearTimer()
    onChip({ id: nextId++, ...chip })
    timer = schedule(() => {
      timer = null
      if (!disposed) onChip(null)
    }, ms)
  }

  const unsubscribers = []
  for (const channel of SCREENSHOT_CHANNELS) {
    try {
      const off = subscribe(channel, (payload) => show(channel, payload))
      if (typeof off === 'function') unsubscribers.push(off)
    } catch {
      // a blocked channel only means no chip
    }
  }

  return () => {
    disposed = true
    clearTimer()
    for (const off of unsubscribers) {
      try {
        off()
      } catch {
        // already gone
      }
    }
  }
}
