// Copyright (c) 2026 VeilAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.

import React, { forwardRef, memo } from 'react'
import { Maximize2, Minimize2 } from 'lucide-react'

/**
 * The width button: a small round button beside the panel's top-right corner that flips the overlay between its
 * resting width and its wide width. Shown once there is something in the panel.
 *
 * It never takes focus (mousedown is cancelled), so pressing it does not pull the caret out of the question being
 * typed or the focus out of the app underneath.
 */
const WidthToggle = forwardRef(function WidthToggle({ wide, onToggle, style }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      data-overlay-hit=""
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation()
        onToggle()
      }}
      aria-label={wide ? 'Collapse panel width' : 'Expand panel width'}
      aria-pressed={wide}
      title={wide ? 'Collapse' : 'Expand'}
      className="crystal-width-toggle cursor-default"
      style={style}
    >
      {wide ? <Minimize2 size={14} strokeWidth={2} aria-hidden /> : <Maximize2 size={14} strokeWidth={2} aria-hidden />}
    </button>
  )
})

export default memo(WidthToggle)
