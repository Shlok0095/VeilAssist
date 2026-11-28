// Copyright (c) 2026 ShadowAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, memo, useState } from 'react'
import { SpeakerTranscriptBlock } from '../../shared/SpeakerTranscriptText'
import { createIpcShim } from '../../shared/ipcShim'
import { useStreamPreview } from '../streamPreviewStore.js'
import { isStructuredCodingAnswer } from '../codingAnswerLayout.js'
import { ScreenshotUsageStrip } from './ScreenshotUsageStrip.jsx'
import { createInertialScroller } from '../inertialScroll.js'
import { codeLineNumbers, codeOverflowSides, displayLanguageName } from '../codeBlockView.js'
import { createFollowController, decideMessagesFollow, CHAT_NOTES } from '../overlayFlow.js'
import {
  createRevealState,
  stepReveal,
  formatStreamRevealHtml,
  streamRevealModeFor,
} from '../streamReveal.js'
import { snapRevealForCodeStream } from '../streamCodeBlocks.js'

const ipc = createIpcShim()

/** User / heard transcript / assistant replies grouped into exchanges. Hint rows are not part of any exchange. */
function groupMessagesIntoTurns(list) {
  const turns = []
  let turn = { user: null, heard: null, replies: [], id: 't0' }
  let tid = 0
  for (const m of list) {
    if (m.role === 'hint') continue
    if (m.role === 'user') {
      if (turn.user != null || turn.heard != null || turn.replies.length > 0) {
        turns.push(turn)
        tid += 1
        turn = { user: null, heard: null, replies: [], id: `t${tid}` }
      }
      turn.user = m
    } else if (m.role === 'heard') {
      if (turn.replies.length > 0) {
        turns.push(turn)
        tid += 1
        turn = { user: null, heard: null, replies: [], id: `t${tid}` }
      }
      if (turn.heard != null) {
        turns.push(turn)
        tid += 1
        turn = { user: null, heard: null, replies: [], id: `t${tid}` }
      }
      turn.heard = m
    } else if (m.role === 'ai' || m.role === 'error' || m.role === 'note') {
      // Every ask leaves a question card; an answer with no user/heard before it (an auto answer) is its own exchange.
      if (turn.replies.length > 0) {
        turns.push(turn)
        tid += 1
        turn = { user: null, heard: null, replies: [], id: `t${tid}` }
      }
      turn.replies.push(m)
    }
  }
  if (turn.user != null || turn.heard != null || turn.replies.length > 0) turns.push(turn)
  return turns
}
import hljs from './hljsRegister'
import 'highlight.js/styles/tokyo-night-dark.min.css'
// Note: allowCode is always true — the LLM controls whether code appears; display must not strip it.

const LANG_MAP = {
  js: 'javascript',
  javascript: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  jsx: 'javascript',
  py: 'python',
  python: 'python',
  rb: 'ruby',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  cpp: 'cpp',
  cxx: 'cpp',
  cc: 'cpp',
  h: 'cpp',
  cs: 'csharp',
  c: 'c',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  shell: 'bash',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  sql: 'sql',
  html: 'xml',
  xml: 'xml',
  css: 'css',
  scss: 'scss',
  md: 'markdown',
  plaintext: 'plaintext',
  text: 'plaintext',
}

function normalizeLang(l) {
  const k = (l || '').toLowerCase().trim()
  return LANG_MAP[k] || k || 'plaintext'
}

function isProseFenceLang(lang) {
  const l = String(lang || '').trim().toLowerCase()
  return !l || l === 'plaintext' || l === 'text'
}

function looksLikeCodeBlock(content) {
  const t = String(content || '')
  return /[{;}=]|^\s*(def |class |function |import |const |let |var |#include|public |private |for\s*\(|while\s*\()/m.test(t)
}

/**
 * Parse markdown into structured nodes.
 * Supported: fenced code blocks, h1/h2/h3, ul with indented sub-bullets,
 * ol with indented sub-items, horizontal rules (---), blockquotes (>), paragraphs.
 * Unclosed ``` at EOF still yields a code block (for streaming).
 */
/**
 * InterviewMan cZb-ish prep before markdown paint:
 * - turn • glyphs into "- " list markers our parser understands
 * - drop Takeaway labels models sometimes still emit
 */
function normalizeInterviewAnswerMarkdown(text) {
  let t = String(text || '')
  if (!t) return ''
  t = t.replace(/^\*\*Takeaway:\*\*\s*/gim, '')
  t = t.replace(/^Takeaway:\s*/gim, '')
  t = t.replace(/^([ \t]*)•[ \t]+/gm, '$1- ')
  t = t.replace(/^([ \t]*)•/gm, '$1- ')
  return t
}

function parseMarkdown(text) {
  const lines = normalizeInterviewAnswerMarkdown(text).split('\n')
  const out = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // Fenced code block
    if (/^```(\w*)/.test(line)) {
      const lang = line.slice(3).trim()
      const block = []
      i++
      while (i < lines.length && !lines[i].startsWith('```')) {
        block.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      const content = block.join('\n')
      if (isProseFenceLang(lang) && !looksLikeCodeBlock(content)) {
        for (const proseLine of content.split('\n')) {
          const trimmed = proseLine.trim()
          if (trimmed) out.push({ type: 'p', content: trimmed })
        }
      } else {
        out.push({ type: 'code', lang, content })
      }
      continue
    }

    // Horizontal rule
    if (/^---+\s*$/.test(line)) {
      out.push({ type: 'hr' })
      i++
      continue
    }

    // Headings
    if (/^###\s+(.+)$/.test(line)) { out.push({ type: 'h3', content: RegExp.$1 }); i++; continue }
    if (/^##\s+(.+)$/.test(line))  { out.push({ type: 'h2', content: RegExp.$1 }); i++; continue }
    if (/^#\s+(.+)$/.test(line))   { out.push({ type: 'h1', content: RegExp.$1 }); i++; continue }

    // Blockquote
    if (/^>\s?(.*)$/.test(line)) {
      const items = []
      while (i < lines.length && /^>\s?(.*)$/.test(lines[i])) {
        items.push(lines[i].replace(/^>\s?/, ''))
        i++
      }
      out.push({ type: 'blockquote', items })
      continue
    }

    // Unordered list (top-level "-" or "*"), supporting indented sub-bullets ("  -")
    if (/^[-*]\s+(.+)$/.test(line)) {
      const items = []
      while (i < lines.length) {
        const l = lines[i]
        if (/^[-*]\s+(.+)$/.test(l)) {
          const text = RegExp.$1
          const subs = []
          i++
          while (i < lines.length && /^[ \t]{2,}[-*]\s+(.+)$/.test(lines[i])) {
            subs.push(lines[i].replace(/^[ \t]+[-*]\s+/, ''))
            i++
          }
          items.push({ text, subs })
        } else {
          break
        }
      }
      out.push({ type: 'ul', items })
      continue
    }

    // Ordered list
    if (/^\d+\.\s+(.+)$/.test(line)) {
      const items = []
      while (i < lines.length) {
        const l = lines[i]
        if (/^\d+\.\s+(.+)$/.test(l)) {
          const text = RegExp.$1
          const subs = []
          i++
          while (i < lines.length && /^[ \t]{2,}[-*]\s+(.+)$/.test(lines[i])) {
            subs.push(lines[i].replace(/^[ \t]+[-*]\s+/, ''))
            i++
          }
          items.push({ text, subs })
        } else {
          break
        }
      }
      out.push({ type: 'ol', items })
      continue
    }

    if (line.trim()) {
      out.push({ type: 'p', content: line })
    }
    i++
  }
  return out
}

/** Parsed markdown cache — avoids re-parsing all history when a new answer commits. */
const parsedMarkdownCache = new Map()
const PARSED_MARKDOWN_CACHE_MAX = 240

function getCachedParsedMarkdown(cacheKey, text) {
  const t = String(text || '')
  if (!cacheKey || !t) return parseMarkdown(t)
  const hit = parsedMarkdownCache.get(cacheKey)
  if (hit && hit.text === t) return hit.nodes
  const nodes = parseMarkdown(t)
  parsedMarkdownCache.set(cacheKey, { text: t, nodes })
  if (parsedMarkdownCache.size > PARSED_MARKDOWN_CACHE_MAX) {
    const oldest = parsedMarkdownCache.keys().next().value
    parsedMarkdownCache.delete(oldest)
  }
  return nodes
}

/** Takeaway block: 2–3 sentences or a short paragraph (not a single clipped line). */
function takeawayFromText(text) {
  const t = String(text || '')
    .trim()
    .replace(/^\*\*Takeaway:\*\*\s*/i, '')
    .trim()
  if (!t) return ''
  if (t.length <= 320) return t
  const sentences = t.split(/(?<=[.!?।])\s+/).filter(Boolean)
  if (sentences.length >= 2) return sentences.slice(0, 3).join(' ')
  return `${t.slice(0, 300).trim()}…`
}

/** Split parsed nodes: takeaway + prose + always-visible code + collapsible lists only. */
function partitionForBrief(nodes, { listFirst = false } = {}) {
  if (isStructuredCodingAnswer(nodes)) {
    return { takeaway: '', prose: nodes.slice(), code: [], details: [], ordered: true }
  }
  let takeaway = ''
  const prose = []
  const code = []
  const details = []
  let afterDetailsMarker = false
  // InterviewMan Bullet Points answers are "- " lists — keep them as the main panel body.
  // Do not invent a Takeaway card that steals the first line of a list-led answer.
  const startsWithList = listFirst || (nodes[0] && (nodes[0].type === 'ul' || nodes[0].type === 'ol'))

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]
    if (n.type === 'code') {
      code.push(n)
      continue
    }
    if (n.type === 'h2' && /takeaway/i.test(n.content)) {
      const chunks = []
      i++
      while (i < nodes.length && (nodes[i].type === 'p' || nodes[i].type === 'blockquote')) {
        chunks.push(String(nodes[i].content || '').trim())
        i++
      }
      i--
      takeaway = takeawayFromText(chunks.join(' '))
      continue
    }
    if ((n.type === 'h2' && /details/i.test(n.content)) || n.type === 'hr') {
      afterDetailsMarker = true
      continue
    }
    if (n.type === 'ul' || n.type === 'ol') {
      if (afterDetailsMarker) details.push(n)
      else prose.push(n)
      continue
    }
    if (!takeaway && n.type === 'p' && !startsWithList) {
      const stripped = String(n.content || '')
        .trim()
        .replace(/^\*\*Takeaway:\*\*\s*/i, '')
        .trim()
      takeaway = takeawayFromText(stripped)
      continue
    }
    if (n.type === 'p' || n.type === 'blockquote') prose.push(n)
    else if (n.type === 'h1' || n.type === 'h2' || n.type === 'h3') {
      if (!/details/i.test(n.content)) prose.push(n)
    }
  }

  if (!takeaway && !startsWithList && prose.length) {
    const first = prose[0]
    if (first?.type === 'p') {
      takeaway = takeawayFromText(first.content)
      prose.shift()
    }
  }

  return { takeaway, prose, code, details }
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function renderInline(text) {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong class="font-semibold" style="color:rgba(220,238,248,0.95)">$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em class="italic" style="color:rgba(200,225,240,0.75)">$1</em>')
    .replace(/`([^`]+)`/g, '<code class="rounded px-1 py-0.5 text-[0.85em] font-mono" style="background:rgba(160,210,238,0.12);color:rgba(200,235,255,0.90)">$1</code>')
}

function CodeBlock({ lang, content, suppressHighlight }) {
  const [copied, setCopied] = useState(false)
  const [html, setHtml] = useState('')
  const copiedTimerRef = useRef(null)

  useEffect(() => () => {
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
  }, [])

  useEffect(() => {
    if (suppressHighlight || !content) {
      setHtml('')
      return undefined
    }
    let cancelled = false
    const highlight = () => {
      if (cancelled) return
      const l = normalizeLang(lang)
      try {
        if (l !== 'plaintext' && hljs.getLanguage(l)) {
          setHtml(hljs.highlight(content, { language: l, ignoreIllegals: true }).value)
          return
        }
      } catch (_) {}
      setHtml(escapeHtml(content))
    }
    const idleId = typeof window.requestIdleCallback === 'function'
      ? window.requestIdleCallback(highlight, { timeout: 150 })
      : window.setTimeout(highlight, 0)
    return () => {
      cancelled = true
      if (typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId)
      } else {
        clearTimeout(idleId)
      }
    }
  }, [content, lang, suppressHighlight])

  const copy = () => {
    if (window.shadowAPI) window.shadowAPI.invoke('clipboard-write-text', content)
    else void navigator.clipboard?.writeText(content)
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
    setCopied(true)
    copiedTimerRef.current = setTimeout(() => {
      copiedTimerRef.current = null
      setCopied(false)
    }, 2000)
  }

  // The scrollbar is hidden, so a soft fade on the side that still has code says "there is more": it follows the scroll
  // position (and the block's width changing as the panel is resized or the answer streams in).
  const preRef = useRef(null)
  const [more, setMore] = useState({ left: false, right: false })
  const measureMore = useCallback(() => {
    const el = preRef.current
    if (!el) return
    const next = codeOverflowSides(el.scrollLeft, el.clientWidth, el.scrollWidth)
    setMore((prev) => (prev.left === next.left && prev.right === next.right ? prev : next))
  }, [])
  useEffect(() => {
    measureMore()
    const el = preRef.current
    if (!el || typeof ResizeObserver !== 'function') return undefined
    const ro = new ResizeObserver(measureMore)
    ro.observe(el)
    return () => ro.disconnect()
  }, [measureMore, html, content])

  const lineNumbers = useMemo(() => codeLineNumbers(content), [content])

  return (
    <div className="crystal-code-block group relative my-3 w-full overflow-hidden rounded-xl shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
      {/* Headerless like Natively's code block: the language and Copy ride in one chip that shows on hover / focus. */}
      <div className="crystal-code-chrome">
        <span className="font-mono text-[10px] font-medium tracking-wide">{displayLanguageName(lang)}</span>
        <button
          type="button"
          onClick={copy}
          aria-label="Copy code"
          className={`cursor-default text-[10px] font-medium transition-colors hover:text-white ${
            copied ? 'text-[rgba(200,235,255,0.95)]' : ''
          }`}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre
        ref={preRef}
        onScroll={measureMore}
        data-more-left={more.left ? 'true' : undefined}
        data-more-right={more.right ? 'true' : undefined}
        className="code-scroll-x max-w-full overflow-x-auto p-3 font-mono text-[12.5px] leading-[1.65] crystal-answer-text"
        style={{ tabSize: 2 }}
      >
        <div className="flex min-w-max">
          <span aria-hidden="true" className="crystal-code-gutter select-none whitespace-pre pr-3 text-right">
            {lineNumbers}
          </span>
          {html ? (
            <code className="hljs !bg-transparent block text-left" dangerouslySetInnerHTML={{ __html: html }} />
          ) : (
            <code className="block whitespace-pre" style={{ color: 'rgba(200,225,240,0.82)' }}>
              {content}
            </code>
          )}
        </div>
      </pre>
    </div>
  )
}

/**
 * Structural equality for parsed markdown nodes. parseMarkdown() returns fresh objects on every call, so
 * reference equality never matches; comparing the few string fields is far cheaper than re-running
 * renderInline() (escape + three regex passes) and re-creating the element tree for every block.
 */
function sameMarkdownNode(a, b) {
  if (a === b) return true
  if (!a || !b || a.type !== b.type) return false
  if (a.content !== b.content || a.lang !== b.lang) return false
  const ai = a.items
  const bi = b.items
  if (ai === bi) return true
  if (!ai || !bi || ai.length !== bi.length) return false
  for (let i = 0; i < ai.length; i++) {
    const x = ai[i]
    const y = bi[i]
    if (x === y) continue
    if (typeof x === 'string' || typeof y === 'string') return false
    if (!x || !y || x.text !== y.text) return false
    const xs = x.subs
    const ys = y.subs
    if (xs === ys) continue
    if (!xs || !ys || xs.length !== ys.length) return false
    for (let k = 0; k < xs.length; k++) if (xs[k] !== ys[k]) return false
  }
  return true
}

/**
 * One rendered markdown block. Memoized on node *content*, so while an answer streams only the block
 * that is still growing re-renders — earlier paragraphs, lists and code blocks are skipped entirely.
 */
const MarkdownNode = memo(
  function MarkdownNode({ n, suppressHighlight }) {
    if (n.type === 'code') return <CodeBlock lang={n.lang} content={n.content} suppressHighlight={suppressHighlight} />
    if (n.type === 'hr') return <hr className="crystal-divider my-3 border-t" />
    if (n.type === 'h1')
      return (
        <h1
          className="mb-1.5 mt-3 crystal-divider border-b pb-1 text-base font-bold first:mt-0"
          style={{ color: 'rgba(225, 240, 250, 0.95)' }}
          dangerouslySetInnerHTML={{ __html: renderInline(n.content) }}
        />
      )
    if (n.type === 'h2')
      return (
        <h2
          className="mb-1 mt-2 text-sm font-bold first:mt-0"
          style={{ color: 'rgba(215, 232, 245, 0.92)' }}
          dangerouslySetInnerHTML={{ __html: renderInline(n.content) }}
        />
      )
    if (n.type === 'h3')
      return (
        <h3
          className="mb-0.5 mt-2 text-[13px] font-semibold first:mt-0"
          style={{ color: 'rgba(200, 230, 248, 0.88)' }}
          dangerouslySetInnerHTML={{ __html: renderInline(n.content) }}
        />
      )
    if (n.type === 'blockquote')
      return (
        <blockquote className="my-1.5 border-l-2 pl-3 text-[13px] italic crystal-muted" style={{ borderColor: 'rgba(180,225,255,0.35)' }}>
          {n.items.map((x, j) => (
            <p key={j} dangerouslySetInnerHTML={{ __html: renderInline(x) }} />
          ))}
        </blockquote>
      )
    if (n.type === 'ul')
      return (
        <ul className="my-1.5 space-y-1 pl-4">
          {n.items.map((item, j) => (
            <li key={j} className="flex flex-col gap-0.5">
              <span className="flex gap-1.5">
                <span className="mt-[0.4em] h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: 'rgba(180,225,255,0.45)' }} />
                <span className="min-w-0" dangerouslySetInnerHTML={{ __html: renderInline(item.text) }} />
              </span>
              {item.subs?.length > 0 && (
                <ul className="mt-0.5 space-y-0.5 pl-5">
                  {item.subs.map((s, k) => (
                    <li key={k} className="flex gap-1.5 text-[12px] crystal-muted">
                      <span className="mt-[0.45em] h-1 w-1 shrink-0 rounded-full" style={{ background: 'rgba(180,225,255,0.25)' }} />
                      <span className="min-w-0" dangerouslySetInnerHTML={{ __html: renderInline(s) }} />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )
    if (n.type === 'ol')
      return (
        <ol className="my-1.5 space-y-1 pl-4">
          {n.items.map((item, j) => (
            <li key={j} className="flex flex-col gap-0.5">
              <span className="flex gap-1.5">
                <span className="min-w-[1.1rem] shrink-0 text-right text-[11px] font-semibold crystal-muted">{j + 1}.</span>
                <span className="min-w-0" dangerouslySetInnerHTML={{ __html: renderInline(item.text) }} />
              </span>
              {item.subs?.length > 0 && (
                <ul className="mt-0.5 space-y-0.5 pl-7">
                  {item.subs.map((s, k) => (
                    <li key={k} className="flex gap-1.5 text-[12px] crystal-muted">
                      <span className="mt-[0.45em] h-1 w-1 shrink-0 rounded-full" style={{ background: 'rgba(180,225,255,0.25)' }} />
                      <span className="min-w-0" dangerouslySetInnerHTML={{ __html: renderInline(s) }} />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      )
    return <p className="text-[1em] leading-[1.65] crystal-answer-text" dangerouslySetInnerHTML={{ __html: renderInline(n.content) }} />
  },
  (prev, next) => prev.suppressHighlight === next.suppressHighlight && sameMarkdownNode(prev.n, next.n),
)

function MarkdownNodes({ nodes, proseClass = '', suppressHighlight = false }) {
  return (
    <div className={`space-y-1.5 text-left crystal-answer-text [overflow-wrap:anywhere] [&_p]:leading-[1.65] [&_li]:leading-relaxed ${proseClass}`}>
      {nodes.map((n, i) => (
        <MarkdownNode key={i} n={n} suppressHighlight={suppressHighlight} />
      ))}
    </div>
  )
}

function copyText(text) {
  const t = String(text || '').trim()
  if (!t) return
  if (window.shadowAPI) void window.shadowAPI.invoke('clipboard-write-text', t)
  else void navigator.clipboard?.writeText(t)
}

const BriefAnswer = memo(function BriefAnswer({
  text,
  messageId,
  teleprompter = false,
  allowCode = false,
  streaming = false,
  fontSize = 'medium',
  listFirst = false,
}) {
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [copied, setCopied] = useState('')
  const nodes = useMemo(
    () => getCachedParsedMarkdown(messageId || `brief:${String(text || '').slice(0, 48)}`, text),
    [messageId, text],
  )
  const { takeaway, prose, code, details } = useMemo(() => {
    const rawListFirst =
      listFirst ||
      /^\s*[-*]\s+/m.test(String(text || '')) ||
      nodes.some((n) => n.type === 'ul' || n.type === 'ol')
    const p = partitionForBrief(nodes, { listFirst: rawListFirst })
    if (!allowCode && p.ordered) {
      return { ...p, prose: p.prose.filter((n) => n.type !== 'code') }
    }
    if (!allowCode && p.code.length > 0) {
      return { ...p, code: [] }
    }
    return p
  }, [nodes, allowCode, listFirst, text])
  const fallback = nodes.length === 0 ? text : null
  const codeText = useMemo(() => code.map((c) => c.content).join('\n\n'), [code])
  const tp = teleprompter

  const doCopy = (label, value) => {
    copyText(value)
    setCopied(label)
    window.setTimeout(() => setCopied(''), 2000)
  }

  const baseClass = streamFontClass(teleprompter, fontSize)

  if (fallback) {
    return (
      <p
        className={`crystal-answer-text ${baseClass}`}
        dangerouslySetInnerHTML={{ __html: renderInline(text) }}
      />
    )
  }

  return (
    <div className={`mx-auto w-full space-y-4 text-left ${tp ? 'max-w-[46rem]' : 'max-w-[44rem]'}`}>
      {takeaway ? (
        <div className="crystal-takeaway rounded-xl px-3.5 py-3">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <p className="crystal-sublabel text-[10px] font-semibold uppercase tracking-wider normal-case">Takeaway</p>
            <button
              type="button"
              onClick={() => doCopy('takeaway', takeaway)}
              className="text-[10px] font-medium crystal-muted hover:text-white/90"
            >
              {copied === 'takeaway' ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p
            className={`crystal-answer-text font-medium ${baseClass}`}
            dangerouslySetInnerHTML={{ __html: renderInline(takeaway) }}
          />
        </div>
      ) : null}
      {prose.length > 0 ? (
        <div className={`space-y-3 crystal-answer-text ${baseClass}`}>
          <MarkdownNodes
            nodes={prose}
            suppressHighlight={streaming}
            proseClass="[&_p]:text-[1em] [&_p]:leading-[inherit]"
          />
        </div>
      ) : null}
      {code.length > 0 ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="crystal-sublabel text-[10px] font-semibold uppercase tracking-wider normal-case">Solution</p>
            <button
              type="button"
              onClick={() => doCopy('code', codeText)}
              className="text-[10px] font-medium crystal-muted hover:text-white/90"
            >
              {copied === 'code' ? 'Copied' : 'Copy code'}
            </button>
          </div>
          <MarkdownNodes nodes={code} suppressHighlight={streaming} />
        </div>
      ) : null}
      {details.length > 0 ? (
        <div className="pt-1">
          <button
            type="button"
            onClick={() => setDetailsOpen((o) => !o)}
            className="crystal-panel-inset flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[11px] font-medium crystal-muted transition-colors hover:text-white/90"
          >
            <span>{detailsOpen ? 'Hide lists & steps' : 'Show lists & steps'}</span>
            <span>{detailsOpen ? '▲' : '▼'}</span>
          </button>
          {detailsOpen ? (
            <div className="crystal-divider mt-2 border-t pt-2">
              <MarkdownNodes nodes={details} suppressHighlight={streaming} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
})

/** A quiet note about an answer (or its absence), at footnote size — never in the voice of the answer itself. */
function ChatNoteLine({ text, ...rest }) {
  if (!text) return null
  return (
    <p className="crystal-chat-note" {...rest}>
      {text}
    </p>
  )
}

/** Themed error bubble — uses the shared danger token (crystal-error-*) instead of
 *  a plain Tailwind rose palette, so it matches crystal-badge-danger elsewhere. */
const ErrorBubble = memo(function ErrorBubble({ text, onRetry }) {
  return (
    <div className="crystal-error-bubble">
      <p className="crystal-error-text">{text}</p>
      {onRetry ? (
        <button type="button" onClick={onRetry} className="crystal-error-retry-btn">
          Try again
        </button>
      ) : null}
    </div>
  )
})

const MessageBubble = memo(function MessageBubble({
  messageId,
  role,
  text,
  answerStyle = 'detailed',
  teleprompter = false,
  allowCode = false,
  fontSize = 'medium',
  duplicateRepeat = false,
  aborted = false,
  superseded = false,
  sourceBadges = null,
  usagePreviews = null,
  attachments = null,
  onRetry,
  animateIn = false,
}) {
  const isUser = role === 'user'
  const isError = role === 'error'

  const nodes = useMemo(
    () => (role === 'ai' ? getCachedParsedMarkdown(messageId, text) : []),
    [role, messageId, text],
  )
  const fallback = role === 'ai' && nodes.length === 0 ? text : null
  // InterviewMan: panel is markdown. Legacy brief/Takeaway path kept only if forced.
  const isBriefAi = role === 'ai' && answerStyle === 'brief'

  const userHasShots = isUser && Array.isArray(attachments) && attachments.length > 0

  return (
    <div className={`flex w-full ${isUser ? 'justify-end' : 'justify-start'}`}>
      <div
        className={
          isUser
            ? `crystal-user-bubble ${userHasShots ? 'max-w-[min(100%,22rem)]' : 'max-w-[88%]'} rounded-[12px] px-4 py-2.5 text-left font-normal ${streamFontClass(teleprompter, fontSize)}`
            : isError
              ? 'w-full text-left'
              : isBriefAi
                ? `w-full text-left crystal-answer-shell px-4 py-2.5 ${streamFontClass(teleprompter, fontSize)} ${animateIn ? 'animate-answer-in' : ''}`
                : `crystal-answer-text w-full text-left crystal-answer-shell px-4 py-2.5 ${streamFontClass(teleprompter, fontSize)} ${animateIn ? 'animate-answer-in' : ''}`
        }
      >
        {role === 'error' ? (
          <ErrorBubble text={text} onRetry={onRetry} />
        ) : role === 'ai' ? (
          <>
            {duplicateRepeat ? (
              <p className="crystal-duplicate-label mb-2 text-[10px] font-semibold uppercase tracking-wider">
                Same as previous answer
              </p>
            ) : null}
            {Array.isArray(usagePreviews) && usagePreviews.length > 0 && !teleprompter ? (
              <div className="mb-2">
                <ScreenshotUsageStrip previews={usagePreviews} />
              </div>
            ) : null}
            {Array.isArray(sourceBadges) && sourceBadges.length > 0 && !teleprompter ? (
              <div className="mb-2 flex flex-wrap gap-1.5" aria-label="Answer sources">
                {sourceBadges.map((badge) => (
                  <span
                    key={badge}
                    className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide text-zinc-400"
                  >
                    {badge}
                  </span>
                ))}
              </div>
            ) : null}
            {isBriefAi ? (
              <BriefAnswer
                text={text}
                messageId={messageId}
                teleprompter={teleprompter}
                allowCode={allowCode}
                fontSize={fontSize}
                listFirst
              />
            ) : fallback ? (
              <p className="leading-[1.65]" dangerouslySetInnerHTML={{ __html: renderInline(text) }} />
            ) : (
              <MarkdownNodes nodes={allowCode ? nodes : nodes.filter((n) => n.type !== 'code')} />
            )}
            {aborted && superseded ? (
              // A new question was sent while this one streamed: it replaced the answer. Quiet footnote, outside the text.
              <ChatNoteLine text={CHAT_NOTES.superseded} data-answer-superseded="true" />
            ) : aborted ? (
              // The answer was cut short with Stop. The label sits outside the answer text, so Copy still copies exactly what was written.
              <p className="crystal-duplicate-label mt-2 text-[10px] font-semibold uppercase tracking-wider" data-answer-stopped="true">
                Stopped<span className="sr-only"> before the answer finished</span>
              </p>
            ) : null}
          </>
        ) : (
          <>
            {isUser && Array.isArray(attachments) && attachments.length > 0 ? (
              <div className="crystal-user-attachments">
                <ScreenshotUsageStrip
                  previews={attachments}
                  hero={attachments.length === 1}
                />
              </div>
            ) : null}
            <span className="whitespace-pre-wrap text-[1em] leading-[1.45]">{text}</span>
          </>
        )}
      </div>
    </div>
  )
})

/** IM Ho/aau sent-by-me bubble: primary fill, padding LTRB 16/10, radius 12, bodyMedium. */
function HeardQuestionBubble({ text }) {
  const value = String(text || '').trim()
  if (!value) return null
  return (
    <div className="flex w-full justify-end">
      <div className="crystal-question-bubble max-w-[88%] rounded-[12px] px-4 py-2.5 text-left font-normal text-[1em] leading-[1.45]">
        <SpeakerTranscriptBlock text={value} lineClassName="block" />
      </div>
    </div>
  )
}

/** Natively empty stream row: shimmer "Thinking" inside the answer card (not a Generating chip). */
function ThinkingLabel() {
  return (
    <div className="flex min-h-[24px] items-center py-0.5" role="status" aria-live="polite">
      <span className="crystal-thinking-label text-[13px]">Thinking</span>
    </div>
  )
}

/**
 * IM bodyMedium 14 × font_size_option (0.85 / 1.0 / 1.15).
 * Use em classes so the scroll-container fontSize px actually applies.
 */
function overlayAnswerFontPx(fontSize, teleprompter = false) {
  const base = fontSize === 'large' ? 16 : fontSize === 'small' ? 12 : 14
  return teleprompter ? base + 1 : base
}

function streamFontClass(_teleprompter, _fontSize) {
  return 'text-[1em] leading-[1.45]'
}

function StreamAbortButton({ onAbort }) {
  if (!onAbort) return null
  return (
    <button
      type="button"
      onClick={onAbort}
      className="shrink-0 rounded-lg px-2 py-0.5 text-[10px] crystal-muted hover:text-white/90"
    >
      Stop
    </button>
  )
}

/**
 * Natively live answer: empty → Thinking; imperative typewriter → innerHTML; fences → react-code MarkdownNodes.
 * Follow fires after each reveal paint (not a full markdown re-parse per token).
 */
function StreamingAnswerPreview({
  streamPreview = '',
  teleprompter = false,
  fontSize = 'medium',
  usagePreviews = [],
  onAbort,
  onGrow,
}) {
  const raw = String(streamPreview || '')
  const paintRef = useRef(null)
  const revealRef = useRef(createRevealState())
  const modeRef = useRef('imperative')
  const lastPaintedRef = useRef('')
  const [mode, setMode] = useState('imperative')
  const [revealedSlice, setRevealedSlice] = useState('')
  const [showThinking, setShowThinking] = useState(true)
  const baseClass = streamFontClass(teleprompter, fontSize)

  const codeNodes = useMemo(() => {
    if (mode !== 'react-code' || !revealedSlice) return []
    const normalized = normalizeInterviewAnswerMarkdown(revealedSlice)
    return getCachedParsedMarkdown(`stream-code:${normalized.length}:${normalized.slice(0, 32)}`, normalized)
  }, [mode, revealedSlice])

  // New stream / clear: reset reveal pacing.
  useEffect(() => {
    if (!raw) {
      revealRef.current = createRevealState()
      modeRef.current = 'imperative'
      lastPaintedRef.current = ''
      setMode('imperative')
      setRevealedSlice('')
      setShowThinking(true)
      if (paintRef.current) paintRef.current.innerHTML = ''
    }
  }, [raw])

  // react-code: follow after React commits the slice (Natively Ko → layout; Jr is imperative-only in Xo).
  useLayoutEffect(() => {
    if (mode !== 'react-code' || !revealedSlice) return
    onGrow?.()
  }, [mode, revealedSlice, onGrow])

  // Reveal RAF: paint then follow (Natively Xo → Un → Jr for imperative).
  useEffect(() => {
    if (!raw) return undefined
    let raf = 0
    let last = performance.now()
    let reduced = false
    try {
      reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true
    } catch {
      reduced = false
    }

    const paint = (slice) => {
      const nextMode = streamRevealModeFor(raw, modeRef.current)
      const modeChanged = nextMode !== modeRef.current
      if (modeChanged) {
        modeRef.current = nextMode
        setMode(nextMode)
      }
      setShowThinking(slice.length === 0)
      if (!modeChanged && slice === lastPaintedRef.current) {
        onGrow?.()
        return
      }
      lastPaintedRef.current = slice
      if (nextMode === 'imperative') {
        const el = paintRef.current
        if (el) el.innerHTML = formatStreamRevealHtml(slice)
      } else {
        setRevealedSlice(slice)
      }
      onGrow?.()
    }

    const tick = (now) => {
      const dt = Math.max(0, now - last)
      last = now
      const st = revealRef.current
      const prev = st.revealedLen
      stepReveal(st, raw, now, dt, { reducedMotion: reduced })
      // Natively Xo: once react-code / fences, zu snaps reveal to fence-block end (no char crawl through code).
      if (streamRevealModeFor(raw, modeRef.current) === 'react-code') {
        const snapped = snapRevealForCodeStream(raw, st.revealedLen)
        if (snapped > st.revealedLen) {
          st.revealedLen = snapped
          st.charBudget = 0
        }
      }
      if (st.revealedLen !== prev || lastPaintedRef.current === '') {
        paint(raw.slice(0, st.revealedLen))
      }
      if (st.revealedLen < raw.length) raf = requestAnimationFrame(tick)
      else if (st.revealedLen === raw.length && lastPaintedRef.current !== raw) {
        paint(raw)
      }
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [raw, onGrow])

  return (
    <div className={`mx-auto w-full ${teleprompter ? 'max-w-[46rem]' : 'max-w-[44rem]'}`}>
      {usagePreviews?.length && !teleprompter ? (
        <div className="mb-3">
          <ScreenshotUsageStrip previews={usagePreviews} onLayout={onGrow} />
        </div>
      ) : null}
      <div className="mb-1 flex items-start justify-end">
        <StreamAbortButton onAbort={onAbort} />
      </div>
      <div
        className={`crystal-answer-shell crystal-stream-shell crystal-stream-answer min-h-[24px] whitespace-pre-wrap px-4 py-2.5 leading-[1.45] ${baseClass}`}
        data-stream-mode={mode}
      >
        {showThinking ? <ThinkingLabel /> : null}
        {mode === 'imperative' ? (
          <div
            ref={paintRef}
            className={`crystal-answer-text crystal-stream-text ${showThinking ? 'hidden' : ''}`}
            aria-hidden={showThinking ? 'true' : undefined}
          />
        ) : (
          <div className={`space-y-2 ${showThinking ? 'hidden' : ''}`}>
            {codeNodes.length === 0 ? (
              <p className="crystal-answer-text crystal-stream-text whitespace-pre-wrap leading-[1.45]">
                {revealedSlice}
              </p>
            ) : (
              <MarkdownNodes nodes={codeNodes} suppressHighlight />
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * Isolated live stream block at the END of the thread. Reveal paint (not App) drives follow via onGrow.
 */
const ActiveStreamBlock = memo(function ActiveStreamBlock({
  answerStyle,
  overlayTeleprompter,
  fontSize,
  heardText,
  usagePreviews = [],
  onAbort,
  onGrow,
}) {
  const streamPreview = useStreamPreview()

  return (
    <div className="mx-auto mt-4 w-full max-w-full" data-stream-block="">
      <StreamingAnswerPreview
        streamPreview={streamPreview}
        answerStyle={answerStyle}
        teleprompter={overlayTeleprompter}
        fontSize={fontSize}
        heardText={heardText}
        usagePreviews={usagePreviews}
        onAbort={onAbort}
        onGrow={onGrow}
      />
    </div>
  )
})


const ResponsePanelInner = React.forwardRef(function ResponsePanel(
  {
    messages,
    isThinking,
    fontSize,
    answerStyle = 'detailed',
    overlayTeleprompter = false,
    // Reading mode: a new answer opens at its first line and is not followed. Off = the thread follows the newest text.
    overlayAnswerPinToTop = false,
    overlayAnswerView = 'history',
    // Reports whether a code block is in view, so the overlay can open wide for code and narrow again.
    onCodeVisibility,
    // Changes on every press that starts an answer on purpose (never for an auto answer): follow the newest text again.
    followResumeToken = 0,
    autoAnswerStream = false,
    /** () => boolean — true while height/width tween is in flight (Natively transitionInFlight). */
    getTransitionInFlight,
    activeUsagePreviews = [],
    onAbort,
    onRetry,
  },
  ref,
) {
  const scrollRef = useRef(null)
  const spacerRef = useRef(null)
  const contentRef = useRef(null)
  const previousThinkingRef = useRef(false)
  const streamingRef = useRef(false)
  streamingRef.current = !!isThinking
  const getTransitionInFlightRef = useRef(getTransitionInFlight)
  getTransitionInFlightRef.current = getTransitionInFlight
  const transitionInFlight = () => getTransitionInFlightRef.current?.() === true
  // "Jump to latest": on screen only while the thread is being held still for someone reading above the newest text.
  const [showJump, setShowJump] = useState(false)

  const followRef = useRef(null)
  if (followRef.current === null) {
    followRef.current = createFollowController({
      metrics: () => {
        const el = scrollRef.current
        return el
          ? { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
          : { scrollTop: 0, scrollHeight: 0, clientHeight: 0 }
      },
      setScrollTop: (n) => {
        const el = scrollRef.current
        if (el) el.scrollTop = n
      },
      setSpacerHeight: (px) => {
        const sp = spacerRef.current
        if (sp) sp.style.height = `${Math.max(0, Math.round(px))}px`
      },
      onPill: setShowJump,
    })
  }
  const follow = followRef.current

  // Code blocks in view: the overlay opens wide while one is on screen and narrows when none is (width model).
  const codeRafRef = useRef(null)
  const reportCodeVisibility = useCallback(() => {
    codeRafRef.current = null
    const el = scrollRef.current
    if (!el || !onCodeVisibility) return
    const blocks = el.querySelectorAll('.crystal-code-block')
    let visible = false
    if (blocks.length > 0) {
      const box = el.getBoundingClientRect()
      for (const block of blocks) {
        const r = block.getBoundingClientRect()
        if (r.bottom > box.top && r.top < box.bottom) {
          visible = true
          break
        }
      }
    }
    onCodeVisibility({ visible, hasCodeElements: blocks.length > 0 })
  }, [onCodeVisibility])
  const scheduleCodeVisibility = useCallback(() => {
    if (codeRafRef.current != null || !onCodeVisibility) return
    codeRafRef.current = requestAnimationFrame(reportCodeVisibility)
  }, [onCodeVisibility, reportCodeVisibility])
  useEffect(
    () => () => {
      if (codeRafRef.current != null) cancelAnimationFrame(codeRafRef.current)
    },
    [],
  )

  const onGrow = useCallback(() => {
    follow.followStreamBottom({ streaming: streamingRef.current })
    scheduleCodeVisibility()
  }, [follow, scheduleCodeVisibility])

  const jumpToLatest = useCallback(() => {
    // Natively scrollToLatest: resume + pin + 50ms settle (inside toLatest).
    follow.toLatest()
  }, [follow])

  // Keyboard scrolling has momentum (a tap glides, rapid taps build speed) and covers both axes: Ctrl+Shift+Up / Down
  // move the answers, Ctrl+Alt+Left / Right move the nearest wide code block. The scrollbars are hidden, so the keys
  // (and a trackpad / Shift+wheel) are how big code is read. Natively's answer panel does the same.
  const inertialRef = useRef(null)
  if (inertialRef.current === null) {
    inertialRef.current = createInertialScroller({ getContainer: () => scrollRef.current })
  }

  useEffect(() => {
    if (!ipc) return undefined
    const unsubV = ipc.on('scroll', (_, dir) => {
      // Up: arm only when there is content above (Natively canScrollUp) — never at scrollTop 0.
      if (Number(dir) < 0) {
        const el = scrollRef.current
        if (el && el.scrollTop > 1) follow.arm(streamingRef.current)
      }
      inertialRef.current?.kick('vert', Number(dir) < 0 ? -1 : 1)
    })
    const unsubH = ipc.on('scroll-code', (_, dir) => inertialRef.current?.kick('horiz', Number(dir) < 0 ? -1 : 1))
    return () => {
      if (typeof unsubV === 'function') unsubV()
      if (typeof unsubH === 'function') unsubH()
      inertialRef.current?.dispose()
    }
  }, [follow])

  // Raw wheel input is read in the tick it fires, so a token's own scroll write cannot hide it.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return undefined
    const onWheel = (e) =>
      follow.wheel(e.deltaY, e.deltaX, {
        streaming: streamingRef.current,
        transitionInFlight: transitionInFlight(),
      })
    el.addEventListener('wheel', onWheel, { passive: true })
    return () => el.removeEventListener('wheel', onWheel)
  }, [follow])

  const onScroll = useCallback(() => {
    follow.scrolled({
      streaming: streamingRef.current,
      transitionInFlight: transitionInFlight(),
    })
    scheduleCodeVisibility()
  }, [follow, scheduleCodeVisibility])

  const mergedScrollRef = useCallback(
    (node) => {
      scrollRef.current = node
      if (typeof ref === 'function') ref(node)
      else if (ref) ref.current = node
    },
    [ref],
  )

  const hints = useMemo(() => messages.filter((m) => m.role === 'hint'), [messages])
  const turns = useMemo(() => groupMessagesIntoTurns(messages), [messages])
  const hasActiveReply = !!isThinking

  // A press that starts an answer (a send, a quick action, a hotkey) hands the thread back to following the newest
  // text. An answer nobody asked for (Auto Answer) does not: it leaves the view where it is and raises the pill.
  const resumeTokenRef = useRef(followResumeToken)
  useEffect(() => {
    const pressed = followResumeToken !== resumeTokenRef.current
    resumeTokenRef.current = followResumeToken
    const decision = decideMessagesFollow({ messageCount: messages.length, pressChanged: pressed })
    if (decision === 'reset') {
      follow.reset()
      return
    }
    if (decision === 'to-latest') {
      follow.toLatest()
      // Layout may still settle (live stream block mounts, height engine grows the panel). Natively
      // re-pins every paint via followStreamBottom; re-pin on the next two frames here.
      const a = requestAnimationFrame(() => {
        if (follow.isFollowing()) follow.contentChanged({ streaming: streamingRef.current })
        requestAnimationFrame(() => {
          if (follow.isFollowing()) follow.contentChanged({ streaming: streamingRef.current })
        })
      })
      return () => cancelAnimationFrame(a)
    }
    follow.contentChanged({ streaming: streamingRef.current })
    scheduleCodeVisibility()
  }, [messages, followResumeToken, follow, scheduleCodeVisibility])

  // User-started stream: re-pin after the live block mounts (Natively prepareIntelligenceStreamPlaceholder
  // calls resumeAutoScroll before the placeholder). Auto Answer must not lift suppression (#723).
  useEffect(() => {
    const streamStarted = isThinking && !previousThinkingRef.current
    previousThinkingRef.current = isThinking
    if (!streamStarted) return
    if (overlayAnswerPinToTop && !autoAnswerStream) {
      // Reading mode: open the new answer at its first line and hold still.
      const el = scrollRef.current
      const mark = el?.querySelector('[data-turn-last]')
      if (!el || !mark) return
      follow.arm(false)
      el.scrollTop = Math.max(0, mark.offsetTop - 8)
      return
    }
    if (autoAnswerStream || !follow.isFollowing()) return
    const a = requestAnimationFrame(() => {
      follow.contentChanged({ streaming: true })
      requestAnimationFrame(() => follow.contentChanged({ streaming: true }))
    })
    return () => cancelAnimationFrame(a)
  }, [isThinking, overlayAnswerPinToTop, autoAnswerStream, follow])

  // Viewport growth + content reflow (width tween / code wrap): Natively pinScrollBottomIfNeeded +
  // reserveScrollHeadroomIfNeeded. Observe both the scroller (clientHeight) and the inner content (scrollHeight).
  useEffect(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!el || typeof ResizeObserver !== 'function') return undefined
    let lastClientH = el.clientHeight
    let lastContentH = content?.offsetHeight ?? 0
    const onLayout = () => {
      const clientH = el.clientHeight
      const contentH = content?.offsetHeight ?? 0
      const clientChanged = clientH !== lastClientH
      const contentChanged = contentH !== lastContentH
      lastClientH = clientH
      lastContentH = contentH
      if (!clientChanged && !contentChanged) return
      if (follow.isFollowing()) follow.pinBottomIfNeeded()
      else follow.reserveHeadroomIfNeeded()
      follow.layoutChanged({ streaming: streamingRef.current })
    }
    const ro = new ResizeObserver(onLayout)
    ro.observe(el)
    if (content) ro.observe(content)
    return () => ro.disconnect()
  }, [follow])

  // Height/window can settle a frame after text paint (prints → then layout polishes).
  // Natively Fo during transitions: pin only — no interrupt detection (Jr does that on reveal).
  useEffect(() => {
    if (!isThinking || autoAnswerStream || overlayAnswerPinToTop) return undefined
    let raf = 0
    const tick = () => {
      if (follow.isFollowing()) follow.pinBottomIfNeeded()
      else follow.reserveHeadroomIfNeeded()
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [isThinking, autoAnswerStream, overlayAnswerPinToTop, follow])

  /** The thread, oldest first. "Latest" keeps only the newest exchange; the default keeps the whole session. */
  const visibleTurns = useMemo(() => {
    if (turns.length === 0) return turns
    if (overlayAnswerView === 'latest') return turns.slice(-1)
    return turns
  }, [turns, overlayAnswerView])

  // The spoken question of the exchange being answered is drawn by its own turn above; the live block never repeats it.
  const lastTurn = turns[turns.length - 1]

  return (
    <div className="relative flex flex-col">
      {showJump ? (
        <button type="button" onClick={jumpToLatest} className="crystal-jump-latest">
          Jump to latest
        </button>
      ) : null}
      <div
        ref={mergedScrollRef}
        onScroll={onScroll}
        aria-busy={isThinking ? 'true' : 'false'}
        // Content-sized: as tall as the answers, capped by useOverlayHeightEngine (max-height) and scrolled beyond it.
        className="response-scroll z-0 overflow-y-auto overflow-x-hidden"
        style={{
          fontSize: overlayAnswerFontPx(fontSize, overlayTeleprompter),
        }}
      >
        <div ref={contentRef} className="w-full px-3 pb-2 pt-3">
          {messages.length === 0 && !isThinking && (
            <div className="crystal-muted animate-answer-in flex flex-col items-center px-4 py-5 text-center">
              <div className="crystal-empty-icon-ring flex h-11 w-11 items-center justify-center rounded-full">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
                  <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
                  <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                </svg>
              </div>
              <p className="mt-3 text-[12px] font-medium">This is your meeting overlay</p>
              <p className="mt-1 max-w-[18rem] text-[11px] leading-snug opacity-70">
                Answers, screenshots and chat show up here, over your call. Type a question, or use your Ask shortcut to read the screen.
              </p>
            </div>
          )}

          {/* Committed answers are announced once, when they are added (not while streaming). */}
          <div
            role="log"
            aria-live="polite"
            aria-relevant="additions"
            aria-label="Conversation"
            className="response-turns-list mx-auto w-full max-w-full"
          >
            {visibleTurns.map((turn, idx) => {
              const isLatestTurn = turn.id === lastTurn?.id
              const allowCode = true
              return (
                <div
                  key={turn.id}
                  data-turn-last={isLatestTurn ? '' : undefined}
                  className={idx > 0 ? 'crystal-divider mt-6 border-t pt-6' : ''}
                >
                  <div className="space-y-4">
                    {turn.user && !overlayTeleprompter && (
                      <MessageBubble role="user" text={turn.user.text} attachments={turn.user.attachments} />
                    )}
                    {turn.heard && !overlayTeleprompter && <HeardQuestionBubble text={turn.heard.text} />}
                    {turn.replies.length > 0 && (
                      <div>
                        <div className="space-y-2">
                          {turn.replies.map((m) =>
                            m.role === 'note' ? (
                              <ChatNoteLine key={m.id} text={m.text} data-note-kind={m.noteKind || undefined} />
                            ) : (
                              <MessageBubble
                                key={m.id}
                                messageId={m.id}
                                role={m.role}
                                text={m.text}
                                answerStyle={answerStyle}
                                teleprompter={overlayTeleprompter}
                                allowCode={allowCode}
                                fontSize={fontSize}
                                duplicateRepeat={m.duplicateRepeat === true}
                                aborted={m.aborted === true}
                                superseded={m.superseded === true}
                                sourceBadges={m.sourceBadges}
                                usagePreviews={m.usagePreviews}
                                onRetry={m.role === 'error' ? onRetry : undefined}
                                animateIn={false}
                              />
                            ),
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>

          {hasActiveReply && isThinking && (
            <ActiveStreamBlock
              answerStyle={answerStyle}
              overlayTeleprompter={overlayTeleprompter}
              fontSize={fontSize}
              usagePreviews={activeUsagePreviews}
              onAbort={onAbort}
              onGrow={onGrow}
            />
          )}

          {hints.length > 0 ? (
            <div className="mt-3 space-y-1" role="status" aria-live="polite">
              {hints.map((m) => (
                <ChatNoteLine key={m.id} text={m.text} data-hint={m.hint} />
              ))}
            </div>
          ) : null}

          {/* Natively scrollSpacerRef: grows while suppressed so a taller viewport cannot clamp scrollTop. */}
          <div ref={spacerRef} aria-hidden="true" className="pointer-events-none w-full shrink-0" style={{ height: 0 }} />
        </div>
      </div>
    </div>
  )
})

const ResponsePanel = memo(ResponsePanelInner)
export default ResponsePanel