// Copyright (c) 2026 VeilAssist. All rights reserved.
// JPEG thumbnails of screenshots attached to an answer (aligned with Natively usagePreviews.ts).

const fs = require('fs').promises

const USAGE_PREVIEW_MAX_EDGE = 1280
const USAGE_PREVIEW_MAX_IMAGES = 4
const USAGE_PREVIEW_JPEG_QUALITY = 70

/**
 * @param {string[]} imagePaths
 * @returns {Promise<string[]>} data:image/jpeg;base64,... URLs
 */
async function makeUsagePreviews(imagePaths) {
  const paths = [...new Set((imagePaths ?? []).filter((p) => typeof p === 'string' && p.length > 0))].slice(
    0,
    USAGE_PREVIEW_MAX_IMAGES,
  )
  if (paths.length === 0) return []

  let sharp
  try {
    sharp = require('sharp')
  } catch {
    return []
  }

  const previews = []
  for (const imagePath of paths) {
    try {
      const input = await fs.readFile(imagePath)
      const jpeg = await sharp(input)
        .rotate()
        .resize({
          width: USAGE_PREVIEW_MAX_EDGE,
          height: USAGE_PREVIEW_MAX_EDGE,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .flatten({ background: '#000000' })
        .jpeg({ quality: USAGE_PREVIEW_JPEG_QUALITY })
        .toBuffer()
      previews.push(`data:image/jpeg;base64,${jpeg.toString('base64')}`)
    } catch {
      /* skip unreadable frame */
    }
  }
  return previews
}

module.exports = {
  USAGE_PREVIEW_MAX_EDGE,
  USAGE_PREVIEW_MAX_IMAGES,
  USAGE_PREVIEW_JPEG_QUALITY,
  makeUsagePreviews,
}