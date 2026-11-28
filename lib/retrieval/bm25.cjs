// Copyright (c) 2026 VeilAssist. All rights reserved.
// Keyword ranking that runs entirely on this device: a small tokenizer and Okapi BM25.

const STOPWORDS = new Set(
  (
    'a an the and or but if so of to in on at by for from with without into onto over under about as is are was were ' +
    'be been being am do does did done have has had having i me my mine we us our ours you your yours he she it its ' +
    'they them their this that these those there here what which who whom whose when where why how can could would ' +
    'should shall will may might must not no yes than then also just very really please tell give say said me ' +
    'some any each other such own same too'
  ).split(/\s+/),
)

function normalizeForTokens(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/\bc\+\+/g, 'cpp')
    .replace(/\bc#/g, 'csharp')
    .replace(/\bf#/g, 'fsharp')
    .replace(/(^|[^a-z0-9])\.net\b/g, '$1dotnet')
    .replace(/\b([a-z0-9]+)\.js\b/g, '$1js')
    .replace(/['’]/g, '')
}

/** Very light stemming (plurals, -ing, -ed, trailing e) so "managed", "managing" and "manages" meet. */
function stemToken(token) {
  let t = token
  if (t.length <= 3 || /^\d+$/.test(t)) return t
  if (t.endsWith('ies') && t.length > 4) t = `${t.slice(0, -3)}y`
  else if (t.endsWith('sses')) t = t.slice(0, -2)
  else if (t.endsWith('ing') && t.length > 5) t = t.slice(0, -3)
  else if (t.endsWith('ed') && t.length > 4) t = t.slice(0, -2)
  else if (t.endsWith('s') && !/(ss|us|is)$/.test(t)) t = t.slice(0, -1)
  if (t.endsWith('e') && t.length > 4) t = t.slice(0, -1)
  return t
}

/**
 * Lowercase, strip punctuation, drop stopwords. Keeps c++ / c# / .net / node.js as single tokens.
 * @param {string} text
 * @param {{ stem?: boolean }} [opts]
 * @returns {string[]}
 */
function tokenize(text, { stem = true } = {}) {
  const out = []
  for (const raw of normalizeForTokens(text).split(/[^\p{L}\p{N}]+/u)) {
    if (!raw || STOPWORDS.has(raw)) continue
    out.push(stem ? stemToken(raw) : raw)
  }
  return out
}

/**
 * Okapi BM25 of `query` over `passages` ({ text, title? }). Passages with no query term are omitted.
 * @returns {{ index: number, id: string|undefined, score: number }[]} best first, at most `limit`
 */
function bm25Rank(query, passages, { k1 = 1.5, b = 0.75, limit = 40, stem = true } = {}) {
  const list = Array.isArray(passages) ? passages : []
  const terms = [...new Set(tokenize(query, { stem }))]
  if (!terms.length || !list.length) return []

  const docs = list.map((p) => {
    const tokens = tokenize(`${p && p.title ? p.title : ''} ${p && p.text ? p.text : ''}`, { stem })
    const tf = new Map()
    for (const tok of tokens) tf.set(tok, (tf.get(tok) || 0) + 1)
    return { tf, len: tokens.length }
  })
  const n = docs.length
  const avgLen = docs.reduce((sum, d) => sum + d.len, 0) / n || 1

  const idf = new Map()
  for (const term of terms) {
    let df = 0
    for (const d of docs) if (d.tf.has(term)) df += 1
    idf.set(term, Math.log(1 + (n - df + 0.5) / (df + 0.5)))
  }

  const scored = []
  docs.forEach((d, index) => {
    let score = 0
    for (const term of terms) {
      const f = d.tf.get(term)
      if (!f) continue
      score += idf.get(term) * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.len) / avgLen)))
    }
    if (score > 0) scored.push({ index, id: list[index] && list[index].id, score })
  })
  scored.sort((a, c) => c.score - a.score || a.index - c.index)
  return scored.slice(0, Math.max(0, limit))
}

module.exports = { STOPWORDS, tokenize, stemToken, bm25Rank }
