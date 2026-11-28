// Copyright (c) 2026 VeilAssist. All rights reserved.
// The tiny markdown dialect connectors use. A recap summary is normalised to just three block kinds:
//   "## Heading", "- bullet" and plain paragraph lines,
// with two inline forms: **bold** and [label](https://link). Everything else is treated as plain text.

const MAX_SUMMARY_CHARS = 30000

// Control characters other than tab and newline are dropped from anything we ingest.
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g

const LINK_RE = /\[([^\]\n]{1,300})\]\(([^()\s]{1,2000})\)/y
const BOLD_RE = /\*\*(?=\S)(.+?)(?<=\S)\*\*/y

function safeHttpUrl(value) {
  const text = String(value || '')
  if (!/^https?:\/\//i.test(text)) return null
  try {
    const url = new URL(text)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

/**
 * Split a line into inline segments: { text } | { text, bold: true } | { text, url }.
 * A link whose address is not plain http(s) keeps its label and loses the address.
 */
function parseInline(input) {
  const s = String(input == null ? '' : input)
  const out = []
  let buf = ''
  const flush = () => {
    if (buf) {
      out.push({ text: buf })
      buf = ''
    }
  }
  let i = 0
  while (i < s.length) {
    const ch = s[i]
    if (ch === '[') {
      LINK_RE.lastIndex = i
      const m = LINK_RE.exec(s)
      if (m) {
        flush()
        const url = safeHttpUrl(m[2])
        out.push(url ? { text: m[1], url } : { text: m[1] })
        i = LINK_RE.lastIndex
        continue
      }
    } else if (ch === '*' && s[i + 1] === '*') {
      BOLD_RE.lastIndex = i
      const m = BOLD_RE.exec(s)
      if (m) {
        flush()
        out.push({ text: m[1], bold: true })
        i = BOLD_RE.lastIndex
        continue
      }
    }
    buf += ch
    i += 1
  }
  flush()
  return out
}

/** Inline markup removed: bold markers dropped, a link becomes "label (url)". */
function stripInline(input) {
  return parseInline(input)
    .map((seg) => (seg.url && seg.text !== seg.url ? `${seg.text} (${seg.url})` : seg.text))
    .join('')
}

/** Break text into pieces of at most `max` characters, preferring a space near the end and never splitting a surrogate pair. */
function splitText(text, max) {
  const s = String(text == null ? '' : text)
  if (s.length <= max) return s ? [s] : []
  const pieces = []
  let start = 0
  while (start < s.length) {
    let end = Math.min(s.length, start + max)
    if (end < s.length) {
      const window = s.slice(start, end)
      const space = window.lastIndexOf(' ')
      if (space > max * 0.8) end = start + space + 1
      const code = s.charCodeAt(end - 1)
      if (code >= 0xd800 && code <= 0xdbff) end -= 1 // do not cut between a surrogate pair
    }
    pieces.push(s.slice(start, end))
    start = end
  }
  return pieces
}

function cleanText(value) {
  return String(value == null ? '' : value)
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_RE, '')
    .replace(/\t/g, ' ')
}

/**
 * Reduce any markdown-ish summary to the dialect above. Headings of any level become "## ", every list style
 * becomes "- ", code fences and rules are dropped, blank lines separate sections. Capped at MAX_SUMMARY_CHARS.
 */
function normalizeSummaryMarkdown(summary, { max = MAX_SUMMARY_CHARS } = {}) {
  const lines = cleanText(summary).split('\n')
  const out = []
  let inFence = false
  for (const original of lines) {
    let line = original.replace(/\s+$/, '')
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (!line.trim()) continue
    if (!inFence) {
      if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) continue // horizontal rule
      line = line.replace(/^\s*(?:>\s?)+/, '') // block quotes
    }
    const text = line.trim()
    if (!text) continue
    if (!inFence) {
      const heading = text.match(/^#{1,6}\s+(.+?)\s*#*$/)
      if (heading) {
        const title = heading[1]
          .replace(/\*\*(.+?)\*\*/g, '$1')
          .replace(/[\s:]+$/, '')
          .trim()
        if (title) out.push({ kind: 'heading', text: title })
        continue
      }
      const bullet = text.match(/^(?:[-*+•]|\d{1,3}[.)])\s+(.+)$/)
      if (bullet) {
        const body = bullet[1].replace(/^\[[ xX]\]\s+/, '').trim()
        if (body) out.push({ kind: 'bullet', text: body })
        continue
      }
    }
    out.push({ kind: 'paragraph', text })
  }

  const result = []
  let used = 0
  let shortened = false
  const note = '(Shortened for sending.)'
  for (const block of out) {
    const rendered = block.kind === 'heading' ? `## ${block.text}` : block.kind === 'bullet' ? `- ${block.text}` : block.text
    const extra = rendered.length + 2
    if (used + extra > max - note.length - 2) {
      shortened = true
      break
    }
    if (block.kind === 'heading' && result.length) result.push('')
    result.push(rendered)
    used += extra
  }
  if (shortened) result.push('', note)
  return result.join('\n').trim()
}

/** The blocks of a dialect string: [{ type: 'heading' | 'bullet' | 'paragraph', text }]. */
function parseBlocks(markdown) {
  const blocks = []
  for (const raw of cleanText(markdown).split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (!line.trim()) continue
    const heading = line.match(/^##\s+(.*)$/)
    if (heading) {
      if (heading[1].trim()) blocks.push({ type: 'heading', text: heading[1].trim() })
      continue
    }
    const bullet = line.match(/^-\s+(.*)$/)
    if (bullet) {
      if (bullet[1].trim()) blocks.push({ type: 'bullet', text: bullet[1].trim() })
      continue
    }
    blocks.push({ type: 'paragraph', text: line.trim() })
  }
  return blocks
}

module.exports = {
  MAX_SUMMARY_CHARS,
  CONTROL_RE,
  safeHttpUrl,
  parseInline,
  stripInline,
  splitText,
  cleanText,
  normalizeSummaryMarkdown,
  parseBlocks,
}
