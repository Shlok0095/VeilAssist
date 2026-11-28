// Copyright (c) 2026 VeilAssist. All rights reserved.
// Shared vision payload encoding (queue screenshots + live capture).

const VISION_MAX_W = 960
const VISION_JPEG_QUALITY = 74

/**
 * @param {import('electron').NativeImage} img
 * @returns {string|null} raw base64 JPEG (no data: prefix)
 */
function visionEncodeFromNativeImage(img) {
  if (!img || typeof img.isEmpty !== 'function' || img.isEmpty()) return null
  let out = img
  const { width } = out.getSize()
  if (width > VISION_MAX_W) out = out.resize({ width: VISION_MAX_W })
  const jpeg = out.toJPEG(VISION_JPEG_QUALITY)
  if (!jpeg || !jpeg.length) return null
  return (Buffer.isBuffer(jpeg) ? jpeg : Buffer.from(jpeg)).toString('base64')
}

module.exports = {
  VISION_MAX_W,
  VISION_JPEG_QUALITY,
  visionEncodeFromNativeImage,
}