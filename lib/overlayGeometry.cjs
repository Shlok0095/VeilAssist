// Copyright (c) 2026 VeilAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.
//
// Where the overlay's three windows sit, as pure rectangle arithmetic (no Electron, no DOM), so the main process and
// the renderer agree and every rule can be tested without a screen.
//
//   pill window    the notch: logo, Hide/Show, listen switch, settings, Quit. Centred above the body, always there
//                  while the overlay is shown, even when the panel is folded away.
//   toggle window  the round width button. Rides the top-right corner of the panel, just above it.
//   body window    the answer panel. Its width never changes while the panel is wider or narrower: the window is the
//                  "envelope" (the widest the panel can get) and the panel animates inside it, centred. Only a new
//                  resting width (a drag, or Settings) changes the window.
//
// Every x/y below is a screen coordinate in device-independent pixels.

/** Height of the notch pill. Matches `.crystal-notch-shell` in renderer/overlay/index.css. */
const PILL_H = 42
/** Space between the notch and the panel under it. */
const GROUP_GAP = 10
/** How far above the body window's top edge the pill's top edge sits. */
const GROUP_TOP = PILL_H + GROUP_GAP

/** The width button's window, and the round button centred in it (the margin absorbs the hover scale). */
const TOGGLE_WINDOW = 36
const TOGGLE_BUTTON = 28
const TOGGLE_MARGIN = (TOGGLE_WINDOW - TOGGLE_BUTTON) / 2
/** Space between the button's bottom edge and the panel's top edge. */
const TOGGLE_RISE = 3

/** The wide panel is the resting panel stretched by the ratio Natively uses (614 -> 732). */
const WIDE_RATIO = 732 / 614
const MAX_OVERLAY_WIDTH = 860
const MIN_OVERLAY_WIDTH = 280
/** Closer than this the width button has nothing useful to do. */
const MIN_WIDEN_PX = 24

/** Fallback pill size until the pill reports its real one. */
const DEFAULT_PILL = Object.freeze({ width: 252, height: PILL_H })

/**
 * Windows lays windows out in physical pixels. At a fractional scale (125 %, 150 %) a window asked for W x H DIP comes
 * back from getBounds() up to this many DIP larger, and by a different amount at different x/y. "Is the window the
 * size I asked for?" must tolerate it, or every height tweak looks like a width change.
 */
const RECT_ROUNDING_SLACK_PX = 2

/** Do two window sizes agree, allowing for physical-pixel rounding? */
function sameWindowSize(a, b) {
  return Math.abs(toInt(a.width) - toInt(b.width)) <= RECT_ROUNDING_SLACK_PX && Math.abs(toInt(a.height) - toInt(b.height)) <= RECT_ROUNDING_SLACK_PX
}

const toInt = (n, fallback = 0) => {
  const v = Math.round(Number(n))
  return Number.isFinite(v) ? v : fallback
}

/**
 * The wide width for a resting width. Both widths differ by an even number of pixels, so the panel sits on whole
 * pixels in its envelope whichever way it is centred.
 */
function wideWidthFor(restWidth, maxWidth = MAX_OVERLAY_WIDTH) {
  const rest = toInt(restWidth)
  if (rest <= 0) return rest
  const ceiling = Math.max(rest, toInt(maxWidth))
  const stretched = Math.min(ceiling, Math.max(rest, Math.round(rest * WIDE_RATIO)))
  return rest + 2 * Math.floor((stretched - rest) / 2)
}

/** Is there room above the resting width for the width button to mean anything? */
function canWiden(restWidth, maxWidth = MAX_OVERLAY_WIDTH) {
  return wideWidthFor(restWidth, maxWidth) - toInt(restWidth) >= MIN_WIDEN_PX
}

/** The body window's width for a resting panel width: always the wide width, so the panel never needs it to grow. */
function envelopeWidth(restWidth) {
  return wideWidthFor(restWidth)
}

/** Pixels of empty window on each side of the resting panel. */
function envelopeInset(restWidth) {
  return (envelopeWidth(restWidth) - toInt(restWidth)) / 2
}

/** The body window for a panel rectangle ({ x, y, width, height } with width = the resting width). */
function windowRectFromPanel(panel) {
  const inset = envelopeInset(panel.width)
  return {
    x: toInt(panel.x) - inset,
    y: toInt(panel.y),
    width: toInt(panel.width) + 2 * inset,
    height: toInt(panel.height),
  }
}

/** The panel rectangle inside a body window, for a resting width. */
function panelRectFromWindow(win, restWidth) {
  const rest = toInt(restWidth)
  const inset = (toInt(win.width) - rest) / 2
  return { x: toInt(win.x) + inset, y: toInt(win.y), width: rest, height: toInt(win.height) }
}

/** The pill window: centred over the body, its top `GROUP_TOP` above the body's top. */
function pillRect(win, pill = DEFAULT_PILL) {
  const width = Math.max(1, toInt(pill.width, DEFAULT_PILL.width))
  const height = Math.max(1, toInt(pill.height, DEFAULT_PILL.height))
  return {
    x: Math.round(toInt(win.x) + toInt(win.width) / 2 - width / 2),
    y: toInt(win.y) - GROUP_TOP,
    width,
    height,
  }
}

/**
 * The toggle window. `panelRight` is where the panel's right edge is, in pixels from the body window's left edge; it
 * is streamed while the panel animates so the button rides the corner. The button's right edge lines up with it.
 */
function toggleRect(win, panelRight) {
  return {
    x: toInt(win.x) + toInt(panelRight) - (TOGGLE_BUTTON + TOGGLE_MARGIN),
    y: toInt(win.y) - (TOGGLE_RISE + TOGGLE_BUTTON + TOGGLE_MARGIN),
    width: TOGGLE_WINDOW,
    height: TOGGLE_WINDOW,
  }
}

/** Where the panel's right edge is, in body-window pixels, for a panel that is `panelWidth` wide and centred. */
function panelRightFor(winWidth, panelWidth) {
  return toInt(winWidth) / 2 + toInt(panelWidth) / 2
}

/**
 * Keep a panel rectangle on a work area, with its pill: the pill's top must stay on screen too, so the panel (the
 * body window's top) can be no higher than `GROUP_TOP` under the work area's top.
 */
function clampPanelToWorkArea(panel, wa) {
  const width = Math.min(toInt(panel.width), wa.width)
  const maxX = wa.x + wa.width - width
  const minY = wa.y + GROUP_TOP
  const maxY = Math.max(minY, wa.y + wa.height - toInt(panel.height))
  return {
    x: Math.min(Math.max(toInt(panel.x), wa.x), Math.max(wa.x, maxX)),
    y: Math.min(Math.max(toInt(panel.y), minY), maxY),
    width: toInt(panel.width),
    height: toInt(panel.height),
  }
}

/** Do two rectangles overlap? */
function rectsOverlap(a, b) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

/**
 * The saved overlay rectangle used to be the notch + panel window, so its top was the notch's top. The saved
 * rectangle is now the panel's. Convert an old one once: the panel sat `GROUP_TOP` below the old top.
 */
function migrateLegacyOverlayBounds(saved) {
  if (!saved || typeof saved !== 'object') return saved
  if (typeof saved.y !== 'number' || Number.isNaN(saved.y)) return saved
  return { ...saved, y: saved.y + GROUP_TOP }
}

module.exports = {
  PILL_H,
  GROUP_GAP,
  GROUP_TOP,
  TOGGLE_WINDOW,
  TOGGLE_BUTTON,
  TOGGLE_MARGIN,
  TOGGLE_RISE,
  WIDE_RATIO,
  MAX_OVERLAY_WIDTH,
  MIN_OVERLAY_WIDTH,
  MIN_WIDEN_PX,
  DEFAULT_PILL,
  RECT_ROUNDING_SLACK_PX,
  sameWindowSize,
  wideWidthFor,
  canWiden,
  envelopeWidth,
  envelopeInset,
  windowRectFromPanel,
  panelRectFromWindow,
  pillRect,
  toggleRect,
  panelRightFor,
  clampPanelToWorkArea,
  rectsOverlap,
  migrateLegacyOverlayBounds,
}
