// Copyright (c) 2026 ShadowAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.

/**
 * Screen capture utilities — vision-first, no OCR.
 *
 * Screen understanding is handled entirely by vision-capable LLMs (Groq Llama 4,
 * GPT-4o, Claude, Gemini, NVIDIA…). The screenshot is captured as a PNG base64
 * and sent directly to the LLM.
 *
 * OCR / Windows OCR has been fully removed.
 */

const { desktopCapturer, screen } = require('electron')

const CAPTURE_THUMB_W = 1920
const CAPTURE_THUMB_H = 1080
const CAPTURE_COOLDOWN_MS = 1200
const MAX_FAILED_CAPTURE_CACHE_AGE_MS = 2500
const { VISION_MAX_W, VISION_JPEG_QUALITY, visionEncodeFromNativeImage } = require('./visionImageEncode.cjs')

let cachedScreenSourceId = null
let lastCaptureTime = 0
let lastVisionB64 = null
let captureFailCooldownUntil = 0
let captureFailCount = 0
let lastCaptureDiag = { ok: false, sources: 0, dataUrlLen: 0, thumbW: 0, thumbH: 0, err: '' }

/** Optional wrapper from main — briefly lifts content-protection for the capture. */
let overlayCaptureWrapper = null

function setOverlayCaptureWrapper(fn) {
  overlayCaptureWrapper = typeof fn === 'function' ? fn : null
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

/** Never request a thumbnail larger than the primary display in physical pixels. */
function getCaptureThumbnailSize() {
  const d = screen.getPrimaryDisplay()
  const sw = Math.max(1, Math.round(d.size.width * d.scaleFactor))
  const sh = Math.max(1, Math.round(d.size.height * d.scaleFactor))
  return {
    width: Math.min(CAPTURE_THUMB_W, sw),
    height: Math.min(CAPTURE_THUMB_H, sh),
  }
}

/**
 * Prefer the display under the cursor (meeting window), then primary, else first.
 */
function pickScreenSource(sources) {
  if (!sources?.length) return null
  const tryMatch = (d) => {
    if (!d) return null
    const idStr = String(d.id)
    return (
      sources.find((s) => s.display_id != null && String(s.display_id) === idStr) ||
      null
    )
  }
  return (
    tryMatch(screen.getDisplayNearestPoint(screen.getCursorScreenPoint())) ||
    tryMatch(screen.getPrimaryDisplay()) ||
    sources[0]
  )
}

/**
 * Capture one screen thumbnail and return it as a NativeImage.
 * (Previously this returned a PNG data URL that the caller immediately decoded again — a lossless
 * encode + base64 + decode round trip on the main thread, on the Ctrl+Enter critical path.)
 */
async function safeCaptureThumbnail() {
  const capture = async () => {
    const thumbSizes = [
      getCaptureThumbnailSize(),
      { width: 1280, height: 720 },
      { width: 960, height: 540 },
    ]
    for (const thumbSize of thumbSizes) {
      for (let i = 0; i < 2; i++) {
        try {
          const sources = await desktopCapturer.getSources({
            types: ['screen'],
            thumbnailSize: thumbSize,
          })
          if (!sources?.length) {
            cachedScreenSourceId = null
            throw new Error('no screen sources')
          }
          let pick = null
          if (cachedScreenSourceId) {
            pick = sources.find((s) => s.id === cachedScreenSourceId) || null
          }
          if (!pick) pick = pickScreenSource(sources) || sources[0]
          cachedScreenSourceId = pick.id
          const thumbnail = pick.thumbnail
          if (!thumbnail || typeof thumbnail.isEmpty !== 'function' || thumbnail.isEmpty()) {
            throw new Error('invalid thumbnail')
          }
          captureFailCount = 0
          const got = thumbnail.getSize()
          lastCaptureDiag = {
            ok: true,
            sources: sources.length,
            imageW: got.width,
            imageH: got.height,
            thumbW: thumbSize.width,
            thumbH: thumbSize.height,
            err: '',
          }
          return thumbnail
        } catch (e) {
          if (i < 1) await sleep(120)
          else {
            lastCaptureDiag = {
              ok: false,
              sources: 0,
              imageW: 0,
              imageH: 0,
              thumbW: thumbSize.width,
              thumbH: thumbSize.height,
              err: e?.message || String(e),
            }
          }
        }
      }
    }
    captureFailCount++
    const delay = Math.min(1000 * 2 ** captureFailCount, 8000)
    captureFailCooldownUntil = Date.now() + delay
    return null
  }
  if (overlayCaptureWrapper) return overlayCaptureWrapper(capture)
  return capture()
}

/**
 * Capture the desktop and return a base64 PNG string ready for a vision LLM image message.
 * Returns null if capture fails or is in cooldown.
 */
async function captureScreenForVision(opts = {}) {
  const bypassCd = opts.bypassCaptureCooldown === true
  const recentCachedVision = () =>
    lastVisionB64 && Date.now() - lastCaptureTime <= MAX_FAILED_CAPTURE_CACHE_AGE_MS
      ? lastVisionB64
      : null
  if (Date.now() < captureFailCooldownUntil) return recentCachedVision()
  if (!bypassCd && Date.now() - lastCaptureTime < CAPTURE_COOLDOWN_MS) {
    return lastVisionB64
  }

  const thumbnail = await safeCaptureThumbnail()
  if (!thumbnail) return recentCachedVision()
  lastCaptureTime = Date.now()

  if (thumbnail.isEmpty()) return null
  const b64 = visionEncodeFromNativeImage(thumbnail)
  if (!b64) return null
  lastVisionB64 = b64
  return lastVisionB64
}

async function getDesktopSourceId() {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 150, height: 84 },
  })
  if (!sources?.length) {
    cachedScreenSourceId = null
    return null
  }
  if (cachedScreenSourceId) {
    const m = sources.find((s) => s.id === cachedScreenSourceId)
    if (m) return m.id
  }
  const picked = pickScreenSource(sources)
  cachedScreenSourceId = picked ? picked.id : sources[0].id
  return cachedScreenSourceId
}

/**
 * The first screen, named without listing the screens. Chromium wants a video source named before it will hand out
 * loopback audio, but the overlay stops that video track ~0.3 s after the stream opens and never reads it, so which
 * screen it names does not matter. `screen:0:0` is what `desktopCapturer.getSources` calls the first screen, and it
 * exists on every machine that has a screen.
 */
const LOOPBACK_VIDEO_SOURCE_ID = 'screen:0:0'

/**
 * Payload for `setDisplayMediaRequestHandler`: WASAPI loopback on Windows.
 * Renderer uses `getDisplayMedia({ video: true, audio: true })` to trigger this.
 *
 * On Windows this does not list the screens. `desktopCapturer.getSources` runs on the main thread and holds it for
 * 350-510 ms (measured in the running app), and the request arrives right after the listen switch is pressed, so the
 * overlay's windows, every IPC message and the switch's own follow-up froze for half a second each time it was turned
 * on. Naming the first screen directly gives the same two live tracks (system audio, entire screen), the same audio
 * level, no stall, and a stream in ~0.2 s instead of ~0.6-1.2 s. Other platforms keep listing the screens and
 * picking the one under the cursor, as before.
 */
async function getDisplayMediaLoopbackPayload() {
  if (process.platform === 'win32') {
    return { video: { id: LOOPBACK_VIDEO_SOURCE_ID, name: 'Entire screen' }, audio: 'loopback' }
  }
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 1, height: 1 },
  })
  const src = pickScreenSource(sources)
  if (!src) return {}
  return { video: src, audio: 'loopback' }
}

module.exports = {
  setOverlayCaptureWrapper,
  captureScreenForVision,
  getDesktopSourceId,
  getDisplayMediaLoopbackPayload,
  getLastCaptureDiagnostics: () => ({ ...lastCaptureDiag }),
}
