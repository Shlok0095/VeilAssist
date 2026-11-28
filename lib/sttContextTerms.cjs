// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * Context terms for cloud STT (names, jargon): the same sanitising and per-provider shaping as Natively's
 * sttContextTerms. Terms come from the store keys `sttContextTerms` (the user's name and the like) and
 * `sttDictionaryTerms` (the custom dictionary); each may be an array or a comma / newline separated string.
 */

const MAX_TERMS = 100
const MAX_TERM_CHARS = 40
const TERM_RE = /^[\p{L}\p{M}\p{N}.#][\p{L}\p{M}\p{N} .'’&+#/_-]*$/u
const HAS_WORD_RE = /[\p{L}\p{N}]/u

function sanitizeSttTerms(input, max = MAX_TERMS) {
  const out = []
  const seen = new Set()
  for (const raw of input ?? []) {
    if (out.length >= max) break
    if (typeof raw !== 'string') continue
    const t = raw.normalize('NFC').replace(/\s+/g, ' ').trim()
    if (!t || t.length > MAX_TERM_CHARS || !TERM_RE.test(t) || !HAS_WORD_RE.test(t)) continue
    const key = t.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(t)
  }
  return out
}

/** Natively nameTerms: the full name and the first name. */
function nameTerms(name) {
  const full = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : ''
  if (!full) return []
  const first = full.split(' ')[0]
  return sanitizeSttTerms(first && first !== full ? [full, first] : [full])
}

function toList(value) {
  if (Array.isArray(value)) return value
  if (typeof value === 'string') return value.split(/[,\n;]+/)
  return []
}

/** Terms for the current session: context terms first, then dictionary terms. */
function getSttContextTerms(storeGet) {
  if (typeof storeGet !== 'function') return []
  let ctx = []
  let dict = []
  try {
    ctx = toList(storeGet('sttContextTerms'))
    dict = toList(storeGet('sttDictionaryTerms'))
  } catch {
    return []
  }
  return sanitizeSttTerms([...ctx, ...dict])
}

/** Deepgram: Nova-3 takes keyterm and rejects keywords; Nova-2 takes keywords; other models take neither. */
function deepgramHintParams(model, terms) {
  const m = String(model || '')
  if (!terms.length) return {}
  return m.startsWith('nova-3') ? { keyterm: [...terms] } : m.startsWith('nova-2') ? { keywords: [...terms] } : {}
}

function googleSpeechContexts(terms) {
  return terms.length ? [{ phrases: [...terms] }] : []
}

module.exports = {
  MAX_TERMS,
  sanitizeSttTerms,
  nameTerms,
  getSttContextTerms,
  deepgramHintParams,
  googleSpeechContexts,
}
