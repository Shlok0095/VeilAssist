// Copyright (c) 2026 VeilAssist. All rights reserved.
// Multi-display selective capture (Natively ScreenshotHelper stitch path).

const { desktopCapturer, screen } = require('electron')
const fs = require('fs').promises
const { computeThumbnailCrop } = require('./screenshotQueue')

function isMultiDisplaySelection(selection, displays = screen.getAllDisplays()) {
  if (!selection || !displays || displays.length < 2) return false
  let displaysHit = 0
  const selRight = selection.x + selection.width
  const selBottom = selection.y + selection.height
  for (const display of displays) {
    const { x: dx, y: dy, width: dWidth, height: dHeight } = display.bounds
    const intersectsX = selection.x < dx + dWidth && selRight > dx
    const intersectsY = selection.y < dy + dHeight && selBottom > dy
    if (intersectsX && intersectsY) displaysHit += 1
  }
  return displaysHit > 1
}

async function getDisplaysIntersectingSelection(selection) {
  const displays = screen.getAllDisplays()
  const selectionRight = selection.x + selection.width
  const selectionBottom = selection.y + selection.height
  const thumbSizes = [
    { width: 1280, height: 720 },
    { width: 960, height: 540 },
  ]
  let sources = null
  let lastErr = null
  for (const thumbSize of thumbSizes) {
    try {
      const got = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: thumbSize,
      })
      if (!got?.length) throw new Error('No screen sources available')
      sources = got
      break
    } catch (e) {
      lastErr = e
    }
  }
  if (!sources?.length) throw lastErr || new Error('No screen sources available')
  const sourceByDisplayId = new Map()
  for (const src of sources) {
    if (src.display_id != null) sourceByDisplayId.set(String(src.display_id), src)
  }
  const captures = []
  for (const display of displays) {
    const { x: dx, y: dy, width: dWidth, height: dHeight } = display.bounds
    const displayRight = dx + dWidth
    const displayBottom = dy + dHeight
    const intersectsX = selection.x < displayRight && selectionRight > dx
    const intersectsY = selection.y < displayBottom && selectionBottom > dy
    if (!intersectsX || !intersectsY) continue
    const intersection = {
      x: Math.max(selection.x, dx),
      y: Math.max(selection.y, dy),
      width: Math.min(selectionRight, displayRight) - Math.max(selection.x, dx),
      height: Math.min(selectionBottom, displayBottom) - Math.max(selection.y, dy),
    }
    const displayIdStr = String(display.id)
    let source = sourceByDisplayId.get(displayIdStr)
    if (!source) {
      const displayIndex = displays.findIndex((d) => d.id === display.id)
      source = sources[displayIndex] || sources[0]
    }
    if (!source?.thumbnail || source.thumbnail.isEmpty()) continue
    const sourceSize = source.thumbnail.getSize()
    const clampedCrop = computeThumbnailCrop(sourceSize, display.bounds, intersection)
    if (clampedCrop.width <= 0 || clampedCrop.height <= 0) continue
    const cropped = source.thumbnail.crop(clampedCrop)
    captures.push({ display, intersection, imageBuffer: cropped.toPNG() })
  }
  return captures
}

async function stitchImages(captures, selection) {
  if (!captures.length) throw new Error('No captures to stitch')
  if (captures.length === 1) return captures[0].imageBuffer
  const sharp = require('sharp')
  const outputWidth = Math.round(selection.width)
  const outputHeight = Math.round(selection.height)
  const composites = []
  for (const capture of captures) {
    const outputOffsetX = Math.round(capture.intersection.x - selection.x)
    const outputOffsetY = Math.round(capture.intersection.y - selection.y)
    const targetWidth = Math.round(capture.intersection.width)
    const targetHeight = Math.round(capture.intersection.height)
    const resizedBuffer = await sharp(capture.imageBuffer)
      .resize(targetWidth, targetHeight, { fit: 'fill' })
      .png()
      .toBuffer()
    composites.push({ input: resizedBuffer, left: outputOffsetX, top: outputOffsetY })
  }
  return sharp({
    create: {
      width: outputWidth,
      height: outputHeight,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(composites)
    .png()
    .toBuffer()
}

async function captureStitchedDesktopArea(outputPath, area) {
  const captures = await getDisplaysIntersectingSelection(area)
  if (!captures.length) throw new Error('Region capture failed: no display intersection')
  const stitched = await stitchImages(captures, area)
  await fs.writeFile(outputPath, stitched)
}

module.exports = {
  isMultiDisplaySelection,
  getDisplaysIntersectingSelection,
  stitchImages,
  captureStitchedDesktopArea,
}