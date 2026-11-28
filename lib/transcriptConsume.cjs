// Copyright (c) 2026 VeilAssist. All rights reserved.
// Snapshot consume — drop segments at or before watermark id, rebuild rolling buffers.

function consumeSegmentsThrough(segments, watermarkId) {
  const cutoff = Number(watermarkId)
  if (!Number.isFinite(cutoff)) {
    return { remaining: Array.isArray(segments) ? [...segments] : [], consumed: 0 }
  }
  const list = Array.isArray(segments) ? segments : []
  const remaining = list.filter((segment) => Number(segment?.id) > cutoff)
  return { remaining, consumed: list.length - remaining.length }
}

/**
 * Drop exactly the segments an Ask used, by id. A watermark ("everything up to id N") is not enough: when a final
 * arrives the matching interim segment is converted in place and keeps its old id, so a sentence that was still
 * interim when the Ask took its snapshot (and therefore was NOT in it) would be thrown away unseen.
 */
function consumeSegmentsByIds(segments, ids) {
  const list = Array.isArray(segments) ? segments : []
  const drop = new Set((ids ? [...ids] : []).map(Number))
  if (!drop.size) return { remaining: [...list], consumed: 0 }
  const remaining = list.filter((segment) => !drop.has(Number(segment?.id)))
  return { remaining, consumed: list.length - remaining.length }
}

function rebuildSpeechBufferFromSegments(segments, { trimFn } = {}) {
  const finalText = (Array.isArray(segments) ? segments : [])
    .filter((segment) => !segment?.interim && !segment?.consumed)
    .map((segment) => String(segment?.text || '').trim())
    .filter(Boolean)
    .join(' ')
    .trim()
  if (typeof trimFn === 'function') return trimFn(finalText)
  return finalText
}

function lastSpeechTimestampFromSegments(segments) {
  return (Array.isArray(segments) ? segments : []).reduce(
    (latest, segment) => Math.max(latest, Number(segment?.updatedAt || segment?.capturedAt || 0)),
    0,
  )
}

module.exports = {
  consumeSegmentsThrough,
  consumeSegmentsByIds,
  rebuildSpeechBufferFromSegments,
  lastSpeechTimestampFromSegments,
}
