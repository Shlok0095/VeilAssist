// Copyright (c) 2026 VeilAssist. All rights reserved.
// On-device embeddings and reranking. Unlike the hosted providers this has no URL and no key: the work goes
// to a runner (lib/retrieval/onnxRunner.cjs, or a fake in tests) that talks to a worker thread.
// This module owns what is model specific and testable without a model: the query/document prefixes each
// embedding model was trained with, passage clipping, and turning runner output into typed, validated results.

const C = require('../constants.cjs')
const { getOnnxModelSpec } = require('../catalog.cjs')
const { RetrievalError, clipText } = require('../http.cjs')

const id = C.ONNX_PROVIDER
const label = 'On this device (AI model)'
const maxEmbedBatch = C.ONNX_EMBED_BATCH

/** The text a model should see: embedding models are trained with a different prefix for questions and passages. */
function prefixFor(model, inputType) {
  const spec = getOnnxModelSpec('embedding', model)
  if (!spec) return ''
  return inputType === 'query' ? spec.queryPrefix : spec.docPrefix
}

function asRetrievalError(err) {
  return err instanceof RetrievalError ? err : new RetrievalError('inference')
}

/** @returns {Promise<Float32Array[]>} one vector per text, in order */
async function embed({ runner, model, texts, inputType, ephemeral }) {
  const type = inputType === 'query' ? 'query' : 'document'
  const prefix = prefixFor(model, type)
  let out
  try {
    out = await runner.embed(
      model,
      texts.map((t) => `${prefix}${clipText(t)}`),
      type,
      ephemeral ? { ephemeral: true } : undefined,
    )
  } catch (err) {
    throw asRetrievalError(err)
  }
  if (!Array.isArray(out) || out.length !== texts.length) throw new RetrievalError('bad-response')
  const width = out[0] && out[0].length
  return out.map((row) => {
    if (!row || !width || row.length !== width) throw new RetrievalError('bad-response')
    const vector = new Float32Array(width)
    for (let i = 0; i < width; i += 1) {
      const n = row[i]
      if (typeof n !== 'number' || !Number.isFinite(n)) throw new RetrievalError('bad-response')
      vector[i] = n
    }
    return vector
  })
}

/** @returns {Promise<{ index: number, score: number }[]>} best first */
async function rerank({ runner, model, query, documents, ephemeral }) {
  let scores
  try {
    scores = await runner.rerank(
      model,
      String(query ?? ''),
      documents.map((d) => clipText(d)),
      ephemeral ? { ephemeral: true } : undefined,
    )
  } catch (err) {
    throw asRetrievalError(err)
  }
  if (!Array.isArray(scores) || scores.length !== documents.length) throw new RetrievalError('bad-response')
  const rows = scores.map((score, index) => ({ index, score: Number(score) }))
  if (rows.some((r) => !Number.isFinite(r.score))) throw new RetrievalError('bad-response')
  return rows.sort((a, b) => b.score - a.score || a.index - b.index)
}

module.exports = { id, label, maxEmbedBatch, prefixFor, embed, rerank }
