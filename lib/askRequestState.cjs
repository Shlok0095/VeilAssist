// Copyright (c) 2026 VeilAssist. All rights reserved.
// Per-window Ask state: Overlay and Global Chat must not abort or steal each other's streams,
// and a Ctrl+Enter pre-capture must only feed the overlay ask it was taken for.

const OVERLAY = 'overlay'
const GLOBAL_CHAT = 'global_chat'

function normalizeAskSource(source) {
  return source === GLOBAL_CHAT ? GLOBAL_CHAT : OVERLAY
}

/**
 * @returns {{
 *   beginAsk: (source: string, AbortControllerCtor?: typeof AbortController) => { source: string, controller: AbortController },
 *   abortSource: (source: string) => boolean,
 *   abortAll: () => void,
 *   clearIfCurrent: (source: string, controller: AbortController) => void,
 *   getController: (source: string) => AbortController | null,
 *   setPendingVision: (b64: string | null, previewDataUrl?: string) => void,
 *   takePendingVision: (source: string) => string | null,
 *   takePendingPreview: (source: string) => string | null,
 *   clearPendingVision: () => void,
 *   peekPendingVision: () => string | null,
 * }}
 */
function createAskRequestState() {
  /** @type {Map<string, AbortController>} */
  const controllers = new Map()
  /** Hotkey pre-capture for overlay Ask only (Ctrl+Shift+Enter passes a frame, never the queue). */
  let pendingAskVisionB64 = null
  /** Small JPEG data URL shown on the user bubble for that same direct frame. */
  let pendingAskPreview = null

  function beginAsk(source, AbortControllerCtor = AbortController) {
    const key = normalizeAskSource(source)
    const prev = controllers.get(key)
    if (prev) {
      try {
        prev.abort()
      } catch {
        /* ignore */
      }
    }
    const controller = new AbortControllerCtor()
    controllers.set(key, controller)
    // Global Chat never consumes a screen pre-capture.
    if (key === GLOBAL_CHAT) {
      // leave pending for overlay; do not clear
    }
    return { source: key, controller }
  }

  function abortSource(source) {
    const key = normalizeAskSource(source)
    const c = controllers.get(key)
    if (!c) return false
    try {
      c.abort()
    } catch {
      /* ignore */
    }
    controllers.delete(key)
    return true
  }

  function abortAll() {
    for (const c of controllers.values()) {
      try {
        c.abort()
      } catch {
        /* ignore */
      }
    }
    controllers.clear()
  }

  function clearIfCurrent(source, controller) {
    const key = normalizeAskSource(source)
    if (controllers.get(key) === controller) controllers.delete(key)
  }

  function getController(source) {
    return controllers.get(normalizeAskSource(source)) || null
  }

  function setPendingVision(b64, previewDataUrl) {
    pendingAskVisionB64 = b64 || null
    pendingAskPreview = typeof previewDataUrl === 'string' && previewDataUrl.startsWith('data:image') ? previewDataUrl : null
  }

  function clearPendingVision() {
    pendingAskVisionB64 = null
    pendingAskPreview = null
  }

  /** Only the overlay may take the hotkey pre-capture. */
  function takePendingVision(source) {
    if (normalizeAskSource(source) !== OVERLAY) return null
    const b64 = pendingAskVisionB64
    pendingAskVisionB64 = null
    return b64
  }

  /** Overlay-only thumbnail for the direct frame. Consumed once, with the vision bytes. */
  function takePendingPreview(source) {
    if (normalizeAskSource(source) !== OVERLAY) return null
    const preview = pendingAskPreview
    pendingAskPreview = null
    return preview
  }

  function peekPendingVision() {
    return pendingAskVisionB64
  }

  return {
    OVERLAY,
    GLOBAL_CHAT,
    normalizeAskSource,
    beginAsk,
    abortSource,
    abortAll,
    clearIfCurrent,
    getController,
    setPendingVision,
    takePendingVision,
    takePendingPreview,
    clearPendingVision,
    peekPendingVision,
  }
}

module.exports = {
  OVERLAY,
  GLOBAL_CHAT,
  normalizeAskSource,
  createAskRequestState,
}
