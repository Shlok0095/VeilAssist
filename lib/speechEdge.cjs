// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * Live turn-taking edges for dual-channel Listen (mic = user, sys = interviewer).
 * Provider-agnostic: works with Parakeet gRPC, Deepgram, local STT, etc.
 */

const CHANNELS = Object.freeze({
  user: 'user',
  interviewer: 'interviewer',
})

const JOINT = Object.freeze({
  neither: 'neither',
  user_speaking: 'user_speaking',
  interviewer_speaking: 'interviewer_speaking',
  both: 'both',
})

function mapCaptureChannel(channel) {
  const ch = String(channel || '').toLowerCase()
  if (ch === 'mic' || ch === 'user' || ch === 'me') return CHANNELS.user
  if (ch === 'sys' || ch === 'system' || ch === 'interviewer' || ch === 'other' || ch === 'participant') {
    return CHANNELS.interviewer
  }
  return null
}

/**
 * @param {object|null|undefined} raw
 * @returns {{ channel: 'user'|'interviewer', speaking: boolean, joint: string, atMs: number, msSinceOtherEdge: number, userEdgesVadBacked: boolean } | null}
 */
function normalizeSpeechEdge(raw) {
  if (!raw || typeof raw !== 'object') return null
  const channel = mapCaptureChannel(raw.channel) || (raw.channel === CHANNELS.user || raw.channel === CHANNELS.interviewer ? raw.channel : null)
  if (!channel) return null
  const joint =
    raw.joint === JOINT.both ||
    raw.joint === JOINT.user_speaking ||
    raw.joint === JOINT.interviewer_speaking
      ? raw.joint
      : JOINT.neither
  return {
    channel,
    speaking: Boolean(raw.speaking),
    joint,
    atMs: Number.isFinite(raw.atMs) ? Number(raw.atMs) : Date.now(),
    msSinceOtherEdge: Number.isFinite(raw.msSinceOtherEdge) ? Number(raw.msSinceOtherEdge) : -1,
    userEdgesVadBacked: raw.userEdgesVadBacked !== false,
  }
}

function computeJoint(userSpeaking, interviewerSpeaking) {
  if (userSpeaking && interviewerSpeaking) return JOINT.both
  if (userSpeaking) return JOINT.user_speaking
  if (interviewerSpeaking) return JOINT.interviewer_speaking
  return JOINT.neither
}

/**
 * Tracks mic/sys speaking and emits normalized edges with cross-channel timing.
 */
function createSpeechEdgeTracker({ now = () => Date.now() } = {}) {
  let userSpeaking = false
  let interviewerSpeaking = false
  let lastUserEdgeAt = 0
  let lastInterviewerEdgeAt = 0
  let lastEmitted = null

  function snapshot(channel, speaking, atMs) {
    const otherAt = channel === CHANNELS.user ? lastInterviewerEdgeAt : lastUserEdgeAt
    const msSinceOtherEdge = otherAt > 0 ? Math.max(0, atMs - otherAt) : -1
    return normalizeSpeechEdge({
      channel,
      speaking,
      joint: computeJoint(userSpeaking, interviewerSpeaking),
      atMs,
      msSinceOtherEdge,
      userEdgesVadBacked: true,
    })
  }

  /**
   * @param {'mic'|'sys'|'user'|'interviewer'} channel
   * @param {boolean} speaking
   * @param {number} [atMs]
   * @returns {ReturnType<typeof normalizeSpeechEdge>|null} edge when state changed, else null
   */
  function noteSpeaking(channel, speaking, atMs = now()) {
    const mapped = mapCaptureChannel(channel)
    if (!mapped) return null
    const next = Boolean(speaking)
    const prev = mapped === CHANNELS.user ? userSpeaking : interviewerSpeaking
    if (prev === next) {
      return snapshot(mapped, next, atMs)
    }
    if (mapped === CHANNELS.user) {
      userSpeaking = next
      lastUserEdgeAt = atMs
    } else {
      interviewerSpeaking = next
      lastInterviewerEdgeAt = atMs
    }
    const edge = snapshot(mapped, next, atMs)
    lastEmitted = edge
    return edge
  }

  function getState() {
    const atMs = now()
    return {
      userSpeaking,
      interviewerSpeaking,
      joint: computeJoint(userSpeaking, interviewerSpeaking),
      lastUserEdgeAt,
      lastInterviewerEdgeAt,
      lastEdge: lastEmitted,
      /** True when the other side spoke recently — useful for interviewer follow-up bias. */
      otherSpokeRecently(ms = 8000) {
        const otherAt = interviewerSpeaking || lastInterviewerEdgeAt >= lastUserEdgeAt
          ? lastInterviewerEdgeAt
          : lastUserEdgeAt
        return otherAt > 0 && atMs - otherAt <= ms
      },
      interviewerSpokeWithin(ms = 8000) {
        return lastInterviewerEdgeAt > 0 && atMs - lastInterviewerEdgeAt <= ms
      },
    }
  }

  function reset() {
    userSpeaking = false
    interviewerSpeaking = false
    lastUserEdgeAt = 0
    lastInterviewerEdgeAt = 0
    lastEmitted = null
  }

  return {
    noteSpeaking,
    getState,
    reset,
    normalize: normalizeSpeechEdge,
  }
}

module.exports = {
  CHANNELS,
  JOINT,
  mapCaptureChannel,
  normalizeSpeechEdge,
  computeJoint,
  createSpeechEdgeTracker,
}
