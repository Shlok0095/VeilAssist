// Copyright (c) 2026 VeilAssist. All rights reserved.
// Vector similarity and rank fusion.

/** Cosine similarity of two array-likes (Array or Float32Array). 0 for empty, zero-norm or mismatched input. */
function cosine(a, b) {
  if (!a || !b || a.length === 0 || a.length !== b.length) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]
    const y = b[i]
    dot += x * y
    na += x * x
    nb += y * y
  }
  if (na === 0 || nb === 0) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

/**
 * Reciprocal rank fusion. Each ranking is a best-first list of ids (or `{ id }` objects).
 * score(id) = sum over rankings of weight / (k + rank), rank starting at 1.
 * @returns {{ id: any, score: number }[]} best first; ties keep the order of first appearance
 */
function rrfFuse(rankings, { k = 60, weights, limit } = {}) {
  const scores = new Map()
  const firstSeen = new Map()
  let order = 0
  ;(Array.isArray(rankings) ? rankings : []).forEach((list, li) => {
    if (!Array.isArray(list)) return
    const weight = weights && Number.isFinite(weights[li]) ? weights[li] : 1
    const seenInList = new Set()
    let rank = 0
    for (const item of list) {
      const id = item !== null && typeof item === 'object' && 'id' in item ? item.id : item
      if (seenInList.has(id)) continue
      seenInList.add(id)
      rank += 1
      scores.set(id, (scores.get(id) || 0) + weight / (k + rank))
      if (!firstSeen.has(id)) firstSeen.set(id, order++)
    }
  })
  const fused = [...scores.entries()].map(([id, score]) => ({ id, score }))
  fused.sort((x, y) => y.score - x.score || firstSeen.get(x.id) - firstSeen.get(y.id))
  return Number.isFinite(limit) ? fused.slice(0, Math.max(0, limit)) : fused
}

module.exports = { cosine, rrfFuse }
