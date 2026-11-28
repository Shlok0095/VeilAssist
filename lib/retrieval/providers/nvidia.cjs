// Copyright (c) 2026 VeilAssist. All rights reserved.
// NVIDIA NIM embeddings. Reuses the existing NVIDIA chat key (nvapi-...). There is no NVIDIA reranker: the
// NIM reranking models are end of life, so reranking is Voyage or on-device only.
//   POST integrate.api.nvidia.com/v1/embeddings  { input, model, input_type, encoding_format, truncate }
//        -> { data: [{ index, embedding }] }
// The nemotron embed models are asymmetric: input_type is required ('query' for the question, 'passage' for
// documents). A 404/410 means the model was retired or is not enabled for the key and is surfaced as "That
// model is not available". Model ids, URLs and vector sizes are constants in ../constants.cjs.

const C = require('../constants.cjs')
const { postJson, bearerHeaders, clipText, parseEmbeddingData } = require('../http.cjs')

const id = 'nvidia'
const label = 'NVIDIA NIM'
// The hosted NIM embeddings endpoint documents a smaller per-request input cap than Voyage.
const maxEmbedBatch = 50

/** NIM calls the document side of a retrieval pair `passage`. */
function nvidiaInputType(inputType) {
  return inputType === 'query' ? 'query' : 'passage'
}

function buildEmbedRequest({ apiKey, model, texts, inputType }) {
  return {
    url: C.NVIDIA_EMBED_URL,
    headers: bearerHeaders(apiKey),
    body: {
      input: texts.map((t) => clipText(t)),
      model: model || C.NVIDIA_EMBED_MODEL,
      input_type: nvidiaInputType(inputType),
      encoding_format: 'float',
      truncate: 'END',
    },
  }
}

function parseEmbedResponse(json, count) {
  return parseEmbeddingData(json, count)
}

async function embed({ apiKey, model, texts, inputType, fetchImpl, signal, timeoutMs, retryDelayMs, sleep }) {
  const req = buildEmbedRequest({ apiKey, model, texts, inputType })
  const json = await postJson({ ...req, fetchImpl, signal, timeoutMs, retryDelayMs, sleep })
  return parseEmbedResponse(json, texts.length)
}

module.exports = {
  id,
  label,
  maxEmbedBatch,
  nvidiaInputType,
  buildEmbedRequest,
  parseEmbedResponse,
  embed,
}
