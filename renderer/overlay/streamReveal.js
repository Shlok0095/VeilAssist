// Copyright (c) 2026 VeilAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.
//
// Natively-aligned live answer reveal (behaviour only).
// Overlay bundle: NativelyInterface — vn / yl / Ip / Rp + Ql/yp/Jl/Sp/kp pacing.
// Imperative paint grows the answer card smoothly; follow-on-paint pins scroll.

/** Chars/sec while revealing (Natively xp). */
export const REVEAL_CHARS_PER_SEC = 400
/** Hold tokens briefly before first paint (Natively Ql). */
export const REVEAL_BUFFER_MS = 80
/** Or start once this many chars are buffered (Natively yp). */
export const REVEAL_BUFFER_CHARS = 12
/** Pause after . ! ? (Natively bp). */
export const REVEAL_SENTENCE_PAUSE_MS = 63
/** Pause after , ; : (Natively vp). */
export const REVEAL_CLAUSE_PAUSE_MS = 31

const CHAR_BUDGET_PER_MS = REVEAL_CHARS_PER_SEC / 1000
const SENTENCE_PAUSE = new Set(['.', '!', '?'])
const CLAUSE_PAUSE = new Set([',', ';', ':'])
const TRAILING_MD = /[*_`[\]~#]+$/

function isWordChar(ch) {
  if (ch === undefined) return false
  try {
    return /[\p{L}\p{N}_']/u.test(ch)
  } catch {
    return /[A-Za-z0-9_']/.test(ch)
  }
}

function isBoundary(ch) {
  return !isWordChar(ch)
}

/** Do not end a reveal mid-word (Natively Rp). */
export function snapRevealToWordBoundary(text, end, min) {
  const n = String(text || '')
  if (end <= min || isBoundary(n[end]) || isBoundary(n[end - 1])) return end
  let c = end
  while (c > min && !isBoundary(n[c - 1])) c -= 1
  return c > min ? c : end
}

/** Avoid ending on a dangling markdown run, then snap to a word edge (Natively Ip). */
export function clampRevealEnd(text, end, min) {
  const n = String(text || '')
  if (end >= n.length) return end
  let c = end
  const trail = n.slice(0, c).match(TRAILING_MD)
  if (trail) {
    const g = c - trail[0].length
    if (g > min) c = g
  }
  c = snapRevealToWordBoundary(n, c, min)
  return c > min ? c : end
}

export function createRevealState() {
  return {
    revealedLen: 0,
    charBudget: 0,
    bufferStartMs: null,
    buffering: true,
    pauseUntilMs: 0,
  }
}

/**
 * Advance revealedLen for one animation frame (Natively yl).
 * @param {ReturnType<typeof createRevealState>} state
 * @param {string} fullText
 * @param {number} nowMs
 * @param {number} dtMs
 * @param {{ reducedMotion?: boolean }} [opts]
 */
export function stepReveal(state, fullText, nowMs, dtMs, opts = {}) {
  const text = String(fullText || '')
  const reducedMotion = opts.reducedMotion === true
  if (reducedMotion) {
    state.revealedLen = text.length
    state.buffering = false
    state.charBudget = 0
    state.pauseUntilMs = 0
    return state
  }
  if (state.bufferStartMs === null) state.bufferStartMs = nowMs
  if (state.buffering) {
    if (nowMs - state.bufferStartMs >= REVEAL_BUFFER_MS || text.length >= REVEAL_BUFFER_CHARS) {
      state.buffering = false
    } else {
      return state
    }
  }
  if (text.length - state.revealedLen <= 0) {
    state.charBudget = 0
    return state
  }
  if (nowMs < state.pauseUntilMs) return state

  state.charBudget += Math.max(0, dtMs) * CHAR_BUDGET_PER_MS
  const take = Math.floor(state.charBudget)
  if (take <= 0) return state

  const from = state.revealedLen
  const rawEnd = Math.min(from + take, text.length)
  const end = clampRevealEnd(text, rawEnd, from)
  state.charBudget -= end - from
  state.revealedLen = end

  for (let i = end - 1; i >= from; i -= 1) {
    const ch = text[i]
    if (SENTENCE_PAUSE.has(ch)) {
      state.pauseUntilMs = nowMs + REVEAL_SENTENCE_PAUSE_MS
      break
    }
    if (CLAUSE_PAUSE.has(ch)) {
      state.pauseUntilMs = nowMs + REVEAL_CLAUSE_PAUSE_MS
      break
    }
  }
  return state
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Light, escaped HTML for the imperative stream card (Natively Un sanitize path — behaviour only).
 * Inline markdown only; fences switch the UI to the react-code path instead.
 */
export function formatStreamRevealHtml(raw) {
  let t = String(raw || '')
  if (!t) return ''
  t = t.replace(/^\*\*Takeaway:\*\*\s*/gim, '')
  t = t.replace(/^Takeaway:\s*/gim, '')
  t = t.replace(/^([ \t]*)•[ \t]+/gm, '$1- ')
  t = escapeHtml(t)
  t = t.replace(/^#{1,6}[ \t]+(.+)$/gm, '<strong>$1</strong>')
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  t = t.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?]|$)/g, '$1<em>$2</em>')
  t = t.replace(/`([^`\n]+)`/g, '<code>$1</code>')
  return t
}

/** Prefer react-code once an opening fence appears (Natively ae → "react-code"). */
export function streamRevealModeFor(text, current = 'imperative') {
  if (current === 'react-code') return 'react-code'
  const t = String(text || '')
  if (/(^|\n)[ \t]*(```|~~~)/.test(t)) return 'react-code'
  return 'imperative'
}
