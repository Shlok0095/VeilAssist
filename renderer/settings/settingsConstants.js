// Copyright (c) 2026 VeilAssist. All rights reserved.

/** Mirrors `lib/hotkeys.js` DEFAULT_HOTKEYS — used for reset + display. */
export const DEFAULT_HOTKEYS_MAP = {
  toggleOverlay: 'CommandOrControl+\\',
  hideOverlay: 'Escape',
  askAI: 'CommandOrControl+Return',
  askAINoScreen: 'CommandOrControl+Shift+Return',
  followUp: 'CommandOrControl+4',
  clearChat: 'CommandOrControl+R',
  toggleSession: 'CommandOrControl+Shift+\\',
  moveUp: 'CommandOrControl+Up',
  moveDown: 'CommandOrControl+Down',
  moveLeft: 'CommandOrControl+Left',
  moveRight: 'CommandOrControl+Right',
  scrollUp: 'CommandOrControl+Shift+Up',
  scrollDown: 'CommandOrControl+Shift+Down',
  scrollCodeLeft: 'CommandOrControl+Alt+Left',
  scrollCodeRight: 'CommandOrControl+Alt+Right',
  settings: 'CommandOrControl+Shift+S',
  copyResponse: 'CommandOrControl+Shift+C',
  captureScreenshot: 'CommandOrControl+H',
  captureSelectiveScreenshot: 'CommandOrControl+Shift+H',
  focusOverlayInput: 'CommandOrControl+Shift+T',
  toggleMousePassthrough: 'CommandOrControl+Shift+P',
}

export const HOTKEY_DEFS = [
  { action: 'toggleOverlay', label: 'Show / hide overlay' },
  { action: 'hideOverlay', label: 'Hide overlay' },
  { action: 'askAI', label: 'Process screenshots / Ask (uses queue; no new capture)' },
  { action: 'askAINoScreen', label: 'Capture full screen & ask (not added to the queue)' },
  { action: 'followUp', label: 'Follow up (no new capture)' },
  { action: 'clearChat', label: 'Clear chat / session buffer' },
  { action: 'toggleSession', label: 'Start / stop listening session' },
  { action: 'captureScreenshot', label: 'Take screenshot (queue only)' },
  { action: 'captureSelectiveScreenshot', label: 'Selective screenshot (drag area)' },
  { action: 'focusOverlayInput', label: 'Focus overlay input (stealth typing)' },
  { action: 'toggleMousePassthrough', label: 'Toggle mouse passthrough' },
  { action: 'settings', label: 'Open this settings window' },
  { action: 'copyResponse', label: 'Copy last assistant reply' },
  { action: 'moveUp', label: 'Nudge overlay up' },
  { action: 'moveDown', label: 'Nudge overlay down' },
  { action: 'moveLeft', label: 'Nudge overlay left' },
  { action: 'moveRight', label: 'Nudge overlay right' },
  { action: 'scrollUp', label: 'Scroll answers up' },
  { action: 'scrollDown', label: 'Scroll answers down' },
]

export const GROQ_WHISPER = ['whisper-large-v3', 'whisper-large-v3-turbo']

export const OVERLAY_POSITION_PRESETS = ['Top-Right', 'Top-Left', 'Bottom-Right', 'Bottom-Left', 'Center-Right']

/**
 * Factory defaults for the settings that offer a per-section "Reset to default".
 * Mirrors the defaults in lib/store.js. Reset goes through the same apply* handlers
 * (and therefore the same store keys and IPC) as changing the control by hand.
 */
export const SETTINGS_DEFAULTS = {
  uiColorScheme: 'system',
  openAtLogin: false,
  transcriptDurationSeconds: 30,
  interviewCustomInstructions: '',
  answerStructure: 'star',
  responseFormat: 'bullets',
  answerLength: 'medium',
  aiResponseLanguage: '',
  overlayOpacity: 0.5,
  overlayFontSize: 'medium',
  overlayLiveTranscriptEnabled: true,
  overlayMousePassthroughEnabled: false,
  hideFromTaskbarEnabled: false,
  overlayTeleprompter: false,
  overlayFocusMode: false,
  overlayAnswerView: 'history',
  overlayAnswerPinToTop: false,
  keepOverlaySize: true,
  audioEnabled: true,
  micSensitivity: 'standard',
  meetingListenLanguage: 'en',
  sttMode: 'local',
  sttResponsiveness: 'balanced',
  localSttModelPreference: 'auto',
  // Advanced cloud speech overrides. Empty means "use the built-in function" / "follow the Listen language". Mirrors lib/store.js.
  nvidiaNimFunctionId: '',
  azureSpeechLanguage: '',
  calendarRemindersEnabled: true,
  calendarReminderMinutes: 5,
  meetingForegroundDetectionEnabled: true,
  followUpDraftEnabled: false,
  phoneLinkEnabled: false,
  phoneLinkRemoteMicEnabled: false,
  phoneMirrorMaxSize: 1080,
  phoneMirrorIncludeInAsk: false,
  stealth_mode: false,
  processDisguiseMode: 'off',
  doNotSaveMeetingsEnabled: false,
  assistAutoTrigger: false,
  protectShortcutsEnabled: true,
  ambientChatEnabled: false,
  questionDetection: 'high',
  questionDetectionEngine: 'ai',
  // Retrieval (smart passage selection). Mirrors lib/store.js. The saved voyageKey is never part of a reset.
  retrievalEnabled: false,
  embeddingProvider: 'onnx',
  embeddingModel: 'Xenova/bge-small-en-v1.5',
  embeddingDimensions: 384,
  rerankerProvider: 'local',
  rerankerModel: 'bm25',
  // The custom rerank server (address, model name, request format). Its saved key is never part of a reset.
  customRerankerUrl: '',
  customRerankerModel: '',
  customRerankerFormat: 'auto',
  retrievalFallbackLocal: true,
}

/** Real overlay opacity range; keep in step with lib/overlayOpacity.cjs. */
export const OVERLAY_OPACITY_RANGE = { min: 0.3, max: 1 }

/** Bounds shared by the overlay size inputs and the clamp in App.applyOverlaySize. */
/** minH is the shortest growth cap Settings will store. The live window follows content and can be shorter. */
export const OVERLAY_SIZE_LIMITS = { minW: 280, maxW: 860, minH: 280, maxH: 940 }
