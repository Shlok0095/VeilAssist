// Copyright (c) 2026 VeilAssist. All rights reserved.

export function formatMeetingWhen(ts) {
  try {
    return new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  } catch {
    return ''
  }
}

export function formatMeetingDuration(ms) {
  const m = Math.max(1, Math.round(Number(ms || 0) / 60000))
  if (m < 60) return `${m} min`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

export function toDateKey(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toISOString().slice(0, 10)
}

export function formatDateKeyLabel(key) {
  if (!key) return ''
  const d = new Date(`${key}T12:00:00`)
  if (Number.isNaN(d.getTime())) return key
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}

export function formatMeetingTime(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

export function friendlyCalendarError(message) {
  const raw = String(message || '')
  const m = raw.toLowerCase()
  if (!raw) return ''
  if (m.includes('test user') || m.includes('access_denied') || m.includes('403')) {
    return 'Google blocked this email. Add it as a Test user in OAuth consent screen, or publish the app to Production.'
  }
  if (m.includes('timed out')) {
    return 'Google sign-in timed out. Complete approval in the browser, then try again.'
  }
  if (m.includes('already in progress')) {
    return 'A Google sign-in is already running. Finish it in browser, or press Cancel.'
  }
  return raw
}

/** "onnx-community/moonshine-base-ONNX" -> "Moonshine Base". Falls back to the raw id. */
export function humanizeModelName(modelId) {
  const base = String(modelId || '')
    .split('/')
    .pop()
    .replace(/[-_]onnx$/i, '')
  const words = base.split(/[-_]+/).filter(Boolean)
  if (!words.length) return String(modelId || '')
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
}

/** One plain sentence describing the local speech model state (no raw ids or "idle"). */
export function describeLocalModelStatus(info) {
  const spec = info?.spec
  if (!spec?.modelId) return ''
  const name = humanizeModelName(spec.modelId)
  const status = info?.status || {}
  if (status.listening?.mic || status.listening?.sys) return `${name} is transcribing now.`
  if (status.ready) return `${name} is loaded and ready.`
  return `${name} will load the first time you start Listen.`
}

// ── Advanced speech overrides (Audio page) ──────────────────────────────────────────────────────

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LOCALE_SHAPE = /^([a-z]{2,3})-([a-z]{2})$/i

/**
 * Loose check for the optional NVIDIA speech function id. Empty is valid (the app then uses its built-in function);
 * anything else must have the shape of a UUID. Returns { ok, value, error }; `value` is what should be saved.
 */
export function validateNvidiaFunctionId(text) {
  const value = String(text ?? '').trim()
  if (!value) return { ok: true, value: '', error: '' }
  if (UUID_SHAPE.test(value)) return { ok: true, value: value.toLowerCase(), error: '' }
  return {
    ok: false,
    value,
    error: 'That does not look like a function ID. It should look like 71203149-d3b7-4460-8231-1be2543a1fca. Leave it empty to use the built-in one.',
  }
}

/**
 * Loose check for the optional Azure speech locale. Empty is valid (the Listen language decides); otherwise a
 * language and a region joined by a dash, such as en-GB. Case is tidied to the usual en-GB form.
 * Returns { ok, value, error }; `value` is what should be saved.
 */
export function validateAzureLocale(text) {
  const value = String(text ?? '').trim()
  if (!value) return { ok: true, value: '', error: '' }
  const m = LOCALE_SHAPE.exec(value)
  if (m) return { ok: true, value: `${m[1].toLowerCase()}-${m[2].toUpperCase()}`, error: '' }
  return {
    ok: false,
    value,
    error: 'Use a locale such as en-GB or en-IN: two or three letters, a dash, then two letters. Leave it empty to follow your Listen language.',
  }
}

// ── Retrieval page ──────────────────────────────────────────────────────────────────────────────

/** "1 passage" / "3 passages". */
export function pluralize(count, one, many) {
  return `${count} ${count === 1 ? one : many}`
}

function toCount(value) {
  const n = Math.floor(Number(value))
  return Number.isFinite(n) && n > 0 ? n : 0
}

/**
 * One plain sentence for the Index section, from the `corpus` of retrieval:get-status.
 * `indexed` may be a count of indexed passages or a boolean; anything else reads as "all indexed".
 */
export function describeRetrievalIndex(corpus) {
  const documents = toCount(corpus?.documents)
  const passages = toCount(corpus?.passages)
  if (!documents && !passages) return 'No documents to index yet.'
  const raw = corpus?.indexed
  const indexed =
    typeof raw === 'number' ? Math.min(passages, toCount(raw)) : raw === false ? 0 : passages
  let text = `Indexed ${pluralize(indexed, 'passage', 'passages')} from ${pluralize(documents, 'document', 'documents')}.`
  if (indexed < passages) {
    const left = passages - indexed
    text += ` ${pluralize(left, 'passage is', 'passages are')} not indexed yet.`
  }
  return text
}

const METHOD_WORDS = {
  keyword: 'keyword ranking',
  keywords: 'keyword ranking',
  bm25: 'keyword ranking',
  lexical: 'keyword ranking',
  local: 'local ranking',
  embedding: 'embeddings',
  embeddings: 'embeddings',
  vector: 'embeddings',
  semantic: 'embeddings',
  rerank: 'reranker',
  reranker: 'reranker',
  reranked: 'reranker',
  original: 'original order',
  none: 'original order',
}

/** "embeddings+rerank" -> "embeddings, reranker". Unknown ids are shown lower-case, never as raw codes. */
export function describeRetrievalMethod(method) {
  const tokens = String(method || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  const words = []
  for (const t of tokens) {
    const word = METHOD_WORDS[t] || t
    if (!words.includes(word)) words.push(word)
  }
  return words.join(', ')
}

/** Latency for display: "240 ms", "1.2 s". Empty when unknown. */
export function formatLatency(ms) {
  if (ms == null || ms === '') return ''
  const n = Number(ms)
  if (!Number.isFinite(n) || n < 0) return ''
  if (n >= 10000) return `${Math.round(n / 1000)} s`
  if (n >= 1000) return `${(n / 1000).toFixed(1)} s`
  return `${Math.round(n)} ms`
}

/**
 * A provider or IPC error in plain words. Raw status codes, stack text and vendor messages never reach the
 * screen; anything unrecognised becomes `fallback`.
 */
export function friendlyRetrievalError(message, fallback = 'Something went wrong. Try again.') {
  const raw = String(message || '').trim()
  if (!raw) return ''
  const m = raw.toLowerCase()
  if (/no documents|nothing to index|no passages/.test(m)) {
    return 'There are no documents to index yet. Add a resume or document first.'
  }
  if (/\b(no|missing|without|add|empty)\b.{0,24}\bkey\b|\bkey\b.{0,16}(missing|not set|not saved|not configured|required)/.test(m)) {
    return 'Add an API key first, then try again.'
  }
  if (/\b40[13]\b|unauthori[sz]ed|forbidden|invalid.{0,20}(key|token|credential)|authenticat|incorrect api key|permission/.test(m)) {
    return 'The provider did not accept the key. Check it and try again.'
  }
  if (/\b429\b|rate.?limit|quota|too many requests/.test(m)) {
    return 'The provider is limiting requests right now. Try again in a moment.'
  }
  if (/timed? ?out|timeout|etimedout|abort/.test(m)) {
    return 'The provider took too long to answer. Try again.'
  }
  if (/enotfound|econnrefused|econnreset|ehostunreach|network|fetch failed|offline|unreachable|getaddrinfo|socket|certificate/.test(m)) {
    return 'Could not reach the provider. Check your internet connection.'
  }
  if (/(model|dimension).{0,40}(not found|not supported|unsupported|unknown|invalid|not available)|(unknown|invalid|unsupported).{0,20}(model|dimension)/.test(m)) {
    return 'The provider does not offer that model or size. Pick a different one.'
  }
  if (/\b5\d\d\b|server error|bad gateway|service unavailable|overloaded/.test(m)) {
    return 'The provider had a problem on its side. Try again later.'
  }
  return fallback
}

// ── On-device models (Retrieval page) ───────────────────────────────────────────────────────────

/** 35 -> "35 MB", 1200 -> "1.2 GB". Empty when the size is unknown. */
export function formatModelSize(mb) {
  const n = Number(mb)
  if (mb == null || mb === '' || !Number.isFinite(n) || n <= 0) return ''
  if (n >= 1000) return `${(n / 1000).toFixed(1)} GB`
  return `${Math.round(n)} MB`
}

/**
 * An error about downloading or loading a model, as one plain sentence. The backend sends a short user-safe
 * sentence, which is kept; anything that looks like a code, path, URL or stack text is replaced.
 */
export function friendlyModelError(
  message,
  fallback = 'The model could not be downloaded. Check your internet connection and try again.',
) {
  const raw = String(message || '').trim()
  if (!raw) return fallback
  const looksRaw =
    raw.length > 160 ||
    /[\\/]|https?:|\b\d{3}\b|\bE[A-Z]{3,}\b|\bError\b|\bat\b.+:\d+|\[object|undefined|null/.test(raw) ||
    !/[a-z]{3}/i.test(raw)
  if (!looksRaw) return raw
  const m = raw.toLowerCase()
  if (/enospc|disk|no space/.test(m)) return 'There is not enough disk space to download the model.'
  if (/enotfound|econnrefused|econnreset|etimedout|timed? ?out|network|fetch failed|offline|getaddrinfo|socket/.test(m)) {
    return 'Could not download the model. Check your internet connection and try again.'
  }
  return fallback
}

/**
 * What the model status row shows for one stage.
 * `info` is `status.local.embedding` / `status.local.reranker` (undefined while the status is still loading,
 * null when it is not available). Returns { kind, text, progress, live } where kind is one of
 * checking | unknown | none | ready | missing | downloading | loading | error.
 */
export function describeModelState(info, sizeMb) {
  if (info === undefined) return { kind: 'checking', text: 'Checking…', progress: null, live: '' }
  if (!info || typeof info !== 'object' || !info.state) {
    return { kind: 'unknown', text: 'Status not available right now.', progress: null, live: '' }
  }
  const size = formatModelSize(info.sizeMb ?? sizeMb)
  switch (info.state) {
    case 'ready':
      return { kind: 'ready', text: 'Ready', progress: null, live: 'Model ready' }
    case 'missing':
      return { kind: 'missing', text: `Not downloaded yet${size ? ` · ${size}` : ''}`, progress: null, live: '' }
    case 'downloading': {
      const p = Number(info.progress)
      const known = info.progress != null && Number.isFinite(p)
      const progress = known ? Math.max(0, Math.min(100, Math.round(p))) : null
      return {
        kind: 'downloading',
        text: progress == null ? 'Downloading…' : `Downloading ${progress}%`,
        progress,
        live: 'Downloading model',
      }
    }
    case 'loading':
      return { kind: 'loading', text: 'Loading…', progress: null, live: 'Loading model' }
    case 'error': {
      const text = friendlyModelError(info.error)
      return { kind: 'error', text, progress: null, live: text }
    }
    case 'not-needed':
      return { kind: 'none', text: '', progress: null, live: '' }
    default:
      return { kind: 'unknown', text: 'Status not available right now.', progress: null, live: '' }
  }
}

/**
 * A model that is not usable yet, so the index cannot be built. A model that is on disk but not loaded
 * (`downloaded: true`, state "missing") is fine: it loads when it is next needed.
 */
export function isModelNotReady(info) {
  const state = info && typeof info === 'object' ? info.state : ''
  if (state === 'missing') return info.downloaded !== true
  return state === 'downloading' || state === 'loading' || state === 'error'
}
