// Copyright (c) 2026 VeilAssist. All rights reserved.
// Provider-aware Ask flush — wait for a final transcript after speech-ended signal.

const DEFAULT_FLUSH_TIMEOUT_MS = 1500
const FLUSH_POLL_MS = 25
/**
 * How long a flush waits for ANY sign of life from the provider (an interim or a final) when nothing was
 * pending. Providers answer a flush request with their first interim within ~100-300 ms, so 350 ms is
 * enough to catch speech that is still in flight, while an idle channel no longer burns the full timeout.
 */
const DEFAULT_IDLE_GRACE_MS = 350
/** Without an explicit pending signal, transcript activity this recent counts as "something is in flight". */
const DEFAULT_RECENT_ACTIVITY_MS = 1500

/**
 * After notifySpeechEnded(), poll until a new final arrives or timeout.
 *
 * Idle shortcut (opt-in via `getActivityAt`): a flush used to wait the whole timeout whenever no NEW final was
 * coming, i.e. whenever the sentence had already been finalized or nothing was said. That added up to 1.5 s to
 * the start of every such Ask. Now, when nothing is pending and the provider shows no activity within the grace
 * period after the flush request, it returns `{ idle: true }` straight away. If activity does appear, or
 * something was pending, the wait runs to the final (or the timeout) exactly as before.
 *
 * @param {{
 *   notify: () => void,
 *   getLastFinalAt: () => number,
 *   getActivityAt?: () => number,   // time of the last transcript event of any kind (interim or final)
 *   hasPending?: () => boolean,     // finals held back or an interim not yet finalized
 *   idleGraceMs?: number,
 *   recentActivityMs?: number,
 *   timeoutMs?: number,
 * }} opts
 */
async function waitForFinalAfterNotify({
  notify,
  getLastFinalAt,
  getActivityAt,
  hasPending,
  idleGraceMs = DEFAULT_IDLE_GRACE_MS,
  recentActivityMs = DEFAULT_RECENT_ACTIVITY_MS,
  timeoutMs = DEFAULT_FLUSH_TIMEOUT_MS,
} = {}) {
  const baseline = typeof getLastFinalAt === 'function' ? getLastFinalAt() : 0
  const canDetectIdle = typeof getActivityAt === 'function'
  const activityBase = canDetectIdle ? Number(getActivityAt()) || 0 : 0
  const pendingAtStart = !canDetectIdle
    ? true
    : typeof hasPending === 'function'
      ? !!hasPending()
      : activityBase > 0 && Date.now() - activityBase < recentActivityMs
  notify?.()
  const startedAt = Date.now()
  const deadline = startedAt + Math.max(150, Number(timeoutMs) || DEFAULT_FLUSH_TIMEOUT_MS)
  while (Date.now() < deadline) {
    if (typeof getLastFinalAt === 'function' && getLastFinalAt() > baseline) {
      return { ok: true, final: true }
    }
    if (
      canDetectIdle &&
      !pendingAtStart &&
      (Number(getActivityAt()) || 0) === activityBase &&
      Date.now() - startedAt >= idleGraceMs
    ) {
      return { ok: true, final: false, idle: true }
    }
    await new Promise((resolve) => setTimeout(resolve, FLUSH_POLL_MS))
  }
  return { ok: true, final: false, timedOut: true }
}

module.exports = {
  DEFAULT_FLUSH_TIMEOUT_MS,
  DEFAULT_IDLE_GRACE_MS,
  DEFAULT_RECENT_ACTIVITY_MS,
  waitForFinalAfterNotify,
}
