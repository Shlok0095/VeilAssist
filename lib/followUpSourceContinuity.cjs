// Copyright (c) 2026 VeilAssist. All rights reserved.
// Bare follow-ups reclaim the referent turn's evidence pools.

/**
 * @param {object|null|undefined} routeDecision
 * @returns {string[]}
 */
function contextSourcesFromRoute(routeDecision) {
  const rd = routeDecision || {}
  const out = []
  if (rd.useResume) out.push('resume')
  if (rd.useJd) out.push('jd')
  if (rd.useReferenceFiles) out.push('reference')
  if (rd.useMeetingSummary || rd.useHindsightRecall) out.push('meeting')
  if (rd.useHybridRag) out.push('rag')
  if (rd.useActiveMode) out.push('mode')
  return out
}

/**
 * Merge prior turn source pools into the current route decision when continuity is on.
 * @param {object|null|undefined} routeDecision
 * @param {string[]|undefined} priorSources
 * @param {boolean} enabled
 */
function applyFollowUpSourceContinuity(routeDecision, priorSources, enabled) {
  if (!enabled || !routeDecision || !Array.isArray(priorSources) || !priorSources.length) {
    return routeDecision
  }
  const next = { ...routeDecision }
  if (priorSources.includes('resume')) next.useResume = true
  if (priorSources.includes('jd')) next.useJd = true
  if (priorSources.includes('reference')) next.useReferenceFiles = true
  if (priorSources.includes('meeting')) {
    next.useMeetingSummary = true
    next.useHindsightRecall = true
  }
  if (priorSources.includes('rag')) next.useHybridRag = true
  if (priorSources.includes('mode')) next.useActiveMode = true
  return next
}

module.exports = {
  contextSourcesFromRoute,
  applyFollowUpSourceContinuity,
}
