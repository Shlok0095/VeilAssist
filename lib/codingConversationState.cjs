// Copyright (c) 2026 VeilAssist. All rights reserved.
// Tracks active coding problem per session (reference CodingConversationState parity).

const MAX_SESSIONS = 200
const PROBLEM_MAX_CHARS = 400
const FENCE_RE = /```([A-Za-z0-9_+-]*)\s*\n?([\s\S]*?)```/

function cheapHash(s) {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = (h << 5) + h + s.charCodeAt(i)
  return (h >>> 0).toString(36)
}

function problemStatementOf(userMessage) {
  return String(userMessage || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, PROBLEM_MAX_CHARS)
}

function codeMetaOf(assistantAnswer) {
  const m = String(assistantAnswer || '').match(FENCE_RE)
  if (!m) return {}
  const language = (m[1] || '').toLowerCase() || undefined
  const body = (m[2] || '').trim()
  return { language, codeHash: body ? cheapHash(body) : undefined }
}

class CodingConversationState {
  constructor() {
    this.bySession = new Map()
  }

  get(sessionId) {
    return this.bySession.get(sessionId) ?? null
  }

  recordCodingTurn(sessionId, input) {
    const prior = this.bySession.get(sessionId) ?? null
    const { codeHash } = codeMetaOf(input.assistantAnswer)
    const stmt = problemStatementOf(input.userMessage)
    const isNewProblem =
      !input.isContinuation && (!prior || (codeHash != null && codeHash !== prior.lastCodeHash && stmt.length > 0))
    let snap
    if (!prior || isNewProblem) {
      snap = {
        originalProblem: prior?.originalProblem || stmt || '',
        currentProblem: stmt || prior?.currentProblem || '',
        lastCodeHash: codeHash,
        updatedAt: input.timestamp || Date.now(),
      }
    } else {
      snap = {
        ...prior,
        lastCodeHash: codeHash ?? prior.lastCodeHash,
        updatedAt: input.timestamp || Date.now(),
      }
    }
    this.bySession.set(sessionId, snap)
    if (this.bySession.size > MAX_SESSIONS) {
      const oldest = this.bySession.keys().next().value
      if (oldest !== undefined) this.bySession.delete(oldest)
    }
    return snap
  }

  clearSession(sessionId) {
    this.bySession.delete(sessionId)
  }
}

const codingConversationState = new CodingConversationState()

module.exports = { CodingConversationState, codingConversationState }