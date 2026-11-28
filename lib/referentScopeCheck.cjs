// Copyright (c) 2026 VeilAssist. All rights reserved.
// Drop stale referent turns when the user clearly switched topic (T7 parity).

const SCOPE_FAMILY = (answerType) => {
  const t = String(answerType || '').toLowerCase()
  if (/coding|dsa|technical_concept|debugging/.test(t)) return 'technical'
  if (/skill|project/.test(t)) return 'experience'
  if (/jd_fit|behavioral|interview/.test(t)) return 'interview'
  return 'general'
}

const TOPIC_SWITCH_RE =
  /\b(?:switch(?:ing)? gears|moving on|move on|next (?:question|topic)|different (?:topic|subject)|change (?:of )?(?:topic|subject)|let'?s (?:talk about|turn to|switch to))\b/i

/**
 * Whether a non-latest turn is still a safe referent for this follow-up.
 * @param {string} followUpText
 * @param {object|null} candidateTurn
 * @param {object|null} latestTurn
 */
function referentScopeAllows(followUpText, candidateTurn, latestTurn) {
  if (!candidateTurn || !latestTurn) return true
  if (candidateTurn.id === latestTurn.id) return true
  if (TOPIC_SWITCH_RE.test(String(followUpText || ''))) return false
  const famC = SCOPE_FAMILY(candidateTurn.answerType)
  const famL = SCOPE_FAMILY(latestTurn.answerType)
  if (famC !== famL) return false
  const age = Date.now() - Number(latestTurn.timestamp || 0)
  if (age > 4 * 60 * 1000) return false
  return true
}

module.exports = { referentScopeAllows, SCOPE_FAMILY }