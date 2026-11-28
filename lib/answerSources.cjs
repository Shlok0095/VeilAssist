// Copyright (c) 2026 VeilAssist. All rights reserved.
// Compact source badges for the overlay — what evidence backed this answer (VeilAssist wording).

/**
 * @param {{
 *   routeDecision?: { useResume?: boolean, useJd?: boolean, useReferenceFiles?: boolean, useMeetingSummary?: boolean, useHindsightRecall?: boolean, useHybridRag?: boolean } | null,
 *   hasVision?: boolean,
 *   hasPastMeeting?: boolean,
 *   hasSkill?: boolean,
 *   hasTranscript?: boolean,
 *   followUp?: boolean,
 * }} input
 * @returns {string[]} short labels for UI chips
 */
function buildAnswerSourceBadges(input = {}) {
  const rd = input.routeDecision || {}
  const badges = []
  if (input.hasVision) badges.push('Screen')
  if (input.hasTranscript) badges.push('Live speech')
  if (rd.useResume) badges.push('Resume')
  if (rd.useJd) badges.push('Job description')
  if (rd.useReferenceFiles) badges.push('Documents')
  if (input.hasPastMeeting || rd.useMeetingSummary || rd.useHindsightRecall) badges.push('Past meeting')
  if (rd.useHybridRag) badges.push('Retrieval')
  if (input.hasSkill) badges.push('Skill')
  if (input.followUp) badges.push('Follow-up')
  // Deduplicate while keeping order
  return [...new Set(badges)].slice(0, 6)
}

module.exports = { buildAnswerSourceBadges }
