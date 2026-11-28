// Copyright (c) 2026 VeilAssist. All rights reserved.
// "Export my data": builds the JSON the user can save. Pure (no Electron, no disk), so a test can prove what it holds.
//
// Two rules decide what goes in:
//  1. Profile data and non-secret preferences are listed BY NAME below. A setting added to the store later is not
//     exported until someone adds it here, so nothing can leak by being forgotten.
//  2. A second filter then drops anything secret-looking even if it was listed by mistake: every encrypted key, and
//     any name that reads like a key, secret, token, password, webhook, pairing code or connector setting.

/** What the user wrote or saved: resumes, prompts, modes, meeting documents, recaps, consent record. */
const PROFILE_KEYS = Object.freeze([
  'systemPrompt',
  'knowledgeBase',
  'contextPrompts',
  'activeContextPromptId',
  'contextPromptHistory',
  'contextIndexMeta',
  'resumeContext',
  'jdContext',
  'resumeSourceName',
  'resumeProfile',
  'resumeLibrary',
  'activeResumeId',
  'interviewTopic',
  'meetingPrompt',
  'meetingDocuments',
  'activeMeetingDocumentId',
  'generalPurposes',
  'activeGeneralPurposeId',
  'meetingSessions',
  'longTermMemory',
  'consentRecord',
  'consent_v1',
])

/** Settings that hold no secret. Addresses of the user's own servers and hardware device ids are left out. */
const PREFERENCE_KEYS = Object.freeze([
  // AI provider and model choices (never the keys)
  'provider',
  'selectedModel',
  'groqModel',
  'nvidiaModel',
  'anthropicModel',
  'deepseekModel',
  'googleModel',
  'openrouterModel',
  'customOpenaiModel',
  'chatFallbackProvider',
  'aiResponseLanguage',
  // Speech
  'sttProvider',
  'sttMode',
  'sttResponsiveness',
  'groqWhisperModel',
  'nvidiaWhisperModel',
  'deepgramModel',
  'deepgramEndpointingMs',
  'elevenLabsModel',
  'azureSpeechRegion',
  'azureSpeechLanguage',
  'googleSttLanguage',
  'sonioxModel',
  'audioFallbackProvider',
  'audioEnabled',
  'localSttModelPreference',
  'micListenLanguage',
  'micSensitivity',
  'meetingListenLanguage',
  // Answers
  'answerStyle',
  'answerStructure',
  'responseFormat',
  'answerLength',
  'interviewCustomInstructions',
  'answerDiversityEnabled',
  'questionDetection',
  'questionDetectionEngine',
  'questionDetectionModel',
  'questionRepeatSensitivity',
  // Overlay and look
  'overlayBounds',
  'overlayOpacity',
  'overlayFontSize',
  'overlayAnswerView',
  'overlayTeleprompter',
  'overlayFocusMode',
  'overlayLiveTranscriptEnabled',
  'overlayAnswerPinToTop',
  'keepOverlaySize',
  'overlayMousePassthroughEnabled',
  'hideFromTaskbarEnabled',
  'uiColorScheme',
  'brandName',
  'hotkeys',
  // Meetings and memory
  'meetingForegroundDetectionEnabled',
  'meetingModeAutoDetectEnabled',
  'intelligenceRoutingEnabled',
  'transcriptDurationSeconds',
  'longTermMemoryEnabled',
  'doNotSaveMeetingsEnabled',
  'followUpDraftEnabled',
  'profileTreeV2Enabled',
  'calendarRemindersEnabled',
  'calendarReminderMinutes',
  // Smart retrieval
  'retrievalEnabled',
  'embeddingProvider',
  'embeddingModel',
  'embeddingDimensions',
  'rerankerProvider',
  'rerankerModel',
  'retrievalFallbackLocal',
  'customRerankerModel',
  'customRerankerFormat',
  // Privacy and system
  'stealth_mode',
  'openAtLogin',
  'verboseDebugLogging',
  // Phone
  'phoneLinkEnabled',
  'phoneLinkPort',
  'phoneMirrorMaxSize',
  'phoneMirrorBitRate',
  'phoneMirrorIncludeInAsk',
])

/** Names that read like a credential or a connection to another service. Case-insensitive. */
const SECRET_NAME = /(secret|token|password|passwd|credential|webhook|pairing|oauth|clientid|client_id|connector|googlegmail|googlecalendar)/i
/** apiKey, groqKey, deepgramKey, customRerankerKey ... (case-sensitive so `hotkeys` is not caught). */
const KEY_SUFFIX = /(Key|_key)$/

/** True when a store key must never be exported. */
function isSecretKey(name, encryptedKeys) {
  const n = String(name || '')
  if (Array.isArray(encryptedKeys) && encryptedKeys.includes(n)) return true
  return SECRET_NAME.test(n) || KEY_SUFFIX.test(n)
}

/** A plain-data copy, so nothing live (or non-serialisable) ends up in the file. */
function plainCopy(value) {
  if (value === undefined) return undefined
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return undefined
  }
}

/**
 * @param {{ getAll: () => Record<string, unknown>, encryptedKeys: string[], appVersion?: string, now?: () => Date }} opts
 * @returns {Record<string, unknown>}
 */
function buildUserDataExport({ getAll, encryptedKeys = [], appVersion = '', now = () => new Date() } = {}) {
  const all = (typeof getAll === 'function' ? getAll() : null) || {}
  const pick = (names) => {
    const out = {}
    for (const name of names) {
      if (isSecretKey(name, encryptedKeys)) continue
      if (!Object.prototype.hasOwnProperty.call(all, name)) continue
      const value = plainCopy(all[name])
      if (value !== undefined) out[name] = value
    }
    return out
  }
  return {
    exportedAt: now().toISOString(),
    appVersion: String(appVersion || ''),
    ...pick(PROFILE_KEYS),
    preferences: pick(PREFERENCE_KEYS),
  }
}

module.exports = { PROFILE_KEYS, PREFERENCE_KEYS, isSecretKey, buildUserDataExport }
