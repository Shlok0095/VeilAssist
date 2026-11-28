// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * Overlapping transcript chunks for long meeting Ask / recap context.
 */

const { formatNormalizedSegment } = require('./transcriptSpeaker.cjs')

const DEFAULT_CHUNK_TARGET_TOKENS = 3000
const DEFAULT_OVERLAP_TARGET_TOKENS = 300
const DEFAULT_SHORT_THRESHOLD_TOKENS = 1500
const CHARS_PER_TOKEN = 4

function tokenEstimate(text) {
  return Math.ceil(String(text || '').length / CHARS_PER_TOKEN)
}

class TranscriptChunker {
  constructor(options = {}) {
    this.chunkTargetTokens = Math.max(250, options.chunkTargetTokens ?? DEFAULT_CHUNK_TARGET_TOKENS)
    this.overlapTargetTokens = Math.max(0, options.overlapTargetTokens ?? DEFAULT_OVERLAP_TARGET_TOKENS)
    this.shortTranscriptThresholdTokens = Math.max(
      250,
      options.shortTranscriptThresholdTokens ?? DEFAULT_SHORT_THRESHOLD_TOKENS,
    )
    if (this.overlapTargetTokens >= this.chunkTargetTokens) {
      throw new Error('TranscriptChunker overlapTargetTokens must be less than chunkTargetTokens')
    }
  }

  chunk(transcript) {
    const segments = transcript?.segments || []
    if (!segments.length) return []
    const totalTokens =
      Number(transcript.totalTokensEstimate) ||
      segments.reduce((sum, seg) => sum + tokenEstimate(formatNormalizedSegment(seg)), 0)
    if (totalTokens <= this.shortTranscriptThresholdTokens) {
      return [this.buildChunk(0, segments, false)]
    }
    const chunks = []
    let current = []
    let currentTokens = 0
    for (const segment of segments) {
      const segmentTokens = tokenEstimate(formatNormalizedSegment(segment))
      if (current.length > 0 && currentTokens + segmentTokens > this.chunkTargetTokens) {
        chunks.push(this.buildChunk(chunks.length, current, chunks.length > 0))
        current = this.calculateOverlap(current)
        currentTokens = current.reduce((sum, seg) => sum + tokenEstimate(formatNormalizedSegment(seg)), 0)
      }
      current.push(segment)
      currentTokens += segmentTokens
    }
    if (current.length) chunks.push(this.buildChunk(chunks.length, current, chunks.length > 0))
    return chunks
  }

  calculateOverlap(segments) {
    if (this.overlapTargetTokens <= 0) return []
    const overlap = []
    let tokens = 0
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      const segmentTokens = tokenEstimate(formatNormalizedSegment(segments[i]))
      if (overlap.length > 0 && tokens + segmentTokens > this.overlapTargetTokens) break
      overlap.unshift(segments[i])
      tokens += segmentTokens
      if (overlap.length >= 6) break
    }
    return overlap
  }

  buildChunk(chunkIndex, segments, overlapFromPrevious) {
    const text = segments.map(formatNormalizedSegment).join('\n')
    const timestamps = segments.map((s) => s.timestamp).filter((t) => typeof t === 'number' && t > 0)
    return {
      chunkIndex,
      segments,
      text,
      charCount: text.length,
      tokenEstimate: tokenEstimate(text),
      overlapFromPrevious,
      timeRange: timestamps.length
        ? { startMs: Math.min(...timestamps), endMs: Math.max(...timestamps) }
        : {},
      segmentIds: segments.map((s) => s.segmentId),
    }
  }
}

module.exports = {
  TranscriptChunker,
  tokenEstimate,
  DEFAULT_CHUNK_TARGET_TOKENS,
  DEFAULT_OVERLAP_TARGET_TOKENS,
  DEFAULT_SHORT_THRESHOLD_TOKENS,
}
