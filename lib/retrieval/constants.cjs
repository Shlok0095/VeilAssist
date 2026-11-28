// Copyright (c) 2026 VeilAssist. All rights reserved.
// Smart retrieval: every provider URL, model id and tuning number lives here so a retired model or a
// changed endpoint is a one-line edit.

// Voyage AI (https://docs.voyageai.com)
const VOYAGE_EMBED_URL = 'https://api.voyageai.com/v1/embeddings'
const VOYAGE_RERANK_URL = 'https://api.voyageai.com/v1/rerank'
const VOYAGE_EMBED_MODELS = Object.freeze(['voyage-4', 'voyage-4-lite', 'voyage-4-large'])
const VOYAGE_RERANK_MODELS = Object.freeze(['rerank-2.5', 'rerank-2.5-lite'])
const VOYAGE_DIMENSIONS = Object.freeze([256, 512, 1024, 2048])
const VOYAGE_DEFAULT_DIMENSIONS = 1024

// NVIDIA NIM (https://docs.api.nvidia.com). NIM model availability changes: edit the ids here.
const NVIDIA_EMBED_URL = 'https://integrate.api.nvidia.com/v1/embeddings'
// Live probe: the nv-embedqa-e5-v5 / llama-3.2-nv-embedqa-1b-v2 / nv-embed-v1 / bge-m3 families answer 410 (end of
// life) and the rest of the older NIM models answer 404. These two answer 200; both are asymmetric and need
// input_type ('query' | 'passage'). Their vector sizes are fixed (not selectable).
const NVIDIA_EMBED_MODEL = 'nvidia/nemotron-3.5-embed-1b'
const NVIDIA_EMBED_DIMENSIONS = 2048
const NVIDIA_EMBED_MODELS = Object.freeze([
  Object.freeze({ id: 'nvidia/nemotron-3.5-embed-1b', label: 'Nemotron 3.5 Embed 1B', dimensions: 2048 }),
  Object.freeze({ id: 'nvidia/nemotron-3.5-embed-8b', label: 'Nemotron 3.5 Embed 8B', dimensions: 4096 }),
])
// NVIDIA has no working reranker on NIM at the moment (nv-rerankqa-1b-v2 answers 410), so there is none here.

const LOCAL_PROVIDER = 'local'
const LOCAL_MODEL = 'bm25'

// On-device AI models (ONNX through @huggingface/transformers, run in a worker thread). No key, nothing leaves
// the PC after the one-time model download. The model lists (with licences, sizes, dtype, pooling and prefixes)
// live in modelRegistry.cjs; the settings UI only sees the public fields assembled in catalog.cjs.
const ONNX_PROVIDER = 'onnx'
const { ONNX_EMBED_MODELS, ONNX_RERANK_MODELS } = require('./modelRegistry.cjs')
const ONNX_DEFAULT_EMBED_MODEL = ONNX_EMBED_MODELS[0].id
const ONNX_DEFAULT_DIMENSIONS = ONNX_EMBED_MODELS[0].defaultDimensions
const ONNX_EMBED_BATCH = 16
const ONNX_RETRY_MS = 30000 // minimum gap between automatic background re-prepares after a failure
const RERANK_CANDIDATES_ONNX = 12 // an on-device cross-encoder only reorders the top fused candidates

// Custom reranker server (the user's own TEI / Infinity / LM Studio / Cohere-compatible service)
const RERANK_CANDIDATES_CUSTOM = 12 // never send a server more than this many passages per question
const CUSTOM_RERANK_DOC_CHARS = 1500 // each passage is cut to this many characters before it leaves
const CUSTOM_RERANK_MAX_RESPONSE_BYTES = 1000000 // a bigger reply is refused unread

// Request limits
const MAX_PASSAGE_CHARS = 2000 // per passage sent to any provider
const EMBED_BATCH = 64
const DEFAULT_TIMEOUT_MS = 8000
const STAGE_TIMEOUT_MS = Object.freeze({
  embedding: 8000,
  reranker: 8000,
  test: 10000,
  index: 15000,
  customReranker: 4000, // a rerank call to the user's own server during Ask
  customTest: 8000, // the Test button for that server
})
const INDEX_BUDGET_MS = 45000

// Pipeline sizes
const BM25_TOP = 40
const DENSE_TOP = 20
const RERANK_CANDIDATES = 20
const DEFAULT_TOP_K = 6
const DEFAULT_BUDGET_MS = 1200
const ON_DEMAND_EMBED_MAX = 128 // embed every missing passage during search up to this corpus size
const RRF_K = 60

// Chunking
const CHUNK_MAX_CHARS = 900
const CORPUS_MAX_PASSAGES = 2000
const REFERENCE_MAX_PASSAGES = 600

const CACHE_MAX_ENTRIES = 6000

module.exports = {
  VOYAGE_EMBED_URL,
  VOYAGE_RERANK_URL,
  VOYAGE_EMBED_MODELS,
  VOYAGE_RERANK_MODELS,
  VOYAGE_DIMENSIONS,
  VOYAGE_DEFAULT_DIMENSIONS,
  NVIDIA_EMBED_URL,
  NVIDIA_EMBED_MODEL,
  NVIDIA_EMBED_DIMENSIONS,
  NVIDIA_EMBED_MODELS,
  LOCAL_PROVIDER,
  LOCAL_MODEL,
  ONNX_PROVIDER,
  ONNX_EMBED_MODELS,
  ONNX_RERANK_MODELS,
  ONNX_DEFAULT_EMBED_MODEL,
  ONNX_DEFAULT_DIMENSIONS,
  ONNX_EMBED_BATCH,
  ONNX_RETRY_MS,
  RERANK_CANDIDATES_ONNX,
  RERANK_CANDIDATES_CUSTOM,
  CUSTOM_RERANK_DOC_CHARS,
  CUSTOM_RERANK_MAX_RESPONSE_BYTES,
  MAX_PASSAGE_CHARS,
  EMBED_BATCH,
  DEFAULT_TIMEOUT_MS,
  STAGE_TIMEOUT_MS,
  INDEX_BUDGET_MS,
  BM25_TOP,
  DENSE_TOP,
  RERANK_CANDIDATES,
  DEFAULT_TOP_K,
  DEFAULT_BUDGET_MS,
  ON_DEMAND_EMBED_MAX,
  RRF_K,
  CHUNK_MAX_CHARS,
  CORPUS_MAX_PASSAGES,
  REFERENCE_MAX_PASSAGES,
  CACHE_MAX_ENTRIES,
}
