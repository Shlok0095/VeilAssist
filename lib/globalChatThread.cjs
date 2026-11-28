// Copyright (c) 2026 VeilAssist. All rights reserved.
// Global Chat is a text thread: ordinary second questions need prior turns even when the
// text is not a deterministic follow-up rewrite ("why?"). Overlay stays speech/follow-up only.

/**
 * Build a bounded prior-thread block for Global Chat when the ask is NOT already a resolved follow-up.
 * @param {{ getRecentTurns: (sessionId: string, count?: number) => Array<{ userMessage?: string, assistantAnswer?: string }> }} memory
 * @param {string} sessionId
 * @param {{ maxTurns?: number, maxChars?: number }} [opts]
 * @returns {string} empty when nothing to attach
 */
function buildGlobalChatThreadBlock(memory, sessionId, opts = {}) {
  const maxTurns = Math.max(1, Math.min(8, opts.maxTurns || 4))
  const maxChars = Math.max(400, Math.min(6000, opts.maxChars || 2400))
  if (!memory || typeof memory.getRecentTurns !== 'function') return ''
  const turns = memory.getRecentTurns(String(sessionId || 'global_chat'), maxTurns)
  if (!Array.isArray(turns) || !turns.length) return ''

  const parts = []
  let used = 0
  for (const turn of turns) {
    const q = String(turn?.userMessage || '').trim().slice(0, 400)
    const a = String(turn?.assistantAnswer || '').trim().slice(0, 800)
    if (!q && !a) continue
    const chunk = `User: ${q || '(earlier)'}\nAssistant: ${a || '(empty)'}`
    if (used + chunk.length + 2 > maxChars) break
    parts.push(chunk)
    used += chunk.length + 2
  }
  if (!parts.length) return ''
  return (
    `\n\n---\n## THIS THREAD (earlier turns in Global Chat — continue coherently; do not invent missing turns)\n` +
    parts.join('\n\n')
  )
}

module.exports = { buildGlobalChatThreadBlock }
