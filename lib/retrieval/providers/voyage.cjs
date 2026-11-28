// Copyright (c) 2026 VeilAssist. All rights reserved.
// Voyage AI embeddings and reranking over the public REST API.
//   POST /v1/embeddings  { input, model, input_type, output_dimension, truncation } -> { data: [{ embedding, index }] }
//   POST /v1/rerank      { query, documents, model, top_k, truncation }             -> { data: [{ index, relevance_score }] }

const C = require('../constants.cjs')
const { postJson, bearerHeaders, clipText, parseEmbeddingData, parseRankedRows } = require('../http.cjs')

const id = 'voyage'
const label = 'Voyage AI'
const maxEmbedBatch = C.EMBED_BATCH

/** Voyage only knows `query` and `document` (anything else is treated as a document). */
function voyageInputType(inputType) {
  return inputType === 'query' ? 'query' : 'document'
}

function buildEmbedRequest({ apiKey, model, texts, inputType, dimensions }) {
  const body = {
    input: texts.map((t) => clipText(t)),
    model,
    input_type: voyageInputType(inputType),
  }
  if (Number.isFinite(Number(dimensions)) && Number(dimensions) > 0) body.output_dimension = Number(dimensions)
  body.truncation = true
  return { url: C.VOYAGE_EMBED_URL, headers: bearerHeaders(apiKey), body }
}

function parseEmbedResponse(json, count) {
  return parseEmbeddingData(json, count)
}

function buildRerankRequest({ apiKey, model, query, documents, topK }) {
  const body = {
    query: String(query ?? ''),
    documents: documents.map((d) => clipText(d)),
    model,
    top_k: Math.max(1, Math.min(Number(topK) || documents.length, documents.length)),
    truncation: true,
  }
  return { url: C.VOYAGE_RERANK_URL, headers: bearerHeaders(apiKey), body }
}

/** @returns {{ index: number, score: number }[]} best first */
function parseRerankResponse(json, count) {
  return parseRankedRows(json && json.data, count, 'relevance_score')
}

async function embed({ apiKey, model, texts, inputType, dimensions, fetchImpl, signal, timeoutMs, retryDelayMs, sleep }) {
  const req = buildEmbedRequest({ apiKey, model, texts, inputType, dimensions })
  const json = await postJson({ ...req, fetchImpl, signal, timeoutMs, retryDelayMs, sleep })
  return parseEmbedResponse(json, texts.length)
}

async function rerank({ apiKey, model, query, documents, topK, fetchImpl, signal, timeoutMs, retryDelayMs, sleep }) {
  const req = buildRerankRequest({ apiKey, model, query, documents, topK })
  const json = await postJson({ ...req, fetchImpl, signal, timeoutMs, retryDelayMs, sleep })
  return parseRerankResponse(json, documents.length)
}

module.exports = {
  id,
  label,
  maxEmbedBatch,
  voyageInputType,
  buildEmbedRequest,
  parseEmbedResponse,
  buildRerankRequest,
  parseRerankResponse,
  embed,
  rerank,
}
