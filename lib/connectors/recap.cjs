// Copyright (c) 2026 VeilAssist. All rights reserved.
// Build the recap that a connector sends from ONE saved meeting session.
// By default a recap holds only: the title and times, the saved summary and its action items.
// The transcript is added only when the caller asks for it. Assistant Q&A (session.exchanges) and anything
// else stored with the session are never included.

const { resolveSpeakerLabel, extractActionItems } = require('../meetingSessionUtils')
const { cleanText, normalizeSummaryMarkdown, stripInline } = require('./markdownLite.cjs')
const { markdownToPlainText } = require('./converters.cjs')

const MAX_TRANSCRIPT_CHARS = 100000
const MAX_TITLE_CHARS = 120
const MAX_ACTION_ITEMS = 100
const MAX_ACTION_ITEM_CHARS = 500
const DEFAULT_TITLE = 'Meeting recap'

function pad(n) {
  return String(n).padStart(2, '0')
}

function toDate(value) {
  if (value == null || value === '') return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** YYYY-MM-DD in the computer's time zone. */
function localDate(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function localClock(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function oneLine(value) {
  return cleanText(value).replace(/\s+/g, ' ').trim()
}

/** A speaker name that cannot be mistaken for a heading or list marker once it starts a line. */
function safeSpeakerName(value) {
  const name = oneLine(value).replace(/^[#>*+\-•\s]+/, '').replace(/[:\[\]]/g, '').slice(0, 60)
  return name || 'Speaker'
}

function buildTranscript(session) {
  const labels = session && session.speakerLabels ? session.speakerLabels : {}
  const source = Array.isArray(session && session.transcriptLines) ? session.transcriptLines : []
  const lines = []
  for (const line of source) {
    const text = oneLine(line && line.text)
    if (!text) continue
    const at = toDate(line && line.at)
    const name = safeSpeakerName(resolveSpeakerLabel(line && line.speaker ? line.speaker : 'unknown', labels))
    lines.push(`${at ? `[${localClock(at)}] ` : ''}${name}: ${text.slice(0, 2000)}`)
  }
  if (!lines.length && session && session.transcriptPreview) {
    for (const raw of cleanText(session.transcriptPreview).split('\n')) {
      const text = oneLine(raw).replace(/^[#>*+\-•\s]+/, '')
      if (text) lines.push(text.slice(0, 2000))
    }
  }
  const kept = []
  let used = 0
  let shortened = false
  const note = '(Transcript shortened.)'
  for (const line of lines) {
    if (used + line.length + 1 > MAX_TRANSCRIPT_CHARS - note.length - 1) {
      shortened = true
      break
    }
    kept.push(line)
    used += line.length + 1
  }
  if (shortened) kept.push(note)
  return kept.join('\n')
}

/**
 * @param {object} session a saved meeting session (see lib/meetingSessions.js)
 * @param {{ includeTranscript?: boolean }} [options]
 */
function buildRecap(session, { includeTranscript = false } = {}) {
  const s = session && typeof session === 'object' ? session : {}
  const started = toDate(s.startedAt)
  const durationMs = Number.isFinite(Number(s.durationMs)) && Number(s.durationMs) > 0 ? Number(s.durationMs) : 0
  let ended = toDate(s.endedAt)
  if (!ended && started && durationMs) ended = new Date(started.getTime() + durationMs)
  const spanMs = durationMs || (started && ended ? Math.max(0, ended.getTime() - started.getTime()) : 0)
  const durationMinutes = Math.max(0, Math.round(spanMs / 60000))

  const name = oneLine(s.modeName).slice(0, MAX_TITLE_CHARS)
  const dateText = started ? localDate(started) : ''
  const base = name || DEFAULT_TITLE
  const title = dateText ? `${base} - ${dateText}` : base
  const metaLine = [dateText, durationMinutes ? `${durationMinutes} min` : ''].filter(Boolean).join(' · ')

  const summaryMarkdown = normalizeSummaryMarkdown(s.summary)
  const actionItems = extractActionItems(summaryMarkdown)
    .map((item) => stripInline(item).slice(0, MAX_ACTION_ITEM_CHARS).trim())
    .filter(Boolean)
    .slice(0, MAX_ACTION_ITEMS)

  const transcriptText = includeTranscript ? buildTranscript(s) || null : null
  const markdown = transcriptText ? `${summaryMarkdown}${summaryMarkdown ? '\n\n' : ''}## Transcript\n\n${transcriptText}` : summaryMarkdown
  const bodyText = markdownToPlainText(markdown)
  const plainText = [title, ...(metaLine ? [metaLine] : []), '', bodyText].join('\n').trim()

  return {
    title,
    metaLine,
    startedAt: started ? started.toISOString() : null,
    endedAt: ended ? ended.toISOString() : null,
    durationMinutes,
    summaryMarkdown,
    actionItems,
    transcriptText,
    plainText,
    markdown,
  }
}

module.exports = {
  MAX_TRANSCRIPT_CHARS,
  MAX_TITLE_CHARS,
  DEFAULT_TITLE,
  buildRecap,
  localDate,
}
