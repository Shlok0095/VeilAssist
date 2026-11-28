// Copyright (c) 2026 VeilAssist. All rights reserved.
// Screenshots the current answer used (shown while composing and on committed replies).

import React, { memo } from 'react'

export const ScreenshotUsageStrip = memo(function ScreenshotUsageStrip({
  previews = [],
  compact = false,
  /** Natively ask bubble: one large hero shot instead of a strip of small thumbs. */
  hero = false,
  /** Fires when an image finishes decoding — height can jump after paint; parent should re-pin scroll. */
  onLayout,
}) {
  const urls = Array.isArray(previews)
    ? previews.filter((u) => typeof u === 'string' && u.startsWith('data:image'))
    : []
  if (!urls.length) return null

  const shown = hero ? urls.slice(0, 1) : urls

  return (
    <div
      className={`overlay-usage-strip${compact ? ' overlay-usage-strip-compact' : ''}${hero ? ' overlay-usage-strip-hero' : ''}`}
      aria-label={`Answer used ${urls.length} screenshot${urls.length === 1 ? '' : 's'}`}
    >
      {shown.map((src, idx) => (
        <span key={`${idx}-${src.slice(0, 28)}`} className={`overlay-usage-thumb${hero ? ' overlay-usage-thumb-hero' : ''}`}>
          <img
            src={src}
            alt=""
            draggable={false}
            onLoad={() => onLayout?.()}
          />
        </span>
      ))}
    </div>
  )
})