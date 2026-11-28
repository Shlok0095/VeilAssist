// Copyright (c) 2026 VeilAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.
//
// Natively App bundle (lY / cY / fence split): while react-code streaming, reveal length
// snaps to the end of the fence block the cursor is inside — never typewriters through code.

/**
 * @typedef {{ kind: 'fence'|'prose', start: number, end: number, closed: boolean, lang?: string }} StreamBlock
 */

/**
 * Split markdown into prose + fenced blocks with absolute offsets (Natively qp-ish).
 * Unclosed fence at EOF spans to text.length and closed=false.
 * @param {string} text
 * @returns {StreamBlock[]}
 */
export function parseStreamBlocks(text) {
  const s = String(text || '')
  /** @type {StreamBlock[]} */
  const blocks = []
  if (!s) return blocks

  const fenceRe = /(^|\n)([ \t]*)(```|~~~)([^\n]*)\n?/g
  let last = 0
  let m
  while ((m = fenceRe.exec(s)) !== null) {
    const openAt = m.index + (m[1] ? m[1].length : 0)
    if (openAt > last) {
      blocks.push({ kind: 'prose', start: last, end: openAt, closed: true })
    }
    const marker = m[3]
    const lang = String(m[4] || '').trim().split(/\s+/)[0] || ''
    const contentStart = fenceRe.lastIndex
    const closeRe = new RegExp(`(^|\\n)([ \\t]*)${marker.replace(/`/g, '\\`')}[ \\t]*(?=\\n|$)`, 'g')
    closeRe.lastIndex = contentStart
    const close = closeRe.exec(s)
    if (close) {
      const closeAt = close.index + (close[1] ? close[1].length : 0)
      const end = closeAt + close[0].length - (close[1] ? close[1].length : 0)
      // Include trailing newline after closing fence when present.
      let absEnd = close.index + close[0].length
      if (s[absEnd] === '\n') absEnd += 1
      blocks.push({ kind: 'fence', start: openAt, end: absEnd, closed: true, lang })
      last = absEnd
      fenceRe.lastIndex = absEnd
    } else {
      blocks.push({ kind: 'fence', start: openAt, end: s.length, closed: false, lang })
      last = s.length
      break
    }
  }
  if (last < s.length) {
    blocks.push({ kind: 'prose', start: last, end: s.length, closed: true })
  }
  return blocks
}

export function countClosedFences(blocks) {
  if (!Array.isArray(blocks)) return 0
  let n = 0
  for (const b of blocks) if (b && b.kind === 'fence' && b.closed) n += 1
  return n
}

/**
 * Natively lY: if reveal cursor sits inside a fence block, snap to min(block.end, maxLen).
 * @param {StreamBlock[]} blocks
 * @param {number} revealedLen
 * @param {number} maxLen
 */
export function advanceRevealThroughFenceBlocks(blocks, revealedLen, maxLen) {
  if (!Array.isArray(blocks) || !Number.isFinite(revealedLen) || !Number.isFinite(maxLen)) {
    return revealedLen
  }
  const n = revealedLen
  const s = maxLen
  for (const a of blocks) {
    if (a && a.kind === 'fence' && n >= a.start && n < a.end) {
      return Math.max(n, Math.min(a.end, s))
    }
  }
  return n
}

/**
 * After a normal char reveal step, apply Natively's react-code block snap when fences exist.
 * @param {string} fullText
 * @param {number} revealedLen
 */
export function snapRevealForCodeStream(fullText, revealedLen) {
  const text = String(fullText || '')
  const blocks = parseStreamBlocks(text)
  if (!blocks.some((b) => b.kind === 'fence')) return revealedLen
  return advanceRevealThroughFenceBlocks(blocks, revealedLen, text.length)
}
