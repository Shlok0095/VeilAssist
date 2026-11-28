// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * ElevenLabs silent-failure detection: while PCM is flowing but the live socket
 * emits no partials/finals, open a short parallel "shadow" WebSocket. If the
 * probe is healthy (or the primary stays dead), reconnect the primary channel.
 */

const DEFAULT_SILENCE_WATCHDOG_MS = 12_000
const DEFAULT_SHADOW_PROBE_TIMEOUT_MS = 4_000
const DEFAULT_MAX_SHADOW_PROBES = 3
const DEFAULT_MODEL = 'scribe_v2_realtime'

function createElevenLabsShadowProbe({
  silenceWatchdogMs = DEFAULT_SILENCE_WATCHDOG_MS,
  shadowProbeTimeoutMs = DEFAULT_SHADOW_PROBE_TIMEOUT_MS,
  maxShadowProbes = DEFAULT_MAX_SHADOW_PROBES,
  now = () => Date.now(),
  openProbeWebSocket,
  onProbeResult,
} = {}) {
  let listening = false
  let listenStartedAt = 0
  let lastPcmAt = 0
  let lastActivityAt = 0
  let probesUsed = 0
  let probing = false
  let timer = null

  function clearTimer() {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

  async function runProbe(getConfig) {
    if (probing || probesUsed >= maxShadowProbes) return null
    probing = true
    probesUsed += 1
    const cfg = getConfig?.() || null
    if (!cfg?.apiKey) {
      probing = false
      return { ok: false, reason: 'no_key', probesUsed }
    }
    let settled = false
    let sawMessage = false
    let ws = null
    try {
      const result = await new Promise((resolve) => {
        const timeout = setTimeout(() => {
          if (!settled) {
            settled = true
            try {
              ws?.close?.()
            } catch {
              /* ignore */
            }
            resolve({ ok: false, reason: 'timeout', sawMessage, probesUsed })
          }
        }, Math.max(500, shadowProbeTimeoutMs))

        try {
          ws = openProbeWebSocket(cfg, {
            onOpen() {
              /* session up */
            },
            onMessage() {
              sawMessage = true
              if (!settled) {
                settled = true
                clearTimeout(timeout)
                try {
                  ws?.close?.()
                } catch {
                  /* ignore */
                }
                resolve({ ok: true, reason: 'alive', sawMessage: true, probesUsed })
              }
            },
            onError() {
              if (!settled) {
                settled = true
                clearTimeout(timeout)
                resolve({ ok: false, reason: 'error', sawMessage, probesUsed })
              }
            },
            onClose() {
              if (!settled) {
                settled = true
                clearTimeout(timeout)
                resolve({ ok: false, reason: 'closed', sawMessage, probesUsed })
              }
            },
          })
        } catch (e) {
          clearTimeout(timeout)
          resolve({ ok: false, reason: String(e?.message || e), sawMessage, probesUsed })
        }
      })
      try {
        onProbeResult?.(result)
      } catch {
        /* ignore */
      }
      return result
    } finally {
      probing = false
    }
  }

  function tick(getConfig, shouldProbe) {
    if (!listening || probing) return null
    const t = now()
    const pcmFresh = lastPcmAt > 0 && t - lastPcmAt <= 3000
    if (!pcmFresh) return null
    // No provider activity since listen start counts as fully quiet.
    const quietFor = lastActivityAt > 0 ? t - lastActivityAt : t - listenStartedAt
    if (quietFor < silenceWatchdogMs) return null
    if (!shouldProbe?.()) return null
    return runProbe(getConfig)
  }

  function start() {
    listening = true
    listenStartedAt = now()
    lastPcmAt = 0
    lastActivityAt = 0
    probesUsed = 0
    probing = false
    clearTimer()
    timer = setInterval(() => {}, 1000)
    if (typeof timer.unref === 'function') timer.unref()
  }

  function stop() {
    listening = false
    probing = false
    clearTimer()
  }

  function notePcm() {
    lastPcmAt = now()
  }

  function noteActivity() {
    lastActivityAt = now()
  }

  function getState() {
    return { listening, listenStartedAt, lastPcmAt, lastActivityAt, probesUsed, probing, maxShadowProbes }
  }

  return {
    start,
    stop,
    notePcm,
    noteActivity,
    tick,
    runProbe,
    getState,
    SILENCE_WATCHDOG_MS: silenceWatchdogMs,
    SHADOW_PROBE_TIMEOUT_MS: shadowProbeTimeoutMs,
    MAX_SHADOW_PROBES: maxShadowProbes,
  }
}

function buildElevenLabsProbeUrl(model = DEFAULT_MODEL) {
  const params = new URLSearchParams({
    model_id: model || DEFAULT_MODEL,
    commit_strategy: 'vad',
    vad_silence_threshold_secs: '0.8',
  })
  return `wss://api.elevenlabs.io/v1/speech-to-text/realtime?${params}`
}

/**
 * Open a real ElevenLabs WS for probing (main process).
 * @returns {WebSocket}
 */
function openElevenLabsProbeSocket(cfg, handlers = {}) {
  const WebSocketImpl = globalThis.WebSocket
  if (!WebSocketImpl) throw new Error('WebSocket unavailable')
  const url = buildElevenLabsProbeUrl(cfg.model)
  const ws = new WebSocketImpl(url, { headers: { 'xi-api-key': cfg.apiKey } })
  ws.addEventListener('open', () => handlers.onOpen?.(ws))
  ws.addEventListener('message', (evt) => handlers.onMessage?.(evt, ws))
  ws.addEventListener('error', (evt) => handlers.onError?.(evt, ws))
  ws.addEventListener('close', (evt) => handlers.onClose?.(evt, ws))
  return ws
}

module.exports = {
  DEFAULT_SILENCE_WATCHDOG_MS,
  DEFAULT_SHADOW_PROBE_TIMEOUT_MS,
  DEFAULT_MAX_SHADOW_PROBES,
  createElevenLabsShadowProbe,
  buildElevenLabsProbeUrl,
  openElevenLabsProbeSocket,
}
