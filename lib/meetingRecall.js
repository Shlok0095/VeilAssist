// Copyright (c) 2026 VeilAssist. All rights reserved.
// Keyword recall over saved meeting sessions.

const STOP = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by',
  'from', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does',
  'did', 'will', 'would', 'could', 'should', 'may', 'might', 'must', 'shall', 'can', 'need',
  'what', 'when', 'where', 'who', 'why', 'how', 'which', 'that', 'this', 'these', 'those',
  'we', 'they', 'you', 'i', 'me', 'my', 'our', 'their', 'your', 'about', 'last', 'time',
  'meeting', 'discuss', 'discussed', 'said', 'mention', 'mentioned', 'before', 'previous',
])

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w))
}

/**
 * @param {Array<{ id: string, modeName?: string, startedAt?: number, summary?: string, transcriptPreview?: string, transcriptLines?: Array<{ text?: string }> }>} sessions
 * @param {string} query
 * @param {{ maxResults?: number }} [opts]
 */
function searchMeetingSessions(sessions, query, opts = {}) {
  const maxResults = Math.max(1, Math.min(8, opts.maxResults || 5))
  const terms = tokenize(query)
  if (!terms.length || !Array.isArray(sessions) || !sessions.length) return []

  const scored = []
  for (const s of sessions) {
    const lineBlob = Array.isArray(s.transcriptLines)
      ? s.transcriptLines
          .slice(-120)
          .map((l) => l?.text || '')
          .join('\n')
      : ''
    const blob = `${s.summary || ''}\n${s.transcriptPreview || ''}\n${lineBlob}\n${s.modeName || ''}`.toLowerCase()
    if (!blob.trim()) continue
    let score = 0
    for (const t of terms) {
      if (blob.includes(t)) score += 1
    }
    if (score <= 0) continue
    scored.push({ session: s, score, blob })
  }

  scored.sort((a, b) => b.score - a.score || (b.session.startedAt || 0) - (a.session.startedAt || 0))
  return scored.slice(0, maxResults).map((x) => x.session)
}

/**
 * Shape expected by the overlay PastMeetingSearch pill + handlePastMeetingSearchAsk.
 * @param {ReturnType<typeof searchMeetingSessions>} sessions
 * @param {string} query
 * @returns {Array<{ sessionId: string, text: string, modeName: string, startedAt?: number, source: string, score?: number }>}
 */
function toPastMeetingSearchHits(sessions, query) {
  const terms = tokenize(query)
  return (Array.isArray(sessions) ? sessions : []).map((s) => {
    const summary = String(s.summary || '').trim()
    const preview = String(s.transcriptPreview || '').trim()
    let snippet = summary || preview
    if (terms.length && snippet) {
      const lower = snippet.toLowerCase()
      let best = -1
      for (const t of terms) {
        const i = lower.indexOf(t)
        if (i >= 0 && (best < 0 || i < best)) best = i
      }
      if (best >= 0) {
        const start = Math.max(0, best - 60)
        snippet = (start > 0 ? '…' : '') + snippet.slice(start, start + 280)
      }
    }
    snippet = String(snippet || preview || summary || '(no text)').slice(0, 320)
    return {
      sessionId: String(s.id || ''),
      text: snippet,
      modeName: String(s.modeName || 'Session'),
      startedAt: s.startedAt || undefined,
      source: summary ? 'summary' : 'transcript',
    }
  })
}

/**
 * Full context block for Ask after the user picks a hit (richer than the list snippet).
 * @param {{ id?: string, modeName?: string, startedAt?: number, summary?: string, transcriptPreview?: string }} session
 */
function buildPastMeetingHitContext(session) {
  if (!session) return ''
  const when = session.startedAt
    ? new Date(session.startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    : ''
  const title = [session.modeName || 'Session', when].filter(Boolean).join(' · ')
  const body = String(session.summary || session.transcriptPreview || '')
    .trim()
    .slice(0, 3500)
  if (!body) return ''
  return `Past meeting (${title}):\n${body}`
}

/**
 * @param {ReturnType<typeof searchMeetingSessions>} matches
 */
function formatMeetingRecallBlock(matches) {
  if (!Array.isArray(matches) || !matches.length) return ''
  const parts = matches.map((s, i) => {
    const when = s.startedAt
      ? new Date(s.startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
      : 'unknown date'
    const summary = String(s.summary || s.transcriptPreview || '').trim().slice(0, 2000)
    return `### Past session ${i + 1} (${s.modeName || 'Session'}, ${when})\n${summary}`
  })
  return `\n\n---\n## PAST MEETINGS (recall — facts only, do not invent)\n${parts.join('\n\n')}`
}

module.exports = {
  searchMeetingSessions,
  toPastMeetingSearchHits,
  buildPastMeetingHitContext,
  formatMeetingRecallBlock,
  tokenize,
}
