// Copyright (c) 2026 ShadowAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.

/** In-memory session buffers only — never persisted to disk or electron-store. */
const MAX_TRANSCRIPT_SEGMENTS = 15
const INACTIVITY_MS = 45 * 60 * 1000

let transcriptSegments = []
let lastActivity = Date.now()
let lastTranscriptAt = 0
/** When the newest segment ARRIVED (capture time is the segment's start, which is old by the time a long sentence finalizes). */
let lastReceivedAt = 0
let inactivityTimer = null

function touch() {
  lastActivity = Date.now()
}

function appendTranscriptSegment(text, at = Date.now()) {
  const t = (text || '').trim()
  if (!t) return
  touch()
  const stamp = Number.isFinite(Number(at)) ? Number(at) : Date.now()
  lastTranscriptAt = stamp
  const receivedAt = Date.now()
  lastReceivedAt = receivedAt
  transcriptSegments.push({ text: t, at: stamp, receivedAt })
  if (transcriptSegments.length > MAX_TRANSCRIPT_SEGMENTS) {
    transcriptSegments = transcriptSegments.slice(-MAX_TRANSCRIPT_SEGMENTS)
  }
}

function getTranscriptText() {
  return transcriptSegments.map((segment) => segment.text).join(' ').trim()
}

/** Latest labeled transcript lines for Auto Answer judge context (newest last). */
function getTranscriptSegments(limit = 24) {
  const n = Math.max(1, Math.min(60, Number(limit) || 24))
  return transcriptSegments.slice(-n).map((segment) => ({
    text: String(segment.text || ''),
    at: segment.at,
  }))
}

/** For Ask AI: omit stale speech so screen-only context can drive answers after silence. */
function getTranscriptIfRecent(maxAgeMs) {
  if (!transcriptSegments.length) return ''
  // Freshness is when the speech ARRIVED, not when its segment began: a 6 s question finalizes 6 s after it started.
  if (Date.now() - lastReceivedAt > maxAgeMs) return ''
  return transcriptSegments.map((segment) => segment.text).join(' ').trim()
}

function clearTranscript() {
  transcriptSegments = []
  lastTranscriptAt = 0
  lastReceivedAt = 0
}

/** Clear only entries included in an Ask snapshot; preserve speech captured afterward. */
function clearTranscriptThrough(cutoffAt) {
  const cutoff = Number(cutoffAt)
  if (!Number.isFinite(cutoff)) {
    clearTranscript()
    return
  }
  // By ARRIVAL: a final that reached us after the snapshot (a long sentence, a slow provider) was never in it,
  // even though it began speaking before the cutoff. Capture time alone would delete it unseen.
  transcriptSegments = transcriptSegments.filter((segment) => (segment.receivedAt ?? segment.at) > cutoff)
  lastTranscriptAt = transcriptSegments.length
    ? transcriptSegments[transcriptSegments.length - 1].at
    : 0
  lastReceivedAt = transcriptSegments.length
    ? transcriptSegments[transcriptSegments.length - 1].receivedAt ?? lastTranscriptAt
    : 0
}

function wipe() {
  clearTranscript()
  lastActivity = Date.now()
}

function startInactivityWatcher(onTimeout) {
  stopInactivityWatcher()
  inactivityTimer = setInterval(() => {
    if (Date.now() - lastActivity >= INACTIVITY_MS) {
      wipe()
      if (typeof onTimeout === 'function') onTimeout()
      lastActivity = Date.now()
    }
  }, 60 * 1000)
}

function stopInactivityWatcher() {
  if (inactivityTimer) {
    clearInterval(inactivityTimer)
    inactivityTimer = null
  }
}

/** Clear timers and buffers — call before app.quit() for clean shutdown. */
function shutdown() {
  stopInactivityWatcher()
  wipe()
}

module.exports = {
  appendTranscriptSegment,
  getTranscriptText,
  getTranscriptSegments,
  getTranscriptIfRecent,
  clearTranscript,
  clearTranscriptThrough,
  wipe,
  touch,
  startInactivityWatcher,
  stopInactivityWatcher,
  shutdown,
  INACTIVITY_MS,
}
