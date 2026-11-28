// Copyright (c) 2026 VeilAssist. All rights reserved.
// Connector brand marks — inline SVG strings.

import React from 'react'
import { CONNECTOR_BRAND_MARKS } from './connectorBrandMarks'

/**
 * @param {{ id: string, name?: string, size?: number }} props
 */
export function ConnectorIcon({ id, name = '', size = 20 }) {
  const meta = CONNECTOR_BRAND_MARKS[id]
  if (!meta) {
    return (
      <span className="connector-tile connector-tile-fallback" aria-hidden="true">
        {String(name || '?').charAt(0).toUpperCase()}
      </span>
    )
  }
  return (
    <span
      className={`connector-tile connector-tile-brand connector-tile-${meta.tile} connector-tile-${id}`}
      aria-hidden="true"
      style={{ width: size + 16, height: size + 16 }}
    >
      <span
        className="connector-brand-svg"
        style={{ width: size, height: size }}
        dangerouslySetInnerHTML={{ __html: meta.svg }}
      />
    </span>
  )
}

/** Ids that have a real brand mark (for tests). */
export const CONNECTOR_ICON_IDS = Object.keys(CONNECTOR_BRAND_MARKS)
