// Copyright (c) 2026 VeilAssist. All rights reserved.
// The Maximize / Restore icon of the custom window frames. The window itself is the single source of truth: the icon
// is read when the frame mounts, follows 'window:maximize-changed' from main (double-click on the title strip, Win+Up,
// snap), and takes the value the toggle returns. It never flips a local boolean on a guess.

import { useCallback, useEffect, useState } from 'react'

/**
 * Reads the current state once and then follows changes. Returns an unsubscribe function. Never throws.
 *
 * @param {{ invoke: Function, on: Function } | null} api  window.shadowAPI
 * @param {(maximized: boolean) => void} onChange
 */
export function subscribeWindowMaximized(api, onChange) {
  if (!api) return () => {}
  let alive = true
  let heardEvent = false
  const deliver = (value) => {
    if (alive) onChange(value === true)
  }
  let off = null
  try {
    off = api.on('window:maximize-changed', (value) => {
      heardEvent = true
      deliver(value)
    })
  } catch {
    off = null
  }
  try {
    Promise.resolve(api.invoke('window:is-maximized'))
      .then((value) => {
        // An event that arrived while this was in flight is newer than the answer.
        if (typeof value === 'boolean' && !heardEvent) deliver(value)
      })
      .catch(() => {})
  } catch {
    // the icon simply starts as "Maximize"
  }
  return () => {
    alive = false
    try {
      if (typeof off === 'function') off()
    } catch {
      // already gone
    }
  }
}

/** Ask main to toggle. Resolves to the real state afterwards, or null when main did not say. Never rejects. */
export async function toggleWindowMaximized(api) {
  if (!api) return null
  try {
    const value = await api.invoke('window:maximize-toggle')
    return typeof value === 'boolean' ? value : null
  } catch {
    return null
  }
}

/** [maximized, toggle] for a window frame. */
export function useWindowMaximized(api) {
  const [maximized, setMaximized] = useState(false)
  useEffect(() => subscribeWindowMaximized(api, setMaximized), [api])
  const toggle = useCallback(async () => {
    const value = await toggleWindowMaximized(api)
    if (value !== null) setMaximized(value)
  }, [api])
  return [maximized, toggle]
}
