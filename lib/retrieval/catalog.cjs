// Copyright (c) 2026 VeilAssist. All rights reserved.
// What the Settings UI can offer for embeddings and reranking, and how stored values resolve to a usable
// provider / model / dimension (a stale model id from another provider never reaches the network).

const C = require('./constants.cjs')

// Measured quality / speed of every on-device model (scripts/bench-retrieval-models.cjs writes this file).
// A model that has not been measured gets bench: null.
const BENCH_FIELDS = ['top6', 'mrr', 'hybridTop6', 'hybridMrr', 'baselineTop6', 'baselineMrr', 'multilingualTop6', 'queryMs', 'loadMs', 'firstLoadMs', 'diskMb', 'dims', 'ok']
function loadBench() {
  try {
    const doc = require('./modelBench.json')
    return doc && typeof doc === 'object' && doc.models && typeof doc.models === 'object' ? doc.models : {}
  } catch {
    return {}
  }
}
const BENCH = loadBench()

function benchFor(id, source = BENCH) {
  const raw = source && typeof source === 'object' ? source[id] : null
  if (!raw || typeof raw !== 'object' || raw.ok !== true) return null
  const out = {}
  for (const key of BENCH_FIELDS) if (raw[key] !== undefined) out[key] = raw[key]
  return out
}

/** What the settings UI gets for an on-device model; dtype / pooling / prefixes stay internal (getOnnxModelSpec). */
function publicOnnxModel(m, stage) {
  const out = {
    id: m.id,
    label: m.label,
    summary: m.summary,
    family: m.family,
    params: m.params,
    sizeMb: m.sizeMb,
    tier: m.tier,
    languages: m.languages,
    contextTokens: m.contextTokens,
    license: m.license,
    licenseNote: m.licenseNote,
    commercialUse: m.commercialUse,
    tags: [...m.tags],
    recommended: m.recommended,
    note: m.note,
    bench: benchFor(m.id),
  }
  if (stage === 'embedding') {
    out.dimensions = [...m.dimensions]
    out.defaultDimensions = m.defaultDimensions
  }
  return out
}

const VOYAGE_EMBED_NOTES = {
  'voyage-4': 'Balanced quality, speed and cost.',
  'voyage-4-lite': 'Fastest and cheapest.',
  'voyage-4-large': 'Best retrieval quality.',
}

const CUSTOM_RERANKER_LABEL = 'Custom server (TEI, Infinity, LM Studio...)'

const CATALOG = {
  embeddingProviders: [
    {
      id: C.ONNX_PROVIDER,
      label: 'On this device (AI model)',
      keyField: null,
      hosted: false,
      local: true,
      models: C.ONNX_EMBED_MODELS.map((m) => publicOnnxModel(m, 'embedding')),
    },
    {
      id: 'voyage',
      label: 'Voyage AI',
      keyField: 'voyageKey',
      hosted: true,
      models: C.VOYAGE_EMBED_MODELS.map((id) => ({
        id,
        label: id === 'voyage-4' ? 'Voyage 4' : id === 'voyage-4-lite' ? 'Voyage 4 Lite' : 'Voyage 4 Large',
        dimensions: [...C.VOYAGE_DIMENSIONS],
        defaultDimensions: C.VOYAGE_DEFAULT_DIMENSIONS,
        note: VOYAGE_EMBED_NOTES[id],
      })),
    },
    {
      id: 'nvidia',
      label: 'NVIDIA NIM',
      keyField: 'nvidiaKey',
      hosted: true,
      models: C.NVIDIA_EMBED_MODELS.map((m) => ({
        id: m.id,
        label: m.label,
        dimensions: [m.dimensions],
        defaultDimensions: m.dimensions,
        note: 'Uses your NVIDIA key.',
      })),
    },
    {
      id: C.LOCAL_PROVIDER,
      label: 'On this device',
      keyField: null,
      hosted: false,
      models: [
        {
          id: C.LOCAL_MODEL,
          label: 'Keyword ranking (BM25) on this device',
          note: 'Nothing leaves this device.',
        },
      ],
    },
  ],
  rerankerProviders: [
    {
      id: C.ONNX_PROVIDER,
      label: 'On this device (AI model)',
      keyField: null,
      hosted: false,
      local: true,
      models: C.ONNX_RERANK_MODELS.map((m) => publicOnnxModel(m, 'reranker')),
    },
    {
      id: 'voyage',
      label: 'Voyage AI',
      keyField: 'voyageKey',
      hosted: true,
      models: [
        { id: 'rerank-2.5', label: 'Rerank 2.5', note: 'Best relevance.' },
        { id: 'rerank-2.5-lite', label: 'Rerank 2.5 Lite', note: 'Faster and cheaper.' },
      ],
    },
    {
      id: 'custom',
      label: CUSTOM_RERANKER_LABEL,
      keyField: 'customRerankerKey',
      hosted: false,
      custom: true,
      models: [],
      fields: [
        { key: 'customRerankerUrl', label: 'Server address', kind: 'url', required: true, placeholder: 'http://localhost:8080' },
        { key: 'customRerankerKey', label: 'API key (optional)', kind: 'secret' },
        { key: 'customRerankerModel', label: 'Model name (optional)', kind: 'text' },
        { key: 'customRerankerFormat', label: 'Request format', kind: 'select', options: ['auto', 'cohere', 'tei'] },
      ],
      help: [
        'Use this to rank with a reranker server you run yourself. The question and up to 12 passages are sent to the address you enter.',
        'Text Embeddings Inference: run it with a reranker model such as BAAI/bge-reranker-base and use http://localhost:8080',
        'Plain http works only for this computer and your local network; any other server needs https. Leave the format on auto unless the test fails.',
      ],
    },
    {
      id: C.LOCAL_PROVIDER,
      label: 'On this device',
      keyField: null,
      hosted: false,
      models: [
        {
          id: C.LOCAL_MODEL,
          label: 'Keyword ranking (BM25) on this device',
          note: 'Nothing leaves this device.',
        },
      ],
    },
  ],
}

// Voyage: a model id that is not in the list above but still looks like a Voyage model is passed through, so a
// newer model works without a code change. NVIDIA is a closed list (NIM retires models often and a stored id
// from an earlier build must fall back to the default instead of reaching the network). A provider that is not
// in the list at all (for example a reranker 'nvidia' stored by an earlier build) resolves to 'local'.
const CUSTOM_EMBED_MODEL = {
  voyage: /^voyage-[a-z0-9][a-z0-9.\-]{0,60}$/i,
}
const CUSTOM_RERANK_MODEL = {
  voyage: /^rerank-[a-z0-9][a-z0-9.\-]{0,60}$/i,
}

function getCatalog() {
  return JSON.parse(JSON.stringify(CATALOG))
}

function pickProvider(list, raw) {
  const id = String(raw ?? '').trim().toLowerCase()
  return list.find((p) => p.id === id) || list.find((p) => p.id === C.LOCAL_PROVIDER)
}

function pickModel(provider, rawModel, customPatterns) {
  const requested = String(rawModel ?? '').trim()
  const listed = provider.models.find((m) => m.id === requested)
  if (listed) return { id: listed.id, entry: listed }
  const pattern = customPatterns[provider.id]
  if (pattern && pattern.test(requested)) return { id: requested, entry: null }
  return { id: provider.models[0].id, entry: provider.models[0] }
}

/** @returns {{ provider: string, label: string, model: string, dimensions: number|null, hosted: boolean, keyField: string|null }} */
function resolveEmbedding(rawProvider, rawModel, rawDimensions) {
  const p = pickProvider(CATALOG.embeddingProviders, rawProvider)
  const m = pickModel(p, rawModel, CUSTOM_EMBED_MODEL)
  let dimensions = null
  if (p.id === 'voyage') {
    const wanted = Number(rawDimensions)
    dimensions = C.VOYAGE_DIMENSIONS.includes(wanted) ? wanted : C.VOYAGE_DEFAULT_DIMENSIONS
  } else if (p.id === 'nvidia' || p.id === C.ONNX_PROVIDER) {
    dimensions = m.entry.defaultDimensions // fixed per model, never selectable
  }
  return {
    provider: p.id,
    label: p.label,
    model: m.id,
    dimensions,
    hosted: p.hosted,
    keyField: p.keyField,
    onDevice: p.id === C.ONNX_PROVIDER,
  }
}

/**
 * @param {boolean} [customUsable] whether the saved custom server address is valid and allowed. 'custom' without a
 *   usable address resolves to plain local ranking, so a half-filled setting never causes network traffic.
 * @returns {{ provider: string, label: string, model: string, hosted: boolean, keyField: string|null, onDevice: boolean, custom: boolean }}
 */
function resolveReranker(rawProvider, rawModel, customUsable = false) {
  if (String(rawProvider ?? '').trim().toLowerCase() === 'custom') {
    if (customUsable === true) {
      return { provider: 'custom', label: CUSTOM_RERANKER_LABEL, model: '', hosted: false, keyField: 'customRerankerKey', onDevice: false, custom: true }
    }
    return resolveReranker(C.LOCAL_PROVIDER, '')
  }
  const p = pickProvider(CATALOG.rerankerProviders, rawProvider)
  const m = pickModel(p, rawModel, CUSTOM_RERANK_MODEL)
  return { provider: p.id, label: p.label, model: m.id, hosted: p.hosted, keyField: p.keyField, onDevice: p.id === C.ONNX_PROVIDER, custom: false }
}

/** Internal details of an on-device model (dtype, pooling, prefixes). null when the id is not in the registry. */
function getOnnxModelSpec(stage, modelId) {
  const list = stage === 'reranker' ? C.ONNX_RERANK_MODELS : C.ONNX_EMBED_MODELS
  const found = list.find((m) => m.id === modelId)
  return found ? { ...found } : null
}

// ---------- which on-device model suits this machine ----------

const TIER_RANK = { tiny: 0, small: 1, medium: 2, large: 3 }

/** The biggest download tier a machine with this much memory should be offered. */
function maxTierFor(ramGb) {
  const ram = Number(ramGb)
  if (!Number.isFinite(ram) || ram < 8) return 'small'
  if (ram < 16) return 'medium'
  return 'large'
}

/** Benchmark points (percent) within which two models count as equally accurate. */
const SCORE_TOLERANCE = 5

function pickBest(models, system, scoreOf) {
  const limit = TIER_RANK[maxTierFor(system && system.ramGb)]
  const eligible = (models || []).filter((m) => {
    const score = m && m.bench ? scoreOf(m.bench) : NaN
    return Number.isFinite(score) && TIER_RANK[m.tier] !== undefined && TIER_RANK[m.tier] <= limit
  })
  if (!eligible.length) return null
  // The benchmark is a small authored set (30 questions, so one question is about 3 points): scores within
  // SCORE_TOLERANCE of the best count as equal, and among those the recommended model wins, then the smaller, then
  // the faster one.
  const top = Math.max(...eligible.map((m) => scoreOf(m.bench)))
  const contenders = eligible.filter((m) => scoreOf(m.bench) >= top - SCORE_TOLERANCE)
  contenders.sort(
    (a, b) =>
      Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)) ||
      a.sizeMb - b.sizeMb ||
      (Number(a.bench.queryMs) || Infinity) - (Number(b.bench.queryMs) || Infinity) ||
      scoreOf(b.bench) - scoreOf(a.bench),
  )
  return contenders[0].id
}

/**
 * The measured best model per stage that fits the machine: the highest hybrid top-6 for embeddings and the highest
 * re-ranked top-6 for rerankers among models whose download tier the RAM allows (under 8 GB: up to "small", under
 * 16 GB: up to "medium", otherwise all). Scores within 5 points of the best count as ties, and ties go to the
 * recommended model, then the smaller, then the faster one. A stage with no measured
 * model gives null. `lists` is only for tests with synthetic data.
 * @returns {{ embedding: string|null, reranker: string|null }}
 */
function bestFor(system, lists) {
  const embedding = lists ? lists.embedding : getCatalog().embeddingProviders.find((p) => p.id === C.ONNX_PROVIDER).models
  const reranker = lists ? lists.reranker : getCatalog().rerankerProviders.find((p) => p.id === C.ONNX_PROVIDER).models
  return {
    embedding: pickBest(embedding, system, (b) => b.hybridTop6),
    reranker: pickBest(reranker, system, (b) => b.top6),
  }
}

module.exports = { getCatalog, resolveEmbedding, resolveReranker, getOnnxModelSpec, bestFor, maxTierFor, benchFor }
