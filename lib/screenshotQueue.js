// Copyright (c) 2026 VeilAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.
//
// Screenshot queue:
//   - Captures screen on demand (hotkey / explicit ask)
//   - Saves PNGs to userData/screenshots/ with UUID names
//   - Maintains a rolling queue of up to MAX_SCREENSHOTS paths
//   - clearQueue() removes files and empties the list
//   - getBase64Preview() returns data-url for overlay thumbnails

const { desktopCapturer, nativeImage, screen, app } = require('electron')
const path = require('path')
const fs = require('fs')
const fsPromises = require('fs').promises
const crypto = require('crypto')
const { visionEncodeFromNativeImage } = require('./visionImageEncode.cjs')

function uuidv4() {
  return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex')
}

const MAX_SCREENSHOTS = 5

let screenshotDir = null
let extraScreenshotDir = null
/** @type {'queue' | 'extra'} — where the next capture or addExternalImage lands (Natively ScreenshotHelper.view). */
let view = 'queue'
let queue = [] // screen captures (Ctrl+H / desktop)
let extraQueue = [] // phone mirror / external images
/** path → small jpeg data URL, filled from the NativeImage at capture time (no second disk decode). */
const previewByPath = new Map()

function rememberPreview(filePath, dataUrl) {
  if (filePath && dataUrl) previewByPath.set(filePath, dataUrl)
}

function forgetPreview(filePath) {
  previewByPath.delete(filePath)
}

/** Overlay strip size — encode once from the image we already captured. */
function previewFromNativeImage(img) {
  if (!img || typeof img.isEmpty !== 'function' || img.isEmpty()) return ''
  const width = img.getSize().width
  const resized = width > 200 ? img.resize({ width: 200 }) : img
  return resized.toDataURL('image/jpeg', 62)
}

function ensureDir() {
  if (!screenshotDir) {
    screenshotDir = path.join(app.getPath('userData'), 'screenshots')
  }
  if (!fs.existsSync(screenshotDir)) {
    fs.mkdirSync(screenshotDir, { recursive: true })
  }
  return screenshotDir
}

function ensureExtraDir() {
  if (!extraScreenshotDir) {
    extraScreenshotDir = path.join(app.getPath('userData'), 'extra_screenshots')
  }
  if (!fs.existsSync(extraScreenshotDir)) {
    fs.mkdirSync(extraScreenshotDir, { recursive: true })
  }
  return extraScreenshotDir
}

/**
 * Pick the best screen source — cursor's display first, then primary, then first.
 */
function pickSource(sources) {
  if (!sources?.length) return null
  const tryMatch = (d) => {
    if (!d) return null
    const idStr = String(d.id)
    return sources.find((s) => s.display_id != null && String(s.display_id) === idStr) || null
  }
  return (
    tryMatch(screen.getDisplayNearestPoint(screen.getCursorScreenPoint())) ||
    tryMatch(screen.getPrimaryDisplay()) ||
    sources[0]
  )
}

function enqueue(filePath, which = 'queue') {
  const list = which === 'extra' ? extraQueue : queue
  list.push(filePath)
  while (list.length > MAX_SCREENSHOTS) {
    const oldest = list.shift()
    forgetPreview(oldest)
    fsPromises.unlink(oldest).catch(() => {})
  }
  const label = which === 'extra' ? 'extra ' : ''
  console.log(`[screenshotQueue] queued ${label}: ${filePath} (${label}size: ${list.length})`)
  return filePath
}

function enqueuePath(filePath) {
  return enqueue(filePath, 'queue')
}

function getView() {
  return view
}

function setView(next) {
  view = next === 'extra' ? 'extra' : 'queue'
  return view
}

function getExtraQueue() {
  return [...extraQueue]
}

function pathSource(filePath) {
  if (extraQueue.includes(filePath)) return 'phone'
  return 'screen'
}

/**
 * One desktopCapturer call on this machine costs ~250ms and still logs DXGI failures
 * on both GPUs (the bitmap comes back through the fallback). A 5-size × 2-try ladder
 * is ~2.5s before the overlay can show a thumb. Two sizes, no sleep: ~250ms, ~500ms worst.
 */
const QUEUE_THUMB_SIZES = [
  { width: 1280, height: 720 },
  { width: 960, height: 540 },
]

/**
 * The largest screen in physical pixels. desktopCapturer costs the same (~0.5 s here, measured at 960x540 up to
 * 3840x2160) whatever size is asked for, so a selection is cropped from a full-resolution frame instead of a 1280x720
 * thumbnail (a 500x300 area came out as 417x250 px instead of 625x375, which made text in it hard to read).
 */
function nativeThumbnailSize() {
  let width = 0
  let height = 0
  try {
    for (const d of screen.getAllDisplays()) {
      const scale = Number(d.scaleFactor) > 0 ? Number(d.scaleFactor) : 1
      width = Math.max(width, Math.round(d.size.width * scale))
      height = Math.max(height, Math.round(d.size.height * scale))
    }
  } catch (_) {
    /* fall through to the default */
  }
  return { width: Math.min(width || 1920, 4096), height: Math.min(height || 1080, 4096) }
}

async function captureScreenSources(sizes = QUEUE_THUMB_SIZES) {
  let lastErr = null
  for (const thumbnailSize of sizes) {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize })
      if (!sources?.length) throw new Error('No screen sources available')
      const usable = sources.some((s) => s.thumbnail && typeof s.thumbnail.isEmpty === 'function' && !s.thumbnail.isEmpty())
      if (!usable) throw new Error('Empty thumbnail from desktopCapturer')
      return sources
    } catch (e) {
      lastErr = e
    }
  }
  throw lastErr || new Error('Screen capture failed')
}

/**
 * Grab a full-screen NativeImage. One capturer call, one smaller fallback.
 * @returns {Promise<import('electron').NativeImage>}
 */
async function captureFullScreenNativeImage() {
  const sources = await captureScreenSources()
  const src = pickSource(sources)
  if (!src?.thumbnail || src.thumbnail.isEmpty()) throw new Error('Empty thumbnail from desktopCapturer')
  return src.thumbnail
}

/**
 * Take a full-screen screenshot, save as PNG to the queue directory.
 * Returns the saved file path.
 * @returns {Promise<string>} absolute path to the saved PNG
 */
async function takeScreenshot(options = {}) {
  const which = view === 'extra' ? 'extra' : 'queue'
  const dir = which === 'extra' ? ensureExtraDir() : ensureDir()
  // A frame grabbed earlier (the selector's "click for the whole screen") saves a second capture.
  const frames = options && options.frames
  const early =
    frames && Array.isArray(frames.sources) && frames.sources.length && Date.now() - Number(frames.takenAt || 0) < FRAME_MAX_AGE_MS
      ? pickSource(frames.sources)?.thumbnail
      : null
  const img = early && !early.isEmpty() ? early : await captureFullScreenNativeImage()
  const png = img.toPNG()
  if (!png || png.length < 80) throw new Error('PNG buffer is empty')

  const filePath = path.join(dir, `${uuidv4()}.png`)
  rememberPreview(filePath, previewFromNativeImage(img))
  await fsPromises.writeFile(filePath, png)
  return enqueue(filePath, which)
}

/**
 * Full-screen frame for Ctrl+Shift+Enter. Not written into the queue and not shown on the
 * "N screenshots attached" row — the bytes go straight into the ask, and the preview onto the user bubble.
 * @returns {Promise<{ visionB64: string, preview: string }>}
 */
async function captureDirectAskFrame() {
  const img = await captureFullScreenNativeImage()
  const visionB64 = visionEncodeFromNativeImage(img)
  if (!visionB64) throw new Error('Screenshot failed')
  return { visionB64, preview: previewFromNativeImage(img) }
}

const MAX_THUMBNAIL_RATIO = 10

/** Map global area onto a display thumbnail. */
function computeThumbnailCrop(sourceSize, displayBounds, areaAbs) {
  let ratioX = displayBounds.width > 0 ? sourceSize.width / displayBounds.width : 1
  let ratioY = displayBounds.height > 0 ? sourceSize.height / displayBounds.height : 1
  if (!Number.isFinite(ratioX) || ratioX > MAX_THUMBNAIL_RATIO) ratioX = MAX_THUMBNAIL_RATIO
  if (!Number.isFinite(ratioY) || ratioY > MAX_THUMBNAIL_RATIO) ratioY = MAX_THUMBNAIL_RATIO
  const rawX = (areaAbs.x - displayBounds.x) * ratioX
  const rawY = (areaAbs.y - displayBounds.y) * ratioY
  const rawWidth = areaAbs.width * ratioX
  const rawHeight = areaAbs.height * ratioY
  const x = Math.round(Math.max(0, Math.min(rawX, sourceSize.width)))
  const y = Math.round(Math.max(0, Math.min(rawY, sourceSize.height)))
  const width = Math.round(Math.max(0, Math.min(rawWidth, sourceSize.width - x)))
  const height = Math.round(Math.max(0, Math.min(rawHeight, sourceSize.height - y)))
  return { x, y, width, height }
}

function getDisplayContainingRect(area) {
  const displays = screen.getAllDisplays()
  const cx = area.x + area.width / 2
  const cy = area.y + area.height / 2
  for (const display of displays) {
    const { x, y, width, height } = display.bounds
    if (cx >= x && cx < x + width && cy >= y && cy < y + height) return display
  }
  return screen.getDisplayNearestPoint({ x: area.x, y: area.y }) || screen.getPrimaryDisplay()
}

/**
 * @param {Electron.Display} display
 * @returns {Promise<{ source: { thumbnail: import('electron').NativeImage }, display: Electron.Display }>}
 */
async function getScreenSourceForDisplay(display, frames = null) {
  const displayId = String(display.id)
  const fresh =
    frames && Array.isArray(frames.sources) && frames.sources.length && Date.now() - Number(frames.takenAt || 0) < FRAME_MAX_AGE_MS
  const sources = fresh ? frames.sources : await captureScreenSources([nativeThumbnailSize(), ...QUEUE_THUMB_SIZES])
  const source =
    sources.find((s) => s.display_id != null && String(s.display_id) === displayId) ||
    pickSource(sources) ||
    sources[0]
  if (!source?.thumbnail || source.thumbnail.isEmpty()) throw new Error('Empty thumbnail from desktopCapturer')
  return { source, display }
}

/** A frame grabbed before the selector opened is good for this long (the selector times out after 30 s). */
const FRAME_MAX_AGE_MS = 60000

/**
 * Grab every screen at full resolution. Do this BEFORE the selector window appears (its dim layer would be in the
 * picture) and pass the result to takeSelectiveScreenshot: the crop after the drag is then instant instead of waiting
 * on a second capture.
 * @returns {Promise<{ sources: Electron.DesktopCapturerSource[], takenAt: number }>}
 */
async function grabScreenFrames() {
  const sources = await captureScreenSources([nativeThumbnailSize(), ...QUEUE_THUMB_SIZES])
  return { sources, takenAt: Date.now() }
}

/**
 * Crop a global-screen rectangle into the queue.
 * @param {{ x: number, y: number, width: number, height: number }} area
 * @param {{ frames?: { sources: any[], takenAt: number } | null }} [options] frames from grabScreenFrames(), taken before the selection
 * @returns {Promise<string>}
 */
async function takeSelectiveScreenshot(area, options = {}) {
  if (!area || !(area.width > 0) || !(area.height > 0)) {
    throw new Error('Selection bounds are required')
  }
  const dir = ensureDir()
  const filePath = path.join(dir, `selective-${uuidv4()}.png`)
  if (process.platform === 'win32' || process.platform === 'darwin') {
    const { isMultiDisplaySelection, captureStitchedDesktopArea } = require('./selectiveCaptureStitch.cjs')
    if (isMultiDisplaySelection(area)) {
      await captureStitchedDesktopArea(filePath, area)
      rememberPreview(filePath, previewFromNativeImage(nativeImage.createFromPath(filePath)))
      return enqueuePath(filePath)
    }
  }
  const display = getDisplayContainingRect(area)
  const { source } = await getScreenSourceForDisplay(display, options && options.frames)

  const sourceSize = source.thumbnail.getSize()
  const crop = computeThumbnailCrop(sourceSize, display.bounds, area)
  if (crop.width <= 0 || crop.height <= 0) {
    throw new Error(
      `Region capture failed: selection did not map to a valid crop (area=${JSON.stringify(area)})`,
    )
  }

  const cropped = source.thumbnail.crop(crop)
  const png = cropped.toPNG()
  if (!png || png.length < 80) throw new Error('PNG buffer is empty')

  rememberPreview(filePath, previewFromNativeImage(cropped))
  await fsPromises.writeFile(filePath, png)
  return enqueuePath(filePath)
}

/**
 * Small JPEG preview (max 480px wide) for the overlay thumbnail UI.
 * The full-resolution PNG stays on disk and is only sent to the LLM.
 * @param {string} filePath
 * @returns {Promise<string>} data URL (image/jpeg)
 */
async function getBase64Preview(filePath) {
  const cached = previewByPath.get(filePath)
  if (cached) return cached
  const img = nativeImage.createFromPath(filePath)
  if (img.isEmpty()) return ''
  const dataUrl = previewFromNativeImage(img)
  if (dataUrl) rememberPreview(filePath, dataUrl)
  return dataUrl
}

/**
 * Full-frame JPEG base64 for Ask (same encoding style as live screen capture).
 * @param {string} filePath
 * @returns {Promise<string|null>} raw base64 (no data: prefix)
 */
async function getVisionBase64(filePath) {
  const img = nativeImage.createFromPath(filePath)
  if (img.isEmpty()) return null
  return visionEncodeFromNativeImage(img)
}

/**
 * Drain queued captures into vision payloads for Ask (oldest → newest, capped).
 * Does not delete files; Ask still clears the queue after a successful answer.
 * @param {{ max?: number }} [opts]
 * @returns {Promise<Array<{ path: string, b64: string }>>}
 */
async function takeVisionPayloads(opts = {}) {
  const max = Math.max(1, Math.min(MAX_SCREENSHOTS, opts.max || 3))
  const maxExtra = Math.max(0, Math.min(MAX_SCREENSHOTS, opts.maxExtra ?? max))
  const screenPaths = getQueue().slice(-max)
  const extraPaths = getExtraQueue().slice(-maxExtra)
  const paths = [...screenPaths, ...extraPaths]
  const out = []
  for (const p of paths) {
    const b64 = await getVisionBase64(p)
    if (b64) out.push({ path: p, b64, source: pathSource(p) })
  }
  return out
}

/**
 * JPEG thumbnails for overlay strip — screen and phone queues separately (Natively dual queue).
 * @returns {Promise<{ screen: object[], extra: object[], queuePreviews: object[] }>}
 */
async function buildQueuePreviewsForOverlay() {
  const mapPaths = async (paths, source) => {
    const out = []
    for (const p of paths) {
      const preview = await getBase64Preview(p)
      out.push({
        preview: preview || '',
        selective: path.basename(p).startsWith('selective-'),
        source,
        path: p,
      })
    }
    return out
  }
  const screen = await mapPaths(getQueue(), 'screen')
  const extra = await mapPaths(getExtraQueue(), 'phone')
  return { screen, extra, queuePreviews: [...screen, ...extra] }
}

/**
 * Save an image from phone mirror or another sender into the active view queue.
 * @param {Buffer} data
 * @param {string} ext
 * @param {{ namePrefix?: string }} [opts]
 */
async function addExternalImage(data, ext, opts = {}) {
  const prefix = opts.namePrefix ?? ''
  if (!/^[a-z0-9-]*$/i.test(prefix)) throw new Error(`Invalid image name prefix: ${prefix}`)
  const which = view === 'extra' ? 'extra' : 'queue'
  const dir = which === 'extra' ? ensureExtraDir() : ensureDir()
  const safeExt = String(ext || 'png').replace(/^\./, '').slice(0, 8) || 'png'
  const imagePath = path.join(dir, `${prefix}${uuidv4()}.${safeExt}`)
  await fsPromises.writeFile(imagePath, data)
  return enqueue(imagePath, which)
}

/**
 * Returns all queued screenshot paths (oldest→newest).
 */
function getQueue() {
  return [...queue]
}

/**
 * Clears the queue and deletes the PNG files.
 */
async function clearQueue() {
  const toDelete = [...queue, ...extraQueue]
  queue = []
  extraQueue = []
  previewByPath.clear()
  await Promise.all(toDelete.map((p) => fsPromises.unlink(p).catch(() => {})))
  console.log(`[screenshotQueue] cleared ${toDelete.length} screenshot(s) (screen + extra)`)
}

/**
 * Remove a single screenshot from the queue and delete the file.
 * Only paths currently tracked in the queue are ever unlinked — a caller
 * cannot use this to delete arbitrary files on disk.
 */
async function deleteScreenshot(filePath) {
  const inScreen = queue.includes(filePath)
  const inExtra = extraQueue.includes(filePath)
  if (!inScreen && !inExtra) {
    throw new Error('Not a queued screenshot path')
  }
  if (inScreen) queue = queue.filter((p) => p !== filePath)
  if (inExtra) extraQueue = extraQueue.filter((p) => p !== filePath)
  forgetPreview(filePath)
  await fsPromises.unlink(filePath).catch(() => {})
}

module.exports = {
  takeScreenshot,
  captureDirectAskFrame,
  takeSelectiveScreenshot,
  grabScreenFrames,
  getBase64Preview,
  getVisionBase64,
  takeVisionPayloads,
  getQueue,
  getExtraQueue,
  getView,
  setView,
  addExternalImage,
  buildQueuePreviewsForOverlay,
  clearQueue,
  deleteScreenshot,
  pathSource,
  MAX_SCREENSHOTS,
  computeThumbnailCrop,
}
