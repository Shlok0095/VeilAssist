// Copyright (c) 2026 VeilAssist. All rights reserved.
// Strips a leading <think> / <thinking> / <reasoning> block from a streamed answer.
//
// Ported from Natively's electron/llm/reasoningTagFilter.ts (nativelyevidences/sources/llm/reasoningTagFilter.js),
// which is loaded as the oracle in scripts/test-answer-template-parity.cjs. Reasoning models served through
// OpenAI-compatible endpoints (Qwen3 on Groq, DeepSeek, some NIM models) sometimes put their chain of thought inline in
// the content stream. Without this it appears in the answer panel as the first lines of the answer.

const REASONING_TAGS = new Set(['think', 'thinking', 'reasoning', 'reason'])
const MAX_OPEN_TAG_CHARS = 200
const MAX_ABSORBED_CHARS = 4e4

class StreamingReasoningFilter {
  constructor() {
    this.mode = 'scanning'
    /** Bytes held back: a partial tag while scanning, a partial close tag while suppressing. */
    this.buf = ''
    /** Everything swallowed inside the current block, kept so a flush is never blank. */
    this.absorbed = ''
    /** Literal close tag for the block currently open, e.g. `</mm:think>`. */
    this.closeTag = ''
    /** True once a reasoning block was fully consumed. */
    this.strippedBlock = false
  }

  /** Feed one streamed chunk. Returns the text to emit: maybe empty (held back) or longer than the input. */
  feed(chunk) {
    if (this.mode === 'passthrough') return chunk
    if (!chunk) return ''
    this.buf += chunk
    return this.drain()
  }

  /**
   * Call once the stream has ended. Returns whatever is still held: a partial tag that turned out to be ordinary text,
   * or (when the model never closed its block) the absorbed reasoning, because showing that beats showing nothing.
   */
  finish() {
    if (this.mode === 'passthrough') return ''
    const tail = this.mode === 'suppressing' ? this.absorbed + this.buf : this.buf
    this.mode = 'passthrough'
    this.buf = ''
    this.absorbed = ''
    return tail
  }

  drain() {
    let out = ''
    for (;;) {
      if (this.mode === 'passthrough') {
        out += this.buf
        this.buf = ''
        return out
      }
      if (this.mode === 'trimming') {
        const trimmed = this.buf.replace(/^\s+/, '')
        this.buf = trimmed
        if (trimmed === '') return out
        this.mode = 'passthrough'
        continue
      }
      if (this.mode === 'scanning') {
        const lead = this.buf.replace(/^\s+/, '')
        if (lead === '') return out
        if (!lead.startsWith('<')) {
          this.mode = 'passthrough'
          continue
        }
        const ltIndex = this.buf.length - lead.length
        const gtIndex = this.buf.indexOf('>', ltIndex)
        if (gtIndex === -1) {
          if (this.buf.length - ltIndex > MAX_OPEN_TAG_CHARS) {
            this.mode = 'passthrough'
            continue
          }
          return out
        }
        const rawName = this.buf.slice(ltIndex + 1, gtIndex).trim().split(/[\s/]/)[0] || ''
        const bareName = rawName.includes(':') ? rawName.slice(rawName.indexOf(':') + 1) : rawName
        if (!REASONING_TAGS.has(bareName.toLowerCase())) {
          this.mode = 'passthrough'
          continue
        }
        this.closeTag = `</${rawName}>`
        this.mode = 'suppressing'
        this.absorbed = ''
        this.buf = this.buf.slice(gtIndex + 1)
        continue
      }
      const closeAt = this.buf.toLowerCase().indexOf(this.closeTag.toLowerCase())
      if (closeAt !== -1) {
        this.strippedBlock = true
        this.buf = this.buf.slice(closeAt + this.closeTag.length)
        this.absorbed = ''
        this.mode = 'trimming'
        continue
      }
      const keep = Math.max(0, this.closeTag.length - 1)
      if (this.buf.length > keep) {
        this.absorbed += this.buf.slice(0, this.buf.length - keep)
        this.buf = this.buf.slice(this.buf.length - keep)
      }
      if (this.absorbed.length > MAX_ABSORBED_CHARS) {
        console.warn(`[ReasoningFilter] ${this.closeTag} never arrived after ${this.absorbed.length} chars — releasing the buffer.`)
        out += this.absorbed
        this.absorbed = ''
        this.mode = 'passthrough'
        continue
      }
      return out
    }
  }
}

function stripLeadingReasoningBlock(text) {
  if (!text) return text
  const f = new StreamingReasoningFilter()
  return f.feed(text) + f.finish()
}

module.exports = { StreamingReasoningFilter, stripLeadingReasoningBlock }
