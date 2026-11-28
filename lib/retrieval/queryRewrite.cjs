// Copyright (c) 2026 VeilAssist. All rights reserved.
// Targeted retry query for a first retrieval that came back empty (Natively's query-rewrite, same rules).
// A question that names an exact identifier ("what does ACME-2024-17 say") or a position ("the last page") has no
// lexical route through a paraphrase-style search; searching the identifier alone, or the question minus the
// positional words, finds it.

const IDENTIFIER_RE = /\b[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+){2,}\b/g
const POSITIONAL_RE =
  /\b(first|last|final|middle|start|starting|opening|end|ending|closing)[-\s](page|pages|section|paragraph|line|chunk)s?\b/i

/** Hyphenated codes that carry a digit or are all caps: "ACME-2024-17", "SOW-9". Plain hyphenated words are not identifiers. */
function extractIdentifiers(question) {
  return (String(question || '').match(IDENTIFIER_RE) || []).filter((t) => /\d/.test(t) || t === t.toUpperCase())
}

/** @returns {'first'|'last'|'middle'|undefined} */
function positionalDirection(question) {
  const m = String(question || '').match(POSITIONAL_RE)
  if (!m) return undefined
  const w = m[1].toLowerCase()
  if (w === 'middle') return 'middle'
  return w === 'first' || w === 'start' || w === 'starting' || w === 'opening' ? 'first' : 'last'
}

/**
 * @param {string} question
 * @param {string} [alreadyCovered] text the first retrieval already returned
 * @returns {{ query: string, reason: 'targeted_exact_lookup'|'targeted_positional' } | null}
 */
function rewriteQueryForRetry(question, alreadyCovered = '') {
  const q = String(question || '')
  const haystack = String(alreadyCovered || '').toLowerCase()
  const missing = extractIdentifiers(q).filter((id) => !haystack.includes(id.toLowerCase()))
  if (missing.length > 0) return { query: missing.join(' '), reason: 'targeted_exact_lookup' }
  if (positionalDirection(q)) {
    const stripped = q.replace(new RegExp(POSITIONAL_RE.source, 'gi'), ' ').replace(/\s+/g, ' ').trim()
    if (stripped && stripped !== q.trim()) return { query: stripped, reason: 'targeted_positional' }
  }
  return null
}

module.exports = { POSITIONAL_RE, extractIdentifiers, positionalDirection, rewriteQueryForRetry }
