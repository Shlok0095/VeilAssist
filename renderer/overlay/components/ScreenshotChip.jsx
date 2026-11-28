// Copyright (c) 2026 VeilAssist. All rights reserved.
// Tiny status chip for screenshots (Ctrl+H). The slot is always in the page (so a screen reader announces changes) and
// is positioned over the edge of the answer area, so showing or hiding it never moves anything. It ignores the mouse.

import React, { useEffect, useState } from 'react'
import { createScreenshotChipController } from '../screenshotChip'

/** The markup only: `chip` is { id, text, tone } or null. */
export function ScreenshotChipView({ chip }) {
  return (
    <div className="overlay-shot-chip-slot" role="status" aria-live="polite" aria-atomic="true">
      {chip ? (
        <span key={chip.id} className={`overlay-shot-chip${chip.tone === 'error' ? ' overlay-shot-chip-error' : ''}`}>
          {chip.text}
        </span>
      ) : null}
    </div>
  )
}

export default function ScreenshotChip() {
  const [chip, setChip] = useState(null)
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.shadowAPI : null
    if (!api) return undefined
    return createScreenshotChipController({ subscribe: (channel, listener) => api.on(channel, listener), onChip: setChip })
  }, [])
  return <ScreenshotChipView chip={chip} />
}
