// Copyright (c) 2026 VeilAssist. All rights reserved.
// One source of truth for Listen language ids → per-provider codes.
// English / Hindi / Hinglish keep the historical codes every STT module already used.

/**
 * @typedef {{
 *   id: string,
 *   label: string,
 *   deepgram: string | 'unsupported',
 *   soniox: string[] | 'unsupported',
 *   whisper: string | '' | 'unsupported',
 *   azure: string | 'unsupported',
 *   google: string | 'unsupported',
 *   nvidia: string | 'unsupported',
 *   local: 'en' | 'hi' | 'multi' | 'unsupported',
 * }} ListenLanguage
 */

/** @type {ListenLanguage[]} */
const LISTEN_LANGUAGES = [
  // en / hi / en_hi_hinglish codes must stay byte-identical to the pre-2026-11 provider mappings.
  { id: 'en', label: 'English', deepgram: 'en', soniox: ['en'], whisper: 'en', azure: 'en-US', google: 'en-US', nvidia: 'en-US', local: 'en' },
  { id: 'hi', label: 'Hindi (हिन्दी)', deepgram: 'hi', soniox: ['hi', 'en'], whisper: 'hi', azure: 'hi-IN', google: 'hi-IN', nvidia: 'hi-IN', local: 'hi' },
  {
    id: 'en_hi_hinglish',
    label: 'Hinglish (English + Hindi)',
    deepgram: 'en-IN',
    soniox: ['en', 'hi'],
    whisper: '',
    azure: 'en-IN',
    google: 'en-IN',
    nvidia: 'multi',
    local: 'hi',
  },
  { id: 'es', label: 'Spanish (Español)', deepgram: 'es', soniox: ['es'], whisper: 'es', azure: 'es-ES', google: 'es-ES', nvidia: 'es', local: 'unsupported' },
  { id: 'fr', label: 'French (Français)', deepgram: 'fr', soniox: ['fr'], whisper: 'fr', azure: 'fr-FR', google: 'fr-FR', nvidia: 'fr', local: 'unsupported' },
  { id: 'de', label: 'German (Deutsch)', deepgram: 'de', soniox: ['de'], whisper: 'de', azure: 'de-DE', google: 'de-DE', nvidia: 'de', local: 'unsupported' },
  { id: 'pt', label: 'Portuguese (Português)', deepgram: 'pt', soniox: ['pt'], whisper: 'pt', azure: 'pt-BR', google: 'pt-BR', nvidia: 'pt', local: 'unsupported' },
  { id: 'it', label: 'Italian (Italiano)', deepgram: 'it', soniox: ['it'], whisper: 'it', azure: 'it-IT', google: 'it-IT', nvidia: 'it', local: 'unsupported' },
  { id: 'nl', label: 'Dutch (Nederlands)', deepgram: 'nl', soniox: ['nl'], whisper: 'nl', azure: 'nl-NL', google: 'nl-NL', nvidia: 'nl', local: 'unsupported' },
  { id: 'ja', label: 'Japanese (日本語)', deepgram: 'ja', soniox: ['ja'], whisper: 'ja', azure: 'ja-JP', google: 'ja-JP', nvidia: 'ja', local: 'unsupported' },
  { id: 'ko', label: 'Korean (한국어)', deepgram: 'ko', soniox: ['ko'], whisper: 'ko', azure: 'ko-KR', google: 'ko-KR', nvidia: 'ko', local: 'unsupported' },
  { id: 'zh', label: 'Chinese Mandarin (中文)', deepgram: 'zh', soniox: ['zh'], whisper: 'zh', azure: 'zh-CN', google: 'zh-CN', nvidia: 'zh', local: 'unsupported' },
  { id: 'ar', label: 'Arabic (العربية)', deepgram: 'ar', soniox: ['ar'], whisper: 'ar', azure: 'ar-SA', google: 'ar-SA', nvidia: 'ar', local: 'unsupported' },
  { id: 'ru', label: 'Russian (Русский)', deepgram: 'ru', soniox: ['ru'], whisper: 'ru', azure: 'ru-RU', google: 'ru-RU', nvidia: 'ru', local: 'unsupported' },
  { id: 'tr', label: 'Turkish (Türkçe)', deepgram: 'tr', soniox: ['tr'], whisper: 'tr', azure: 'tr-TR', google: 'tr-TR', nvidia: 'tr', local: 'unsupported' },
  { id: 'id', label: 'Indonesian (Bahasa Indonesia)', deepgram: 'id', soniox: ['id'], whisper: 'id', azure: 'id-ID', google: 'id-ID', nvidia: 'id', local: 'unsupported' },
  {
    id: 'auto',
    label: 'Auto-detect (when the provider supports it)',
    deepgram: 'multi',
    soniox: [],
    whisper: '',
    azure: 'unsupported',
    google: 'unsupported',
    nvidia: 'multi',
    local: 'multi',
  },
]

const BY_ID = new Map(LISTEN_LANGUAGES.map((l) => [l.id, l]))

function normalizeListenLanguageId(id) {
  const raw = String(id || '').trim()
  if (BY_ID.has(raw)) return raw
  // Legacy meeting-language values that used to collapse to English.
  if (raw === 'en-US' || raw === 'en-IN') return 'en'
  return 'en'
}

/**
 * @param {string} languageId
 * @param {string} providerId deepgram | soniox | groq | openai | azure | google | nvidia | local | elevenlabs
 * @returns {{ code: string|string[]|null, supported: boolean, fallbackNote: string, languageId: string }}
 */
function resolveListenLanguage(languageId, providerId) {
  const id = normalizeListenLanguageId(languageId)
  const row = BY_ID.get(id) || BY_ID.get('en')
  const provider = String(providerId || '').toLowerCase()
  let field = 'whisper'
  if (provider === 'deepgram') field = 'deepgram'
  else if (provider === 'soniox') field = 'soniox'
  else if (provider === 'azure') field = 'azure'
  else if (provider === 'google') field = 'google'
  else if (provider === 'nvidia') field = 'nvidia'
  else if (provider === 'local' || provider === 'moonshine' || provider === 'whisper') field = 'local'
  else if (provider === 'elevenlabs') field = 'whisper'
  else if (provider === 'groq' || provider === 'openai') field = 'whisper'

  const raw = row[field]
  if (raw === 'unsupported') {
    return {
      languageId: id,
      code: null,
      supported: false,
      fallbackNote: `${row.label} is not available for this speech provider — recognition may fall back to English.`,
    }
  }
  return {
    languageId: id,
    code: raw,
    supported: true,
    fallbackNote: '',
  }
}

/** Options for Settings UI (value + label). */
function listenLanguageOptions() {
  return LISTEN_LANGUAGES.map((l) => ({ value: l.id, label: l.label }))
}

module.exports = {
  LISTEN_LANGUAGES,
  normalizeListenLanguageId,
  resolveListenLanguage,
  listenLanguageOptions,
}
