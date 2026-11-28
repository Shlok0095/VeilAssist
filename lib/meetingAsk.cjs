// Copyright (c) 2026 VeilAssist. All rights reserved.
// Answer a free-form question about one saved meeting session (local LLM only).

const providers = require('./providers')
const { extractActionItems, extractDecisions } = require('./meetingSessionUtils')
const { normalizeTranscriptSegments, formatNormalizedSegment } = require('./transcriptSpeaker.cjs')
const { TranscriptChunker } = require('./transcriptChunker.cjs')

const ASK_SYSTEM = `You answer questions about ONE saved meeting using only the summary and transcript provided.
Do not invent attendees, decisions, or quotes that are not in the material.
If the answer is not in the material, say so briefly.
Keep answers under 180 words unless the user asks for detail.`

/**
 * @param {object} session
 * @param {string} question
 * @param {{ store: { get: Function }, getAiClient: Function }} deps
 * @returns {Promise<{ ok: boolean, text?: string, source?: string, error?: string }>}
 */
async function askAboutMeeting(session, question, { store, getAiClient }) {
  const q = String(question || '').trim()
  if (!q) return { ok: false, error: 'Type a question about this meeting.' }
  if (!session) return { ok: false, error: 'Session not found' }

  const summary = String(session.summary || '').trim()
  const modeName = String(session.modeName || 'Meeting').trim()
  const actions = extractActionItems(summary)
  const decisions = extractDecisions(summary)
  const lines = Array.isArray(session.transcriptLines) ? session.transcriptLines : []
  const rawSegments = lines.slice(0, 200).map((line, i) => ({
    segmentId: `ask_${i}`,
    speaker:
      line.speaker === 'me' || line.speaker === 'Me'
        ? 'Me'
        : line.speaker === 'other' || line.speaker === 'Participant'
          ? 'Participant'
          : line.speaker || 'Participant',
    text: String(line.text || '').trim(),
    timestamp: Number(line.at || line.timestamp || 0) || 0,
  }))
  const { segments } = normalizeTranscriptSegments(rawSegments)
  const chunks = new TranscriptChunker().chunk({ segments })
  const transcript = (chunks[0]?.text || segments.map(formatNormalizedSegment).join('\n')).slice(0, 10000)

  const fallbackBits = []
  if (/action|todo|next step/i.test(q) && actions.length) {
    fallbackBits.push(actions.map((a) => `- ${a}`).join('\n'))
  }
  if (/decision|decid/i.test(q) && decisions.length) {
    fallbackBits.push(decisions.map((d) => `- ${d}`).join('\n'))
  }
  if (!fallbackBits.length && summary) {
    fallbackBits.push(summary.split('\n').slice(0, 10).join('\n'))
  }
  const fallbackText =
    fallbackBits.join('\n\n').trim() ||
    'Not enough saved material to answer that. Open the summary or transcript above.'

  const provider = store.get('provider') || 'nvidia'
  const keyField = providers.getApiKeyField(provider)
  const apiKey = store.get(keyField)
  const baseURL = providers.resolveBaseURL?.(provider, (k) => store.get(k)) || ''
  if (!apiKey && !providers.allowsEmptyApiKey?.(provider, baseURL)) {
    return { ok: true, text: fallbackText, source: 'fallback' }
  }

  const user = [
    `Meeting: ${modeName}`,
    `Duration: ~${Math.round((session.durationMs || 0) / 60000)} min`,
    '',
    '## Question',
    q,
    '',
    '## Summary',
    summary.slice(0, 8000) || '(none)',
    actions.length ? `\n## Action items\n${actions.map((a) => `- ${a}`).join('\n')}` : '',
    decisions.length ? `\n## Decisions\n${decisions.map((d) => `- ${d}`).join('\n')}` : '',
    transcript ? `\n## Transcript excerpt\n${transcript}` : '',
  ]
    .filter(Boolean)
    .join('\n')

  try {
    const { completeChat } = getAiClient()
    const model = providers.getModelForProvider(provider, (k) => store.get(k))
    const text = await completeChat(
      provider,
      apiKey || '',
      {
        model,
        messages: [
          { role: 'system', content: ASK_SYSTEM },
          { role: 'user', content: user },
        ],
        maxTokens: 700,
        temperature: 0.3,
      },
      (k) => store.get(k),
    )
    const cleaned = String(text || '').trim()
    if (!cleaned) return { ok: true, text: fallbackText, source: 'fallback' }
    return { ok: true, text: cleaned, source: 'llm' }
  } catch (e) {
    return { ok: true, text: fallbackText, source: 'fallback', error: e?.message || String(e) }
  }
}

module.exports = { askAboutMeeting }
