// Copyright (c) 2026 VeilAssist. All rights reserved.
// Which "heard" question (if any) belongs to the answer that is streaming right now.
// Pure and DOM-free so the rule can be tested in Node.

/**
 * The "heard" message that belongs to the reply being generated, or null.
 *
 * A heard message is only added when an Ask carries a transcript echo (a question that was spoken). A typed or
 * screen-only Ask adds none, so the newest heard message in the list may belong to an exchange that is already
 * answered. Walk back from the newest message: if the first message that starts or ends an exchange (heard, user
 * bubble, reply or error) is a heard message, it is the current question; if it is anything else, the current Ask
 * has no spoken question and nothing should be previewed.
 *
 * @param {Array<{ role?: string }>} messages  the overlay message list, oldest first
 * @returns {object | null}
 */
export function pickActiveHeard(messages) {
  if (!Array.isArray(messages)) return null
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (!m) continue
    if (m.role === 'heard') return m
    if (m.role === 'ai' || m.role === 'error' || m.role === 'user') return null
  }
  return null
}
