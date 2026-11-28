// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * Reconnect policy shared by the streaming STT engines. Same numbers and decisions as Natively's streaming
 * providers (DeepgramStreamingSTT / SonioxStreamingSTT / ElevenLabsStreamingSTT, sttReconnectPolicy):
 *
 *  - exponential backoff 1 s, 2 s, 4 s ... capped at 30 s, at most 10 attempts in a row;
 *  - after the cap the provider reports a `terminal` error instead of retrying forever;
 *  - a connection that stays up 5 s counts as stable and forgives earlier attempts;
 *  - audio that arrives while the socket is down is buffered (500 chunks) and replayed on connect;
 *  - a provider that gave up is revived on resumed audio after a 15 s cool-down.
 */

const RECONNECT_BASE_DELAY_MS = 1000
const RECONNECT_MAX_DELAY_MS = 30000
const RECONNECT_MAX_ATTEMPTS = 10
const STABLE_CONNECTION_MS = 5000
const MAX_BUFFERED_CHUNKS = 500
const DEFAULT_REVIVE_COOLDOWN_MS = 15000

function reconnectDelayMs(attempt) {
  return Math.min(RECONNECT_BASE_DELAY_MS * Math.pow(2, Math.max(0, attempt)), RECONNECT_MAX_DELAY_MS)
}

/** Natively sttReconnectPolicy.shouldReviveExhaustedReconnect. */
function shouldReviveExhaustedReconnect({
  isActive,
  shouldReconnect,
  isConnecting,
  hasSocket,
  exhaustedAt,
  now,
  cooldownMs = DEFAULT_REVIVE_COOLDOWN_MS,
}) {
  if (!isActive) return false
  if (shouldReconnect) return false
  if (isConnecting || hasSocket) return false
  if (exhaustedAt === null || exhaustedAt === undefined) return false
  return now - exhaustedAt >= cooldownMs
}

/** Natively sonioxCloseAction: what to do when a Soniox socket closes. */
function sonioxCloseAction(shouldReconnect, code, lastServerErrorCode) {
  if (!shouldReconnect) return 'inactive'
  if (code !== 1000) return 'backoff'
  if (lastServerErrorCode === 408) return 'lazy'
  if (lastServerErrorCode === null || lastServerErrorCode === undefined) return 'backoff'
  if (lastServerErrorCode === 429 || (lastServerErrorCode >= 500 && lastServerErrorCode < 600)) return 'backoff'
  return 'inactive'
}

const ELEVENLABS_TERMINAL_ERRORS = new Set(['auth_error', 'quota_exceeded', 'unaccepted_terms', 'invalid_request'])
const ELEVENLABS_HEALTHY_SESSION_MS = 5000

/** Natively elevenLabsCloseAction. */
function elevenLabsCloseAction(shouldReconnect, code, livedMs) {
  if (!shouldReconnect) return 'stop'
  if (code !== 1000 || livedMs < ELEVENLABS_HEALTHY_SESSION_MS) return 'reconnect'
  return 'lazy'
}

/** Natively elevenLabsServerErrorAction. */
function elevenLabsServerErrorAction(msgType) {
  if (msgType === 'insufficient_audio_activity') return 'idle'
  return ELEVENLABS_TERMINAL_ERRORS.has(msgType) ? 'terminal' : 'retry'
}

/**
 * Reconnect bookkeeping for one socket. The engine supplies `connect()`; this owns the attempt counter, the backoff
 * timer, the stability timer and the give-up decision.
 */
function createReconnector({ connect, onTerminal, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let attempts = 0
  let timer = null
  let stableTimer = null
  let enabled = false
  let exhaustedAt = null

  const clearTimers = () => {
    if (timer) clearTimer(timer)
    if (stableTimer) clearTimer(stableTimer)
    timer = null
    stableTimer = null
  }

  return {
    /** Allow reconnecting (call on start). */
    enable() {
      enabled = true
      attempts = 0
      exhaustedAt = null
    },
    /** Forbid reconnecting and drop timers (call on stop). */
    disable() {
      enabled = false
      exhaustedAt = null
      clearTimers()
    },
    /** Schedule the next attempt. Returns the delay, or null when it gave up / nothing was scheduled. */
    schedule(reason = 'closed') {
      if (!enabled || timer) return null
      if (attempts >= RECONNECT_MAX_ATTEMPTS) {
        enabled = false
        exhaustedAt = now()
        const err = Object.assign(new Error(`STT: max reconnect attempts exceeded (${reason})`), { terminal: true })
        try {
          onTerminal?.(err)
        } catch {
          /* ignore */
        }
        return null
      }
      const delay = reconnectDelayMs(attempts)
      attempts += 1
      timer = setTimer(() => {
        timer = null
        if (enabled) connect()
      }, delay)
      timer?.unref?.()
      return delay
    },
    /** The socket opened: forgive earlier attempts once it stays up long enough. */
    connected() {
      if (stableTimer) clearTimer(stableTimer)
      stableTimer = setTimer(() => {
        stableTimer = null
        attempts = 0
      }, STABLE_CONNECTION_MS)
      stableTimer?.unref?.()
      exhaustedAt = null
    },
    /** The socket closed: the stability window is void. */
    disconnected() {
      if (stableTimer) clearTimer(stableTimer)
      stableTimer = null
    },
    /** True while a retry is already pending (callers must not connect again). */
    get pending() {
      return timer !== null
    },
    get enabled() {
      return enabled
    },
    get attempts() {
      return attempts
    },
    get exhaustedAt() {
      return exhaustedAt
    },
    /** Resumed audio after giving up: re-enable once the cool-down passed. Returns true when revived. */
    reviveIfDue({ isConnecting = false, hasSocket = false } = {}) {
      if (
        shouldReviveExhaustedReconnect({
          isActive: true,
          shouldReconnect: enabled,
          isConnecting,
          hasSocket,
          exhaustedAt,
          now: now(),
        })
      ) {
        enabled = true
        attempts = 0
        exhaustedAt = null
        return true
      }
      return false
    },
  }
}

/** Bounded audio buffer used while a socket is down (Natively: 500 chunks, oldest dropped first). */
function pushBounded(list, chunk, max = MAX_BUFFERED_CHUNKS) {
  list.push(chunk)
  while (list.length > max) list.shift()
}

module.exports = {
  RECONNECT_BASE_DELAY_MS,
  RECONNECT_MAX_DELAY_MS,
  RECONNECT_MAX_ATTEMPTS,
  STABLE_CONNECTION_MS,
  MAX_BUFFERED_CHUNKS,
  DEFAULT_REVIVE_COOLDOWN_MS,
  ELEVENLABS_TERMINAL_ERRORS,
  ELEVENLABS_HEALTHY_SESSION_MS,
  reconnectDelayMs,
  shouldReviveExhaustedReconnect,
  sonioxCloseAction,
  elevenLabsCloseAction,
  elevenLabsServerErrorAction,
  createReconnector,
  pushBounded,
}
