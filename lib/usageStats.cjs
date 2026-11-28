// Copyright (c) 2026 VeilAssist. All rights reserved.
// Local-only Ask usage counters (no cloud billing). Pure helpers over a store get/set.

/**
 * @param {{ get: (k: string) => any, set: (k: string, v: any) => void }} store
 * @param {{ provider?: string, model?: string, promptTokens?: number, completionTokens?: number, hasVision?: boolean }} event
 */
function recordAskUsage(store, event = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') return null
  const prev = store.get('usageStats') && typeof store.get('usageStats') === 'object' ? store.get('usageStats') : {}
  const provider = String(event.provider || 'unknown').slice(0, 40)
  const byProvider = { ...(prev.byProvider || {}) }
  const row = byProvider[provider] || { asks: 0, promptTokens: 0, completionTokens: 0, visionAsks: 0 }
  row.asks += 1
  row.promptTokens += Math.max(0, Number(event.promptTokens) || 0)
  row.completionTokens += Math.max(0, Number(event.completionTokens) || 0)
  if (event.hasVision) row.visionAsks += 1
  byProvider[provider] = row
  const next = {
    asks: (Number(prev.asks) || 0) + 1,
    promptTokens: (Number(prev.promptTokens) || 0) + Math.max(0, Number(event.promptTokens) || 0),
    completionTokens: (Number(prev.completionTokens) || 0) + Math.max(0, Number(event.completionTokens) || 0),
    visionAsks: (Number(prev.visionAsks) || 0) + (event.hasVision ? 1 : 0),
    lastProvider: provider,
    lastModel: String(event.model || '').slice(0, 120),
    updatedAt: Date.now(),
    byProvider,
  }
  store.set('usageStats', next)
  return next
}

function getUsageStats(store) {
  const raw = store?.get?.('usageStats')
  if (!raw || typeof raw !== 'object') {
    return { asks: 0, promptTokens: 0, completionTokens: 0, visionAsks: 0, byProvider: {}, updatedAt: 0 }
  }
  return raw
}

function clearUsageStats(store) {
  store.set('usageStats', {
    asks: 0,
    promptTokens: 0,
    completionTokens: 0,
    visionAsks: 0,
    byProvider: {},
    updatedAt: Date.now(),
  })
  return getUsageStats(store)
}

module.exports = { recordAskUsage, getUsageStats, clearUsageStats }
