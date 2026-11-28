// Copyright (c) 2026 VeilAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.

const { app, BrowserWindow, ipcMain, globalShortcut, Tray, nativeImage, screen, dialog, Menu, clipboard, shell, Notification, powerMonitor, nativeTheme } = require('electron')
require('../lib/mainWebSocket').installMainWebSocket()
const path = require('path')
const fs = require('fs')
const fsPromises = require('fs').promises

// Dev builds only: scripts/e2e-*.cjs run the real app against a throw-away profile (own store, own single-instance lock)
// so a test never touches the user's settings or collides with a running copy.
const e2eUserDataDir = !app.isPackaged ? String(process.env.VEILASSIST_E2E_USER_DATA || '').trim() : ''
app.setPath('userData', e2eUserDataDir || path.join(app.getPath('appData'), 'VeilAssist-v2'))
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')

// Stable identity used by safeStorage's Keychain service on macOS.
// MUST be set before the safeStorage backend initializes: Electron derives
// the Keychain service name from app.getName() at startup, so branding
// (productName / user brandName) must never change it or every stored API
// key becomes undecryptable.
const APP_RUNTIME_NAME = 'veilassist'
app.setName(APP_RUNTIME_NAME)

/** Windows: taskbar / Task Manager identity for the packaged app (not the generic Electron entry). */
if (process.platform === 'win32') {
  app.setAppUserModelId('com.local.veilassist.v2')
  // DXGI Desktop Duplication fails on some Windows GPU configurations (hybrid GPU, content-protection
  // active windows). Enable WGC (Windows.Graphics.Capture) as a fallback capture path so OCR
  // continues to work when DXGI is unavailable.
  app.commandLine.appendSwitch('enable-features', 'DesktopCaptureFallbackWindowsGraphicsCapture')
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  // Second launch: first instance still holds the lock (tray / background)
  app.whenReady().then(() => {
    try {
      let brandName = 'VeilAssist'
      try {
        const { resolveBrandName } = require('../lib/branding')
        const st = require('../lib/store')
        brandName = resolveBrandName(st.get('brandName'))
      } catch (_) {}
      dialog.showMessageBoxSync({
        type: 'info',
        title: brandName,
        message: `${brandName} is already running.`,
        detail:
          'Hiding the overlay does not quit the app — it stays in the system tray.\n\n' +
          `• Tray (near the clock): right-click the ${brandName} icon → Open or Quit\n` +
          '• In the overlay: use Quit (fully exit) next to Hide\n' +
          '• Or press Ctrl+\\ to show the overlay\n\n' +
          'To fully exit: tray → Quit, or Quit in the overlay title bar.',
      })
    } catch (_) {}
    app.quit()
  })
} else {
const store = require('../lib/store')
const { ENCRYPTED_KEYS } = store
const branding = require('../lib/branding')
const { setDockVisibility, isDockHidden } = require('./dockPolicy')

// macOS: apply the Dock policy BEFORE the first frame so the Dock icon never
// flashes in at launch when Hide from Dock / Stealth is enabled. Later calls
// to setDockVisibility are no-ops thanks to the state-change guard.
if (process.platform === 'darwin') {
  try {
    if (store.get('hideFromTaskbarEnabled') === true || store.get('stealth_mode') === true) {
      setDockVisibility(false)
    }
  } catch (_) {}
}
setupApplicationMenu()
/** Lazy — koffi/user32 only needed on Windows when background-process mode is used. */
let win32BackgroundWindowModule = undefined
function win32Bg() {
  if (process.platform !== 'win32') return null
  if (win32BackgroundWindowModule === undefined) {
    try {
      win32BackgroundWindowModule = require('../lib/win32BackgroundWindow')
      if (!win32BackgroundWindowModule?.isAvailable?.()) {
        console.warn('[background] win32/user32 unavailable — Task Manager grouping needs koffi')
      }
    } catch (e) {
      console.warn('[background] win32 helper unavailable:', e?.message || e)
      win32BackgroundWindowModule = null
    }
  }
  return win32BackgroundWindowModule
}
const { resolveOverlayMouseCapture, pointInRegions, isInChromeGutter, resolveBoundedChromeCapture } = require('../lib/overlayMousePolicy')
const overlayGeometry = require('../lib/overlayGeometry.cjs')
const { createOverlayAux } = require('../lib/overlayAux.cjs')
const { resolveSystemPrompt } = require('../lib/defaultSystemPrompt')
const { getInterviewAnswerSuffixFromStore, getAnswerOutputRulesReminderFromStore } = require('../lib/interviewAnswerPrompt.cjs')
const {
  normalizeAnswerStructure,
  normalizeResponseFormat,
  normalizeAnswerLength,
  normalizeQuestionDetection,
  normalizeMeetingLanguage,
  micFromMeetingLanguage,
  maxTokensForAnswerLength,
} = require('../lib/interviewSettingsCatalog.cjs')
const {
  normalizePromptsList,
  formatActivePromptBlock,
  formatNotesTemplateBlock,
  getActivePrompt,
  pushPromptHistory,
  KNOWLEDGE_BASE_MAX,
} = require('../lib/contextPrompts')
const hotkeys = require('../lib/hotkeys')
const screenCapture = require('../lib/screenCapture')
const screenshotQueue = require('../lib/screenshotQueue')
const { CropperWindowHelper } = require('../lib/cropperWindowHelper.cjs')
const {
  applyProcessDisguise,
  normalizeDisguiseMode,
  listDisguiseModes,
  disguiseAppName,
} = require('../lib/processDisguise.cjs')

function currentDisguiseBrandName() {
  try {
    const { resolveBrandName } = require('../lib/branding')
    return resolveBrandName(store.get('brandName'))
  } catch (_) {
    return 'VeilAssist'
  }
}

/** Re-apply process disguise: title + AUMID + per-mode fake icons (evidence _applyDisguise). */
function syncProcessDisguise(mode = store.get('processDisguiseMode')) {
  const windows = BrowserWindow.getAllWindows().filter((w) => w && !w.isDestroyed())
  const projectRoot = path.join(__dirname, '..')
  const brandIcoCandidates = [
    path.join(projectRoot, 'build', 'app.ico'),
    app.isPackaged ? path.join(process.resourcesPath, 'app.ico') : null,
  ]
  const brandIco = brandIcoCandidates.find((p) => p && fs.existsSync(p)) || null
  const applied = applyProcessDisguise(mode, {
    appName: currentDisguiseBrandName(),
    packaged: app.isPackaged === true,
    windows,
    brandIconPath: getWindowIcon() || undefined,
    brandIcoPath: brandIco || undefined,
    fallbackBrandIconPath: APP_ICON || path.join(projectRoot, 'logo.png'),
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    projectRoot,
    setDockIcon: (img) => {
      try {
        if (process.platform === 'darwin' && app.dock?.setIcon) app.dock.setIcon(img)
      } catch (_) {}
    },
  })
  // Tray is what users often see when windows skip the taskbar — swap it too.
  try {
    syncTrayDisguiseIcon(applied)
  } catch (_) {}
  return applied
}

let trayDisguiseImage = null
function syncTrayDisguiseIcon(applied) {
  if (!tray || tray.isDestroyed?.()) return
  const mode = applied?.mode || 'off'
  if (mode === 'off' || !applied?.iconPath) {
    trayDisguiseImage = null
    tray.setImage(createTrayIcon(sessionActive))
    return
  }
  try {
    const img = nativeImage.createFromPath(applied.iconPath)
    if (img.isEmpty()) {
      trayDisguiseImage = null
      tray.setImage(createTrayIcon(sessionActive))
      return
    }
    trayDisguiseImage = img.resize({ width: 16, height: 16 })
    tray.setImage(trayDisguiseImage)
  } catch (_) {
    trayDisguiseImage = null
    try {
      tray.setImage(createTrayIcon(sessionActive))
    } catch (__) {}
  }
}

/**
 * Evidence windowTitleGuard: while Undetectable (or an active disguise), stop the
 * HTML <title> from clobbering the Task Manager / window title we just set.
 */
function attachDisguiseTitleGuard(win) {
  if (!win || win.isDestroyed()) return
  const wc = win.webContents
  if (!wc || wc.isDestroyed?.()) return
  if (wc.__veilDisguiseTitleGuard) return
  wc.__veilDisguiseTitleGuard = true
  wc.on('page-title-updated', (event) => {
    const mode = normalizeDisguiseMode(store.get('processDisguiseMode'))
    if (!isStealthModeEnabled() && mode === 'off') return
    try {
      event.preventDefault()
    } catch (_) {}
    try {
      if (!win.isDestroyed()) {
        win.setTitle(disguiseAppName(mode, process.platform, currentDisguiseBrandName()).trim())
      }
    } catch (_) {}
  })
}
const providers = require('../lib/providers')
const { isMultimodalChatModel, DEFAULT_GROQ_CHAT_MODEL } = require('../lib/chatMultimodalModels')
const { formatUserFacingChatError } = require('../lib/chatStreamFallback')
const {
  nvidiaFallbackModelsFor,
  nvidiaFastFallbackModelsFor,
  isDeprecatedNvidiaChatModel,
  isReasoningNvidiaModel,
  pickNvidiaAskModel,
  DEFAULT_NVIDIA_CHAT_MODEL,
} = require('../lib/nvidiaChatModels.cjs')
const { DEFAULT_OVERLAY_OPACITY, clampOverlayOpacity, migrateLegacyOverlayOpacity } = require('../lib/overlayOpacity.cjs')
const {
  getTranscriptionRequestConfig,
  NATIVE_STT_PROVIDER_IDS,
} = require('../lib/transcriptionRouting')
const sessionMemory = require('../lib/sessionMemory')
const sessionRecorder = require('../lib/sessionRecorder')
const {
  normalizeFollowUpQuestion,
  resolveConversationFollowUp,
  resolveAutoFollowUp,
  isAutoFollowUp,
  lastSpokenLine,
  buildContextBlock: buildFollowUpContextBlock,
  maxTokensForCodingContract,
  describeScreenTurnQuestion,
  looksLikeNonAnswer,
} = require('../lib/followUpResolver')
const {
  buildCodingContractPrompt,
  inheritInlineScript,
  withActiveCodingProblem,
  looksLikeCodingAnswer,
} = require('../lib/codingFollowup.cjs')
const {
  resolveCodingPromptSignals,
  isPromotedScreenCodingTurn,
  screenPromotedCodingSignals,
  isRepeatPressAsk,
} = require('../lib/codingPromptSignals.cjs')
const { codingConversationState } = require('../lib/codingConversationState.cjs')
const { createConversationMemoryService } = require('../lib/conversationMemoryService')
const { createAskRequestState } = require('../lib/askRequestState.cjs')
const { buildGlobalChatThreadBlock } = require('../lib/globalChatThread.cjs')
const {
  searchMeetingSessions,
  toPastMeetingSearchHits,
  formatMeetingRecallBlock,
} = require('../lib/meetingRecall')

/**
 * Last answers of the current conversation, in RAM only (never written to disk). A typed or hotkey follow-up
 * ("other solution", "make it shorter", "Continue.") is resolved against it; every other ask stays single-turn, so an
 * earlier answer is never fed back into an unrelated question. Cleared on Clear chat and when Listen stops.
 */
const conversationMemory = createConversationMemoryService()
/** Selective screenshot cropper (Cmd+Shift+H). */
const cropperWindowHelper = new CropperWindowHelper()
/** Overlay vs Global Chat each keep their own AbortController and event target. */
const askRequestState = createAskRequestState()
const { setSttResponsiveness } = require('../lib/sttTiming.cjs')

const { createRetrievalService } = require('../lib/retrieval/index.cjs')
const { applyRetrievalToContext } = require('../lib/retrievalContext.cjs')
const { gatherRetrievalPorts } = require('../lib/retrievalPorts.cjs')
const { createVectorMemoryStore } = require('../lib/vectorMemory')
const { createHindsightAdapter } = require('../lib/hindsightAdapter')
const { createHindsightLocalServer } = require('../lib/hindsightLocalServer')
const { createLongTermMemoryStore } = require('../lib/longTermMemory')
const { makeUsagePreviews } = require('../lib/usagePreviews.cjs')
/**
 * Smart retrieval (embeddings + reranker). Off by default. When on, a LARGE resume or document block is replaced by
 * the passages that answer the question; any failure keeps the whole block exactly as before (lib/retrievalContext.cjs).
 */
// On-device models (downloaded once on first use) live under the user data folder, next to the other local models.
const retrievalService = createRetrievalService({
  getStore: (k) => store.get(k),
  modelDir: path.join(app.getPath('userData'), 'models', 'retrieval'),
})
const vectorMemory = createVectorMemoryStore({
  memoryRoot: path.join(app.getPath('userData'), 'memory'),
  store,
})
const longTermMemory = createLongTermMemoryStore(store)
const hindsightAdapter = createHindsightAdapter({ store })
const localRecallServer = createHindsightLocalServer({
  storeGet: (key) => store.get(key),
  longTermMemory,
  vectorMemory,
})
if (store.get('hindsightAutoStartEnabled') === true) {
  void localRecallServer.start().catch((error) => {
    console.warn('[recall] local gateway did not start:', error?.message || error)
  })
}
const RETRIEVAL_SETTING_KEYS = new Set([
  'retrievalEnabled',
  'embeddingProvider',
  'embeddingModel',
  'embeddingDimensions',
  'rerankerProvider',
  'rerankerModel',
  'customRerankerUrl',
  'customRerankerKey',
  'customRerankerModel',
  'customRerankerFormat',
  'retrievalFallbackLocal',
  'voyageKey',
  'nvidiaKey',
])
let retrievalReindexTimer = null
/** A follow-up this long after the answer it refers to is almost certainly a new topic. */
const FOLLOW_UP_MAX_AGE_MS = 20 * 60 * 1000

const { extractStructuredActiveQuestion } = require('../lib/transcriptQuestionSelector.cjs')
const { createMeetingSessionsStore } = require('../lib/meetingSessions')
const { generateMeetingSummary } = require('../lib/meetingSummary')
const { parsePlaybookFile } = require('../lib/playbookParser')
const { detectMeetingForegroundOrScan, MEETING_POLL_MS } = require('../lib/meetingForegroundWindows')
const googleCalendar = require('../lib/googleCalendar')
const {
  routeContext,
  applyPersonalInfoSignal,
  stripEmbeddedProfileSections,
  formatAnswerContractBlock,
  formatSpeakerIdentityBlock,
  formatDomainRoutingBlock,
  looksPersonalQuestion,
} = require('../lib/contextRouter')
const { modeTemplateFromPrompt } = require('../lib/answerPlanner')
const {
  detectQuestion,
  clipTranscriptTail,
  normalizeDetectionEngine,
  normalizeRepeatSensitivity,
  normalizeSensitivity: normalizeDetectionSensitivity,
} = require('../lib/questionDetector.cjs')
const {
  normalizeTranscriptDurationSeconds,
  formatAnsweredQuestionsBlock,
} = require('../lib/autoAnswerTranscript.cjs')
const {
  createSimpleAutoAnswerRuntime,
  detectVerdictToJudgeJson,
} = require('../lib/simpleAutoAnswerRuntime.cjs')
const {
  normalizeFallbackProviderId,
  buildFallbackAttempt,
  dedupeAttempts,
  createUnavailableModelMemo,
  completeWithFallback,
} = require('../lib/chatFallbackProvider.cjs')
const {
  SCREEN_QUESTION_RULES,
  AUTO_SPEECH_TRANSCRIPT_RULES,
  TRANSCRIPT_ERROR_NOTE,
  SCREEN_DIRECT_VISION_INSTRUCTION,
} = require('../lib/screenQuestionRules.cjs')
const { detectMeetingMode } = require('../lib/meetingModeDetector')
const { builtinIdForDetectorTemplate, INTERVIEW_MODE_ID } = require('../lib/builtinModes.cjs')
const { buildAnswerSourceBadges } = require('../lib/answerSources.cjs')
const { recordAskUsage, getUsageStats, clearUsageStats } = require('../lib/usageStats.cjs')
const { buildDiagnosticReport } = require('../lib/diagnosticReport.cjs')
const { askAboutMeeting } = require('../lib/meetingAsk.cjs')
const {
  contextSourcesFromRoute,
  applyFollowUpSourceContinuity,
} = require('../lib/followUpSourceContinuity.cjs')
const {
  parseResumeProfileResponse,
  buildResumeParseMessages,
  requestParsedCv,
  cvFileUploadSupported,
  normalizeResumeLibrary,
  normalizeResumeProfile,
  activeResume,
  topicFromResume,
  newResumeId,
  profileHasContent,
} = require('../lib/resumeProfile.cjs')
const {
  usesNvidiaDocumentParse,
  extractResumeFromPdfPages,
} = require('../lib/nvidiaDocumentParse.cjs')
const {
  MEETING_MODE_ID,
  GENERAL_MODE_ID,
  buildAnswerContext,
  activeDocument,
  buildDocumentParseMessages,
  parseDocumentResponse,
  normalizeDocument,
  normalizeDocumentLibrary,
  normalizePurposeLibrary,
  newContextId,
} = require('../lib/modeContext.cjs')
const { parseTranscriptEchoForDisplay } = require('../lib/transcriptEchoDisplay')
const localStt = require('../lib/localStt')
const streamingStt = require('../lib/streamingSttRouter')
const { createSpeechEdgeTracker } = require('../lib/speechEdge.cjs')
const { TranscriptionPause, AudioLevelMeter, level: pcmLevel } = require('../lib/transcriptionPause.cjs')
const { speakerFromCapture } = require('../lib/transcriptSpeaker.cjs')
const { createSttStallWatchdog } = require('../lib/sttStallWatchdog.cjs')
const { StreamingReasoningFilter } = require('../lib/reasoningTagFilter.cjs')
const { createGapSpeakerTracker, canProviderDiarize } = require('../lib/sttDiarization.cjs')
const gapSpeakerTracker = createGapSpeakerTracker()

/** Dual-channel turn-taking (mic=user, sys=interviewer) — provider-agnostic. */
const speechEdgeTracker = createSpeechEdgeTracker()
/** Soft mute: keep STT sockets up while feeding silence. */
const transcriptionPause = new TranscriptionPause()
const audioLevelMeter = new AudioLevelMeter((levels) => {
  try {
    sendToOverlay('audio-levels', levels)
  } catch {
    /* overlay may not be ready */
  }
})
let sttStallRecovering = false
/** Local STT language from settings (en | hi | en_hi_hinglish). Module level: the stall watchdog and the IPC handlers share it. */
function getLocalSttLanguage() {
  const raw = store.get('micListenLanguage')
  return raw === 'hi' || raw === 'en_hi_hinglish' ? raw : 'en'
}
const sttStallWatchdog = createSttStallWatchdog({
  // Room noise above the speech level is not speech: only count a channel while the app's voice detector says it is.
  requireVad: true,
  onStall: async (info) => {
    console.warn(
      `[stt-stall] ${info.channel}: ${Math.round(info.speechMs)} ms of speech-level audio, no transcript for ${Math.round(info.quietForMs)} ms (stall #${info.consecutive}) — attempting reconnect`,
    )
    try {
      sendToOverlay('stt-stall', info)
    } catch {
      /* ignore */
    }
    if (sttStallRecovering) return
    sttStallRecovering = true
    try {
      const sttMode = store.get('sttMode') === 'cloud' ? 'cloud' : 'local'
      const prov = store.get('sttProvider') || 'groq'
      if (sttMode !== 'cloud') {
        localStt.stopListening()
        await localStt.prepare(getLocalSttLanguage()).catch(() => {})
        await localStt.startListening(getLocalSttLanguage())
      } else if (streamingStt.isStreamingProvider(prov)) {
        streamingStt.stopListening()
        await streamingStt.startListening(prov)
      }
      sendToOverlay('stt-stall-recover', { ok: true, sttMode, provider: prov })
    } catch (e) {
      console.warn('[stt-stall] reconnect failed:', e?.message || e)
      sendToOverlay('stt-stall-recover', { ok: false, error: e?.message || String(e) })
    } finally {
      sttStallRecovering = false
    }
  },
})

function noteSpeechEdge(channel, speaking, atMs = Date.now()) {
  sttStallWatchdog.noteSpeaking(channel, speaking)
  const edge = speechEdgeTracker.noteSpeaking(channel, speaking, atMs)
  if (edge) {
    try {
      sendToOverlay('speech-edge', edge)
    } catch {
      /* ignore */
    }
  }
  return edge
}

function gateSttPcm(channel, pcm, sampleRate) {
  const buf = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm || [])
  try {
    audioLevelMeter.note(channel, pcmLevel(buf))
  } catch {
    /* ignore */
  }
  // Paused audio is silence on purpose, and quiet audio is not a stall: the watchdog only counts speech-level PCM.
  if (!transcriptionPause.isPaused()) sttStallWatchdog.notePcm(buf, Number(sampleRate) || 48000, channel)
  return transcriptionPause.gate(buf)
}
const debugLog = require('../lib/debugLog')
const perfMarks = require('../lib/perfMarks')
const { sessionToMarkdown } = require('../lib/sessionExport')
const { buildAiResponseLanguageBlock } = require('../lib/aiResponseLanguage.cjs')
const { generateFollowUpDraft } = require('../lib/followUpDraft')
const { createSkillsService, ensureDefaultSkills } = require('../lib/skillsService')
const { createPhoneLinkManager } = require('../lib/phoneLinkManager')
const { createPhoneLinkMicIngest } = require('../lib/phoneLinkMicIngest')
const { createPhoneMirrorManager } = require('../lib/phoneMirror/phoneMirrorManager')
const { TimedCache } = require('../lib/timedCache')

store.runDataMigration()

// No UI currently writes `brandName` — any non-empty stored value is stale/unexpected data
// (e.g. leftover from a removed feature or a corrupted profile), never a legitimate customization.
// Reset it defensively so the About panel and meeting toast always show the real brand name.
if (store.get('brandName')) {
  console.warn('[branding] Clearing unexpected stored brandName:', store.get('brandName'))
  store.set('brandName', '')
}

/** Answer Length only affects prompt tokens — Font Size is a separate Overlay setting (InterviewMan). */
function overlayPayloadForAnswerLength(answerLength) {
  return { answerLength }
}

/** Short-lived cache for profile/context blocks on repeated asks in the same session. */
const profileContextCache = new TimedCache(60_000, 32)

function profileContextCacheKey(query, routeDecision) {
  const rd = routeDecision
    ? [
        routeDecision.useActiveMode ? 1 : 0,
        routeDecision.useReferenceFiles ? 1 : 0,
        routeDecision.useResume ? 1 : 0,
        routeDecision.useJd ? 1 : 0,
        routeDecision.useMeetingSummary ? 1 : 0,
        routeDecision.useHindsightRecall ? 1 : 0,
        routeDecision.useHybridRag ? 1 : 0,
      ].join('')
    : 'all'
  const rev = [
    store.get('activeContextPromptId') || '',
    (store.get('contextPrompts') || []).length,
    String(store.get('resumeContext') || '').length,
    String(store.get('jdContext') || '').length,
    String(store.get('activeResumeId') || ''),
    String(store.get('interviewTopic') || '').length,
    String(store.get('meetingPrompt') || '').length,
    String(store.get('activeMeetingDocumentId') || ''),
    String(store.get('activeGeneralPurposeId') || ''),
    (store.get('generalPurposes') || []).length,
    store.get('profileTreeV2Enabled') === true ? 1 : 0,
    store.get('intelligenceRoutingEnabled') === false ? 0 : 1,
    String(store.get('knowledgeBase') || '').length,
  ].join('|')
  return `${String(query || '').trim().slice(0, 220)}::${rd}::${rev}`
}

const meetingSessions = createMeetingSessionsStore(store)

// Connectors: send ONE saved meeting recap to another tool, only when the user presses Send (lib/connectors).
// Gmail only ever creates a draft; its Google sign-in is separate from Calendar's (lib/googleGmail.js).
const { createGoogleGmail, GmailAuthError } = require('../lib/googleGmail')
const { createConnectorsService, createRulesService } = require('../lib/connectors/index.cjs')
const googleGmail = createGoogleGmail({
  storeGet: (k) => store.get(k),
  storeSet: (k, v) => store.set(k, v),
  openExternal: (url) => shell.openExternal(url),
})
const connectorsService = createConnectorsService({
  getStore: (k) => store.get(k),
  setStore: (k, v) => store.set(k, v),
  googleGmail: googleGmail.bridge,
})
// Automatic sending: only rules the user created ever fire, only for a freshly saved recap (see runConnectorAutoSend).
const connectorRules = createRulesService({
  getStore: (k) => store.get(k),
  setStore: (k, v) => store.set(k, v),
  connectors: connectorsService,
})
const skillsService = createSkillsService({
  skillsRoot: path.join(app.getPath('userData'), 'skills'),
})
try {
  ensureDefaultSkills(skillsService)
} catch (e) {
  console.warn('[skills] default install skipped:', e?.message || e)
}
const phoneLinkMic = createPhoneLinkMicIngest({
  storeGet: (k) => store.get(k),
  onTranscript: (text) => {
    appendSessionTranscriptLine(`You (phone): ${text}`)
  },
  isActive: () =>
    store.get('phoneLinkEnabled') === true
    && store.get('phoneLinkRemoteMicEnabled') === true
    && sessionActive,
})
const phoneLink = createPhoneLinkManager({
  storeGet: (k) => store.get(k),
  storeSet: (k, v) => store.set(k, v),
  onMicChunk: (pcm) => phoneLinkMic.write(pcm),
  onMicSpeechEnded: () => phoneLinkMic.notifySpeechEnded(),
  isMicAllowed: () =>
    store.get('phoneLinkEnabled') === true
    && store.get('phoneLinkRemoteMicEnabled') === true
    && sessionActive,
})
const phoneMirror = createPhoneMirrorManager({
  storeGet: (k) => store.get(k),
})
let aiClientModule = null
function getAiClient() {
  if (!aiClientModule) aiClientModule = require('../lib/aiClient')
  return aiClientModule
}
let listRemoteModelsFn = null
function getListRemoteModels() {
  if (!listRemoteModelsFn) listRemoteModelsFn = require('../lib/remoteModels').listRemoteModels
  return listRemoteModelsFn
}

const CONSENT_VERSION = '2.0'
const preloadPath = path.join(__dirname, '..', 'preload.js')

const useBuilt = fs.existsSync(path.join(__dirname, '..', 'out', 'overlay', 'index.html'))

function getMeetingToastHtmlPath() {
  const built = path.join(__dirname, '..', 'out', 'meeting-toast', 'index.html')
  if (fs.existsSync(built)) return built
  return path.join(__dirname, '..', 'renderer', 'meeting-toast', 'index.html')
}

function getLauncherHtmlPath() {
  const built = path.join(__dirname, '..', 'out', 'launcher', 'index.html')
  if (fs.existsSync(built)) return built
  return path.join(__dirname, '..', 'renderer', 'launcher', 'index.html')
}

function getGlobalChatHtmlPath() {
  const built = path.join(__dirname, '..', 'out', 'global-chat', 'index.html')
  if (fs.existsSync(built)) return built
  return path.join(__dirname, '..', 'renderer', 'global-chat', 'index.html')
}

/** Window / taskbar icon: dev uses repo root logo.png; packaged uses extraResources copy. */
function resolveAppIconPath() {
  if (app.isPackaged) {
    const p = path.join(process.resourcesPath, 'logo.png')
    return fs.existsSync(p) ? p : undefined
  }
  const p = path.join(__dirname, '..', 'logo.png')
  return fs.existsSync(p) ? p : undefined
}
const APP_ICON = resolveAppIconPath()

// ── Dynamic branding ─────────────────────────────────────────────────────────
// Display name + custom logos live in userData/brand and are applied at runtime
// to menus, tray, dock, window icons, notifications, and renderer chrome.
// OS-level names (executable, installer, app bundle) stay fixed at build time.

/** Effective brand display name (store override or default). */
function getBrandName() {
  return branding.resolveBrandName(store.get('brandName'))
}

/** Current app/overlay logo source (custom user logo wins, else bundled). */
function getBrandLogoSrc(kind = 'app') {
  const custom = branding.getBrandLogoSrcPath(app.getPath('userData'), kind)
  if (custom) return custom
  if (kind === 'overlay') {
    const p = path.join(app.getAppPath(), 'overlaylogo.png')
    return fs.existsSync(p) ? p : ''
  }
  return APP_ICON || ''
}

/** Window / dock / tray logo — custom brand logo when set, else bundled icon. */
function getWindowIcon() {
  const custom = branding.getBrandLogoSrcPath(app.getPath('userData'), 'app')
  if (custom) return custom
  // Windows taskbar needs .ico; PNG often leaves Electron’s blank default icon in dev.
  if (process.platform === 'win32') {
    const ico = path.join(__dirname, '..', 'build', 'app.ico')
    if (fs.existsSync(ico)) return ico
    if (app.isPackaged) {
      const packed = path.join(process.resourcesPath, 'app.ico')
      if (fs.existsSync(packed)) return packed
    }
  }
  return APP_ICON
}

let brandDataUrlCache = {}
/** Base64 data URL (max 256px) for renderer <img> usage; cached per source path. */
function loadBrandLogoDataUrl(kind) {
  const src = getBrandLogoSrc(kind)
  if (!src) return ''
  if (brandDataUrlCache[kind] && brandDataUrlCache[kind].src === src) {
    return brandDataUrlCache[kind].url
  }
  try {
    const img = nativeImage.createFromPath(src)
    if (img.isEmpty()) return ''
    const size = img.getSize()
    const resized = size.width > 256 || size.height > 256 ? img.resize({ width: 256 }) : img
    const url = resized.toDataURL()
    brandDataUrlCache[kind] = { src, url }
    return url
  } catch (e) {
    console.warn('[branding] data URL failed:', e?.message || e)
    return ''
  }
}

function invalidateBrandDataUrlCache() {
  brandDataUrlCache = {}
}

/** Snapshot sent to renderers / returned by IPC. */
function getBrandingSnapshot() {
  return {
    name: getBrandName(),
    logoDataUrl: loadBrandLogoDataUrl('app'),
    overlayLogoDataUrl: loadBrandLogoDataUrl('overlay'),
    hasCustomLogo: branding.hasCustomBrandLogo(app.getPath('userData'), 'app'),
    hasOverlayLogo: branding.hasCustomBrandLogo(app.getPath('userData'), 'overlay'),
  }
}

/** Push the current brand snapshot to every live renderer. */
function sendBrandingUpdateToWindows() {
  const snapshot = getBrandingSnapshot()
  for (const w of [
    overlayWindow,
    settingsWindow,
    consentWindow,
    onboardingWindow,
    globalChatWindow,
    launcherWindow,
    meetingToastWindow,
    quitConfirmWindow,
  ]) {
    if (!w || w.isDestroyed() || w.webContents.isDestroyed()) continue
    try {
      w.webContents.send('branding-updated', snapshot)
    } catch (_) {}
  }
}

/**
 * Application menu:
 * - macOS needs an Edit menu so Cmd+C / Cmd+V / Cmd+A work in the frameless
 *   settings renderer (the previous `Menu.setApplicationMenu(null)` removed it).
 * - Windows / Linux keep a null menu (frameless windows; Global Chat is frame:true
 *   but should stay clean).
 */
function setupApplicationMenu() {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null)
    return
  }
  const name = getBrandName()
  const template = [
    {
      label: name,
      submenu: [
        { role: 'about', label: `About ${name}` },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide', label: `Hide ${name}` },
        { role: 'hideOthers', label: 'Hide Others' },
        { role: 'unhide', label: 'Show All' },
        { type: 'separator' },
        { role: 'quit', label: `Quit ${name}` },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo', label: 'Undo' },
        { role: 'redo', label: 'Redo' },
        { type: 'separator' },
        { role: 'cut', label: 'Cut' },
        { role: 'copy', label: 'Copy' },
        { role: 'paste', label: 'Paste' },
        { role: 'selectAll', label: 'Select All' },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/** Push brand settings to menus, tray, dock, and window chrome. */
function applyRuntimeBranding() {
  const name = getBrandName()
  try {
    app.setName(APP_RUNTIME_NAME)
  } catch (_) {}
  if (process.platform === 'darwin') {
    try {
      app.setAboutPanelOptions({
        applicationName: name,
        applicationVersion: app.getVersion(),
        copyright: `Copyright (c) 2026 ${name}. All rights reserved.`,
      })
    } catch (_) {}
    try {
      const dockImg = nativeImage.createFromPath(getBrandLogoSrc('app'))
      if (!dockImg.isEmpty()) app.dock.setIcon(dockImg.resize({ width: 256 }))
    } catch (_) {}
    try {
      setupApplicationMenu()
    } catch (_) {}
  }
  // Refresh taskbar / window icons — but never clobber an active Process Disguise
  // (evidence applies fake icons via setIcon; branding must not wipe them).
  const disguiseMode = normalizeDisguiseMode(store.get('processDisguiseMode'))
  if (disguiseMode !== 'off') {
    try {
      syncProcessDisguise(disguiseMode)
    } catch (_) {}
  } else {
    try {
      const openWindows = BrowserWindow.getAllWindows().filter((w) => w && !w.isDestroyed())
      const iconPath = openWindows.length ? getWindowIcon() : null
      if (iconPath) {
        const iconImg = nativeImage.createFromPath(iconPath)
        if (!iconImg.isEmpty()) {
          for (const w of openWindows) {
            if (w.isDestroyed()) continue
            try {
              w.setIcon(iconImg)
            } catch (_) {}
          }
        }
      }
    } catch (_) {}
    if (tray) {
      try {
        tray.setImage(createTrayIcon(sessionActive))
      } catch (_) {}
    }
  }
  if (tray) {
    try {
      tray.setToolTip(`${name} — tray: Open / Hide, Quit to fully exit`)
    } catch (_) {}
  }
}

/**
 * Focus a window and, when the Dock/taskbar icon is suppressed on macOS, force
 * app activation (LSUIElement-style) so the focused window accepts keyboard input.
 */
function focusAppWindowForInput(win) {
  if (!win || win.isDestroyed()) return
  try {
    win.focus()
  } catch (_) {}
  if (process.platform !== 'darwin') return
  try {
    if (!shouldShowAppInTaskbar()) app.focus({ steal: true })
  } catch (_) {}
}

let overlayWindow = null
let settingsWindow = null
let tray = null
let sessionActive = false
/** Bumps on each Listen session so Auto Answer can drop stale in-flight judges. */
let sessionGeneration = 0

function isSessionActive() {
  return sessionActive === true
}

const simpleAutoAnswer = createSimpleAutoAnswerRuntime({
  isEnabled: () => store.get('assistAutoTrigger') === true,
  isMeetingActive: () => sessionActive === true,
  meetingGeneration: () => sessionGeneration,
  engineAccepting: () => !llmResponseInFlight,
  answerStreamActive: () => llmResponseInFlight === true,
  recentTurns: () => {
    try {
      const segs = typeof sessionMemory.getTranscriptSegments === 'function'
        ? sessionMemory.getTranscriptSegments(24)
        : []
      return segs.map((segment) => {
        const line = String(segment?.text || '').trim()
        const me = /^(?:\[ME\]|Me|You):\s*/i.test(line)
        const body = line.replace(
          /^(?:\[ME\]|Me|You|\[INTERVIEWER\]|Participant|Interviewer|Other|Speaker \d+):\s*/i,
          '',
        )
        return { role: me ? 'user' : 'interviewer', text: body || line, at: segment?.at }
      })
    } catch {
      return []
    }
  },
  dispatchToOverlay: (question, meta = {}) => {
    sendToOverlay('auto-answer-dispatch', {
      question: String(question || '').trim(),
      reuseSpeculative: !!meta.reuseSpeculative,
      at: Date.now(),
    })
  },
  judgeCandidate: async (req, signal) => {
    if (normalizeDetectionEngine(store.get('questionDetectionEngine')) === 'rules') {
      return null
    }
    const candidate = String(req?.candidateText || '').trim()
    if (!candidate) return null
    if (signal?.aborted) return null
    const res = await handleDetectQuestion({
      transcript: candidate,
      answeredQuestions: req?.lastAnsweredText ? [String(req.lastAnsweredText)] : [],
      sensitivity: store.get('questionDetection'),
      silenceMs: 900,
    })
    if (signal?.aborted) return null
    return detectVerdictToJudgeJson(res, candidate)
  },
  modeName: () => {
    try {
      const prompts = normalizePromptsList(store.get('contextPrompts') || [])
      const active = getActivePrompt(prompts, store.get('activeContextPromptId') || null)
      return String(active?.name || '') || null
    } catch {
      return null
    }
  },
  userName: () => {
    try {
      const profile = normalizeResumeProfile(store.get('resumeProfile'))
      return String(profile?.fullName || profile?.name || '').trim() || null
    } catch {
      return null
    }
  },
  log: (line) => {
    if (store.get('verboseDebugLogging') === true) console.log(line)
  },
})
let overlayVisible = true
/** Last applied capture mode — avoids spamming setIgnoreMouseEvents every tick. */
let overlayMouseCaptureApplied = null
/** Client-space hit rects from renderer — notch, panel, footer. */
let overlayHitRegions = []
let overlayHitPollTimer = null
/** Pause capture while the OS window is being moved/resized (Win32 flicker guard). */
let overlayCaptureSuspended = false
let overlayCaptureResumeTimer = null
/** User is dragging a resize handle — skip per-frame hit-region sync and will-resize churn. */
let overlayLiveResizing = false
let savedOpacity = DEFAULT_OVERLAY_OPACITY
/**
 * The overlay is three windows: this one (`overlayWindow`) is the answer panel's "body"; the notch and the width button
 * are `overlayAux` (lib/overlayAux.cjs). The body window is always as wide as the panel can get (the "envelope"), and
 * the panel animates between its two widths inside it, so a width change never resizes a window.
 * `overlayRestWidth` is the panel's resting width; `overlayBounds` in the store is the PANEL's rectangle.
 */
let overlayAux = null
let overlayRestWidth = 480
/** Last protection value pushed to the overlay HWND — dedupe to avoid DWM churn/blinks. */
let overlayContentProtectionApplied = null
/** Pending win32 stealth fade-in after protection arms. */
let overlayOpacityShieldTimer = null
const STEALTH_OPACITY_SHIELD_MS = 60
let lastResponse = ''
let llmResponseInFlight = false
let consentWindow = null
let onboardingWindow = null
/** Branded quit confirm — replaces native MessageBox. */
let quitConfirmWindow = null
/** @type {((confirmed: boolean) => void) | null} */
let quitConfirmSettle = null
/** @type {Promise<boolean> | null} */
let quitConfirmPending = null
/** Top-right meeting chip — excluded from stealth content-protection list. */
let meetingToastWindow = null
/** Phase 4 — compact launcher window (tray menu). */
let launcherWindow = null
/** Phase 8 — standalone global chat window. */
let globalChatWindow = null
/** Windows — hidden owner so visible windows stay out of Task Manager "Apps". */
let backgroundOwnerWindow = null
/** Re-assert Win32 styles — Chromium can reset EXSTYLE after show. */
let backgroundProcessStyleTimer = null
/** Lightweight re-apply for known windows; full EnumWindows scan runs less often. */
const BACKGROUND_STYLE_REFRESH_MS = 4000
const BACKGROUND_FULL_SCAN_EVERY = 12
let backgroundProcessRefreshTick = 0
/** Avoid restarting the refresh interval on every applyTaskbarVisibility call. */
let backgroundProcessPolicyActive = false
/** Routes streaming AI events to overlay or global chat for the in-flight ask. */
let aiEventTarget = 'overlay'
/** Once shown or dismissed, same `eventId` is not shown again for this app launch. */
const meetingToastSuppressedEventIds = new Set()
let meetingForegroundTickInFlight = false
let meetingForegroundTimer = null
/** Tracks last-seen time per platform (for logging / future use). */
const meetingActiveByPlatform = new Map()
const MEETING_INACTIVE_CLEAR_MS = 5 * 60 * 1000
let calendarReminderTimer = null
const calendarReminderSentKeys = new Set()
const CALENDAR_REMINDER_POLL_MS = 30 * 1000
let appCoreStarted = false
let lastModeDetectAt = 0
let modeSuggestionSentThisSession = false
/** Templates dismissed this Listen session — may re-suggest after cooldown if speech shifts. */
const modeSuggestionDismissedAt = new Map()
const MODE_DETECT_MIN_MS = 22000
const MODE_DETECT_AFTER_DISMISS_MS = 45000

function maybeDetectMeetingMode() {
  if (!sessionActive) return
  if (store.get('meetingModeAutoDetectEnabled') === false) return
  const now = Date.now()
  if (now - lastModeDetectAt < MODE_DETECT_MIN_MS) return
  lastModeDetectAt = now

  const blob = sessionRecorder.recentTranscriptText(40)
  const hit = detectMeetingMode(blob)
  if (!hit) return

  if (modeSuggestionDismissedAt.has(hit.template)) {
    const dismissedAt = modeSuggestionDismissedAt.get(hit.template) || 0
    if (now - dismissedAt < MODE_DETECT_AFTER_DISMISS_MS) return
  }

  const promptId = builtinIdForDetectorTemplate(hit.template)
  if (!promptId) return
  const prompts = normalizePromptsList(store.get('contextPrompts') || [])
  const match = prompts.find((prompt) => prompt.id === promptId)
  if (!match) return

  const activeId = store.get('activeContextPromptId')
  if (activeId === match.id) return

  if (modeSuggestionSentThisSession) return

  modeSuggestionSentThisSession = true
  sendToOverlay('mode-suggestion', {
    promptId: match.id,
    modeName: match.name || hit.label,
    label: hit.label,
    confidence: hit.confidence,
    reason: hit.reason,
    template: hit.template,
    autoCreated: false,
  })
}

function createTrayIcon(active = false) {
  // macOS: 16pt template image at 2x for crisp Retina rendering; monochrome
  // so the menubar tints it correctly for light/dark mode.
  if (process.platform === 'darwin') {
    const size = 16
    const scale = 2
    const px = size * scale
    const canvas = Buffer.alloc(px * px * 4)
    for (let i = 0; i < px * px; i++) {
      const offset = i * 4
      const x = i % px
      const y = Math.floor(i / px)
      const r = Math.sqrt((x - px / 2) ** 2 + (y - px / 2) ** 2)
      const a = r < px / 2 - 1 ? 255 : 0
      canvas[offset] = 0; canvas[offset + 1] = 0; canvas[offset + 2] = 0; canvas[offset + 3] = a
    }
    const img = nativeImage.createFromBuffer(canvas, { width: size, height: size, scaleFactor: scale })
    img.setTemplateImage(true)
    return img
  }
  // Windows / Linux: use the user's custom app logo when branding is active,
  // so the tray icon matches the rest of the app. Falls back to the status dot.
  const brandPath = branding.getBrandLogoSrcPath(app.getPath('userData'), 'app')
  if (brandPath) {
    try {
      const brandImg = nativeImage.createFromPath(brandPath)
      if (!brandImg.isEmpty()) return brandImg.resize({ width: 16, height: 16 })
    } catch (_) {}
  }
  const size = 16
  const canvas = Buffer.alloc(size * size * 4)
  const color = active ? [34, 197, 94, 255] : [55, 65, 81, 255]
  for (let i = 0; i < size * size; i++) {
    const offset = i * 4
    const x = i % size
    const y = Math.floor(i / size)
    const r = Math.sqrt((x - size / 2) ** 2 + (y - size / 2) ** 2)
    const a = r < size / 2 - 1 ? 255 : 0
    canvas[offset] = color[0]; canvas[offset + 1] = color[1]
    canvas[offset + 2] = color[2]; canvas[offset + 3] = a
  }
  return nativeImage.createFromBuffer(canvas, { width: size, height: size })
}

function getDisplayBounds() {
  const d = screen.getPrimaryDisplay()
  const wa = d.workArea
  return { x: wa.x, y: wa.y, width: wa.width, height: wa.height }
}

/** Work-area bounds of the display nearest a point (fallback: primary). */
function getDisplayBoundsNear(x, y) {
  try {
    const point = { x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 }
    const d = screen.getDisplayNearestPoint(point)
    const wa = d.workArea
    return { x: wa.x, y: wa.y, width: wa.width, height: wa.height }
  } catch {
    return getDisplayBounds()
  }
}

/** Display the overlay currently lives on (cursor display fallback). */
function getOverlayDisplayBounds() {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    const [x, y] = overlayWindow.getPosition()
    return getDisplayBoundsNear(x, y)
  }
  const p = screen.getCursorScreenPoint()
  return getDisplayBoundsNear(p.x, p.y)
}

/** Is the answer panel showing? Folded, the body window stays alive (the renderer runs STT and capture) but is invisible. */
function isOverlayBodyOpen() {
  return !!(overlayAux && overlayAux.getUiState().bodyOpen)
}

/** What the body window's opacity should be: the user's setting while it shows, 0 while hidden or folded. */
function overlayBodyOpacity() {
  return overlayVisible && isOverlayBodyOpen() ? savedOpacity : 0
}

/** The panel's rectangle (what the user sees and what is saved): the body window minus its empty envelope sides. */
function getOverlayPanelBounds() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return store.get('overlayBounds')
  return overlayGeometry.panelRectFromWindow(overlayWindow.getBounds(), overlayRestWidth)
}

/**
 * Remember where the overlay is, and ONLY where. The size is saved by resize-end and by Settings' Apply, never here:
 * saving a transient size turned the user's chosen panel size into a tiny one that Settings then displayed.
 */
function saveOverlayPosition() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  const { x, y } = getOverlayPanelBounds()
  const prev = store.get('overlayBounds') || {}
  if (prev.x === x && prev.y === y) return
  store.set('overlayBounds', { ...prev, x, y })
}

/** Place the body window (and with it the notch and the width button) so the panel is at `panel`. */
function placeOverlayPanel(panel) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  const rect = overlayGeometry.windowRectFromPanel({ ...panel, width: overlayRestWidth })
  overlayWindow.setBounds(rect)
  setOverlayNominalSize(rect.width, rect.height)
  syncOverlayAnchorFromBounds(overlayWindow.getBounds())
  overlayAux?.bodyMoved()
}

/** Clamp the overlay back onto a display when it was unplugged or rescaled. */
function reseatOverlayIfOffscreen() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  try {
    const b = overlayWindow.getBounds()
    const panel = overlayGeometry.panelRectFromWindow(b, overlayRestWidth)
    const wa = screen.getDisplayMatching(b).workArea
    const next = overlayGeometry.clampPanelToWorkArea(panel, wa)
    if (next.x !== panel.x || next.y !== panel.y) {
      placeOverlayPanel(next)
      saveOverlayPosition()
    }
  } catch (_) {}
}

/**
 * `overlayBounds` used to be the old notch+panel window. It is the panel's rectangle now, so an old saved top is moved
 * down by the notch's row once. Runs before anything reads the bounds.
 */
function migrateOverlayBoundsModel() {
  if ((store.get('overlayBoundsModel') || 1) >= 2) return
  const prev = store.get('overlayBounds') || {}
  store.set('overlayBounds', overlayGeometry.migrateLegacyOverlayBounds(prev))
  store.set('overlayBoundsModel', 2)
}

/** Top-right of work area when x/y missing or window would be off-screen */
function seedOverlayPositionIfNeeded() {
  migrateOverlayBoundsModel()
  const display = getDisplayBounds()
  const prev = store.get('overlayBounds') || {}
  const w = Math.min(860, Math.max(280, prev.width || 400))
  const h = Math.min(940, Math.max(180, prev.height || 540))
  const defX = display.x + display.width - w - 40
  const defY = display.y + 80 + overlayGeometry.GROUP_TOP
  const hasXY = typeof prev.x === 'number' && !Number.isNaN(prev.x) && typeof prev.y === 'number' && !Number.isNaN(prev.y)
  let x = hasXY ? prev.x : defX
  let y = hasXY ? prev.y : defY
  const onScreen =
    x + 80 >= display.x &&
    x < display.x + display.width &&
    y + 40 >= display.y &&
    y < display.y + display.height
  if (!hasXY || !onScreen) {
    store.set('overlayBounds', { ...prev, x: defX, y: defY, width: w, height: h })
  }
}

/** Last minimum size applied to the overlay window (setMinimumSize is not idempotent-cheap on Windows). */
let overlayMinimumSize = null
/** Screen anchor for notch — top edge Y and horizontal center X; stable across height-only resizes. */
let overlayAnchorTopY = null
let overlayAnchorCenterX = null

/**
 * The body window's size as WE last set it. getBounds() cannot be compared with a requested size: at 125 % / 150 %
 * display scale Windows hands back sizes up to 2-3 DIP larger, differing from move to move. Comparing against a read
 * back size made height-only requests look like changes, and the resulting re-placement fought the group drag.
 */
let overlayNominalSize = null
function setOverlayNominalSize(width, height) {
  overlayNominalSize = { width: Math.round(width), height: Math.round(height) }
}

function syncOverlayAnchorFromBounds(bounds) {
  if (!bounds || bounds.width == null || bounds.x == null || bounds.y == null) return
  overlayAnchorCenterX = bounds.x + bounds.width / 2
  overlayAnchorTopY = bounds.y
}

function applyOverlayMinimumSize(minW, minH) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  if (overlayMinimumSize && overlayMinimumSize.w === minW && overlayMinimumSize.h === minH) return
  overlayMinimumSize = { w: minW, h: minH }
  overlayWindow.setMinimumSize(minW, minH)
}

function createOverlayWindow() {
  if (overlayWindow) return overlayWindow
  migrateOverlayBoundsModel()
  const savedBounds = store.get('overlayBounds') || {}
  const display = getDisplayBounds()
  const restW = Math.min(overlayGeometry.MAX_OVERLAY_WIDTH, Math.max(overlayGeometry.MIN_OVERLAY_WIDTH, Math.round(savedBounds.width || 400)))
  overlayRestWidth = restW
  // A saved height at or under the old collapsed notch (~43px) is a leftover of the old nudge bug: use the default.
  const h = savedBounds.height > 48 ? savedBounds.height : 540
  if (savedBounds.height != null && !(savedBounds.height > 48)) {
    store.set('overlayBounds', { ...savedBounds, height: h })
  }
  const panel = overlayGeometry.clampPanelToWorkArea(
    {
      x: typeof savedBounds.x === 'number' ? savedBounds.x : display.x + display.width - restW - 40,
      y: typeof savedBounds.y === 'number' ? savedBounds.y : display.y + Math.floor((display.height - h) / 2),
      width: restW,
      height: h,
    },
    display,
  )
  const { x, y, width: w } = overlayGeometry.windowRectFromPanel(panel)
  savedOpacity = clampOverlayOpacity(store.get('overlayOpacity'))

  const owner = getBackgroundOwnerParent()
  const winOpts = {
    width: w, height: h, x, y,
    transparent: true, frame: false, alwaysOnTop: true, skipTaskbar: true,
    focusable: true, hasShadow: false, resizable: true,
    minWidth: 280, minHeight: 43, maxWidth: 860, maxHeight: 940,
    show: false,
    ...(getWindowIcon() ? { icon: getWindowIcon() } : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      /** Avoid timer/animation throttling when the window loses focus (Chromium default). */
      backgroundThrottling: false,
    },
  }
  try {
    overlayWindow = new BrowserWindow(process.platform === 'darwin' ? { ...winOpts, type: 'toolbar' } : winOpts)
    syncOverlayAnchorFromBounds({ x, y, width: w, height: h })
    setOverlayNominalSize(w, h)
  } catch (e) {
    console.error('createOverlayWindow failed:', e)
    try {
      overlayWindow = new BrowserWindow(winOpts)
      syncOverlayAnchorFromBounds({ x, y, width: w, height: h })
    } catch (e2) {
      console.error('createOverlayWindow retry failed:', e2)
      return null
    }
  }
  overlayWindow.setMenuBarVisibility(false)
  hardenWindow(overlayWindow)
  applyBackgroundWindowStyles(overlayWindow)
  overlayWindow.loadFile(useBuilt
    ? path.join(__dirname, '..', 'out', 'overlay', 'index.html')
    : path.join(__dirname, '..', 'renderer', 'overlay', 'index.html'))
  createOverlayAuxWindows()

  overlayWindow.once('ready-to-show', () => {
    applyTaskbarVisibility()
    overlayWindow.setAlwaysOnTop(true, 'screen-saver')
    overlayWindow.setVisibleOnAllWorkspaces(true)
    overlayWindow.setFullScreenable(false)
    if (overlayVisible) {
      presentOverlayWindow({ inactive: false })
    } else {
      overlayWindow.setOpacity(0)
      syncOverlayMouseCapture() // created hidden: invisible and click-through from the start
    }
    syncOverlayVisibilityToRenderer()
  })
  // Re-assert taskbar skip right after native show/restore so Windows never
  // flashes a stray taskbar entry when the overlay changes visibility.
  overlayWindow.on('show', () => setImmediate(applyTaskbarVisibility))
  overlayWindow.on('restore', () => {
    applyContentProtectionAllWindows()
    setImmediate(applyTaskbarVisibility)
  })
  overlayWindow.on('moved', () => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    syncOverlayAnchorFromBounds(overlayWindow.getBounds())
    overlayAux?.bodyMoved()
    saveOverlayPosition() // a dragged overlay used to come back to its old spot after a restart
    resumeOverlayCaptureAfterInteraction()
    requestOverlayHitRegionSync()
  })
  overlayWindow.on('will-move', () => {
    if (overlayLiveResizing) return
    suspendOverlayCaptureForInteraction()
  })
  overlayWindow.on('will-resize', () => {
    if (overlayLiveResizing) return
    suspendOverlayCaptureForInteraction()
  })
  overlayWindow.on('resized', () => {
    if (overlayLiveResizing) return
    resumeOverlayCaptureAfterInteraction()
    requestOverlayHitRegionSync()
  })
  overlayWindow.webContents.on('dom-ready', () => applyContentProtectionAllWindows())
  overlayWindow.webContents.on('did-finish-load', () => {
    try {
      syncProcessDisguise(store.get('processDisguiseMode'))
    } catch (_) {}
    applyContentProtectionAllWindows()
    syncOverlayMouseCapture()
    syncOverlayVisibilityToRenderer()
    // Re-sync after overlay reload — session-status may have fired before React mounted.
    if (sessionActive) sendToOverlay('session-status', true)
  })
  overlayWindow.webContents.on('did-fail-load', (_, code, desc, url) => {
    console.error('[overlay] did-fail-load', code, desc, url)
  })
  overlayWindow.on('show', () => {
    if (shouldUseBackgroundProcessGrouping()) {
      applyBackgroundWindowStyles(overlayWindow)
      try {
        overlayWindow.setSkipTaskbar(true)
      } catch (_) {}
      refreshAllBackgroundProcessStyles({ fullProcessScan: true })
      reassertStealthCaptureExclusionAfterWin32()
    } else {
      win32Bg()?.restoreNormalWindowStyles(overlayWindow)
      applyTaskbarVisibility()
    }
  })
  overlayWindow.on('closed', () => {
    clearOverlayOpacityShield()
    overlayContentProtectionApplied = null
    try {
      overlayAux?.destroy()
    } catch (_) {}
    overlayAux = null
    overlayWindow = null
    overlayMinimumSize = null
    overlayMouseCaptureApplied = null
    stopMousePassthroughPoll()
    syncOverlayScopedHotkeys()
  })
  return overlayWindow
}

/**
 * The notch and the width button: two small windows beside the body window (lib/overlayAux.cjs). Every window the app
 * can show must be reachable by the stealth, background-process and shutdown loops, so these are listed in
 * getStealthManagedWindows / getBackgroundManagedWindows below via `overlayAux.windows()`.
 */
function createOverlayAuxWindows() {
  if (!overlayAux) {
    overlayAux = createOverlayAux({
      BrowserWindow,
      getBody: () => overlayWindow,
      isOverlayVisible: () => overlayVisible,
      getOpacity: () => savedOpacity,
      isStealth: () => isStealthModeEnabled(),
      getRestWidth: () => overlayRestWidth,
      webPreferences: { preload: preloadPath },
      windowOptions: () => (getWindowIcon() ? { icon: getWindowIcon() } : {}),
      loadPage: (win, role) =>
        win.loadFile(
          useBuilt
            ? path.join(__dirname, '..', 'out', 'overlay-aux', 'index.html')
            : path.join(__dirname, '..', 'renderer', 'overlay-aux', 'index.html'),
          { query: { role } },
        ),
      prepareWindow: (win) => {
        // Not hardenWindow(): its right-click Paste menu has no business on a button strip.
        attachDisguiseTitleGuard(win)
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
        win.webContents.on('will-navigate', (event, url) => {
          try {
            if (url !== win.webContents.getURL()) event.preventDefault()
          } catch (_) {}
        })
        win.webContents.on('context-menu', (event) => event.preventDefault())
        win.webContents.on('dom-ready', () => applyContentProtectionAllWindows())
        win.on('show', () => setImmediate(applyTaskbarVisibility))
        applyBackgroundWindowStyles(win)
      },
    })
  }
  overlayAux.create()
  return overlayAux
}

/** Stealth Mode ON → setContentProtection(true). On Windows this maps to WDA_EXCLUDEFROMCAPTURE. */
function isStealthModeEnabled() {
  return store.get('stealth_mode') === true
}

/** Native OS toasts are capturable — skip them while Hide from screen capture is on. */
function showDesktopNotification(opts) {
  if (isStealthModeEnabled()) {
    console.log('[notify] skipped while stealth is on:', opts?.title || '', opts?.body || '')
    return null
  }
  try {
    const n = new Notification(opts)
    n.show()
    return n
  } catch (e) {
    console.warn('[notify] failed:', e?.message || e)
    return null
  }
}

/**
 * Overlay content protection follows stealth toggle:
 * - Visible mode (stealth OFF): protection OFF — you see the overlay; it can appear in screen shares.
 * - Stealth mode (stealth ON): protection ON — hidden from screen capture, shares, and recordings.
 * Ctrl+Enter capture: both modes exclude the overlay via content protection (no hide/show blink).
 * Visible mode only arms protection for the snap, then restores OFF so shares still see it after.
 */
function clearOverlayOpacityShield() {
  if (overlayOpacityShieldTimer != null) {
    clearTimeout(overlayOpacityShieldTimer)
    overlayOpacityShieldTimer = null
  }
}

function applyOverlayContentProtection(force = false) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  overlayAux?.applyContentProtection(force)
  const stealth = isStealthModeEnabled()
  if (!force && overlayContentProtectionApplied === stealth) return
  overlayContentProtectionApplied = stealth
  try {
    if (stealth && overlayVisible && overlayWindow.isVisible()) {
      overlayWindow.setOpacity(overlayBodyOpacity())
    }
    overlayWindow.setContentProtection(stealth)
  } catch (_) {}
}

function reassertOverlayContentProtection() {
  overlayContentProtectionApplied = null
  applyOverlayContentProtection(true)
}

/** Win32 owner/style refresh can clear WDA_EXCLUDEFROMCAPTURE — re-arm after every TM pass. */
function reassertStealthCaptureExclusionAfterWin32() {
  if (!isStealthModeEnabled()) return
  reassertOverlayContentProtection()
  for (const win of getStealthManagedWindows()) {
    try {
      win.setContentProtection(true)
    } catch (_) {}
  }
}

/**
 * Stealth opacity shield (win32 + stealth): present at opacity 0, arm protection, then fade in.
 * Prevents millisecond frame leaks into Google Meet / DXGI capture during show/restore.
 */
function presentOverlayWindow({ inactive = false } = {}) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  clearOverlayOpacityShield()

  const stealth = isStealthModeEnabled()
  const targetOpacity = overlayBodyOpacity()

  if (process.platform === 'win32' && stealth && overlayVisible) {
    overlayWindow.setOpacity(0)
    try {
      overlayWindow.setAlwaysOnTop(true, 'screen-saver')
      overlayWindow.setVisibleOnAllWorkspaces(true)
    } catch (_) {}
    if (!overlayWindow.isVisible()) {
      if (inactive) overlayWindow.showInactive()
      else overlayWindow.show()
    }
    setImmediate(applyTaskbarVisibility)
    try {
      overlayWindow.setContentProtection(true)
      overlayContentProtectionApplied = true
    } catch (_) {}
    // The notch and the width button ride the same shield: protection armed, opacity 0, until it is released.
    overlayAux?.sync({ shielded: true })
    overlayOpacityShieldTimer = setTimeout(() => {
      overlayOpacityShieldTimer = null
      if (!overlayWindow || overlayWindow.isDestroyed() || !overlayVisible) return
      overlayWindow.setOpacity(overlayBodyOpacity())
      overlayAux?.sync()
      try {
        overlayWindow.setAlwaysOnTop(true, 'screen-saver')
        overlayWindow.setVisibleOnAllWorkspaces(true)
      } catch (_) {}
      if (!inactive) {
        focusAppWindowForInput(overlayWindow)
      }
      syncOverlayMouseCapture()
      reassertStealthCaptureExclusionAfterWin32()
    }, STEALTH_OPACITY_SHIELD_MS)
    applyBackgroundWindowStyles(overlayWindow)
    reassertStealthCaptureExclusionAfterWin32()
    syncOverlayScopedHotkeys()
    return
  }

  try {
    overlayWindow.setAlwaysOnTop(true, 'screen-saver')
    overlayWindow.setVisibleOnAllWorkspaces(true)
  } catch (_) {}
  if (!overlayWindow.isVisible()) {
    if (inactive) overlayWindow.showInactive()
    else overlayWindow.show()
  }
  setImmediate(applyTaskbarVisibility)
  overlayWindow.setOpacity(targetOpacity)
  applyOverlayContentProtection()
  overlayAux?.sync()
  if (!inactive && overlayVisible) {
    focusAppWindowForInput(overlayWindow)
  }
  syncOverlayMouseCapture()
  applyBackgroundWindowStyles(overlayWindow)
  syncOverlayScopedHotkeys()
}

/** Hide overlay from compositor before a screenshot. */
function hideOverlayForCapture() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  clearOverlayOpacityShield()
  if (process.platform === 'win32') {
    overlayWindow.setOpacity(0)
  }
  if (overlayWindow.isVisible()) {
    overlayWindow.hide()
  }
  overlayAux?.hideForCapture()
}

function syncOverlayVisibilityToRenderer() {
  sendToOverlay('overlay-visibility', overlayVisible)
}

/** Windows that must follow "Hide from screen capture" (content protection): every window the app can show. */
function getStealthManagedWindows() {
  return [
    overlayWindow,
    ...(overlayAux ? overlayAux.windows() : []),
    settingsWindow,
    consentWindow,
    onboardingWindow,
    globalChatWindow,
    quitConfirmWindow,
    launcherWindow,
    meetingToastWindow,
  ].filter((w) => w && !w.isDestroyed())
}

/**
 * Renderer hardening applied to every window:
 * - popups/new tabs → open in the OS browser (never a new Electron window)
 * - in-window navigation away from the loaded page → blocked
 */
function hardenWindow(win) {
  if (!win || win.isDestroyed()) return
  attachDisguiseTitleGuard(win)
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(String(url || ''))) shell.openExternal(url).catch(() => {})
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    try {
      if (url !== win.webContents.getURL()) event.preventDefault()
    } catch (_) {}
  })
  // Native paste path for frameless windows: right-click context menu with the
  // standard clipboard roles (fixes paste on macOS/Windows where the renderer
  // has no menu bar and the default Electron menu is disabled).
  win.webContents.on('context-menu', (_event, params) => {
    const template = []
    if (params.isEditable) {
      template.push(
        { role: 'undo', label: 'Undo' },
        { role: 'redo', label: 'Redo' },
        { type: 'separator' },
        { role: 'cut', label: 'Cut' },
        { role: 'copy', label: 'Copy' },
        { role: 'paste', label: 'Paste' },
        { role: 'selectAll', label: 'Select All' },
      )
    } else if (params.selectionText) {
      template.push({ role: 'copy', label: 'Copy' })
    } else {
      template.push({ role: 'paste', label: 'Paste' })
    }
    try {
      Menu.buildFromTemplate(template).popup({ window: win })
    } catch (_) {}
  })
  // A window can be maximized without its own button (double-click on the title strip, Win+Up, snap). Tell its page,
  // so the Maximize / Restore icon always shows the real state (renderer/shared/windowMaximize.js).
  const tellMaximized = (maximized) => {
    try {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('window:maximize-changed', maximized)
    } catch (_) {}
  }
  win.on('maximize', () => tellMaximized(true))
  win.on('unmaximize', () => tellMaximized(false))
}

function applyContentProtectionAllWindows() {
  applyOverlayContentProtection()
  const stealthEnabled = isStealthModeEnabled()
  for (const win of getStealthManagedWindows()) {
    if (win === overlayWindow) continue
    try {
      win.setContentProtection(stealthEnabled)
    } catch (error) {
      console.warn('[protection] unable to update managed window:', error?.message || error)
    }
  }
}

function setStealthProtectionMode(enabled) {
  const value = !!enabled
  store.set('stealth_mode', value)
  clearOverlayOpacityShield()
  overlayContentProtectionApplied = null
  // Undetectable + disguise interact (title guard only holds while stealth or disguise is on).
  try {
    syncProcessDisguise(store.get('processDisguiseMode'))
  } catch (_) {}

  if (
    value &&
    process.platform === 'win32' &&
    settingsWindow &&
    !settingsWindow.isDestroyed() &&
    settingsWindow.isVisible()
  ) {
    try {
      settingsWindow.hide()
    } catch (_) {}
  }

  if (
    value &&
    process.platform === 'win32' &&
    overlayVisible &&
    overlayWindow &&
    !overlayWindow.isDestroyed()
  ) {
    presentOverlayWindow({ inactive: true })
  }

  applyContentProtectionAllWindows()
  applyTaskbarVisibility()
  if (process.platform === 'win32') {
    if (value) {
      refreshAllBackgroundProcessStyles({ fullProcessScan: true })
      reassertStealthCaptureExclusionAfterWin32()
      setTimeout(() => {
        if (!appQuitting && shouldUseBackgroundProcessGrouping()) {
          refreshAllBackgroundProcessStyles({ fullProcessScan: true })
          reassertStealthCaptureExclusionAfterWin32()
        }
      }, 250)
    }
  }
  sendToOverlay('stealth-mode-update', value)
  sendToSettingsWindow('stealth-mode-update', value)
  return value
}

function closeMeetingToastWindow() {
  if (meetingToastWindow && !meetingToastWindow.isDestroyed()) {
    try {
      meetingToastWindow.destroy()
    } catch (_) {}
  }
  meetingToastWindow = null
}

/**
 * Show top-right meeting toast (separate BrowserWindow; not stealth-managed).
 * @returns {{ ok: true } | { ok: false, reason?: string, error?: string }}
 */
function showMeetingToastFromMain(payload) {
  const eventId = String(payload?.eventId || '').trim()
  const headline = String(payload?.headline || payload?.title || 'Meeting detected').trim()
  const platform = String(payload?.platform || 'generic').trim().toLowerCase() || 'generic'

  if (!eventId) return { ok: false, error: 'missing_eventId' }
  if (meetingToastSuppressedEventIds.has(eventId)) {
    return { ok: false, reason: 'duplicate' }
  }

  closeMeetingToastWindow()

  meetingToastSuppressedEventIds.add(eventId)

  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const wa = display.workArea
  const chipW = 360
  const chipH = 102
  const posX = Math.round(wa.x + wa.width - chipW - 16)
  const posY = Math.round(wa.y + 16)
  console.log('[meeting-toast] show', { eventId, platform, posX, posY, displayId: display.id })

  const toastPreload = path.join(__dirname, '..', 'preload-meeting-toast.cjs')
  const toastOwner = getBackgroundOwnerParent()

  meetingToastWindow = new BrowserWindow({
    width: chipW,
    height: chipH,
    x: posX,
    y: posY,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    roundedCorners: true,
    ...(getWindowIcon() ? { icon: getWindowIcon() } : {}),
    webPreferences: {
      preload: toastPreload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: true,
    },
  })
  meetingToastWindow.setMenuBarVisibility(false)
  hardenWindow(meetingToastWindow)
  try {
    meetingToastWindow.setContentProtection(isStealthModeEnabled())
  } catch (_) {}
  applyBackgroundWindowStyles(meetingToastWindow)
  try {
    meetingToastWindow.setAlwaysOnTop(true, 'screen-saver')
    meetingToastWindow.setVisibleOnAllWorkspaces(true)
  } catch (_) {}
  meetingToastWindow.loadFile(getMeetingToastHtmlPath()).catch((e) => console.error('[meeting-toast] load', e))
  meetingToastWindow.once('ready-to-show', () => {
    if (meetingToastWindow && !meetingToastWindow.isDestroyed()) {
      try {
        meetingToastWindow.showInactive()
      } catch (_) {
        meetingToastWindow.show()
      }
      try {
        meetingToastWindow.moveTop()
      } catch (_) {}
    }
  })
  meetingToastWindow.webContents.once('did-finish-load', () => {
    if (!meetingToastWindow || meetingToastWindow.isDestroyed()) return
    meetingToastWindow.webContents.send('meeting-toast-payload', {
      headline: headline.slice(0, 48),
      platform,
      eventId,
    })
  })
  meetingToastWindow.on('closed', () => {
    meetingToastWindow = null
  })

  setTimeout(() => {
    if (!meetingToastWindow || meetingToastWindow.isDestroyed()) return
    let visible = false
    try {
      visible = meetingToastWindow.isVisible()
    } catch (_) {}
    if (visible) return
    try {
      showDesktopNotification({
        title: getBrandName(),
        body: headline.slice(0, 80),
      })
    } catch (e) {
      console.warn('[meeting-toast] native fallback failed:', e?.message || e)
    }
  }, 1200)

  return { ok: true }
}

function stopMeetingForegroundPoll() {
  if (meetingForegroundTimer) {
    clearInterval(meetingForegroundTimer)
    meetingForegroundTimer = null
  }
}

function runMeetingForegroundTick() {
  if (process.platform !== 'win32') return
  if (store.get('meetingForegroundDetectionEnabled') === false) return
  if (meetingForegroundTickInFlight) return
  // Only pay the PowerShell cost while a session/overlay is actually visible:
  // a hidden, inactive app does not need to know what the foreground window is.
  if (!sessionActive && !overlayVisible) return
  const tickStarted = Date.now()
  meetingForegroundTickInFlight = true
  detectMeetingForegroundOrScan((err, hit) => {
    meetingForegroundTickInFlight = false
    perfMarks.mark('meeting-foreground-tick', Date.now() - tickStarted, err ? 'err' : hit ? 'hit' : 'miss')
    const now = Date.now()
    for (const [platform, active] of meetingActiveByPlatform.entries()) {
      if (!active || now - Number(active.lastSeenAt || 0) > MEETING_INACTIVE_CLEAR_MS) {
        meetingActiveByPlatform.delete(platform)
      }
    }
    if (err) {
      console.warn('[meeting-detect] tick error:', err?.message || err)
      return
    }
    if (!hit) return
    const platformKey = String(hit.platform || 'generic').toLowerCase()
    const eventId = String(hit.eventId || '').trim()
    if (!eventId) return
    const existing = meetingActiveByPlatform.get(platformKey)
    if (existing) {
      existing.lastSeenAt = now
    } else {
      meetingActiveByPlatform.set(platformKey, { eventId, lastSeenAt: now })
    }
    if (meetingToastSuppressedEventIds.size > 500) {
      // Bound the toast dedupe set: keep the newest entries and drop the
      // oldest so recently seen meetings stay suppressed. This tick runs
      // every ~10 s on Windows, so the loop is cheap.
      const toDrop = Math.max(0, meetingToastSuppressedEventIds.size - 300)
      if (toDrop > 0) {
        const iter = meetingToastSuppressedEventIds.values()
        for (let i = 0; i < toDrop; i++) meetingToastSuppressedEventIds.delete(iter.next().value)
      }
    }
    if (meetingToastSuppressedEventIds.has(eventId)) return
    console.log('[meeting-detect] hit', hit)
    showMeetingToastFromMain({
      eventId,
      headline: hit.headline,
      platform: hit.platform,
    })
  })
}

function startMeetingForegroundPoll() {
  if (process.platform !== 'win32') return
  stopMeetingForegroundPoll()
  // Defer first tick so overlay first paint is not competing with PowerShell spawn.
  setTimeout(() => {
    if (!sessionActive && !overlayVisible) return
    runMeetingForegroundTick()
  }, 2500)
  meetingForegroundTimer = setInterval(runMeetingForegroundTick, MEETING_POLL_MS)
}

function stopCalendarReminderPoll() {
  if (calendarReminderTimer) {
    clearInterval(calendarReminderTimer)
    calendarReminderTimer = null
  }
}

function makeCalendarReminderKey(eventId, reminderMinutes, ts) {
  return `${String(eventId || '')}::${Number(reminderMinutes || 0)}::${Number(ts || 0)}`
}

function shouldNotifyForMeetingStart({ startIso, reminderMinutes }) {
  const s = new Date(String(startIso || '')).getTime()
  if (!Number.isFinite(s)) return false
  const now = Date.now()
  const target = s - Number(reminderMinutes || 0) * 60 * 1000
  const lag = now - target
  return lag >= 0 && lag <= CALENDAR_REMINDER_POLL_MS + 5000
}

async function runCalendarReminderTick() {
  if (store.get('calendarRemindersEnabled') === false) return
  const status = googleCalendar.getConnectionStatus((k) => store.get(k))
  if (!status.connected) return
  // Bound the reminder dedupe set: only remember reminders fired within the
  // last 36 hours, so one-off keys don't accumulate forever.
  if (calendarReminderSentKeys.size > 500) {
    const cutoff = Date.now() - 36 * 60 * 60 * 1000
    for (const k of calendarReminderSentKeys) {
      const ts = Number(String(k).split('::')[2] || 0)
      if (ts && ts < cutoff) calendarReminderSentKeys.delete(k)
    }
  }
  const reminderMinutes = Math.max(0, Number(store.get('calendarReminderMinutes') || 0))
  try {
    const out = await googleCalendar.listUpcomingAcceptedMeetings(
      (k) => store.get(k),
      (k, v) => store.set(k, v),
    )
    const meetings = Array.isArray(out?.meetings) ? out.meetings : []
    for (const m of meetings) {
      if (!shouldNotifyForMeetingStart({ startIso: m.start, reminderMinutes })) continue
      const dedupeKey = makeCalendarReminderKey(m.id, reminderMinutes, Date.now())
      if (calendarReminderSentKeys.has(dedupeKey)) continue
      calendarReminderSentKeys.add(dedupeKey)
      const title = reminderMinutes > 0
        ? `Meeting starts in ${reminderMinutes} min`
        : 'Meeting is starting now'
      const body = `${String(m.title || 'Upcoming meeting').slice(0, 120)}`
      showDesktopNotification({ title: getBrandName(), body: `${title}: ${body}` })
    }
  } catch (e) {
    console.warn('[calendar-reminder] tick error:', e?.message || e)
  }
}

function startCalendarReminderPoll() {
  stopCalendarReminderPoll()
  if (store.get('calendarRemindersEnabled') === false) return
  void runCalendarReminderTick()
  calendarReminderTimer = setInterval(() => {
    if (store.get('calendarRemindersEnabled') === false) return
    void runCalendarReminderTick()
  }, CALENDAR_REMINDER_POLL_MS)
}

/** Compositor settle after hide — 80ms darwin, 40ms win32 (was 150ms). */
const CAPTURE_COMPOSITOR_MS = process.platform === 'darwin' ? 80 : 40

/**
 * Capture wrapper: exclude overlay from the snap without blink in either mode.
 * - Stealth ON: content protection already excludes the overlay — snap in place.
 * - Visible (stealth OFF): temporarily arm setContentProtection(true) for the snap
 *   (WDA_EXCLUDEFROMCAPTURE on Windows), then restore OFF. Never hide()/opacity-0 —
 *   that was the visible-mode blink.
 * Never permanently leave Visible mode protected (share visibility must return after Ask).
 */
async function withOverlayExcludedFromScreenCapture(fn) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return fn()

  const stealthOn = isStealthModeEnabled()
  if (stealthOn) {
    applyOverlayContentProtection(true) // also re-asserts the notch and the width button
    return fn()
  }

  // Visible mode: arm protection for capture only — stay on screen, no hide flash.
  let armedTempProtection = false
  try {
    try {
      overlayWindow.setContentProtection(true)
      overlayContentProtectionApplied = true
      armedTempProtection = true
    } catch (_) {}
    overlayAux?.setCaptureProtection(true) // the notch and the width button must not land in the snap either
    await new Promise((resolve) => setTimeout(resolve, CAPTURE_COMPOSITOR_MS))
    return await fn()
  } finally {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    if (armedTempProtection || !isStealthModeEnabled()) {
      try {
        const want = isStealthModeEnabled()
        overlayWindow.setContentProtection(want)
        overlayContentProtectionApplied = want
      } catch (_) {
        overlayContentProtectionApplied = null
        applyOverlayContentProtection(true)
      }
    }
    overlayAux?.setCaptureProtection(false)
  }
}

/**
 * Natively hideWindowsForScreenshot: every capture (Ctrl+H, Ctrl+Shift+H, Ctrl+Shift+Enter) first hides the windows that
 * are not the overlay (settings, launcher, global chat), so none of them land in the picture, and brings them back
 * afterwards WITHOUT taking focus (the interview tab keeps it). Returns the function that restores them.
 */
function hideSideWindowsForCapture() {
  const sideWindows = [settingsWindow, launcherWindow, globalChatWindow].filter(
    (win) => win && !win.isDestroyed() && win.isVisible(),
  )
  for (const win of sideWindows) {
    try {
      win.hide()
    } catch (_) {}
  }
  return () => {
    for (const win of sideWindows) {
      try {
        if (!win.isDestroyed()) win.showInactive()
      } catch (_) {}
    }
  }
}

/**
 * One capture at a time (Natively screenshotCaptureInProgress), shared by all three capture shortcuts: a second press,
 * or a key-repeat, while a capture is in flight is ignored instead of racing the first one. Resolves `{ busy: true }`
 * when ignored.
 */
let captureSessionBusy = false
async function withCaptureSession(fn) {
  if (captureSessionBusy) return { busy: true }
  captureSessionBusy = true
  const restoreSideWindows = hideSideWindowsForCapture()
  try {
    return { busy: false, value: await fn() }
  } finally {
    restoreSideWindows()
    captureSessionBusy = false
  }
}

/** Ctrl+H: full screen into the queue (overlay excluded from the picture by capture protection, no blink). */
async function captureFullScreenToQueue() {
  const session = await withCaptureSession(async () => {
    sendScreenshotCapturePhase('capturing')
    try {
      let filePath
      await withOverlayExcludedFromScreenCapture(async () => {
        filePath = await screenshotQueue.takeScreenshot()
      })
      return filePath
    } finally {
      sendScreenshotCapturePhase('idle')
    }
  })
  return session.busy ? null : session.value
}

/**
 * Region-select workflow (Natively-style): hide the overlay so the desktop is unobstructed,
 * run the cropper + selective snap, then restore overlay visibility for an active session.
 */
async function withOverlayVanishedForCrop(fn) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return fn()

  const wasWindowVisible = overlayWindow.isVisible()
  // Natively hides settings / model picker / notes / main for the selection too, so none of them land in the crop.
  const restoreSideWindows = hideSideWindowsForCapture()

  try {
    // Hide the window only. Do not flip overlayVisible — that blanks the React tree and
    // the attachment row comes back late (or looks like the overlay closed).
    hideOverlayForCapture()
    await new Promise((resolve) => setTimeout(resolve, CAPTURE_COMPOSITOR_MS))
    return await fn()
  } finally {
    restoreSideWindows()
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    if (wasWindowVisible && overlayVisible) {
      presentOverlayWindow({ inactive: false })
    }
  }
}

function sendScreenshotCapturePhase(phase) {
  sendToOverlay('screenshot:capture-phase', { phase: phase || 'idle' })
}

/** Drag-select an area, capture it, and enqueue (overlay hidden during selection). */
async function captureSelectiveRegionToQueue() {
  // Set before the first await. A key-repeat otherwise starts a second hide and then throws.
  // Shares the one-capture-at-a-time flag with Ctrl+H and Ctrl+Shift+Enter.
  if (captureSessionBusy || cropperWindowHelper.isWaiting()) return null
  captureSessionBusy = true
  let filePath
  try {
    sendScreenshotCapturePhase('selecting')
    await withOverlayVanishedForCrop(async () => {
      // Selector first. A DXGI grab that finishes before the dim layer is up is reused (instant crop).
      // A grab that overlaps the selector is discarded — the cropper is already hidden by then, so one
      // clean grab after the drag still excludes both the overlay and the selection shade.
      // The selector is always excluded from capture (screen share, recording), stealth or not.
      cropperWindowHelper.setContentProtection(true)
      let cleanFrames = null
      const grabPromise = screenshotQueue.grabScreenFrames()
        .then((frames) => {
          if (!cropperWindowHelper.isRevealed()) cleanFrames = frames
          return frames
        })
        .catch((e) => {
          console.warn('[captureSelectiveScreenshot] pre-grab failed:', e?.message || e)
          return null
        })
      const area = await cropperWindowHelper.showCropper()
      if (!area) throw new Error('Selection cancelled')
      let frames = cleanFrames
      if (!frames) {
        await grabPromise
        frames = cleanFrames
      }
      if (!frames) {
        try {
          frames = await screenshotQueue.grabScreenFrames()
        } catch (e) {
          console.warn('[captureSelectiveScreenshot] post-grab failed:', e?.message || e)
        }
      }
      sendScreenshotCapturePhase('capturing')
      if (area.fullScreen === true) {
        filePath = await screenshotQueue.takeScreenshot({ frames })
      } else {
        filePath = await screenshotQueue.takeSelectiveScreenshot(area, { frames })
      }
    })
    return filePath
  } finally {
    captureSessionBusy = false
    sendScreenshotCapturePhase('idle')
  }
}

/** Notify overlay: chip + thumbnail strip (screen + extra queues, Natively-style). */
async function emitScreenshotQueuedToOverlay(filePath, { selective = false, source } = {}) {
  const { screen, extra, queuePreviews } = await screenshotQueue.buildQueuePreviewsForOverlay()
  const resolvedSource =
    source || (filePath ? screenshotQueue.pathSource(filePath) : 'screen')
  const preview = filePath ? await screenshotQueue.getBase64Preview(filePath) : ''
  sendToOverlay('screenshot:queued', {
    preview,
    queueSize: screenshotQueue.getQueue().length,
    extraQueueSize: screenshotQueue.getExtraQueue().length,
    selective,
    source: resolvedSource,
    queuePreviews,
    screenQueuePreviews: screen,
    extraQueuePreviews: extra,
  })
}

/**
 * Escape / nudge / scroll only act on the overlay, so they are claimed globally only while it is on screen
 * (lib/hotkeys.js OVERLAY_SCOPED_ACTIONS). Otherwise they would be swallowed in every other app all day.
 */
function syncOverlayScopedHotkeys() {
  try {
    hotkeys.setOverlayActive(!!(overlayWindow && !overlayWindow.isDestroyed() && overlayVisible))
  } catch (_) {
    /* shortcuts are best effort */
  }
}

function showOverlay() {
  overlayVisible = true
  if (tray?.updateTrayMenu) tray.updateTrayMenu()
  if (!overlayWindow) {
    createOverlayWindow()
    return
  }
  if (!overlayWindow.isDestroyed()) {
    syncOverlayVisibilityToRenderer()
    presentOverlayWindow({ inactive: false })
    setImmediate(() => {
      if (!overlayWindow || overlayWindow.isDestroyed() || !overlayVisible) return
      applyTaskbarVisibility()
      if (!(process.platform === 'win32' && isStealthModeEnabled())) {
        applyContentProtectionAllWindows()
      }
    })
  }
}

function hideOverlay() {
  overlayVisible = false
  syncOverlayScopedHotkeys()
  clearOverlayOpacityShield()
  if (tray?.updateTrayMenu) tray.updateTrayMenu()
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.setOpacity(0)
    overlayAux?.sync()
    syncOverlayVisibilityToRenderer()
    syncOverlayMouseCapture()
    setImmediate(() => {
      if (!overlayWindow || overlayWindow.isDestroyed()) return
      applyTaskbarVisibility()
    })
  }
}

function toggleOverlay() { overlayVisible ? hideOverlay() : showOverlay() }

function stopOverlayHitPoll() {
  if (overlayHitPollTimer != null) {
    clearInterval(overlayHitPollTimer)
    overlayHitPollTimer = null
  }
}

function clearOverlayHitRegions() {
  overlayHitRegions = []
}

function normalizeOverlayResize(w, h) {
  const safeW = Math.max(overlayGeometry.MIN_OVERLAY_WIDTH, Math.min(overlayGeometry.MAX_OVERLAY_WIDTH, Math.round(w)))
  const safeH = Math.max(180, Math.min(940, Math.round(h)))
  return { safeW, safeH }
}

/**
 * Resize the answer panel. `w` is the panel's RESTING width (what is saved, what Settings shows); the body window is
 * always the envelope for it (lib/overlayGeometry.cjs), so a plain width change of the panel never reaches here: the
 * renderer animates it inside the window. `xOpt`, when given, is where the panel's left edge should be.
 */
function applyOverlayResize(w, h, xOpt) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return false
  const { safeW, safeH: requestedH } = normalizeOverlayResize(w, h)
  const b = overlayWindow.getBounds()
  if (overlayAnchorCenterX == null || overlayAnchorTopY == null) {
    syncOverlayAnchorFromBounds(b)
  }
  const useX = typeof xOpt === 'number' && !Number.isNaN(xOpt)
  const envelope = overlayGeometry.envelopeWidth(safeW)
  // `b` comes from getBounds(), which is rounded to physical pixels: allow for it, or a height-only request from the
  // panel looks like a width change and puts the whole group back at the (possibly stale) anchor.
  const widthChanged = safeW !== overlayRestWidth || (overlayNominalSize ? overlayNominalSize.width !== envelope : Math.abs(b.width - envelope) > overlayGeometry.RECT_ROUNDING_SLACK_PX)

  if (widthChanged) {
    // Only reached from an explicit user action — dragging a side/corner resize handle, or applying a saved width
    // from Settings — so repositioning here is an expected, deliberate side effect, not the overlay moving on its own.
    const inset = (envelope - safeW) / 2
    const panelX = useX ? Math.round(xOpt) : Math.round(overlayAnchorCenterX - safeW / 2)
    const desiredY = overlayAnchorTopY
    const wa = screen.getDisplayMatching({ x: panelX - inset, y: desiredY, width: envelope, height: requestedH }).workArea
    const panel = overlayGeometry.clampPanelToWorkArea({ x: panelX, y: desiredY, width: safeW, height: requestedH }, wa)
    overlayRestWidth = safeW
    overlayWindow.setBounds({ x: panel.x - inset, y: panel.y, width: envelope, height: requestedH })
    setOverlayNominalSize(envelope, requestedH)
    syncOverlayAnchorFromBounds(overlayWindow.getBounds())
    overlayAux?.bodyMoved()
    return true
  }

  // Height-only change — session turning on/off, an answer streaming in, the footer appearing/disappearing. The
  // window's on-screen position must never shift here on its own. If the requested height would run past the bottom
  // of the screen, cap the height instead of relocating the window; the panel's own content scroll (already in
  // place) absorbs the difference, not the overlay.
  const wa = screen.getDisplayMatching(b).workArea
  const maxHeightHere = Math.max(43, wa.y + wa.height - b.y)
  const safeH = Math.min(requestedH, maxHeightHere)
  // Compare with the height we set last, not with getBounds() (rounded to physical pixels, see overlayNominalSize).
  const currentH = overlayNominalSize ? overlayNominalSize.height : b.height
  if (overlayNominalSize ? currentH === safeH : Math.abs(currentH - safeH) <= overlayGeometry.RECT_ROUNDING_SLACK_PX) return false
  // The width is the envelope we know, not the (rounded) one we just read back: feeding it back would grow the window.
  overlayWindow.setSize(envelope, safeH)
  setOverlayNominalSize(envelope, safeH)
  return true
}
function requestOverlayHitRegionSync() {
  if (overlayLiveResizing) return
  sendToOverlay('overlay-request-hit-regions')
}

function suspendOverlayCaptureForInteraction() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  if (overlayCaptureResumeTimer != null) {
    clearTimeout(overlayCaptureResumeTimer)
    overlayCaptureResumeTimer = null
  }
  overlayCaptureSuspended = true
  if (overlayMouseCaptureApplied !== 'capture') {
    overlayWindow.setIgnoreMouseEvents(false)
    overlayMouseCaptureApplied = 'capture'
  }
}

function resumeOverlayCaptureAfterInteraction() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  if (overlayCaptureResumeTimer != null) clearTimeout(overlayCaptureResumeTimer)
  overlayCaptureResumeTimer = setTimeout(() => {
    overlayCaptureResumeTimer = null
    overlayCaptureSuspended = false
    const passthrough = store.get('overlayMousePassthroughEnabled') === true
    if (passthrough) {
      overlayWindow.setIgnoreMouseEvents(true, { forward: true })
      overlayMouseCaptureApplied = 'forward'
      return
    }
    syncOverlayBoundedCaptureFromCursor()
  }, 80)
}

/** Bounded chrome poll — only notch/panel/footer capture; transparent areas forward. */
const OVERLAY_HIT_POLL_FAST_MS = 32
const OVERLAY_HIT_POLL_MED_MS = 100
const OVERLAY_HIT_POLL_SLOW_MS = 250
let overlayHitPollIntervalMs = OVERLAY_HIT_POLL_FAST_MS
let overlayHitPollStillTicks = 0
let overlayHitPollLastCursor = { x: null, y: null }

function syncOverlayBoundedCaptureFromCursor() {
  if (!overlayWindow || overlayWindow.isDestroyed() || !overlayVisible || !isOverlayBodyOpen()) return
  if (store.get('overlayMousePassthroughEnabled') === true) return
  if (overlayCaptureSuspended || overlayLiveResizing) return

  const bounds = overlayWindow.getContentBounds()
  const cursor = screen.getCursorScreenPoint()
  const localX = cursor.x - bounds.x
  const localY = cursor.y - bounds.y
  const moved =
    overlayHitPollLastCursor.x !== cursor.x || overlayHitPollLastCursor.y !== cursor.y
  overlayHitPollLastCursor = { x: cursor.x, y: cursor.y }

  const inChrome = pointInRegions(localX, localY, overlayHitRegions, {
    captureWhenEmpty: false,
    padding: 2,
  })
  const inGutter = isInChromeGutter(localX, localY, overlayHitRegions)
  const { capture } = resolveBoundedChromeCapture({ inChrome, inGutter })

  if (capture) {
    if (overlayMouseCaptureApplied !== 'capture') {
      overlayWindow.setIgnoreMouseEvents(false)
      overlayMouseCaptureApplied = 'capture'
    }
  } else if (overlayMouseCaptureApplied !== 'forward') {
    overlayWindow.setIgnoreMouseEvents(true, { forward: true })
    overlayMouseCaptureApplied = 'forward'
  }

  // Adaptive poll: stay fast near chrome / while moving; back off when idle outside.
  let nextInterval = OVERLAY_HIT_POLL_FAST_MS
  if (capture || inGutter || moved) {
    overlayHitPollStillTicks = 0
    nextInterval = OVERLAY_HIT_POLL_FAST_MS
  } else {
    overlayHitPollStillTicks += 1
    if (overlayHitPollStillTicks > 40) nextInterval = OVERLAY_HIT_POLL_SLOW_MS
    else if (overlayHitPollStillTicks > 12) nextInterval = OVERLAY_HIT_POLL_MED_MS
  }
  if (nextInterval !== overlayHitPollIntervalMs) {
    overlayHitPollIntervalMs = nextInterval
    if (overlayHitPollTimer) {
      clearInterval(overlayHitPollTimer)
      overlayHitPollTimer = setInterval(syncOverlayBoundedCaptureFromCursor, overlayHitPollIntervalMs)
    }
  }
  perfMarks.sampleEvery('overlay-hit-poll', 60, () => {
    perfMarks.count('overlay-hit-poll', `interval=${overlayHitPollIntervalMs}ms capture=${capture}`)
  })
}

function startOverlayBoundedPoll() {
  stopOverlayHitPoll()
  overlayHitPollIntervalMs = OVERLAY_HIT_POLL_FAST_MS
  overlayHitPollStillTicks = 0
  overlayHitPollTimer = setInterval(syncOverlayBoundedCaptureFromCursor, overlayHitPollIntervalMs)
  syncOverlayBoundedCaptureFromCursor()
}

function stopMousePassthroughPoll() {
  stopOverlayHitPoll()
}

function applyOverlayMouseCapturePolicy() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  const policy = resolveOverlayMouseCapture({
    // A folded panel is invisible, so it ignores the mouse exactly like a hidden overlay.
    overlayVisible: overlayVisible && isOverlayBodyOpen(),
    passthroughEnabled: store.get('overlayMousePassthroughEnabled') === true,
  })
  const mode = policy.forward ? 'forward' : policy.ignore ? 'ignore' : 'capture'
  if (overlayMouseCaptureApplied === mode) return
  overlayMouseCaptureApplied = mode
  if (policy.forward) {
    overlayWindow.setIgnoreMouseEvents(true, { forward: true })
  } else {
    overlayWindow.setIgnoreMouseEvents(!!policy.ignore)
  }
}

/**
 * Overlay mouse capture — hidden overlay ignores all input.
 * Bounded chrome: main polls cursor against notch/panel/footer rects (always when passthrough off).
 * Mouse passthrough: renderer hover on data-overlay-hit (when setting on).
 */
function isSettingsWindowActive() {
  return !!(
    settingsWindow &&
    !settingsWindow.isDestroyed() &&
    settingsWindow.isVisible() &&
    !settingsWindow.isMinimized()
  )
}

/** Invisible overlay toggle (glasses) → Background processes; Visible (eye) → Apps. */
function shouldUseBackgroundProcessGrouping() {
  return process.platform === 'win32' && isStealthModeEnabled()
}

function getBackgroundManagedWindows() {
  return [
    overlayWindow,
    ...(overlayAux ? overlayAux.windows() : []),
    settingsWindow,
    globalChatWindow,
    launcherWindow,
    consentWindow,
    onboardingWindow,
    meetingToastWindow,
    quitConfirmWindow,
  ]
}

function getBackgroundOwnerParent() {
  if (process.platform !== 'win32' || !shouldUseBackgroundProcessGrouping()) return null
  return ensureBackgroundOwnerWindow()
}

/** Hidden 1├ù1 owner — owned top-level windows skip Task Manager "Apps" on Windows. */
function ensureBackgroundOwnerWindow() {
  if (process.platform !== 'win32' || !shouldUseBackgroundProcessGrouping()) return null
  if (backgroundOwnerWindow && !backgroundOwnerWindow.isDestroyed()) return backgroundOwnerWindow
  try {
    backgroundOwnerWindow = new BrowserWindow({
      width: 1,
      height: 1,
      x: -32000,
      y: -32000,
      show: false,
      frame: false,
      skipTaskbar: true,
      focusable: false,
      type: 'toolbar',
      webPreferences: { nodeIntegration: false, contextIsolation: true },
    })
    backgroundOwnerWindow.setMenuBarVisibility(false)
    win32Bg()?.applyHiddenOwnerStyles(backgroundOwnerWindow)
  } catch (e) {
    console.warn('[background-owner] create failed:', e?.message || e)
    backgroundOwnerWindow = null
  }
  return backgroundOwnerWindow
}

function destroyBackgroundOwnerWindow() {
  if (backgroundOwnerWindow && !backgroundOwnerWindow.isDestroyed()) {
    try {
      backgroundOwnerWindow.destroy()
    } catch (_) {}
  }
  backgroundOwnerWindow = null
}

function applyBackgroundWindowStyles(win) {
  if (!win || win.isDestroyed() || process.platform !== 'win32') return
  if (!shouldUseBackgroundProcessGrouping()) return
  const win32 = win32Bg()
  if (!win32) return
  if (win === backgroundOwnerWindow) {
    win32.applyHiddenOwnerStyles(win)
    return
  }
  win32.applyBackgroundHiddenWindowStyles(win, backgroundOwnerWindow)
}

function refreshAllBackgroundProcessStyles({ fullProcessScan = false } = {}) {
  if (process.platform !== 'win32' || !shouldUseBackgroundProcessGrouping() || appQuitting) return
  const win32 = win32Bg()
  if (!win32) return
  const owner = ensureBackgroundOwnerWindow()
  if (!owner) return
  win32.applyHiddenOwnerStyles(owner)
  syncBackgroundProcessWindows({ fullProcessScan })
  reassertStealthCaptureExclusionAfterWin32()
}

function startBackgroundProcessStyleRefresh() {
  stopBackgroundProcessStyleRefresh()
  if (!shouldUseBackgroundProcessGrouping()) return
  backgroundProcessRefreshTick = 0
  refreshAllBackgroundProcessStyles({ fullProcessScan: true })
  backgroundProcessStyleTimer = setInterval(() => {
    backgroundProcessRefreshTick += 1
    refreshAllBackgroundProcessStyles({
      fullProcessScan: backgroundProcessRefreshTick % BACKGROUND_FULL_SCAN_EVERY === 0,
    })
  }, BACKGROUND_STYLE_REFRESH_MS)
}

function stopBackgroundProcessStyleRefresh() {
  if (backgroundProcessStyleTimer != null) {
    clearInterval(backgroundProcessStyleTimer)
    backgroundProcessStyleTimer = null
  }
}

function safeSetWindowOwner(win, owner) {
  if (!win || win.isDestroyed() || process.platform !== 'win32') return
  try {
    const current = win.getParentWindow?.() || null
    if (owner) {
      if (current !== owner) win.setParentWindow(owner)
      win32Bg()?.setNativeWindowOwner(win, owner)
      applyBackgroundWindowStyles(win)
    } else {
      if (current) win.setParentWindow(null)
      win32Bg()?.restoreNormalWindowStyles(win)
    }
  } catch (e) {
    console.warn('[background] setParentWindow failed:', e?.message || e)
  }
}

function restoreNormalAppWindowPolicy() {
  if (process.platform !== 'win32') return
  stopBackgroundProcessStyleRefresh()
  backgroundProcessPolicyActive = false
  const win32 = win32Bg()
  const windows = getBackgroundManagedWindows()
  for (const w of windows) {
    if (!w || w.isDestroyed()) continue
    try {
      if (w.getParentWindow?.()) w.setParentWindow(null)
    } catch (_) {}
    win32?.restoreNormalWindowStyles(w)
  }
  win32?.restoreNormalWindowStylesForProcess()
  destroyBackgroundOwnerWindow()
}

function syncBackgroundProcessWindows({ fullProcessScan = false } = {}) {
  if (process.platform !== 'win32' || !shouldUseBackgroundProcessGrouping() || appQuitting) return
  const win32 = win32Bg()
  if (!win32) return
  const owner = ensureBackgroundOwnerWindow()
  if (!owner) return

  for (const w of getBackgroundManagedWindows()) {
    if (!w || w.isDestroyed()) continue
    safeSetWindowOwner(w, owner)
    try {
      w.setSkipTaskbar(true)
    } catch (_) {}
    applyBackgroundWindowStyles(w)
  }
  if (fullProcessScan) {
    win32.applyBackgroundHiddenStylesForProcess(owner)
  }
  reassertStealthCaptureExclusionAfterWin32()
}

function syncTaskManagerGrouping() {
  if (process.platform !== 'win32') return

  if (!shouldUseBackgroundProcessGrouping()) {
    if (backgroundProcessPolicyActive) restoreNormalAppWindowPolicy()
    return
  }

  syncBackgroundProcessWindows({ fullProcessScan: !backgroundProcessPolicyActive })
  if (!backgroundProcessPolicyActive) {
    backgroundProcessPolicyActive = true
    startBackgroundProcessStyleRefresh()
  }
}

/**
 * Whether the app should have a shell entry (Windows/Linux taskbar button or
 * macOS Dock icon). This is a PRESENCE decision only — it never affects
 * whether windows are shown/hidden; the floating assistant window is
 * independent of it. One entry (overlay only). Visible mode: show when the
 * overlay or settings is open. Invisible: always hidden.
 */
function isFirstRunSetupActive() {
  return !hasValidConsent() || !hasCompletedOnboardingFlag()
}

function shouldShowAppInTaskbar() {
  // First-run consent/onboarding must stay findable (taskbar + minimize).
  if (isFirstRunSetupActive()) return true
  if (isStealthModeEnabled()) return false
  if (store.get('hideFromTaskbarEnabled') === true) return false
  return overlayVisible || isSettingsWindowActive()
}

function restoreAppWindow(win) {
  if (!win || win.isDestroyed()) return false
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  focusAppWindowForInput(win)
  try {
    win.moveTop()
  } catch (_) {}
  return true
}

/**
 * Windows/Linux taskbar presence ONLY — never touches window visibility.
 * A taskbar entry and a visible window are independent; hiding the entry
 * must never hide, minimize, close, or destroy any window.
 */
function applyTaskbarVisibility() {
  syncTaskManagerGrouping()
  const show = shouldShowAppInTaskbar()
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    try {
      overlayWindow.setSkipTaskbar(!show)
    } catch (_) {}
  }
  // First-run consent/onboarding keep a taskbar button so minimize doesn't lose them.
  // After setup, every non-overlay window stays off the taskbar (stealth shell).
  const firstRun = isFirstRunSetupActive()
  for (const w of [
    ...(overlayAux ? overlayAux.windows() : []),
    settingsWindow,
    globalChatWindow,
    launcherWindow,
    meetingToastWindow,
    quitConfirmWindow,
  ]) {
    if (w && !w.isDestroyed()) {
      try {
        w.setSkipTaskbar(true)
      } catch (_) {}
    }
  }
  for (const w of [consentWindow, onboardingWindow]) {
    if (w && !w.isDestroyed()) {
      try {
        w.setSkipTaskbar(!firstRun)
      } catch (_) {}
    }
  }
  if (process.platform === 'darwin') applyDockPolicy()
}

// Mirrors the Dock state applied at module load (early setDockVisibility
// call for Hide-from-Dock / Stealth): an already-hidden launch must NOT count
// as a shown->hidden transition on the first applyDockPolicy, so startup
// focus flow stays exactly as-is.
let dockPolicyPrevState = 'show'
try {
  if (process.platform === 'darwin' && !shouldShowAppInTaskbar()) dockPolicyPrevState = 'hide'
} catch (_) {}

/**
 * macOS Dock presence ONLY. The Dock icon state (activation policy +
 * app.dock.show()/hide()) is fully independent of window visibility: the
 * floating assistant window stays visible and interactive — only the app's
 * Dock presence is removed. NEVER hide/minimize/close a window here.
 * NEVER call app.dock.hide() alone: a "regular" app is re-shown by macOS on
 * the next activation. dockPolicy switches to "accessory" (permanent).
 *
 * Focus: app.dock.hide() deactivates the app (documented macOS behavior).
 * We compensate ONLY on an actual shown->hidden transition (user just
 * enabled the setting, or hid the overlay), and only by re-focusing the
 * window the user is currently using — never the overlay unconditionally,
 * which would steal focus from Settings on every window event.
 */
function applyDockPolicy() {
  const show = shouldShowAppInTaskbar()
  const wasHidden = dockPolicyPrevState !== 'show'
  try {
    setDockVisibility(show)
  } catch (_) {}
  dockPolicyPrevState = show ? 'show' : 'hide'
  if (!show && !wasHidden) {
    setImmediate(() => {
      const w = BrowserWindow.getFocusedWindow()
      if (w && !w.isDestroyed() && w.isVisible()) focusAppWindowForInput(w)
    })
  }
}

function syncOverlayMouseCapture() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  overlayMouseCaptureApplied = null
  overlayCaptureSuspended = false
  if (overlayCaptureResumeTimer != null) {
    clearTimeout(overlayCaptureResumeTimer)
    overlayCaptureResumeTimer = null
  }
  const passthrough = store.get('overlayMousePassthroughEnabled') === true
  sendToOverlay('overlay-mouse-passthrough', passthrough && overlayVisible)
  if (!overlayVisible || !isOverlayBodyOpen()) {
    stopOverlayHitPoll()
    clearOverlayHitRegions()
    // "Hidden" is only opacity 0: the window is still there. Without this it kept whatever capture state it had
    // (e.g. clickable because the cursor was over its chrome when it was hidden), so an invisible rectangle could
    // swallow clicks meant for the app underneath. Showing it again re-runs this function and restores capture.
    overlayWindow.setIgnoreMouseEvents(true)
    overlayMouseCaptureApplied = 'ignore'
    return
  }
  if (passthrough) {
    // Mouse passthrough ON — renderer hover (`data-overlay-hit`) owns capture.
    stopOverlayHitPoll()
    overlayWindow.setIgnoreMouseEvents(true, { forward: true })
    overlayMouseCaptureApplied = 'forward'
  } else {
    // Mouse passthrough OFF — bounded chrome poll: only notch/panel/footer capture.
    requestOverlayHitRegionSync()
    setTimeout(requestOverlayHitRegionSync, 120)
    setTimeout(requestOverlayHitRegionSync, 400)
    startOverlayBoundedPoll()
  }
}

let appQuitting = false

let updateCheckInterval = null
let updateCheckKickoffTimer = null
let updaterSetupTimer = null
function stopUpdateChecks() {
  if (updaterSetupTimer) clearTimeout(updaterSetupTimer)
  if (updateCheckInterval) clearInterval(updateCheckInterval)
  if (updateCheckKickoffTimer) clearTimeout(updateCheckKickoffTimer)
  updaterSetupTimer = null
  updateCheckInterval = null
  updateCheckKickoffTimer = null
}

/** Async vector-index writes in flight — awaited (bounded) during shutdown so they are not lost. */
const pendingVectorWrites = new Set()
function trackVectorWrite(promise) {
  pendingVectorWrites.add(promise)
  promise.finally(() => pendingVectorWrites.delete(promise)).catch(() => {})
}
async function drainVectorWrites() {
  if (!pendingVectorWrites.size) return
  await Promise.allSettled([...pendingVectorWrites])
}

/** Hard caps so a wedged worker can never hang the quit path. */
const QUIT_SESSION_TEARDOWN_TIMEOUT_MS = 8000
const QUIT_VECTOR_DRAIN_TIMEOUT_MS = 5000

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((resolve) =>
      setTimeout(() => {
        console.warn(`[quit] ${label} timed out after ${ms}ms`)
        resolve(undefined)
      }, ms)
    ),
  ])
}

/**
 * Shared teardown for every exit path (Quit button, tray, Ctrl+Q/Alt+F4 via
 * before-quit, updater restart). Idempotent; never throws; never hangs.
 */
async function shutdownApplication() {
  if (appQuitting) return
  appQuitting = true
  stopBackgroundProcessStyleRefresh()
  stopMousePassthroughPoll()
  stopUpdateChecks()
  if (sessionActive) {
    try {
      await withTimeout(stopSession(), QUIT_SESSION_TEARDOWN_TIMEOUT_MS, 'stopSession')
    } catch (e) {
      console.warn('[quit] stopSession failed:', e?.message || e)
    }
  }
  try {
    await withTimeout(drainVectorWrites(), QUIT_VECTOR_DRAIN_TIMEOUT_MS, 'vector drain')
  } catch (_) {}
  try {
    hotkeys.unregisterAll()
  } catch (_) {}
  try {
    globalShortcut.unregister('CommandOrControl+Shift+Alt+M')
  } catch (_) {}
  try {
    sessionMemory.shutdown()
  } catch (_) {}
  try {
    askRequestState.abortAll()
  } catch (_) {}
  try {
    localStt.shutdown()
    streamingStt.stopListening()
    phoneLink.stop()
    phoneLinkMic.stop()
    phoneMirror.stop()
  } catch (_) {}
  stopMeetingForegroundPoll()
  closeMeetingToastWindow()
  stopCalendarReminderPoll()
  for (const w of [overlayWindow, settingsWindow, consentWindow, onboardingWindow, globalChatWindow, launcherWindow]) {
    try {
      if (w && !w.isDestroyed()) w.destroy()
    } catch (_) {}
  }
  overlayWindow = null
  settingsWindow = null
  consentWindow = null
  onboardingWindow = null
  globalChatWindow = null
  launcherWindow = null
  destroyBackgroundOwnerWindow()
  try {
    if (tray) tray.destroy()
  } catch (_) {}
  tray = null
}

/**
 * Full exit: shared teardown, then `app.quit()`.
 * @param {{ skipConfirm?: boolean }} [opts] - `skipConfirm` bypasses the dialog for flows that
 * are already an explicit decision (e.g. declining the consent screen).
 */
async function quitApplication(opts) {
  if (appQuitting) return
  if (!opts?.skipConfirm) {
    const confirmed = await showQuitConfirmDialog()
    if (!confirmed) return
  }
  await shutdownApplication()
  app.quit()
}

/**
 * Single source of truth for resolving the effective light/dark scheme, synchronously
 * (electron-store reads are sync) — safe to call before a window is created so its
 * theme can be baked into the URL and applied before first paint, with no flash.
 */
function resolveUiColorScheme() {
  const pref = store.get('uiColorScheme')
  if (pref === 'light' || pref === 'dark') return pref
  try {
    return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  } catch (_) {
    return 'dark'
  }
}

function getQuitConfirmHtmlPath() {
  return useBuilt
    ? path.join(__dirname, '..', 'out', 'quit-confirm', 'index.html')
    : path.join(__dirname, '..', 'renderer', 'quit-confirm', 'index.html')
}

function settleQuitConfirm(confirmed) {
  const resolve = quitConfirmSettle
  quitConfirmSettle = null
  quitConfirmPending = null
  if (typeof resolve === 'function') resolve(!!confirmed)
}

function closeQuitConfirmWindow() {
  if (quitConfirmWindow && !quitConfirmWindow.isDestroyed()) {
    try {
      quitConfirmWindow.close()
    } catch (_) {}
  }
  quitConfirmWindow = null
}

function sendQuitConfirmPayload() {
  if (!quitConfirmWindow || quitConfirmWindow.isDestroyed() || quitConfirmWindow.webContents.isDestroyed()) return
  const detail = sessionActive
    ? 'Your session is still active and will end.'
    : 'The app will fully close, including the tray icon.'
  try {
    // Color scheme is no longer sent here — it's resolved synchronously via the
    // `?theme=` URL param (see showQuitConfirmDialog) so it's correct on first paint.
    quitConfirmWindow.webContents.send('quit-confirm-payload', {
      brandName: getBrandName(),
      detail,
      sessionActive: !!sessionActive,
    })
  } catch (_) {}
}

/**
 * Branded frameless quit dialog (settings glass language). Resolves true only on Quit.
 * @returns {Promise<boolean>}
 */
function showQuitConfirmDialog() {
  if (quitConfirmPending) {
    if (quitConfirmWindow && !quitConfirmWindow.isDestroyed()) {
      try {
        quitConfirmWindow.setContentProtection(isStealthModeEnabled())
        quitConfirmWindow.show()
        quitConfirmWindow.focus()
      } catch (_) {}
    }
    return quitConfirmPending
  }

  quitConfirmPending = new Promise((resolve) => {
    quitConfirmSettle = resolve

    if (quitConfirmWindow && !quitConfirmWindow.isDestroyed()) {
      try {
        quitConfirmWindow.destroy()
      } catch (_) {}
      quitConfirmWindow = null
    }

    const stealth = isStealthModeEnabled()
    // Modal + background-owner reparent fights on win32 stealth ("Can not be called for modal window").
    // Invisible mode: non-modal, owned by the hidden background parent, content-protected like the overlay.
    const parent =
      !stealth &&
      ((settingsWindow && !settingsWindow.isDestroyed() && settingsWindow.isVisible() && settingsWindow) ||
        (globalChatWindow && !globalChatWindow.isDestroyed() && globalChatWindow.isVisible() && globalChatWindow) ||
        null)

    const quitOwner = getBackgroundOwnerParent()
    quitConfirmWindow = new BrowserWindow({
      width: 392,
      height: 208,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      center: true,
      ...(parent ? { parent, modal: process.platform !== 'darwin' } : {}),
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      roundedCorners: true,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      ...(getWindowIcon() ? { icon: getWindowIcon() } : {}),
      ...(quitOwner && !parent ? { parent: quitOwner } : {}),
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
      },
    })
    quitConfirmWindow.setMenuBarVisibility(false)
    hardenWindow(quitConfirmWindow)
    applyBackgroundWindowStyles(quitConfirmWindow)
    try {
      quitConfirmWindow.setContentProtection(stealth)
    } catch (_) {}

    const finishFalseIfStillPending = () => {
      if (quitConfirmSettle) settleQuitConfirm(false)
      quitConfirmWindow = null
    }

    quitConfirmWindow.on('closed', finishFalseIfStillPending)
    quitConfirmWindow.on('show', () => {
      try {
        quitConfirmWindow.setContentProtection(isStealthModeEnabled())
      } catch (_) {}
      setImmediate(applyTaskbarVisibility)
      if (isStealthModeEnabled()) reassertStealthCaptureExclusionAfterWin32()
    })

    quitConfirmWindow.webContents.once('did-finish-load', () => {
      sendQuitConfirmPayload()
    })

    quitConfirmWindow.once('ready-to-show', () => {
      if (!quitConfirmWindow || quitConfirmWindow.isDestroyed()) return
      try {
        quitConfirmWindow.setContentProtection(isStealthModeEnabled())
        quitConfirmWindow.show()
        quitConfirmWindow.focus()
      } catch (_) {}
      setImmediate(applyTaskbarVisibility)
      if (isStealthModeEnabled()) reassertStealthCaptureExclusionAfterWin32()
    })

    quitConfirmWindow.loadFile(getQuitConfirmHtmlPath(), { search: `?theme=${resolveUiColorScheme()}` }).catch((err) => {
      console.error('[quit-confirm] load failed:', err)
      settleQuitConfirm(false)
      closeQuitConfirmWindow()
    })
  })

  return quitConfirmPending
}

function hasValidConsent() {
  const r = store.get('consentRecord')
  return !!(r && r.given === true && r.version === CONSENT_VERSION)
}

function hasCompletedOnboardingFlag() {
  return store.get('hasCompletedOnboarding') === true
}

function finalizeBootstrap() {
  if (appCoreStarted) return
  appCoreStarted = true
  initApp().catch((err) => {
    console.error('[VeilAssist-v2] initApp failed:', err)
    app.quit()
  })
}

/** After legal consent: guide first-run users through BYOK setup, then start tray/overlay. */
function continueAfterConsent() {
  if (appCoreStarted) return
  if (!hasCompletedOnboardingFlag()) {
    createOnboardingWindow()
    return
  }
  finalizeBootstrap()
}

function createConsentWindow() {
  if (consentWindow && !consentWindow.isDestroyed()) {
    consentWindow.focus()
    return
  }
  const { width: sw, height: sh } = screen.getPrimaryDisplay().workAreaSize
  const w = Math.min(520, Math.max(400, Math.floor(sw * 0.45)))
  const h = Math.min(700, Math.max(560, Math.floor(sh * 0.78)))
  const consentOwner = getBackgroundOwnerParent()
  consentWindow = new BrowserWindow({
    width: w,
    height: h,
    center: true,
    minWidth: 380,
    minHeight: 520,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    roundedCorners: true,
    // First-run: show in taskbar so minimize doesn't lose the window.
    skipTaskbar: false,
    show: false,
    ...(getWindowIcon() ? { icon: getWindowIcon() } : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: true,
    },
  })
  consentWindow.setMenuBarVisibility(false)
  hardenWindow(consentWindow)
  applyBackgroundWindowStyles(consentWindow)
  consentWindow.loadFile(useBuilt
    ? path.join(__dirname, '..', 'out', 'consent', 'index.html')
    : path.join(__dirname, '..', 'renderer', 'consent', 'index.html'), { search: `?theme=${resolveUiColorScheme()}` })
  consentWindow.on('closed', () => {
    consentWindow = null
    if (!appCoreStarted && !hasValidConsent()) app.quit()
  })
  consentWindow.on('show', () => setImmediate(applyTaskbarVisibility))
  consentWindow.once('ready-to-show', () => {
    consentWindow.show()
    setImmediate(applyTaskbarVisibility)
  })
}

function createOnboardingWindow() {
  if (onboardingWindow && !onboardingWindow.isDestroyed()) {
    onboardingWindow.focus()
    return
  }
  const { width: sw, height: sh } = screen.getPrimaryDisplay().workAreaSize
  // Match settings density so nat-row + pill toggles render like General settings.
  const w = Math.min(560, Math.max(480, Math.floor(sw * 0.48)))
  const h = Math.min(860, Math.max(620, Math.floor(sh * 0.88)))
  const onboardingOwner = getBackgroundOwnerParent()
  onboardingWindow = new BrowserWindow({
    width: w,
    height: h,
    center: true,
    minWidth: 460,
    minHeight: 560,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    roundedCorners: true,
    // First-run: show in taskbar so minimize doesn't lose the window.
    skipTaskbar: false,
    show: false,
    ...(getWindowIcon() ? { icon: getWindowIcon() } : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: true,
    },
  })
  onboardingWindow.setMenuBarVisibility(false)
  hardenWindow(onboardingWindow)
  applyBackgroundWindowStyles(onboardingWindow)
  onboardingWindow.loadFile(useBuilt
    ? path.join(__dirname, '..', 'out', 'onboarding', 'index.html')
    : path.join(__dirname, '..', 'renderer', 'onboarding', 'index.html'), { search: `?theme=${resolveUiColorScheme()}` })
  onboardingWindow.on('closed', () => {
    onboardingWindow = null
    if (!appCoreStarted && !hasCompletedOnboardingFlag()) app.quit()
  })
  onboardingWindow.on('show', () => setImmediate(applyTaskbarVisibility))
  onboardingWindow.once('ready-to-show', () => {
    onboardingWindow.show()
    applyContentProtectionAllWindows()
    setImmediate(applyTaskbarVisibility)
  })
}

function requestSessionStart() {
  if (sessionActive) return
  if (!overlayWindow || overlayWindow.isDestroyed()) createOverlayWindow()
  // A hidden overlay would draw the consent / first-run card inside an invisible window, so the Start button (or the
  // Start Listen hotkey) would look dead. Bring it back first; this is the same path as the show-overlay hotkey.
  if (!overlayVisible) showOverlay()
  sendToOverlay('prompt-audio-consent')
}

function moveOverlay(dx, dy) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  const b = overlayWindow.getBounds()
  const panel = overlayGeometry.panelRectFromWindow(b, overlayRestWidth)
  const wa = getDisplayBoundsNear(b.x, b.y)
  // The notch above the panel moves with it and must stay on screen too (clampPanelToWorkArea keeps room for it).
  placeOverlayPanel(overlayGeometry.clampPanelToWorkArea({ ...panel, x: panel.x + dx, y: panel.y + dy }, wa))
  saveOverlayPosition()
}
function createSettingsWindow(navOpts = null) {
  const tab = navOpts && typeof navOpts === 'object' ? String(navOpts.tab || '').trim() : ''
  const section = navOpts && typeof navOpts === 'object' ? String(navOpts.section || '').trim() : ''
  // Resolve light/dark synchronously (electron-store reads are sync) and hand it to the
  // renderer via the URL so an inline <head> script can paint the correct theme on the very
  // first frame — no useEffect round-trip, no flash. See resolveUiColorScheme().
  const searchParts = [`theme=${resolveUiColorScheme()}`]
  if (tab) searchParts.push(`tab=${encodeURIComponent(tab)}`)
  if (section) searchParts.push(`section=${encodeURIComponent(section)}`)
  const search = `?${searchParts.join('&')}`

  if (restoreAppWindow(settingsWindow)) {
    applyTaskbarVisibility()
    if (navOpts && settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.webContents.send('settings-navigate', {
        tab: tab || undefined,
        section: section || undefined,
      })
    }
    return
  }
  settingsWindow = null
  const { width: sw, height: sh } = screen.getPrimaryDisplay().workAreaSize
  const w = Math.min(1320, Math.max(1024, Math.floor(sw * 0.88)))
  const h = Math.min(760, Math.max(560, Math.floor(sh * 0.82)))
  const settingsOwner = getBackgroundOwnerParent()
  settingsWindow = new BrowserWindow({
    width: w,
    height: h,
    minWidth: 1024,
    minHeight: 560,
    center: true,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    roundedCorners: true,
    skipTaskbar: true,
    show: false,
    ...(getWindowIcon() ? { icon: getWindowIcon() } : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: true,
    },
  })
  try {
    settingsWindow.setContentProtection(isStealthModeEnabled())
  } catch (error) {
    console.warn('[protection] unable to initialize Settings window:', error?.message || error)
  }
  hardenWindow(settingsWindow)
  settingsWindow.loadFile(useBuilt
    ? path.join(__dirname, '..', 'out', 'settings', 'index.html')
    : path.join(__dirname, '..', 'renderer', 'settings', 'index.html'),
  { search })
  // New windows need titles/AUMID reapplied (evidence pack does the same on create).
  try {
    syncProcessDisguise(store.get('processDisguiseMode'))
  } catch (_) {}
  settingsWindow.on('closed', () => {
    settingsWindow = null
    try {
      screenshotQueue.setView('queue')
    } catch (_) {}
    // Keybind capture can leave global shortcuts suspended if the renderer
    // never finishes cleanup — always restore on settings close.
    try {
      hotkeys.setSuspended(false)
    } catch (_) {}
    applyTaskbarVisibility()
  })
  settingsWindow.on('minimize', applyTaskbarVisibility)
  settingsWindow.on('restore', () => {
    applyContentProtectionAllWindows()
    applyTaskbarVisibility()
  })
  settingsWindow.on('show', () => {
    applyContentProtectionAllWindows()
    applyTaskbarVisibility()
  })
  settingsWindow.on('hide', applyTaskbarVisibility)
  settingsWindow.once('ready-to-show', () => {
    settingsWindow.show()
    applyContentProtectionAllWindows()
    applyTaskbarVisibility()
  })
  applyBackgroundWindowStyles(settingsWindow)
}

function createGlobalChatWindow() {
  if (restoreAppWindow(globalChatWindow)) return
  globalChatWindow = null
  const { width: sw, height: sh } = screen.getPrimaryDisplay().workAreaSize
  const w = Math.min(720, Math.max(480, Math.floor(sw * 0.42)))
  const h = Math.min(820, Math.max(520, Math.floor(sh * 0.72)))
  const chatOwner = getBackgroundOwnerParent()
  const chatTheme = resolveUiColorScheme()
  globalChatWindow = new BrowserWindow({
    width: w,
    height: h,
    minWidth: 420,
    minHeight: 480,
    center: true,
    frame: true,
    title: `${getBrandName()} — Global Chat`,
    backgroundColor: chatTheme === 'light' ? '#fafafa' : '#0a0a0b',
    skipTaskbar: true,
    show: false,
    ...(getWindowIcon() ? { icon: getWindowIcon() } : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: true,
    },
  })
  globalChatWindow.setMenuBarVisibility(false)
  hardenWindow(globalChatWindow)
  globalChatWindow.loadFile(getGlobalChatHtmlPath(), { search: `?theme=${chatTheme}` })
  globalChatWindow.on('closed', () => { globalChatWindow = null })
  globalChatWindow.once('ready-to-show', () => {
    globalChatWindow.show()
    applyContentProtectionAllWindows()
    applyTaskbarVisibility()
  })
  applyBackgroundWindowStyles(globalChatWindow)
}

async function syncPhoneLinkAutoStart() {
  const enabled = store.get('phoneLinkEnabled') === true
  if (!enabled) {
    phoneLink.stop()
    return { ok: true, running: false }
  }
  try {
    const out = await phoneLink.start()
    if (sessionActive) phoneLink.pushState({ sessionActive: true })
    return { ok: true, running: true, ...out }
  } catch (e) {
    console.warn('[phone-link] start failed:', e?.message || e)
    return { ok: false, error: e?.message || String(e) }
  }
}

function createLauncherWindow() {
  if (launcherWindow && !launcherWindow.isDestroyed()) {
    launcherWindow.focus()
    return
  }
  const launcherOwner = getBackgroundOwnerParent()
  const launcherTheme = resolveUiColorScheme()
  launcherWindow = new BrowserWindow({
    width: 340,
    height: 460,
    minWidth: 300,
    minHeight: 400,
    resizable: true,
    center: true,
    frame: true,
    title: `${getBrandName()} Launcher`,
    backgroundColor: launcherTheme === 'light' ? '#fafafa' : '#0c0c0e',
    skipTaskbar: true,
    show: false,
    ...(getWindowIcon() ? { icon: getWindowIcon() } : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: true,
    },
  })
  hardenWindow(launcherWindow)
  // Follow "Hide from screen capture" from the first frame (later changes reach it through getStealthManagedWindows).
  try {
    launcherWindow.setContentProtection(isStealthModeEnabled())
  } catch (_) {}
  launcherWindow.loadFile(getLauncherHtmlPath(), { search: `?theme=${launcherTheme}` })
  // Constructor `skipTaskbar: true` plus these re-asserts keep the launcher
  // out of the taskbar across show/restore/minimize cycles.
  launcherWindow.on('show', () => setImmediate(applyTaskbarVisibility))
  launcherWindow.on('restore', () => setImmediate(applyTaskbarVisibility))
  launcherWindow.on('minimize', () => setImmediate(applyTaskbarVisibility))
  launcherWindow.once('ready-to-show', () => {
    launcherWindow.show()
    setImmediate(applyTaskbarVisibility)
  })
  launcherWindow.on('closed', () => { launcherWindow = null })
  applyBackgroundWindowStyles(launcherWindow)
}

function setupTray() {
  tray = new Tray(createTrayIcon(false))
  tray.setToolTip(`${getBrandName()} — click: Open / Hide, right-click: Menu, Quit to fully exit`)
  const updateTrayMenu = () => {
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: overlayVisible ? 'Hide' : 'Open', click: toggleOverlay },
      { type: 'separator' },
      { label: sessionActive ? 'Stop Session' : 'Start Session', click: () => (sessionActive ? stopSession() : requestSessionStart()) },
      { type: 'separator' },
      { label: 'Settings', click: createSettingsWindow },
      { label: 'Launcher', click: createLauncherWindow },
      { label: 'Global Chat', click: createGlobalChatWindow },
      {
        label: phoneMirror.isMirroring() ? 'Stop Phone Mirror' : 'Start Phone Mirror',
        click: async () => {
          if (phoneMirror.isMirroring()) phoneMirror.stop()
          else {
            const out = await phoneMirror.start()
            if (!out?.ok && out?.error) console.warn('[phone-mirror]', out.error)
          }
          if (tray?.updateTrayMenu) tray.updateTrayMenu()
        },
      },
      { type: 'separator' },
      { label: 'Quit', click: quitApplication },
    ]))
  }
  updateTrayMenu()
  tray.updateTrayMenu = updateTrayMenu
  // Standard tray convention (Slack/Discord-style): single left-click opens/hides the overlay;
  // right-click still shows the context menu (Electron's default for `setContextMenu`). No
  // separate double-click handler — binding both would double-toggle (flicker) on a real double-click.
  tray.on('click', toggleOverlay)
}

function updateTrayIcon() {
  if (!tray) return
  if (trayDisguiseImage && !trayDisguiseImage.isEmpty?.()) {
    try {
      tray.setImage(trayDisguiseImage)
      return
    } catch (_) {}
  }
  tray.setImage(createTrayIcon(sessionActive))
}

function applyOpenAtLoginSetting(enabled) {
  try {
    app.setLoginItemSettings({
      openAtLogin: !!enabled,
      openAsHidden: true,
    })
  } catch (e) {
    console.warn('[login] setLoginItemSettings failed:', e?.message || e)
  }
}

function ensureDebugLogFileExists(filePath) {
  try {
    const dir = path.dirname(filePath)
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
    if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, '', 'utf8')
  } catch (_) {}
}

function getSessionRecorderMeta() {
  try {
    const prompts = normalizePromptsList(store.get('contextPrompts') || [])
    const activeId = store.get('activeContextPromptId') || null
    const active = getActivePrompt(prompts, activeId)
    const rawNotes = active?.notesTemplate
    const sections = Array.isArray(rawNotes?.sections)
      ? rawNotes.sections
      : Array.isArray(rawNotes)
        ? rawNotes
        : []
    const notesSectionTitles = sections
      .map((s) => String(s?.title || '').trim())
      .filter(Boolean)
    return {
      modeName: String(active?.name || 'Session').trim() || 'Session',
      notesSectionTitles,
    }
  } catch {
    return { modeName: 'Session', notesSectionTitles: [] }
  }
}

function appendSessionTranscriptLine(segment, capturedAt = Date.now()) {
  const line = String(segment || '').trim()
  if (!line) return
  sessionMemory.appendTranscriptSegment(line, capturedAt)
  sessionRecorder.appendTranscript(line)
  phoneLink.appendTranscriptLine(line)
  maybeDetectMeetingMode()
}

/** Recap progress goes to Settings and the Launcher only. The overlay is a stealth surface and has no use for it. */
function broadcastMeetingSummaryStatus(payload) {
  sendToSettingsWindow('meeting-summary-status', payload)
  sendToLauncher('meeting-summary-status', payload)
}

/**
 * Automatic sending for a freshly saved recap. Nothing runs unless the user created an enabled rule (lib/connectors/rules.cjs),
 * and never when "Do not save meetings" is on (finalizeMeetingSession returns before a recap exists). A failure never
 * reaches the recap pipeline: it is logged by the rules service and shown as a short notification (no content in it).
 */
async function runConnectorAutoSend(record) {
  try {
    const out = await connectorRules.runForSession(record)
    if (!out || !out.attempted) return
    sendToSettingsWindow('connectors:auto-send-result', { attempted: out.attempted, sent: out.sent, failed: out.failed })
    const failure = Array.isArray(out.failures) ? out.failures[0] : null
    if (failure && Notification.isSupported()) {
      const name = connectorsService.getCatalog().find((c) => c.id === failure.connectorId)?.name || 'a connector'
      showDesktopNotification({
        title: getBrandName(),
        body: `Could not send your recap to ${name}. ${String(failure.error || '').slice(0, 120)}`,
      })
    }
  } catch (e) {
    console.warn('[connectors] automatic send failed to run')
  }
}

async function finalizeMeetingSession(snapshot) {
  if (!sessionRecorder.hasContent(snapshot)) {
    console.warn('[meeting-session] skip recap — no transcript or asks captured')
    return
  }
  if (store.get('doNotSaveMeetingsEnabled') === true) {
    broadcastMeetingSummaryStatus({ state: 'skipped', reason: 'retention' })
    return
  }
  try {
    broadcastMeetingSummaryStatus({ state: 'generating' })
    const summaryResult = await generateMeetingSummary(snapshot, { store, getAiClient })
    const record = meetingSessions.save(snapshot, summaryResult)
    if (store.get('vectorMemoryEnabled') === true) {
      void vectorMemory.indexSession(record).catch((error) => {
        console.warn('[vector-memory] index failed:', error?.message || error)
      })
    }
    broadcastMeetingSummaryStatus({
      state: 'ready',
      session: {
        id: record.id,
        modeName: record.modeName,
        summarySource: record.summarySource,
        startedAt: record.startedAt,
      },
    })
    void runConnectorAutoSend(record)
    if (store.get('longTermMemoryEnabled') !== false && String(summaryResult?.text || '').trim()) {
      try {
        longTermMemory.retain({
          content: String(summaryResult.text).trim(),
          source: 'meeting_summary',
          mode: record.modeName,
          meetingId: record.id,
        })
      } catch (e) {
        console.warn('[long-term-memory] retain failed:', e?.message || e)
      }
    }
  } catch (e) {
    console.warn('[meeting-session] finalize failed:', e?.message || e)
    broadcastMeetingSummaryStatus({ state: 'error' })
  }
}

async function stopSession() {
  if (!sessionActive) return
  sessionActive = false
  try {
    simpleAutoAnswer.onMeetingStop()
  } catch (e) {
    console.warn('[AutoAnswer] onMeetingStop', e?.message || e)
  }

  // Drain while capture may still be running — flush VAD before snapshot + before overlay stops mic.
  try {
    await localStt.stopListeningAndDrain()
  } catch (e) {
    console.warn('[local-stt] drain on stop:', e?.message || e)
  }
  // Flush cloud STT finals before closing sockets so the last interim sentence is not lost.
  try {
    await streamingStt.flushAll({ timeoutMs: 1200 })
  } catch (e) {
    console.warn('[streaming-stt] flush on stop:', e?.message || e)
  }
  // Close streaming STT sockets from main directly: the overlay renderer also asks for this
  // over IPC, but on quit the window may already be destroyed. Idempotent, safe to double-call.
  try {
    streamingStt.stopListening()
  } catch (e) {
    console.warn('[streaming-stt] stop on session end:', e?.message || e)
  }

  sendToOverlay('session-status', false)
  sendToLauncher('session-status', false)
  phoneLink.handleDesktopEvent('session-status', false)
  phoneLinkMic.stop()

  const snapshot = sessionRecorder.end()
  sessionMemory.wipe()
  conversationMemory.clearSession('overlay')
  sendToOverlay('session-purge')
  phoneLink.handleDesktopEvent('session-purge')
  updateTrayIcon()
  if (tray?.updateTrayMenu) tray.updateTrayMenu()
  sendToOverlay('mode-suggestion', null)
  if (snapshot) await finalizeMeetingSession(snapshot)
}

function startSession() {
  if (sessionActive) return
  sessionActive = true
  sessionGeneration += 1
  modeSuggestionSentThisSession = false
  modeSuggestionDismissedAt.clear()
  lastModeDetectAt = Date.now()
  sessionMemory.wipe()
  conversationMemory.clearSession('overlay')
  sessionRecorder.begin(getSessionRecorderMeta())
  try {
    simpleAutoAnswer.onMeetingStart()
  } catch (e) {
    console.warn('[AutoAnswer] onMeetingStart', e?.message || e)
  }
  updateTrayIcon()
  if (tray?.updateTrayMenu) tray.updateTrayMenu()
  sendToOverlay('session-status', true)
  sendToLauncher('session-status', true)
  phoneLink.handleDesktopEvent('session-status', true)
}

/** Session lines included when overlay did not pass a buffer (tight = no stale replay). */
const SESSION_TRANSCRIPT_MAX_AGE_MS = 3500
/** "Just spoke" — narrow window so screen-only asks do not resurrect old lines. */
const VERY_RECENT_SPEECH_MS = 2200

const CONTEXT_ROUTING_RULES = `

---
## CONTEXT RULES
- ## QUESTION is the explicit request and is always PRIMARY.
- A question in ## AUDIO or ## TRANSCRIPT is PRIMARY when the turn asks you to respond to speech.
- ## SCREEN is supporting context for a typed or spoken question. Use it only when relevant; never replace a clear question with unrelated screen content.
- ## TASK means the turn is screen-led: analyze the attached screen as the PRIMARY source.
- If QUESTION, AUDIO, or TRANSCRIPT contains a clear request, answer it directly. Never use the unclear-context fallback.
- If the screenshot shows this assistant's own overlay with a prior answer, do not repeat it — focus on new screen content.
- If the question refers to something said earlier (a name, number or detail) and it is not in ## AUDIO or ## TRANSCRIPT, say in one short line that you did not catch it. Never invent it.`

async function buildProfileContextBlock({
  query = '',
  routeDecision = null,
  skipAsyncReferenceRetrieval = false,
} = {}) {
  const cacheKey = profileContextCacheKey(query, routeDecision)
  const cached = profileContextCache.get(cacheKey)
  if (typeof cached === 'string') return cached

  try {
    const prompts = normalizePromptsList(store.get('contextPrompts') || [])
    const activeId = store.get('activeContextPromptId') || null
    const activePrompt = getActivePrompt(prompts, activeId)
    const mode = modeTemplateFromPrompt(activePrompt)
    const isInterview =
      activePrompt?.id === INTERVIEW_MODE_ID ||
      mode === 'looking-for-work' ||
      mode === 'technical-interview'
    const modeId = isInterview
      ? INTERVIEW_MODE_ID
      : activePrompt?.id === MEETING_MODE_ID || mode === 'team-meet'
        ? MEETING_MODE_ID
        : activePrompt?.id === GENERAL_MODE_ID || mode === 'general'
          ? GENERAL_MODE_ID
          : activePrompt?.id || ''
    const routingOn = !!routeDecision
    let out = ''
    if (!routingOn || routeDecision.useActiveMode) {
      let modeBlock = formatActivePromptBlock(activePrompt)
      // Auto-answer on a definition: the mode body often has the resume pasted under ## RESUME.
      // Retrieval is already off; this removes that copy so the model cannot invent "in my last role".
      if (routeDecision?.stripEmbeddedProfile) modeBlock = stripEmbeddedProfileSections(modeBlock)
      out += modeBlock
      out += formatNotesTemplateBlock(activePrompt)
    }
    const appendix = buildAnswerContext({
      modeId,
      question: String(query || ''),
      requiresPersonalInfo: routeDecision?.requiresPersonalInfo,
      useResume: routeDecision?.useResume === true,
      useJd: routeDecision?.useJd === true,
      jdText: routeDecision?.jdText || store.get('jdContext') || '',
      interviewTopic: store.get('interviewTopic') || '',
      resumeLibrary: store.get('resumeLibrary'),
      activeResumeId: store.get('activeResumeId'),
      meetingPrompt: store.get('meetingPrompt'),
      meetingDocuments: store.get('meetingDocuments'),
      activeMeetingDocumentId: store.get('activeMeetingDocumentId'),
      generalPurposes: store.get('generalPurposes'),
      activeGeneralPurposeId: store.get('activeGeneralPurposeId'),
    })
    // Smart retrieval: only when switched on, only for a LARGE resume/document block, and never worse than before.
    let contextAppendix = appendix
    if (store.get('retrievalEnabled') === true && !skipAsyncReferenceRetrieval) {
      const retrieved = await applyRetrievalToContext({
        appendix,
        modeId,
        question: String(query || ''),
        resume: activeResume(store.get('resumeLibrary'), store.get('activeResumeId')),
        document: modeId === MEETING_MODE_ID ? activeDocument(store.get('meetingDocuments'), store.get('activeMeetingDocumentId')) : null,
        service: retrievalService,
      })
      contextAppendix = retrieved.appendix
      if (retrieved.retrieval) console.log('[retrieval]', JSON.stringify(retrieved.retrieval))
    }
    out += contextAppendix
    console.log(
      '[profile-evidence]',
      JSON.stringify({
        modeId: activePrompt?.id || '',
        personalInfo: appendix.includes('My personal information is:'),
        useResume: routeDecision?.useResume === true,
        useJd: routeDecision?.useJd === true,
        outChars: out.length,
      }),
    )
    profileContextCache.set(cacheKey, out)
    return out
  } catch (e) {
    console.warn('[context] profile block failed:', e?.message || e)
    return ''
  }
}

const RETRIEVAL_INDEX_ERRORS = Object.freeze({
  'no-key': 'Add your key first.',
  auth: 'The key was rejected.',
  model: 'That model is not available.',
  timeout: 'The provider took too long.',
  network: 'Could not reach the provider.',
})

/** Builds the corpus from the active resume and document, and embeds it so the first Ask does not have to. */
async function reindexRetrieval() {
  try {
    const resume = activeResume(store.get('resumeLibrary'), store.get('activeResumeId'))
    const doc = activeDocument(store.get('meetingDocuments'), store.get('activeMeetingDocumentId'))
    const corpus = retrievalService.buildCorpus({ resume, documents: doc ? [doc] : [] })
    const out = await retrievalService.indexCorpus(corpus)
    if (out.degraded) return { ok: false, passages: out.passages, error: RETRIEVAL_INDEX_ERRORS[out.degraded] || 'Could not index right now.' }
    return { ok: true, passages: out.passages }
  } catch (e) {
    return { ok: false, error: 'Could not index right now.' }
  }
}

function scheduleRetrievalReindex() {
  if (retrievalReindexTimer) clearTimeout(retrievalReindexTimer)
  retrievalReindexTimer = setTimeout(() => {
    retrievalReindexTimer = null
    if (store.get('retrievalEnabled') === true) void reindexRetrieval()
  }, 1500)
}

function resolveContextRouteDecision({ userQuery, audioTranscript, _askMeta, hasLiveTranscript }) {
  try {
    const prompts = normalizePromptsList(store.get('contextPrompts') || [])
    const activePrompt = getActivePrompt(prompts, store.get('activeContextPromptId') || null)
    const mode = modeTemplateFromPrompt(activePrompt)
    // InterviewMan: active resume tree (gqG), not only legacy resumeContext paste.
    const selectedResume = activeResume(store.get('resumeLibrary'), store.get('activeResumeId'))
    const resumeText = String(store.get('resumeContext') || '').trim()
    const profileAvailable =
      !!(selectedResume && (profileHasContent(selectedResume) || selectedResume.extraContext)) ||
      !!resumeText
    const jdFromResume = String(selectedResume?.extraContext || '').trim()
    const jd = String(store.get('jdContext') || '').trim() || jdFromResume
    const refs = activePrompt?.referenceFiles
    const referenceFilesAvailable = Array.isArray(refs) && refs.some((f) => String(f?.text || '').trim())

    let source = 'manual_input'
    if (_askMeta?.assistTrigger === 'speech' || _askMeta?.assistTrigger === 'screen') source = 'what_to_answer'
    else if (_askMeta?.source === 'transcript') source = 'transcript'

    let decision = routeContext({
      userQuery: String(userQuery || '').trim(),
      mode,
      profileAvailable,
      jdAvailable: !!jd,
      referenceFilesAvailable,
      hasLiveTranscript: !!hasLiveTranscript,
      source,
    })
    // Auto-answer asks carry the question detector's judgement of whether the answer needs facts
    // about the user. It corrects the regex planner in both directions (see applyPersonalInfoSignal).
    if (typeof _askMeta?.detectedRequiresPersonalInfo === 'boolean') {
      decision = applyPersonalInfoSignal(decision, _askMeta.detectedRequiresPersonalInfo, {
        resumeAvailable: profileAvailable,
        question: String(_askMeta.detectedQuestion || userQuery || ''),
      })
      decision.requiresPersonalInfo = _askMeta.detectedRequiresPersonalInfo
    }
    decision.jdText = jd
    console.log('[context-router]', decision.reason)
    return decision
  } catch (e) {
    console.warn('[context-router] failed:', e?.message || e)
    return null
  }
}

/** Labels the overlay by what was actually included in the model request (session audio often arrives only on the main process). */
function deriveDisplayAskSource({ hasQuestion, hasAudio, includeScreen, hasVision }) {
  const vis = !!hasVision
  const scr = !!includeScreen || vis
  if (hasQuestion && hasAudio && scr) return 'prompt_audio_screen'
  if (hasQuestion && hasAudio) return 'prompt_audio'
  if (hasQuestion && scr && !hasAudio) return 'prompt_screen'
  if (hasQuestion) return 'prompt'
  if (hasAudio && scr) return 'audio_screen'
  if (hasAudio) return 'audio'
  if (scr) return 'screen'
  return 'context'
}

/** Models that answered 410/404 to a detection call; skipped for a few minutes (see chatFallbackProvider). */
const detectModelMemo = createUnavailableModelMemo()

/**
 * Auto-answer question gate. The overlay sends its rolling transcript and the questions already
 * answered this session; the model returns a structured verdict (see lib/questionDetector.cjs).
 * Never throws and never touches the Ask abort controller — on any failure the renderer falls back
 * to its rule-based gates, so auto-answer keeps working without the model.
 */
async function handleDetectQuestion(payload) {
  try {
    if (!isSessionActive()) return { ok: false, reason: 'session_inactive' }
    if (normalizeDetectionEngine(store.get('questionDetectionEngine')) === 'rules') {
      return { ok: false, reason: 'engine_rules' }
    }
    const p = payload && typeof payload === 'object' ? payload : {}
    const duration = normalizeTranscriptDurationSeconds(store.get('transcriptDurationSeconds'))
    const transcript = clipTranscriptTail(typeof p.transcript === 'string' ? p.transcript : '', duration)
    if (!transcript.trim()) return { ok: false, reason: 'empty_transcript' }

    const provider = store.get('provider') || 'nvidia'
    const apiKey = store.get(providers.getApiKeyField(provider))
    if (!apiKey) return { ok: false, reason: 'no_api_key' }

    const getStore = (k) => store.get(k)
    const model =
      String(store.get('questionDetectionModel') || '').trim() ||
      providers.getModelForProvider(provider, getStore)
    const answeredQuestions = Array.isArray(p.answeredQuestions)
      ? p.answeredQuestions.filter((q) => typeof q === 'string').slice(-24).map((q) => q.slice(0, 300))
      : []
    const silenceMs = Number.isFinite(Number(p.silenceMs))
      ? Math.min(60000, Math.max(0, Number(p.silenceMs)))
      : 0

    let topic = ''
    try {
      const prompts = normalizePromptsList(store.get('contextPrompts') || [])
      const active = getActivePrompt(prompts, store.get('activeContextPromptId') || null)
      topic = String(active?.name || '')
      if (active?.id === INTERVIEW_MODE_ID) {
        const suggested = String(store.get('interviewTopic') || '').trim()
        if (suggested) topic = suggested
      }
    } catch (_) {
      /* the topic is optional context */
    }

    // Same safety net as answers: a 403/410/429/5xx or hang on the primary hands over to the other
    // NVIDIA models (the answer path's bench-ranked chain, minus slow reasoning models that cannot
    // finish inside the detector's budget), then Groq (NVIDIA primary + a Groq key) and the opted-in
    // fallback provider. Without the NVIDIA chain a retired primary model (410) left the detector with
    // nothing to try, so it never worked and the rules took over.
    const nvidiaChain =
      provider === 'nvidia'
        ? nvidiaFastFallbackModelsFor(model)
            .filter((id) => id !== model)
            .map((id) => ({ provider: 'nvidia', apiKey, model: id }))
        : []
    const groqKey = String(store.get(providers.getApiKeyField('groq')) || '').trim()
    const userFallback = buildFallbackAttempt({
      primaryProvider: provider,
      fallbackProvider: store.get('chatFallbackProvider'),
      getStore,
    })
    const attempts = detectModelMemo.filter(
      dedupeAttempts([
        { provider, apiKey, model },
        ...nvidiaChain,
        ...(provider === 'nvidia' && groqKey
          ? [{ provider: 'groq', apiKey: groqKey, model: DEFAULT_GROQ_CHAT_MODEL }]
          : []),
        ...(userFallback ? [userFallback] : []),
      ]),
    )

    const verdict = await detectQuestion({
      complete: (messages, { maxTokens, signal }) =>
        completeWithFallback({
          attempts,
          signal,
          complete: (attempt, { signal: attemptSignal }) =>
            getAiClient()
              .completeChat(
                attempt.provider,
                attempt.apiKey,
                { messages, model: attempt.model, maxTokens, signal: attemptSignal },
                getStore,
              )
              .catch((err) => {
                // A retired / not-hosted model is skipped on the next checks instead of retried every time.
                if (detectModelMemo.mark(attempt, err)) {
                  console.warn('[question-detect] model unavailable, skipping for a while:', attempt.provider, attempt.model)
                }
                throw err
              }),
        }),
      transcript,
      topic,
      answeredQuestions,
      transcriptDurationSeconds: duration,
      sensitivity: normalizeDetectionSensitivity(p.sensitivity ?? store.get('questionDetection')),
      repeatSensitivity: store.get('questionRepeatSensitivity'),
      silenceMs,
    })
    // Log the shape of the verdict, never its content — transcripts are private.
    console.log(
      '[question-detect]',
      verdict.source,
      `final=${verdict.questionFinal}`,
      `dup=${verdict.duplicate}`,
      `personal=${verdict.requiresPersonalInfo}`,
      `${verdict.latencyMs}ms`,
      verdict.error || '',
    )
    return verdict
  } catch (e) {
    console.warn('[question-detect] failed:', e?.message || e)
    return { ok: false, reason: 'error' }
  }
}

async function handleAskAI(userQuestion, audioTranscript, _askMeta = {}) {
  if (!isSessionActive() && _askMeta?.source !== 'global_chat') {
    // Do not leave a Ctrl+Enter pre-capture stuck for a later ask.
    if (_askMeta?.source !== 'global_chat') askRequestState.clearPendingVision()
    return { ok: false, reason: 'session_inactive' }
  }
  const askStartedAt = Number(_askMeta?._llmTriggerAt) || Date.now()
  let captureFinishedAt = askStartedAt
  let contextFinishedAt = askStartedAt

  const { source: askSource, controller: abortController } = askRequestState.beginAsk(_askMeta?.source)
  aiEventTarget = askSource

  const provider = store.get('provider') || 'nvidia'
  const keyField = providers.getApiKeyField(provider)
  const baseURLForKey = providers.resolveBaseURL(provider, (k) => store.get(k))
  const apiKey = providers.effectiveApiKey(provider, store.get(keyField), baseURLForKey)
  if (!apiKey) {
    sendToAiEventTarget(
      'ai-error',
      provider === 'custom'
        ? 'Add a local server URL under Settings → AI Provider (Custom), or paste an API key.'
        : 'No API key. Settings → paste your key.',
    )
    askRequestState.clearIfCurrent(askSource, abortController)
    if (askSource === 'overlay') askRequestState.clearPendingVision()
    return { ok: false }
  }

  sendToAiEventTarget('ai-thinking', true)
  sessionMemory.touch()
  const sp = store.get('systemPrompt')
  const systemPrompt = resolveSystemPrompt(sp)
  const isScreenMode = _askMeta?.mode === 'screen' || _askMeta?.assistTrigger === 'screen'
  const structured =
    typeof _askMeta?.structuredUserPrompt === 'string' ? _askMeta.structuredUserPrompt.trim() : ''

  const overlayAudio = audioTranscript || ''
  const userQ = (userQuestion || '').trim()

  let audioCombined = overlayAudio
  const structuredHasSegmentedAudio =
    !!structured && (structured.includes('## ACTIVE QUESTION') || /\[(INTERVIEWER|ME)\]:/i.test(structured))
  const skipStaleSessionTranscript =
    _askMeta?.auto === true &&
    (_askMeta?.source === 'speech' || _askMeta?.source === 'speech-failsafe')
  if (
    !String(audioCombined).trim() &&
    !isScreenMode &&
    !structuredHasSegmentedAudio &&
    !skipStaleSessionTranscript
  ) {
    if (userQ) {
      audioCombined = sessionMemory.getTranscriptIfRecent(SESSION_TRANSCRIPT_MAX_AGE_MS) || audioCombined
    } else {
      audioCombined =
        sessionMemory.getTranscriptIfRecent(SESSION_TRANSCRIPT_MAX_AGE_MS) ||
        sessionMemory.getTranscriptIfRecent(VERY_RECENT_SPEECH_MS) ||
        audioCombined
    }
  }

  // The question the router and retrieval see is only what the user typed or what was heard.
  // The screen-ask instruction ("## TASK …") used to be included here, and its own wording
  // ("provide … solution code") matched the coding detector, so every screenshot was answered
  // as a coding problem. With nothing on screen to solve, the model invented one.
  const retrievalQuery = [userQ, audioCombined]
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .join(' ')

  const structuredActiveQuestion = extractStructuredActiveQuestion(structured)
  // An answer fired by Auto-answer from live speech (not a typed or hotkey ask).
  const isAutoSpeechAsk = _askMeta?.auto === true && _askMeta?.source === 'speech'
  const detectedQuestion = isAutoSpeechAsk ? String(_askMeta?.detectedQuestion || '').trim() : ''
  const currentQuestion = normalizeFollowUpQuestion(userQ || structuredActiveQuestion || detectedQuestion || audioCombined)
  const conversationSessionId = _askMeta?.source === 'global_chat' ? 'global_chat' : 'overlay'

  // Follow-ups: typed or hotkey text, OR the latest thing someone said (an interviewer asks "can you do the same code
  // simpler?" and the user presses Ask, which is a screen-led ask with no typed text). Auto asks never. The "Clarify"
  // and "Follow up" chips refer to the last answer by design, so they always get it.
  const isActionChipAsk = _askMeta?.source === 'action-chip'
  const chipRefersToLastAnswer =
    isActionChipAsk &&
    (_askMeta?.chipId === 'clarify' || _askMeta?.chipId === 'followup' || _askMeta?.chipId === 'shorten')
  const followUpText = userQ
    ? currentQuestion
    : normalizeFollowUpQuestion(structuredActiveQuestion || lastSpokenLine(audioCombined))
  const mayBeFollowUp = !isAutoSpeechAsk && !!followUpText && (!isActionChipAsk || chipRefersToLastAnswer)
  const freshTurn = (turn) => (turn && Date.now() - Number(turn.timestamp || 0) <= FOLLOW_UP_MAX_AGE_MS ? turn : null)
  let followUp = null
  if (mayBeFollowUp) {
    if (chipRefersToLastAnswer) {
      const turn = freshTurn(conversationMemory.getRecentTurns(conversationSessionId, 1)[0])
      const kind = _askMeta.chipId === 'clarify' ? 'refinement' : 'bare'
      followUp = turn
        ? Object.freeze({ kind, currentQuestion, turn, needsClarification: false, contextBlock: buildFollowUpContextBlock(kind, turn, currentQuestion) })
        : Object.freeze({ kind, currentQuestion, needsClarification: true })
    } else {
      followUp = resolveConversationFollowUp({
        question: followUpText,
        sessionId: conversationSessionId,
        memory: {
          resolveSameSession: (sid, q) => freshTurn(conversationMemory.resolveSameSession(sid, q)),
          getLastCodingTurn: (sid) => freshTurn(conversationMemory.getLastCodingTurn(sid)),
        },
      })
    }
  }
  // Interviewer just spoke (speech-edge) and the latest line looks like a spoken follow-up —
  // attach prior-exchange context even when Ask has no typed text (Parakeet / Deepgram / any STT).
  if (
    !followUp &&
    !userQ &&
    followUpText &&
    speechEdgeTracker.getState().interviewerSpokeWithin(15000) &&
    isAutoFollowUp(followUpText)
  ) {
    const auto = resolveAutoFollowUp({
      question: followUpText,
      sessionId: conversationSessionId,
      memory: conversationMemory,
      detectorSaysFollowUp: true,
    })
    if (auto?.contextBlock && auto.turns?.length) {
      followUp = Object.freeze({
        kind: 'auto',
        currentQuestion: auto.currentQuestion,
        turn: auto.turns[auto.turns.length - 1],
        needsClarification: false,
        contextBlock: auto.contextBlock,
      })
    }
  }
  // A SPOKEN question that merely looks like a follow-up ("why?") with nothing earlier to refer to is answered normally
  // from the transcript; only typed or hotkey text gets the "nothing to follow up on" message below.
  if (followUp?.needsClarification && !userQ) followUp = null
  if (followUp?.needsClarification) {
    // Nothing earlier to work from. Say so instead of letting the model invent an answer (this is what produced
    // resume stories for a bare "Continue.").
    const hasAnyTurn = !!freshTurn(conversationMemory.getRecentTurns(conversationSessionId, 1)[0])
    const clarification = hasAnyTurn
      ? followUp.clarificationText || 'Can you clarify what you want me to explain?'
      : 'There is no earlier answer to follow up on yet. Ask a question first.'
    sendToAiEventTarget('ai-start', {
      askSource: 'prompt',
      transcriptEcho: null,
      transcriptEchoContext: null,
      screenContext: null,
      sourceBadges: [],
    })
    sendToAiEventTarget('ai-token', clarification)
    lastResponse = clarification
    askRequestState.clearIfCurrent(askSource, abortController)
    if (askSource === 'overlay') askRequestState.clearPendingVision()
    sendToAiEventTarget('ai-thinking', false)
    // The speech buffer was not used, so the overlay keeps it for the next ask.
    return { ok: false }
  }
  // A resolved follow-up works from the earlier exchange, not from whatever is on screen: no screenshot, and the
  // "analyze the attached screenshot" screen-led instructions do not apply (this is what answered
  // "I don't see any code in the screenshot" to a spoken "can you do the same code simpler?").
  const followUpOwnsTurn = !!followUp?.turn
  // May demote to false after capture if process-queue found no frames (transcript-led fallback).
  let screenLed = isScreenMode && !followUpOwnsTurn
  if (followUp?.turn) console.log(`[follow-up] kind=${followUp.kind} spoken=${!userQ}`)
  const routingQuery = followUp?.turn
    ? `${followUpText} ${followUp.turn.userMessage}`.trim()
    : currentQuestion || retrievalQuery

  let routeDecision = resolveContextRouteDecision({
    userQuery: routingQuery,
    audioTranscript: audioCombined,
    _askMeta,
    hasLiveTranscript: !!String(audioCombined).trim(),
  })
  // "Other solution" / "optimize it" / "now in Java" continue a coding problem: coding contract, never the resume.
  if ((followUp?.kind === 'coding' || followUp?.kind === 'rewrite') && routeDecision) {
    if (followUp?.forbidProfileContext || followUp?.kind === 'coding') {
      routeDecision = { ...routeDecision, useResume: false, stripEmbeddedProfile: true, answerContract: 'coding_answer' }
    }
  }
  // Bare / refine follow-ups reclaim the referent turn's evidence pools.
  if (
    followUpOwnsTurn &&
    store.get('followUpSourceContinuityEnabled') !== false &&
    followUp?.kind !== 'coding' &&
    followUp?.forbidProfileContext !== true
  ) {
    routeDecision = applyFollowUpSourceContinuity(
      routeDecision,
      followUp?.turn?.contextSourcesUsed,
      true,
    )
  }
  // Screen-led asks: unless the spoken/typed ask is clearly personal, never attach resume / STAR path.
  // Empty routing text on Ctrl+Enter used to fall into behavioral_interview_answer + personalInfo.
  if (screenLed && routeDecision) {
    const personalScreenAsk =
      looksPersonalQuestion(routingQuery) || routeDecision.requiresPersonalInfo === true
    if (!personalScreenAsk) {
      routeDecision = {
        ...routeDecision,
        useResume: false,
        stripEmbeddedProfile: true,
        answerContract:
          routeDecision.answerContract === 'coding_answer' ||
          routeDecision.answerContract === 'technical_explanation'
            ? routeDecision.answerContract
            : routeDecision.plan?.answerType === 'coding_question_answer'
              ? 'coding_answer'
              : 'general_assistant',
      }
    }
  }

  // A follow-up ("make it shorter") says nothing about the topic: look up the question it refers to.
  const profileQuery = followUp?.turn ? routingQuery : currentQuestion || retrievalQuery
  const skipAsyncReferenceRetrieval = screenLed && !String(profileQuery).trim()

  // Screen policy (aligned with reference capture ≠ ask):
  //   none     — Auto Answer / follow-up / explicit noScreen: never attach images
  //   queue    — Ctrl+Enter / process: use Ctrl+H queue only (no live capture)
  //   capture  — rare force path: live capture when queue empty (action chips may set this)
  const forceLiveCapture = _askMeta?.forceLiveCapture === true || _askMeta?.captureAndAsk === true
  const noScreen = !!_askMeta?.noScreen || isAutoSpeechAsk || followUpOwnsTurn
  // A follow-up must not leave a stale pending frame for the NEXT ask.
  if (followUpOwnsTurn || noScreen) askRequestState.clearPendingVision()
  const getStore = (k) => store.get(k)
  const model = providers.getModelForProvider(provider, getStore)
  // Provider registry + per-model multimodal gate (NIM Nemotron VL, Groq vision, etc.).
  const wantVision =
    !noScreen &&
    providers.supportsVision(provider) &&
    isMultimodalChatModel(provider, model)
  let visionB64 = null
  /** Extra frames from Ctrl+H queue (capture ≠ ask), oldest→newest after the primary frame. */
  let queuedVisionB64List = []

  const capturePromise = (async () => {
    if (!wantVision) {
      if (askSource === 'overlay') askRequestState.clearPendingVision()
      return { primary: null, queued: [], paths: [] }
    }
    try {
      // Ctrl+Shift+Enter already captured a frame. Use only that — do not drain the Ctrl+H queue.
      if (_askMeta?.directCapture === true) {
        const hotkeyB64 = askRequestState.takePendingVision(askSource)
        const directPreview = askRequestState.takePendingPreview(askSource)
        if (!hotkeyB64) {
          console.log('[vision] direct capture missing — not falling back to the queue')
          return { primary: null, queued: [], paths: [], directPreview: null }
        }
        console.log('[vision] direct capture (Ctrl+Shift+Enter), b64 len:', hotkeyB64.length)
        return { primary: hotkeyB64, queued: [], paths: [], directPreview }
      }
      // Queue-first: Ctrl+H enqueues frames; Ctrl+Enter consumes them. No live capture.
      const queuedItems = await screenshotQueue.takeVisionPayloads({ max: 3 }).catch(() => [])
      const hotkeyB64 = askRequestState.takePendingVision(askSource)
      if (hotkeyB64) {
        console.log('[vision] pending capture, b64 len:', hotkeyB64?.length)
        const queuedB64 = queuedItems.map((i) => i.b64)
        return {
          primary: hotkeyB64,
          queued: queuedB64.filter((b) => b !== hotkeyB64),
          paths: queuedItems.map((i) => i.path),
        }
      }
      if (queuedItems.length) {
        const queuedB64 = queuedItems.map((i) => i.b64)
        console.log('[vision] using', queuedItems.length, 'queued screenshot(s)')
        return {
          primary: queuedB64[queuedB64.length - 1],
          queued: queuedB64.slice(0, -1),
          paths: queuedItems.map((i) => i.path),
        }
      }
      // Default process path never live-captures — empty queue means transcript/audio-only Ask.
      if (!forceLiveCapture) {
        console.log('[vision] queue empty — skipping live capture (process / transcript ask)')
        return { primary: null, queued: [], paths: [] }
      }
      const b64 = await screenCapture.captureScreenForVision({
        bypassCaptureCooldown: !!_askMeta?.bypassCaptureCooldown,
      })
      console.log('[vision] live capture (forced), b64 len:', b64?.length ?? 'null')
      return { primary: b64, queued: [], paths: [] }
    } catch (e) {
      askRequestState.clearPendingVision()
      console.warn('[vision] capture failed:', e?.message || e)
      return { primary: null, queued: [], paths: [] }
    }
  })()

  // Coding follow-ups forbid the resume/mode profile layer — prior code is the only referent.
  const forbidProfileContext = followUp?.forbidProfileContext === true || followUp?.kind === 'coding'
  const profileBlockPromise = forbidProfileContext
    ? Promise.resolve('')
    : buildProfileContextBlock({
        query: profileQuery,
        routeDecision,
        skipAsyncReferenceRetrieval,
      })

  const [capturedVision, profileBlock] = await Promise.all([capturePromise, profileBlockPromise])
  visionB64 = capturedVision?.primary || null
  queuedVisionB64List = Array.isArray(capturedVision?.queued) ? capturedVision.queued : []
  captureFinishedAt = Date.now()
  contextFinishedAt = captureFinishedAt
  if (forbidProfileContext) {
    console.log('[follow-up] profile skipped (no-leak coding path)')
  }

  let phoneVisionB64 = null
  if (
    wantVision
    && store.get('phoneMirrorIncludeInAsk') === true
    && phoneMirror.isMirroring()
  ) {
    try {
      phoneVisionB64 = await phoneMirror.captureScreenshotBase64()
      if (phoneVisionB64) console.log('[phone-mirror] screencap for Ask, b64 len:', phoneVisionB64.length)
    } catch (e) {
      console.warn('[phone-mirror] screencap failed:', e?.message || e)
    }
  }
  // Ctrl+Enter with an empty queue must not keep screen-led rules (no image attached).
  const askedForScreen = screenLed
  if (screenLed && !visionB64 && !phoneVisionB64) {
    screenLed = false
    console.log('[vision] demoted screen-led → transcript/audio-led (no screenshot attached)')
  }

  // Screen-coding promotion (Natively isPromotedScreenCodingTurn): empty / "What should I say about this?"
  // with an attached screenshot must enter the coding lane before the contract block is built — otherwise
  // Conversational hmm/uh wins and the model narrates the problem instead of solving it.
  const hasAskImages = !!(visionB64 || phoneVisionB64 || (Array.isArray(queuedVisionB64List) && queuedVisionB64List.length > 0))
  const codingPromptQ = followUp?.resolvedQuestion || routingQuery || currentQuestion || userQ || ''
  let promotedScreenCodingTurn = false
  if (
    !followUpOwnsTurn &&
    isPromotedScreenCodingTurn({
      alreadyCoding:
        routeDecision?.answerContract === 'coding_answer' ||
        routeDecision?.plan?.answerType === 'coding_question_answer',
      question: codingPromptQ,
      hasImages: hasAskImages,
      screenText: _askMeta?.screenText,
    })
  ) {
    promotedScreenCodingTurn = true
    if (routeDecision) {
      routeDecision = {
        ...routeDecision,
        useResume: false,
        stripEmbeddedProfile: true,
        answerContract: 'coding_answer',
        plan: { ...(routeDecision.plan || {}), answerType: 'coding_question_answer' },
      }
    }
  }

  let effectiveAnswerContract = routeDecision?.answerContract
  const contractBlock = effectiveAnswerContract ? formatAnswerContractBlock(effectiveAnswerContract) : ''
  const speakerIdentityBlock = formatSpeakerIdentityBlock(routeDecision)
  const domainBlock = routeDecision?.domainTag ? formatDomainRoutingBlock(routeDecision.domainTag) : ''
  let skillBlock = ''
  if (_askMeta?.skillBlock && String(_askMeta.skillBlock).trim()) {
    skillBlock = `\n\n---\n${String(_askMeta.skillBlock).trim()}`
  } else if (_askMeta?.skillSlug) {
    skillBlock = skillsService.buildSkillBlock(String(_askMeta.skillSlug))
    if (!skillBlock.trim()) {
      sendToAiEventTarget(
        'ai-error',
        `Skill "/${_askMeta.skillSlug}" was not found. Type / in the overlay input to see installed skills, or add one under Settings → Profile → Skills.`,
      )
      sendToAiEventTarget('ai-thinking', false)
      askRequestState.clearIfCurrent(askSource, abortController)
      return
    }
  }
  let fullSystem = `${systemPrompt}${profileBlock}${skillBlock}${contractBlock}${speakerIdentityBlock}${domainBlock}${CONTEXT_ROUTING_RULES}${buildAiResponseLanguageBlock(store.get('aiResponseLanguage'))}`
  if (store.get('answerDiversityEnabled') === true) {
    fullSystem += `\n\n---\n## STYLE\n${getAiClient().buildAnswerDiversityHint()}`
  }
  if (phoneVisionB64 && store.get('phoneMirrorIncludeInAsk') === true) {
    fullSystem += '\n\n---\n## PHONE MIRROR (secondary)\nA second image may show the connected Android screen. The desktop screenshot is primary; use the phone image only as supplementary context.'
  }
  if (_askMeta?.pastMeetingContext && String(_askMeta.pastMeetingContext).trim()) {
    fullSystem += `\n\n---\n## PAST MEETING CONTEXT (recall — facts only, do not invent)\n${String(_askMeta.pastMeetingContext).trim().slice(0, 4000)}`
  }
  if (store.get('intelligenceRoutingEnabled') !== false && askSource !== 'global_chat') {
    try {
      const recallQ = String(routingQuery || currentQuestion || userQ || '').trim()
      if (recallQ.length >= 4) {
        const prompts = normalizePromptsList(store.get('contextPrompts') || [])
        const activePrompt = getActivePrompt(prompts, store.get('activeContextPromptId') || null)
        const portBlock = await gatherRetrievalPorts({
          query: recallQ,
          store,
          transcript: String(audioCombined || ''),
          screenText: String(_askMeta?.screenText || ''),
          resume: activeResume(store.get('resumeLibrary'), store.get('activeResumeId')),
          activePrompt,
          prompts,
          meetingSessions: meetingSessions.list(),
          vectorMemory,
          retrievalService,
          hindsight: hindsightAdapter,
          skipProfile: followUp?.forbidProfileContext === true,
        })
        if (portBlock) fullSystem += `\n\n---\n${portBlock.slice(0, 4200)}`
      }
    } catch (e) {
      console.warn('[retrieval-ports]', e?.message || e)
    }
  }
  // Global Chat ordinary second questions: attach prior turns when this is not already a follow-up rewrite.
  if (askSource === 'global_chat' && !followUpOwnsTurn) {
    fullSystem += buildGlobalChatThreadBlock(conversationMemory, 'global_chat')
  }
  if (structured) {
    const segmentedTranscript =
      structured.includes('## ACTIVE QUESTION') || /\[(INTERVIEWER|ME)\]:/i.test(structured)
    const speakerLabeled = /\[(INTERVIEWER|ME)\]:/i.test(structured)
    fullSystem = `${fullSystem}\n\n---\n${isAutoSpeechAsk
      ? 'You will be given an interview transcript, which might contain some transcript errors.'
      : screenLed
      ? 'This is a screen-led request. Answer only a question, task, or message that is actually visible in the screenshot. If none is visible, reply with one sentence that there is nothing to answer, and do not invent a problem. If ## QUESTION is present, answer it directly and use the screen as evidence.'
      : segmentedTranscript
        ? speakerLabeled
          ? 'Answer the most recent [INTERVIEWER] line in the transcript. [ME] lines are the user\'s own speech — context only unless no interviewer question exists.'
          : 'Answer ONLY the ACTIVE QUESTION in the user message. RECENT CONTEXT is optional clarification — do not merge unrelated earlier questions.'
        : 'Respond ONLY to the last clear question in QUESTION, AUDIO, or TRANSCRIPT. SCREEN is supporting context and must not override an unrelated spoken or typed request.'
    }`
  }
  if (screenLed) {
    fullSystem += `\n\n---\n${SCREEN_QUESTION_RULES}`
  }
  if (hasAskImages) {
    fullSystem += `\n\n---\n${SCREEN_DIRECT_VISION_INSTRUCTION}`
  }
  if (isAutoSpeechAsk) {
    fullSystem += `\n\n---\n${AUTO_SPEECH_TRANSCRIPT_RULES}`
    if (routeDecision?.stripEmbeddedProfile && routeDecision?.plan?.answerType === 'technical_concept_answer') {
      fullSystem += '\n\n---\nThis question does not ask about the candidate\'s own experience. Answer it from general knowledge. Do not invent an employer, job, project, or "in my last role" story.'
    }
  }
  if (structured || String(audioCombined || '').trim()) {
    fullSystem += `\n\n---\n${TRANSCRIPT_ERROR_NOTE}`
  }

  const priorCodingFormat = conversationMemory.getLastCodingTurn(conversationSessionId)?.codingFormat
  const inheritedScript = inheritInlineScript(codingPromptQ, priorCodingFormat)
  let codingSignals = promotedScreenCodingTurn
    ? screenPromotedCodingSignals(codingPromptQ)
    : resolveCodingPromptSignals({
        question: codingPromptQ,
        answerType: followUp?.resolvedAnswerType || routeDecision?.plan?.answerType,
        priorCodingTurnExists: followUpOwnsTurn || !!priorCodingFormat,
        explicitFormat: followUp?.explicitCodingContract || inheritedScript || null,
        surroundingText: _askMeta?.screenText,
      })
  if (promotedScreenCodingTurn) {
    effectiveAnswerContract = 'coding_answer'
  }
  const interviewSuffixOpts = {
    answerContract: effectiveAnswerContract,
    forceCodingContract: effectiveAnswerContract === 'coding_answer',
  }
  fullSystem = `${fullSystem}\n\n---\n${getInterviewAnswerSuffixFromStore(store, interviewSuffixOpts)}`
  const appliedCodingFormat = followUp?.explicitCodingContract || codingSignals.codingFormat || inheritedScript || null
  if (
    followUpOwnsTurn &&
    (followUp?.kind === 'coding' || effectiveAnswerContract === 'coding_answer' || codingSignals.codingTask)
  ) {
    const explicitFmt = appliedCodingFormat
    const shape = explicitFmt ? null : codingSignals.codingShape || 'solve'
    fullSystem = `${fullSystem}\n\n---\n${buildCodingContractPrompt(explicitFmt, {
      codingShape: shape || 'solve',
    })}`
  } else if (effectiveAnswerContract === 'coding_answer' && codingSignals.codingTask) {
    fullSystem = `${fullSystem}\n\n---\n${buildCodingContractPrompt(appliedCodingFormat, {
      codingShape: codingSignals.codingShape || 'solve',
    })}`
  }
  if (promotedScreenCodingTurn && isRepeatPressAsk(codingPromptQ, codingSignals.codingShape)) {
    fullSystem += `\n\n---\n## REPEAT PRESS
The user triggered this action with a coding problem on screen and NO new question. That is a request for the COMPLETE solution to the on-screen problem, in the shape the coding contract asks for, even if a previous answer in this conversation already covered it, and even if this looks like a follow-up. Never respond with commentary on, agreement with, or a summary of an earlier answer. Produce the answer as if asked for the first time.`
  }

  const transcript = String(audioCombined).trim()
  const hasActionableText = /[a-z0-9]/i.test(
    `${userQ}\n${structuredActiveQuestion}\n${transcript}`,
  )
  // Nothing to answer: no typed question, no heard speech, no image, no recalled meeting, no skill. The renderer's
  // structured prompt is never empty (it carries "## TASK Analyze the attached screenshot…" or "No context
  // available."), so the model must not be called here: with only the mode prompt it invents a typical interview
  // problem (the "first non-repeating character" answers) and presents it as the answer.
  const hasPastMeeting = !!String(_askMeta?.pastMeetingContext || '').trim()
  const hasSkill = !!(_askMeta?.skillSlug || String(_askMeta?.skillBlock || '').trim())
  if (!visionB64 && !phoneVisionB64 && !hasActionableText && !hasPastMeeting && !hasSkill) {
    askRequestState.clearIfCurrent(askSource, abortController)
    askRequestState.clearPendingVision()
    console.log(`[ask] nothing to answer (no question, transcript or screenshot) — model not called (source=${_askMeta?.source || 'n/a'})`)
    sendToAiEventTarget(
      'ai-error',
      askedForScreen && !wantVision
        ? 'Screen analysis is unavailable because the selected provider/model does not support vision.'
        : askedForScreen
          ? 'Nothing to analyse yet. Capture a screenshot first (Ctrl+H), or speak or type your question.'
          : 'Nothing to answer yet. Nothing was heard or typed.',
    )
    sendToAiEventTarget('ai-thinking', false)
    return { ok: false }
  }
  // Block if there's truly nothing to respond to (no speech, typed question, or structured context).
  // Vision screenshots are handled separately via visionB64 — they don't need text input.
  if (!transcript && !userQ && !structured && !visionB64) {
    askRequestState.clearIfCurrent(askSource, abortController)
    askRequestState.clearPendingVision()
    sendToAiEventTarget('ai-no-output')
    sendToAiEventTarget('ai-thinking', false)
    return { ok: false }
  }

  const pf = _askMeta?.promptSummary && typeof _askMeta.promptSummary === 'object' ? _askMeta.promptSummary : {}
  const hasTypedFromOverlay = !!pf.hasTypedQuestion
  const hasSpeechFromOverlay = !!pf.hasSpeechContext
  const hasScreenFromOverlay = !!pf.hasScreen

  let userTurnText
  let hasAudio
  let hasQuestion
  if (structured) {
    userTurnText = structured
    hasAudio = !!transcript || hasSpeechFromOverlay
    hasQuestion = !!userQ || hasTypedFromOverlay || hasSpeechFromOverlay || hasScreenFromOverlay
  } else {
    const contextParts = []
    if (audioCombined) contextParts.push(`## AUDIO\n${audioCombined}`)
    hasAudio = !!transcript
    hasQuestion = !!userQ
    if (hasQuestion) {
      contextParts.push(`## QUESTION\n${userQ}`)
    } else if (visionB64) {
      // Screen-only turn (no speech, no typed question): instruct the LLM to analyse the screenshot directly.
      contextParts.push('## TASK\nAnalyze the attached screenshot. Answer only a question, task, or message that is actually visible. If none is visible, reply with one sentence that there is nothing to answer. Do not invent one.')
    } else {
      contextParts.push('## TASK\nRespond based on the audio transcript above.')
    }
    userTurnText = contextParts.join('\n\n')
  }
  // A resolved follow-up goes to the model together with the exact exchange it refers to.
  // A resolved follow-up (typed or spoken) goes to the model as the exact exchange it refers to plus the follow-up.
  if (followUp?.contextBlock) {
    userTurnText = followUp.contextBlock
    if (followUp.kind === 'coding' && followUp.turn) {
      const snap = codingConversationState.get(conversationSessionId)
      const problem = snap?.currentProblem || followUp.turn.userMessage
      const followLine = followUp.resolvedQuestion || followUp.currentQuestion
      userTurnText = userTurnText.replace(
        `## CURRENT FOLLOW-UP\n${followLine}`,
        `## CURRENT FOLLOW-UP\n${withActiveCodingProblem(followLine, problem)}`,
      )
    }
  }
  if (!String(userTurnText).includes('<answered_questions>')) {
    const memoryBlock = formatAnsweredQuestionsBlock(
      _askMeta?.answeredQuestions,
      store.get('transcriptDurationSeconds'),
    )
    if (memoryBlock) userTurnText = `${userTurnText}\n\n${memoryBlock}`
  }
  // Last-user reminder — helps OpenRouter/OpenAI/Anthropic/etc. honor General answer settings
  // the same way NVIDIA Nemotron tends to (shared for every chat provider).
  userTurnText = `${userTurnText}\n\n${getAnswerOutputRulesReminderFromStore(store, interviewSuffixOpts)}`

  const content = [{ type: 'text', text: userTurnText }]
  if (visionB64) {
    content.unshift({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${visionB64}` } })
  }
  for (const extra of queuedVisionB64List) {
    if (!extra || extra === visionB64) continue
    content.unshift({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${extra}` } })
  }
  if (phoneVisionB64) {
    content.push({
      type: 'image_url',
      image_url: { url: `data:image/png;base64,${phoneVisionB64}` },
    })
  }

  const hasVision = !!visionB64 || queuedVisionB64List.length > 0
  const includeScreen = !!(hasVision || (structured && hasScreenFromOverlay))
  const displayAskSource = deriveDisplayAskSource({
    hasQuestion,
    hasAudio,
    includeScreen,
    hasVision,
  })
  const MAX_TRANSCRIPT_ECHO = 8000
  const transcriptEchoParsed =
    hasAudio && audioCombined
      ? (() => {
          const t = String(audioCombined).trim()
          if (!t) return null
          const clipped =
            t.length > MAX_TRANSCRIPT_ECHO ? `${t.slice(0, MAX_TRANSCRIPT_ECHO)}\n\n… (truncated)` : t
          return parseTranscriptEchoForDisplay(clipped)
        })()
      : null
  const transcriptEcho = transcriptEchoParsed?.question?.trim() || null
  const transcriptEchoContext = transcriptEchoParsed?.context?.trim() || null

  const screenContextForUi =
    typeof _askMeta?.screenContext === 'string' && _askMeta.screenContext.trim()
      ? _askMeta.screenContext.trim()
      : null

  const sourceBadges = buildAnswerSourceBadges({
    routeDecision,
    hasVision,
    hasPastMeeting: !!(
      _askMeta?.pastMeetingContext && String(_askMeta.pastMeetingContext).trim()
    ),
    hasSkill: !!(skillBlock && String(skillBlock).trim()),
    hasTranscript: hasAudio,
    followUp: followUpOwnsTurn,
  })
  let usagePreviews = []
  if (
    typeof capturedVision?.directPreview === 'string' &&
    capturedVision.directPreview.startsWith('data:image')
  ) {
    usagePreviews = [capturedVision.directPreview]
  } else if (hasVision && Array.isArray(capturedVision?.paths) && capturedVision.paths.length) {
    try {
      usagePreviews = await makeUsagePreviews(capturedVision.paths)
    } catch (e) {
      console.warn('[usage-previews] failed:', e?.message || e)
    }
    if (!usagePreviews.length) {
      for (const p of capturedVision.paths.slice(0, 4)) {
        try {
          const preview = await screenshotQueue.getBase64Preview(p)
          if (preview && preview.startsWith('data:image')) usagePreviews.push(preview)
        } catch (_) {}
      }
    }
  }
  sendToAiEventTarget('ai-start', {
    askSource: displayAskSource,
    transcriptEcho,
    transcriptEchoContext,
    screenContext: screenContextForUi,
    sourceBadges,
    usagePreviews,
  })
  llmResponseInFlight = true

  // Mirrors main's own transcript-clear decision so the overlay consumes its
  // rolling speech only when main also cleared its copy (keeps both sides in sync).
  let askCompleted = false
  try {
    const messages = [{ role: 'system', content: fullSystem }, { role: 'user', content: content.length === 1 ? content[0].text : content }]
    const userContent = messages[1].content
    const prompt =
      typeof userContent === 'string'
        ? userContent
        : Array.isArray(userContent)
          ? userContent.filter((p) => p && p.type === 'text').map((p) => p.text || '').join('\n\n')
          : ''
    let fullText = ''
    let firstTokenAt = 0
    const reasoningFilter = new StreamingReasoningFilter()
    const tokenBatcher = createAiTokenBatcher((chunk) => sendToAiEventTarget('ai-token', chunk))
    // The Groq on-demand tier allows 8K TPM for Qwen 3.6. Screenshot and
    // prompt input commonly consume 3–4K tokens. A bounded output also avoids
    // reserving unnecessary TPM and keeps the overlay answer useful quickly.
    const answerLength = normalizeAnswerLength(store.get('answerLength'))
    // Answer length setting applies to ALL chat providers (prompt depth + completion budget).
    // Coding budget only when the routed answer contract is coding_answer — technical
    // explanations (e.g. "explain Transformers") keep Short/Medium/Long word budgets.
    // Explicit follow-up format contracts (complexity_only / code_only / …) use a tight budget.
    const contractMaxTokens = maxTokensForCodingContract(followUp?.explicitCodingContract)
    const maxTokens =
      contractMaxTokens != null
        ? contractMaxTokens
        : maxTokensForAnswerLength(answerLength, {
            coding: effectiveAnswerContract === 'coding_answer',
          })
    // Same-provider NVIDIA multimodal chain (bench-ranked). Chat no longer depends on Groq.
    // When the screen itself is the question (screenshot with no typed or spoken question, or a coding ask
    // with a screenshot) the capable thinking models answer first; see pickNvidiaAskModel for why. Ordinary
    // asks, and any model the user picked in Settings, are unchanged.
    const screenOnlyAsk =
      (!!visionB64 || !!phoneVisionB64) && !userQ && !hasTypedFromOverlay && !hasSpeechFromOverlay && !transcript
    const nvidiaPick =
      provider === 'nvidia'
        ? pickNvidiaAskModel({
            model,
            hasScreenImage: !!visionB64 || !!phoneVisionB64,
            screenOnly: screenOnlyAsk,
            contract: effectiveAnswerContract,
          })
        : null
    let askModel = nvidiaPick ? nvidiaPick.model : model
    const hasOverlaySpeechContext = hasSpeechFromOverlay || !!String(transcript || '').trim()
    // Follow-ups and speech-led asks should not wait on a reasoning primary (live: 4–25 s to first token).
    if (
      provider === 'nvidia' &&
      isReasoningNvidiaModel(askModel) &&
      (followUpOwnsTurn || hasOverlaySpeechContext)
    ) {
      askModel = DEFAULT_NVIDIA_CHAT_MODEL
    }
    // Screenshot-only asks (H then Enter): fast VL first even if Settings saved a reasoning model.
    if (
      provider === 'nvidia' &&
      isReasoningNvidiaModel(askModel) &&
      screenOnlyAsk &&
      (visionB64 || phoneVisionB64) &&
      !hasOverlaySpeechContext &&
      !userQ
    ) {
      askModel = DEFAULT_NVIDIA_CHAT_MODEL
    }
    // Coding + screenshot still screen-led, but must not block on a user-selected reasoning primary.
    if (
      provider === 'nvidia' &&
      isReasoningNvidiaModel(askModel) &&
      nvidiaPick?.screenModel &&
      (visionB64 || phoneVisionB64) &&
      effectiveAnswerContract === 'coding_answer'
    ) {
      askModel = DEFAULT_NVIDIA_CHAT_MODEL
    }
    const NVIDIA_FALLBACK_MODELS = nvidiaPick ? nvidiaPick.fallbacks : nvidiaFallbackModelsFor(model)
    const nvidiaKey = String(store.get(providers.getApiKeyField('nvidia')) || '').trim()
    const groqKey = String(store.get(providers.getApiKeyField('groq')) || '').trim()
    // Text-only follow-ups must not wait out a VL/reasoning fallback chain (live: 20s+ then 120B VL).
    const hasVisionPayload = !!(visionB64 || phoneVisionB64)
    const nvFallbacks =
      followUpOwnsTurn || !nvidiaKey || provider !== 'nvidia'
        ? []
        : NVIDIA_FALLBACK_MODELS
            .filter((id) => id !== askModel && isMultimodalChatModel('nvidia', id))
            .filter((id) => !(hasVisionPayload && isReasoningNvidiaModel(id)))
            .map((id) => ({
              provider: 'nvidia',
              apiKey: nvidiaKey,
              model: id,
              maxTokens,
            }))
    // Groq Qwen 3.8 is multimodal, so it can cover text or a screenshot if NVIDIA fails.
    // Keep Groq as a fast text escape hatch for follow-ups (no VL wait).
    const groqFallback =
      provider === 'nvidia' && groqKey
        ? [{ provider: 'groq', apiKey: groqKey, model: DEFAULT_GROQ_CHAT_MODEL, maxTokens }]
        : []
    // Opt-in second provider (Settings → AI Providers → Fallback provider): works for any primary
    // provider and for screenshot asks when the fallback supports vision. Appended last.
    const userFallback = buildFallbackAttempt({
      primaryProvider: provider,
      fallbackProvider: store.get('chatFallbackProvider'),
      getStore,
      hasVision: !!visionB64 || !!phoneVisionB64,
      maxTokens,
    })
    const fallbacks = dedupeAttempts([
      ...nvFallbacks,
      ...groqFallback,
      ...(userFallback ? [userFallback] : []),
    ])
    let activeStreamProvider = provider
    let streamFinishMeta = null
    const requestStartedAt = Date.now()
    console.log(
      `[ai-perf] provider=${provider} model=${askModel}${nvidiaPick?.screenModel ? ' (screen-led)' : ''} capture=${captureFinishedAt - askStartedAt}ms context=${contextFinishedAt - captureFinishedAt}ms preflight=${requestStartedAt - askStartedAt}ms imageKB=${visionB64 ? Math.round(visionB64.length * 0.75 / 1024) : 0}`,
    )
    perfMarks.mark('ask-capture', captureFinishedAt - askStartedAt)
    perfMarks.mark('ask-context', contextFinishedAt - captureFinishedAt)
    perfMarks.mark('ask-preflight', requestStartedAt - askStartedAt)
    for await (const token of getAiClient().streamChat(
      provider,
      apiKey,
      {
        messages,
        model: askModel,
        maxTokens,
        signal: abortController.signal,
        userQuestion: userQ || retrievalQuery,
        fallbacks,
        // A reasoning-class primary (screen-led ask, or picked in Settings) thinks for several seconds before
        // its first visible token; the 3.5 s cut-off would abort it on every ask and silently hand over.
        // Follow-ups are text-only and should fail over quickly to Groq instead of waiting out a 20s think.
        firstTokenTimeoutMs:
          followUpOwnsTurn
            ? 4000
            : provider === 'nvidia' && isReasoningNvidiaModel(askModel)
              ? 20000
              : 3500,
        onAttempt: (metadata) => {
          activeStreamProvider = metadata.provider
          if (metadata.fallbackUsed) {
            console.warn(`[chat-fallback] using ${metadata.provider}/${metadata.model}`)
          }
        },
        onFinish: (metadata) => {
          streamFinishMeta = metadata
        },
      },
      getStore,
    )) {
      if (abortController.signal.aborted) break
      if (!firstTokenAt) {
        firstTokenAt = Date.now()
        console.log(
          `[ai-perf] first-token=${firstTokenAt - askStartedAt}ms provider-wait=${firstTokenAt - requestStartedAt}ms active-provider=${activeStreamProvider}`,
        )
      }
      // A reasoning model may stream its chain of thought inline (<think>…</think>) before the answer: the panel
      // shows the answer only (Natively's StreamingReasoningFilter).
      const visible = reasoningFilter.feed(token)
      if (visible) {
        fullText += visible
        tokenBatcher.push(visible)
      }
    }
    const reasoningTail = reasoningFilter.finish()
    if (reasoningTail && !abortController.signal.aborted) {
      fullText += reasoningTail
      tokenBatcher.push(reasoningTail)
    }
    tokenBatcher.flush()
    if (firstTokenAt) {
      console.log(
        `[ai-perf] complete=${Date.now() - askStartedAt}ms generation=${Date.now() - firstTokenAt}ms provider=${streamFinishMeta?.provider || activeStreamProvider} fallback=${streamFinishMeta?.fallbackUsed === true}`,
      )
    }
    if (!abortController.signal.aborted) {
      askCompleted = true
      lastResponse = fullText
      try {
        recordAskUsage(store, {
          provider: streamFinishMeta?.provider || activeStreamProvider || provider,
          model: streamFinishMeta?.model || askModel,
          hasVision,
        })
      } catch {}
      // Remember this exchange (RAM only) so a follow-up can refer to it. Empty or refusal-like replies are not kept.
      if (!looksLikeNonAnswer(fullText)) {
        const looksCoding =
          promotedScreenCodingTurn ||
          routeDecision?.plan?.answerType === 'coding_question_answer' ||
          followUp?.kind === 'coding' ||
          followUp?.forbidProfileContext === true ||
          looksLikeCodingAnswer(fullText)
        conversationMemory.record({
          sessionId: conversationSessionId,
          userMessage: followUp?.turn
            ? `${followUp.turn.userMessage} (follow-up: ${followUpText})`
            : screenLed
              ? describeScreenTurnQuestion(currentQuestion || userQ, fullText)
              : currentQuestion || userQ || 'Assist',
          assistantAnswer: fullText,
          mode: effectiveAnswerContract || '',
          answerType: followUp?.resolvedAnswerType || routeDecision?.plan?.answerType || '',
          looksLikeCodingAnswer: looksCoding,
          codingFormat: appliedCodingFormat || undefined,
          timestamp: Date.now(),
          contextSourcesUsed: contextSourcesFromRoute(routeDecision),
        })
        if (looksCoding) {
          codingConversationState.recordCodingTurn(conversationSessionId, {
            userMessage: currentQuestion || userQ || followUpText,
            assistantAnswer: fullText,
            isContinuation: followUpOwnsTurn,
            explicitContract: followUp?.explicitCodingContract,
            timestamp: Date.now(),
          })
        }
      }
      // Align with 2026.11.01.03.01: watermarked turns drop only speech through the Ask
      // snapshot; screen-only / preserveTranscript turns keep later speech for the next Ask.
      if (_askMeta?.preserveTranscript === true) {
        // This turn did not include transcript context (e.g. screen-only), so later speech stays.
      } else if (Number.isFinite(Number(_askMeta?.transcriptWatermarkAt))) {
        sessionMemory.clearTranscriptThrough(Number(_askMeta.transcriptWatermarkAt))
      } else {
        sessionMemory.clearTranscript()
      }
      screenshotQueue.clearQueue().catch(() => {})
      sendToOverlay('screenshot:queue-cleared')
      if (fullText.trim()) {
        const qLabel =
          userQ ||
          transcriptEcho ||
          (structured ? 'Assist (session context)' : hasVision ? 'Assist (screen)' : 'Assist')
        sessionRecorder.recordExchange(qLabel, fullText)
      }
    }
  } catch (err) {
    if (err.name === 'AbortError' || abortController.signal.aborted) sendToAiEventTarget('ai-aborted')
    else sendToAiEventTarget('ai-error', formatUserFacingChatError(err))
  } finally {
    llmResponseInFlight = false
    askRequestState.clearIfCurrent(askSource, abortController)
    sendToAiEventTarget('ai-thinking', false)
    try {
      if (_askMeta?.auto === true && askCompleted) {
        const answered = String(_askMeta?.detectedQuestion || userQuestion || '').trim()
        if (answered) simpleAutoAnswer.markAnswered(answered)
      }
      simpleAutoAnswer.onEngineIdle()
    } catch (_) {
      /* Auto Answer idle wake is best-effort */
    }
  }
  return { ok: askCompleted }
}

function sendToOverlay(channel, ...args) {
  if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.webContents.send(channel, ...args)
}

function sendToGlobalChat(channel, ...args) {
  if (globalChatWindow && !globalChatWindow.isDestroyed()) globalChatWindow.webContents.send(channel, ...args)
}

function sendToAiEventTarget(channel, ...args) {
  if (aiEventTarget === 'global_chat') sendToGlobalChat(channel, ...args)
  else sendToOverlay(channel, ...args)
  phoneLink.handleDesktopEvent(channel, ...args)
}

/**
 * Coalesce LLM tokens before IPC — first token flushes immediately so time-to-first-paint
 * stays fast; subsequent tokens batch ~2 frames / 384 chars to cut main↔renderer churn
 * without making the stream feel laggy.
 */
function createAiTokenBatcher(sendToken, { maxDelayMs = 32, maxChars = 384 } = {}) {
  let buf = ''
  let timer = null
  let firstToken = true

  const flush = () => {
    if (timer != null) {
      clearTimeout(timer)
      timer = null
    }
    if (!buf) return
    sendToken(buf)
    buf = ''
    firstToken = false
  }

  return {
    push(token) {
      const t = token == null ? '' : String(token)
      if (!t) return
      buf += t
      if (firstToken) {
        flush()
        return
      }
      if (buf.length >= maxChars) {
        flush()
        return
      }
      if (timer == null) {
        timer = setTimeout(flush, maxDelayMs)
      }
    },
    flush,
    reset() {
      flush()
      firstToken = true
    },
  }
}

/** InterviewMan helper blue only — multi-accent picker removed. */
const UI_ACCENT_THEME_IDS = new Set(['im', 'blue'])
function isValidUiAccentThemeId(id) {
  return typeof id === 'string' && UI_ACCENT_THEME_IDS.has(id)
}
function normalizeStoredUiAccentTheme(_id) {
  return 'im'
}

function sendToSettingsWindow(channel, ...args) {
  if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.webContents.send(channel, ...args)
}

function sendToLauncher(channel, ...args) {
  if (launcherWindow && !launcherWindow.isDestroyed()) launcherWindow.webContents.send(channel, ...args)
}

function broadcastVerboseLogging(enabled) {
  const v = !!enabled
  for (const w of [overlayWindow, settingsWindow, consentWindow, onboardingWindow]) {
    try {
      if (w && !w.isDestroyed()) w.webContents.send('verbose-logging-changed', v)
    } catch (_) {}
  }
}

function applyVerboseDebugLoggingSetting(enabled) {
  // Developer-only: release builds always resolve to false (see lib/debugLog.js).
  const v = !!enabled && debugLog.isDebugLoggingAllowed()
  store.set('verboseDebugLogging', v)
  debugLog.setVerboseDebugLogging(v)
  broadcastVerboseLogging(v)
  if (v) {
    sendToSettingsWindow('settings-toast', {
      tone: 'info',
      message: 'Verbose debug logging enabled',
      detail: debugLog.getLogPath(),
      durationMs: 8000,
    })
  }
}

function toggleMousePassthrough() {
  const next = !(store.get('overlayMousePassthroughEnabled') === true)
  store.set('overlayMousePassthroughEnabled', next)
  syncOverlayMouseCapture()
  // An open Settings window would otherwise keep showing the old state of this toggle.
  sendToSettingsWindow('overlay-display-update', { overlayMousePassthroughEnabled: next })
}

function setupHotkeys() {
  hotkeys.register('toggleOverlay', toggleOverlay)
  hotkeys.register('hideOverlay', hideOverlay)
  // Ctrl+Enter = process queue / ask (no live capture). Pair with Ctrl+H.
  hotkeys.register('askAI', () => {
    if (!isSessionActive()) return
    askRequestState.clearPendingVision()
    sendToOverlay('trigger-ask-ai')
  })
  // Ctrl+Shift+Enter = capture the full screen and pass it straight into the ask.
  // It does not join the Ctrl+H queue and does not show "N screenshots attached".
  hotkeys.register('askAINoScreen', async () => {
    if (!isSessionActive()) return
    // Same capture session as Ctrl+H / Ctrl+Shift+H: one at a time, side windows out of the picture.
    const session = await withCaptureSession(async () => {
      askRequestState.clearPendingVision()
      try {
        sendScreenshotCapturePhase('capturing')
        let shot
        await withOverlayExcludedFromScreenCapture(async () => {
          shot = await screenshotQueue.captureDirectAskFrame()
        })
        if (!shot?.visionB64) throw new Error('Screenshot failed')
        askRequestState.setPendingVision(shot.visionB64, shot.preview)
        return true
      } catch (e) {
        console.warn('[capture-full-and-ask] failed:', e?.message || e)
        sendToOverlay('screenshot:error', { error: e?.message || 'Screenshot failed' })
        askRequestState.clearPendingVision()
        return false
      } finally {
        sendScreenshotCapturePhase('idle')
      }
    })
    if (session.busy || !session.value) return
    sendToOverlay('trigger-ask-ai', { directCapture: true })
  })
  hotkeys.register('followUp', () => {
    if (!isSessionActive()) return
    sendToOverlay('trigger-follow-up')
  })
  hotkeys.register('clearChat', () => {
    sendToOverlay('clear-conversation')
    lastResponse = ''
    conversationMemory.clearSession('overlay')
  })
  hotkeys.register('toggleSession', () => (sessionActive ? stopSession() : requestSessionStart()))
  hotkeys.register('moveUp', () => moveOverlay(0, -40))
  hotkeys.register('moveDown', () => moveOverlay(0, 40))
  hotkeys.register('moveLeft', () => moveOverlay(-40, 0))
  hotkeys.register('moveRight', () => moveOverlay(40, 0))
  hotkeys.register('scrollUp', () => {
    if (!overlayVisible) return
    sendToOverlay('scroll', -1)
  })
  hotkeys.register('scrollDown', () => {
    if (!overlayVisible) return
    sendToOverlay('scroll', 1)
  })
  hotkeys.register('scrollCodeLeft', () => {
    if (!overlayVisible) return
    sendToOverlay('scroll-code', -1)
  })
  hotkeys.register('scrollCodeRight', () => {
    if (!overlayVisible) return
    sendToOverlay('scroll-code', 1)
  })
  hotkeys.register('settings', createSettingsWindow)
  hotkeys.register('copyResponse', () => { if (lastResponse) clipboard.writeText(lastResponse) })
  hotkeys.register('focusOverlayInput', () => {
    if (!isSessionActive()) return
    showOverlay()
    sendToOverlay('overlay:focus-input')
  })
  hotkeys.register('toggleMousePassthrough', toggleMousePassthrough)
  hotkeys.register('captureScreenshot', async () => {
    if (!isSessionActive()) return
    try {
      const filePath = await captureFullScreenToQueue()
      if (!filePath) return // a capture was already running
      await emitScreenshotQueuedToOverlay(filePath, {
        selective: false,
        source: screenshotQueue.pathSource(filePath),
      })
      console.log('[captureScreenshot] queued:', filePath)
    } catch (e) {
      console.warn('[captureScreenshot] failed:', e?.message || e)
      sendToOverlay('screenshot:error', { error: e?.message || 'Screenshot failed' })
    }
  })
  hotkeys.register('captureSelectiveScreenshot', async () => {
    if (!isSessionActive()) return
    try {
      const filePath = await captureSelectiveRegionToQueue()
      if (!filePath) return
      await emitScreenshotQueuedToOverlay(filePath, {
        selective: path.basename(filePath).startsWith('selective-'),
      })
      console.log('[captureSelectiveScreenshot] queued:', filePath)
    } catch (e) {
      const msg = e?.message || String(e)
      if (/cancel/i.test(msg)) {
        console.log('[captureSelectiveScreenshot] cancelled')
        return
      }
      console.warn('[captureSelectiveScreenshot] failed:', msg)
      sendToOverlay('screenshot:error', { error: msg || 'Selective screenshot failed' })
    }
  })
  hotkeys.registerAll()
}

/** Packaged: extraResources/legal; dev: repo legal/. */
function getLegalDocumentPath(which) {
  const files = { terms: 'terms.txt', privacy: 'privacy.txt', license: 'license.txt' }
  const name = files[which]
  if (!name) return null
  const bases = app.isPackaged
    ? [path.join(process.resourcesPath, 'legal')]
    : [path.join(__dirname, '..', 'legal')]
  for (const base of bases) {
    const full = path.join(base, name)
    if (fs.existsSync(full)) return full
  }
  return null
}

function setupIPC() {
  ipcMain.on('shadowassist-stream-flush', (e) => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    if (e.sender !== overlayWindow.webContents) return
  })
  ipcMain.on('shadowassist-stream-ended', (e) => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    if (e.sender !== overlayWindow.webContents) return
  })

  ipcMain.handle('legal:open', async (_, which) => {
    const p = getLegalDocumentPath(which)
    if (!p) return { ok: false, error: 'File not found' }
    const err = await shell.openPath(p)
    return err ? { ok: false, error: err } : { ok: true }
  })

  ipcMain.handle('protection:set', (_, enabled) => {
    return setStealthProtectionMode(enabled)
  })
  ipcMain.handle('protection:get', () => !!store.get('stealth_mode'))
  ipcMain.handle('overlay:set-ignore-mouse-events', (event, ignore, options) => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    if (event.sender !== overlayWindow.webContents) return
    if (!overlayVisible) return
    if (store.get('overlayMousePassthroughEnabled') !== true) {
      overlayWindow.setIgnoreMouseEvents(false)
      overlayMouseCaptureApplied = 'capture'
      return
    }
    if (ignore) {
      const forward = options && typeof options === 'object' ? options : { forward: true }
      overlayWindow.setIgnoreMouseEvents(true, forward)
      overlayMouseCaptureApplied = 'forward'
      return
    }
    overlayWindow.setIgnoreMouseEvents(false)
    overlayMouseCaptureApplied = 'capture'
  })
  ipcMain.on('overlay:update-hit-regions', (event, regions) => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    if (event.sender !== overlayWindow.webContents) return
    overlayHitRegions = Array.isArray(regions)
      ? regions.filter(
          (r) =>
            r &&
            Number.isFinite(r.x) &&
            Number.isFinite(r.y) &&
            Number.isFinite(r.width) &&
            Number.isFinite(r.height) &&
            r.width > 0 &&
            r.height > 0,
        )
      : []
    perfMarks.count('overlay-hit-regions', `n=${overlayHitRegions.length}`)
    if (store.get('overlayMousePassthroughEnabled') !== true) {
      syncOverlayBoundedCaptureFromCursor()
    }
  })
  ipcMain.handle('overlay:set-capture-mode', (event, capture) => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    if (event.sender !== overlayWindow.webContents) return
    if (!overlayVisible) return
    syncOverlayBoundedCaptureFromCursor()
  })
  ipcMain.handle('get-app-info', () => ({
    name: getBrandName(),
    version: app.getVersion(),
    productName: getBrandName(),
  }))
  ipcMain.handle('app:check-for-updates', async () => {
    if (!app.isPackaged) {
      return {
        ok: false,
        dev: true,
        message: 'Updates are checked automatically in installed builds. Dev runs use your local checkout.',
      }
    }
    try {
      const { autoUpdater } = require('electron-updater')
      await autoUpdater.checkForUpdates()
      return { ok: true, message: 'Checking for updates…' }
    } catch (e) {
      return { ok: false, message: e?.message || String(e) }
    }
  })
  // ── Dynamic branding ──────────────────────────────────────────────────
  ipcMain.on('branding:get-sync', (event) => {
    event.returnValue = getBrandingSnapshot()
  })
  ipcMain.handle('branding:get', () => getBrandingSnapshot())
  ipcMain.handle('help:get-doc', () => {
    try {
      const { loadUserGuideMarkdown } = require('../lib/userGuideDoc')
      const guide = loadUserGuideMarkdown()
      if (guide) return guide
    } catch (_) {}
    const candidates = [
      path.join(__dirname, '..', 'HOW_IT_WORKS.md'),
      path.join(app.getAppPath(), 'HOW_IT_WORKS.md'),
    ]
    for (const p of candidates) {
      try {
        if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8')
      } catch (_) {}
    }
    return 'Documentation was not found in this build.'
  })
  // Log access is developer-only: release builds neither write a debug log nor expose its location.
  ipcMain.handle('logs:open-folder', async () => {
    if (!debugLog.isDebugLoggingAllowed()) return { ok: false, error: 'Debug logs are not available in this build.' }
    const dir = debugLog.getLogDir()
    await shell.openPath(dir)
    return { ok: true, path: dir }
  })
  ipcMain.handle('debug-log:get-path', () => (debugLog.isDebugLoggingAllowed() ? debugLog.getLogPath() : ''))
  ipcMain.handle('debug-log:open-file', async () => {
    if (!debugLog.isDebugLoggingAllowed()) return { ok: false, error: 'Debug logs are not available in this build.' }
    const p = debugLog.getLogPath()
    ensureDebugLogFileExists(p)
    await shell.openPath(p)
    return { ok: true, path: p }
  })
  ipcMain.on('debug-log:forward', (_e, level, message) => {
    debugLog.appendMessage(String(level || 'LOG'), String(message || ''))
  })
  ipcMain.handle('meeting-sessions:export', async (_, id) => {
    const session = meetingSessions.get(id)
    if (!session) return { ok: false, error: 'Session not found' }
    const md = sessionToMarkdown(session)
    const defaultName = `veilassist-session-${session.id || Date.now()}.md`
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: 'Export session recap',
      defaultPath: defaultName,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    })
    if (canceled || !filePath) return { ok: false, canceled: true }
    await fsPromises.writeFile(filePath, md, 'utf8')
    return { ok: true, path: filePath }
  })

  const windowFromSender = (e) => BrowserWindow.fromWebContents(e.sender)
  ipcMain.handle('window:minimize', (e) => {
    windowFromSender(e)?.minimize()
  })
  // Both return the real state afterwards, so the frame's icon never has to guess.
  ipcMain.handle('window:maximize-toggle', (e) => {
    const win = windowFromSender(e)
    if (!win) return false
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
    return win.isMaximized()
  })
  ipcMain.handle('window:is-maximized', (e) => !!windowFromSender(e)?.isMaximized())
  ipcMain.handle('window:close', (e) => {
    windowFromSender(e)?.close()
  })
  ipcMain.handle('consent:complete', (_, payload) => {
    const ok = payload && payload.c1 && payload.c2 && payload.c3 && payload.c4
    if (!ok) return { ok: false }
    const record = { version: CONSENT_VERSION, date: new Date().toISOString(), given: true }
    store.set('consentRecord', record)
    store.set('consent_v1', true)
    continueAfterConsent()
    if (consentWindow && !consentWindow.isDestroyed()) consentWindow.close()
    return { ok: true }
  })
  ipcMain.handle('consent:decline', () => {
    // Declining is already an explicit decision — no need to confirm quitting again.
    quitApplication({ skipConfirm: true })
    return true
  })
  ipcMain.handle('quit-confirm:ready', (e) => {
    if (!quitConfirmWindow || quitConfirmWindow.isDestroyed()) return false
    if (e.sender !== quitConfirmWindow.webContents) return false
    sendQuitConfirmPayload()
    return true
  })
  ipcMain.on('quit-confirm:decide', (e, confirmed) => {
    if (!quitConfirmWindow || quitConfirmWindow.isDestroyed()) return
    if (e.sender !== quitConfirmWindow.webContents) return
    const ok = confirmed === true
    settleQuitConfirm(ok)
    try {
      quitConfirmWindow.close()
    } catch (_) {}
  })
  ipcMain.handle('session-start-confirmed', () => {
    if (!sessionActive) startSession()
    return true
  })
  ipcMain.handle('path-basename', (_, p) => path.basename(String(p || '')))
  ipcMain.handle('clipboard-write-text', (_, text) => {
    clipboard.writeText(String(text ?? ''))
    return true
  })
  ipcMain.handle('retrieval:get-catalog', () => retrievalService.getCatalog())
  ipcMain.handle('retrieval:get-status', () => retrievalService.getStatus())
  // A payload may name one catalog model (download / test / remove a model without switching to it); the service
  // checks the id against its catalog, so a stray string can never reach the file system or the network.
  const retrievalStageOf = (payload) => (payload?.stage === 'reranker' ? 'reranker' : 'embedding')
  const retrievalModelOf = (payload) => (typeof payload?.model === 'string' && payload.model.length <= 200 ? payload.model : undefined)
  ipcMain.handle('retrieval:test', async (_, payload) => retrievalService.test(retrievalStageOf(payload), retrievalModelOf(payload)))
  ipcMain.handle('retrieval:prepare', (_, payload) => retrievalService.prepare(retrievalStageOf(payload), retrievalModelOf(payload)))
  ipcMain.handle('retrieval:remove-model', async (_, payload) => retrievalService.removeModel(retrievalStageOf(payload), retrievalModelOf(payload)))
  ipcMain.handle('retrieval:reindex', () => reindexRetrieval())
  ipcMain.handle('session-transcript-append', (_, segment, capturedAt) => {
    appendSessionTranscriptLine(segment, capturedAt)
    return true
  })
  ipcMain.handle('accept-mode-suggestion', (_, promptId) => {
    const id = String(promptId || '').slice(0, 64)
    if (!id) return { ok: false }
    const prompts = normalizePromptsList(store.get('contextPrompts') || [])
    if (!prompts.some((p) => p.id === id)) return { ok: false }
    store.set('activeContextPromptId', id)
    const hist = pushPromptHistory(store.get('contextPromptHistory') || [], id)
    store.set('contextPromptHistory', hist)
    const active = getActivePrompt(prompts, id)
    sendToOverlay('context-prompt-update', { activeContextPromptId: id, activeName: active?.name || '' })
    sendToSettingsWindow('context-prompt-update', { activeContextPromptId: id, activeName: active?.name || '' })
    sendToOverlay('mode-suggestion', null)
    return { ok: true, activeName: active?.name || '' }
  })
  ipcMain.handle('dismiss-mode-suggestion', (_, template) => {
    const t = String(template || '').slice(0, 64)
    if (t) modeSuggestionDismissedAt.set(t, Date.now())
    sendToOverlay('mode-suggestion', null)
    modeSuggestionSentThisSession = false
    return { ok: true }
  })
  ipcMain.handle('long-term-memory:clear', async () => {
    store.set('longTermMemory', [])
    return { ok: true, keyword: { ok: true } }
  })
  ipcMain.handle('vector-memory:clear', () => vectorMemory.clearAll())
  ipcMain.handle('vector-memory:stats', () => vectorMemory.stats())
  ipcMain.handle('memory:search-past-meetings', async (_, query) => {
    try {
      if (store.get('doNotSaveMeetingsEnabled') === true) return { hits: [] }
      if (store.get('globalMeetingSearchEnabled') === false) return { hits: [] }
      const q = String(query || '').trim()
      if (!q) return { hits: [] }
      const sessions = meetingSessions.list()
      const matches = searchMeetingSessions(sessions, q, { maxResults: 6 })
      return { hits: toPastMeetingSearchHits(matches, q) }
    } catch (e) {
      console.warn('[memory:search-past-meetings]', e?.message || e)
      return { hits: [], error: String(e?.message || e) }
    }
  })
  const profileParseModelMemo = createUnavailableModelMemo()

  /** Resume / mode-doc structuring — same 410/404 safety net as Ask + question detect. */
  async function completeProfileParseChat(messages, { maxTokens = 4096 } = {}) {
    const getStore = (key) => store.get(key)
    const provider = store.get('provider') || 'nvidia'
    const apiKey = store.get(providers.getApiKeyField(provider))
    if (!apiKey) throw new Error('Add an API key in Advance, then upload again.')
    const model = providers.getModelForProvider(provider, getStore)
    const nvidiaChain =
      provider === 'nvidia'
        ? nvidiaFastFallbackModelsFor(model)
            .filter((id) => id !== model)
            .map((id) => ({ provider: 'nvidia', apiKey, model: id }))
        : []
    const groqKey = String(store.get(providers.getApiKeyField('groq')) || '').trim()
    const userFallback = buildFallbackAttempt({
      primaryProvider: provider,
      fallbackProvider: store.get('chatFallbackProvider'),
      getStore,
    })
    const attempts = profileParseModelMemo.filter(
      dedupeAttempts([
        { provider, apiKey, model },
        ...nvidiaChain,
        ...(provider === 'nvidia' && groqKey
          ? [{ provider: 'groq', apiKey: groqKey, model: DEFAULT_GROQ_CHAT_MODEL }]
          : []),
        ...(userFallback ? [userFallback] : []),
      ]),
    )
    return completeWithFallback({
      attempts,
      firstAttemptTimeoutMs: 45_000,
      complete: (attempt, { signal }) =>
        getAiClient()
          .completeChat(
            attempt.provider,
            attempt.apiKey,
            { messages, model: attempt.model, maxTokens, signal },
            getStore,
          )
          .catch((err) => {
            if (profileParseModelMemo.mark(attempt, err)) {
              console.warn('[profile-parse] model unavailable, skipping for a while:', attempt.provider, attempt.model)
            }
            throw err
          }),
    })
  }

  ipcMain.handle('resume-profile:parse', async (_, payload) => {
    let text = String(payload?.text || '').trim().slice(0, 50000)
    let pdfBase64 = ''
    const pickedPath = String(payload?.filePath || '')
    if (pickedPath) {
      const abs = path.resolve(pickedPath)
      const pickedAt = dialogPickTimestamps.get(abs)
      if (!dialogPickedPaths.has(abs) || !pickedAt || Date.now() - pickedAt > 5 * 60 * 1000) {
        return { ok: false, error: 'File not selected via the picker' }
      }
      if (path.extname(abs).toLowerCase() === '.pdf') {
        const buf = fs.readFileSync(abs)
        if (!buf.length) {
          return { ok: false, error: 'No data could be extracted from the CV. Please ensure the file is readable.' }
        }
        // InterviewMan: "PDF only, max 10MB" for CV upload.
        if (buf.length > 10 * 1024 * 1024) {
          return { ok: false, error: 'PDF only, max 10MB. Please try a smaller PDF.' }
        }
        pdfBase64 = buf.toString('base64')
      }
      if (!text) {
        try {
          text = String(await parsePlaybookFile(abs) || '').trim().slice(0, 50000)
        } catch (e) {
          if (!pdfBase64) {
            return { ok: false, error: 'No data could be extracted from the CV. Please ensure the file is readable.' }
          }
        }
      }
    }
    if (!pdfBase64 && !text) return { ok: false, error: 'That file had no readable text.' }
    const provider = store.get('provider') || 'nvidia'
    const apiKey = store.get(providers.getApiKeyField(provider))
    if (!apiKey) return { ok: false, error: 'Add an API key in Advance, then upload the resume again.' }
    let profile = null
    try {
      const model = providers.getModelForProvider(provider, (key) => store.get(key))
      const baseURL = providers.resolveBaseURL(provider, (key) => store.get(key))
      if (pdfBase64 && cvFileUploadSupported(baseURL)) {
        try {
          profile = await requestParsedCv({
            baseURL,
            apiKey,
            model,
            pdfBase64,
          })
        } catch (e) {
          console.warn('[resume-profile] pdf upload rejected:', e?.status || 'network', e?.message || e)
          if (e?.code !== 'RESPONSES_UNSUPPORTED') throw e
          if (!text) throw new Error('No data could be extracted from the CV. Please ensure the file is readable.')
        }
      }
      if (!profile && pdfBase64 && usesNvidiaDocumentParse(baseURL)) {
        try {
          const visual = await extractResumeFromPdfPages({
            pdfBuffer: Buffer.from(pdfBase64, 'base64'),
            apiKey,
          })
          if (visual) text = visual
        } catch (e) {
          console.warn('[resume-profile] page parse rejected:', e?.message || e)
        }
      }
      // OpenAI-style /v1/responses text parse only — NVIDIA has no responses API (410/404).
      if (!profile && text && cvFileUploadSupported(baseURL)) {
        try {
          profile = await requestParsedCv({
            baseURL,
            apiKey,
            model,
            resumeText: text,
          })
        } catch (e) {
          console.warn('[resume-profile] text parse rejected:', e?.status || 'network', e?.message || e)
          if (e?.code !== 'RESPONSES_UNSUPPORTED') throw e
        }
      }
      if (!profile && text) {
        const raw = await completeProfileParseChat(buildResumeParseMessages(text), { maxTokens: 4096 })
        profile = parseResumeProfileResponse(raw)
      }
    } catch (e) {
      console.warn('[resume-profile] parse failed:', e?.message || e)
      return { ok: false, error: formatUserFacingChatError(e) || 'Failed to parse CV. Please try again.' }
    }
    if (!profile) return { ok: false, error: 'Could not extract any information from the CV' }
    const now = Date.now()
    profile = normalizeResumeProfile({
      ...profile,
      id: newResumeId(),
      sourceFileName: String(payload?.sourceName || '').slice(0, 200),
      createdAt: now,
      updatedAt: now,
    })
    const library = [profile, ...normalizeResumeLibrary(store.get('resumeLibrary'))].slice(0, 20)
    store.set('resumeLibrary', library)
    store.set('activeResumeId', profile.id)
    store.set('resumeProfile', profile)
    store.set('interviewTopic', topicFromResume(profile))
    profileContextCache.clear()
    return {
      ok: true,
      profile,
      library,
      activeResumeId: profile.id,
      topic: store.get('interviewTopic') || '',
    }
  })
  ipcMain.handle('mode-document:parse', async (_, payload) => {
    let text = String(payload?.text || '').trim().slice(0, 50000)
    let pdfBase64 = ''
    const kind = payload?.kind === 'general' ? 'general' : 'meeting'
    const pickedPath = String(payload?.filePath || '')
    if (pickedPath) {
      const abs = path.resolve(pickedPath)
      const pickedAt = dialogPickTimestamps.get(abs)
      if (!dialogPickedPaths.has(abs) || !pickedAt || Date.now() - pickedAt > 5 * 60 * 1000) {
        return { ok: false, error: 'File not selected via the picker' }
      }
      if (path.extname(abs).toLowerCase() === '.pdf') {
        try {
          const buf = fs.readFileSync(abs)
          if (buf.length && buf.length <= 10 * 1024 * 1024) pdfBase64 = buf.toString('base64')
        } catch {
          pdfBase64 = ''
        }
      }
      if (!text) {
        try {
          text = String(await parsePlaybookFile(abs) || '').trim().slice(0, 50000)
        } catch (e) {
          if (!pdfBase64) return { ok: false, error: 'That file had no readable text.' }
        }
      }
    }
    const provider = store.get('provider') || 'nvidia'
    const apiKey = store.get(providers.getApiKeyField(provider))
    if (!apiKey) return { ok: false, error: 'Add an API key in Advance, then upload the document again.' }
    const baseURL = providers.resolveBaseURL(provider, (key) => store.get(key))
    if ((!text || text.length < 40) && pdfBase64 && usesNvidiaDocumentParse(baseURL)) {
      try {
        const visual = await extractResumeFromPdfPages({
          pdfBuffer: Buffer.from(pdfBase64, 'base64'),
          apiKey,
        })
        if (visual) text = visual
      } catch (e) {
        console.warn('[mode-document] page parse rejected:', e?.message || e)
      }
    }
    if (!text) return { ok: false, error: 'That file had no readable text.' }
    let document = null
    try {
      const raw = await completeProfileParseChat(buildDocumentParseMessages(text), { maxTokens: 4096 })
      document = parseDocumentResponse(raw)
    } catch (e) {
      console.warn('[mode-document] parse failed:', e?.message || e)
      return { ok: false, error: formatUserFacingChatError(e) || 'Could not structure that document.' }
    }
    if (!document) return { ok: false, error: 'Could not structure that document.' }
    const now = Date.now()
    document = normalizeDocument({
      ...document,
      id: newContextId('doc'),
      sourceFileName: String(payload?.sourceName || '').slice(0, 200),
      createdAt: now,
      updatedAt: now,
    })
    if (kind === 'meeting') {
      const library = [document, ...normalizeDocumentLibrary(store.get('meetingDocuments'))].slice(0, 20)
      store.set('meetingDocuments', library)
      store.set('activeMeetingDocumentId', document.id)
      profileContextCache.clear()
      return { ok: true, document, documents: library, activeId: document.id }
    }
    const purposeId = String(payload?.purposeId || '')
    const purposes = normalizePurposeLibrary(store.get('generalPurposes'))
    const index = purposes.findIndex((purpose) => purpose.id === purposeId)
    if (index < 0) return { ok: false, error: 'Save a purpose first, then upload its document.' }
    const documents = [document, ...normalizeDocumentLibrary(purposes[index].documents)].slice(0, 20)
    purposes[index] = {
      ...purposes[index],
      documents,
      activeDocumentId: document.id,
      document,
      updatedAt: now,
    }
    store.set('generalPurposes', purposes)
    store.set('activeGeneralPurposeId', purposeId)
    profileContextCache.clear()
    return { ok: true, document, purposes, activeId: purposeId }
  })
  ipcMain.handle('meeting-sessions:list', () => meetingSessions.list())
  ipcMain.handle('meeting-sessions:get', (_, id) => meetingSessions.get(String(id || '')))
  ipcMain.handle('meeting-sessions:update-speakers', (_, id, labels) =>
    meetingSessions.updateSpeakerLabels(String(id || ''), labels || {}),
  )
  ipcMain.handle('meeting-sessions:follow-up-draft', async (_, id) => {
    const session = meetingSessions.get(String(id || ''))
    if (!session) return { ok: false, error: 'Session not found' }
    const result = await generateFollowUpDraft(session, { store, getAiClient })
    return { ok: true, ...result }
  })
  ipcMain.handle('meeting-sessions:ask', async (_, id, question) => {
    const session = meetingSessions.get(String(id || ''))
    if (!session) return { ok: false, error: 'Session not found' }
    return askAboutMeeting(session, question, { store, getAiClient })
  })
  ipcMain.handle('meeting-sessions:delete', (_, id) => meetingSessions.remove(id))
  ipcMain.handle('meeting-sessions:clear', () => meetingSessions.clearAll())
  ipcMain.handle('usage:get', () => getUsageStats(store))
  ipcMain.handle('usage:clear', () => clearUsageStats(store))
  ipcMain.handle('diagnostic-report:export', async () => {
    try {
      const { canceled, filePath } = await dialog.showSaveDialog({
        defaultPath: `veilassist_diagnostic_${new Date().toISOString().slice(0, 10)}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }],
      })
      if (canceled || !filePath) return { ok: false, canceled: true }
      const report = buildDiagnosticReport({
        getAll: () => store.getAll(),
        encryptedKeys: ENCRYPTED_KEYS,
        appVersion: app.getVersion(),
        platform: process.platform,
        arch: process.arch,
        electronVersion: process.versions.electron,
        usageStats: getUsageStats(store),
        meetingCount: meetingSessions.list().length,
        skillCount: skillsService.list().length,
      })
      await fsPromises.writeFile(filePath, JSON.stringify(report, null, 2), 'utf8')
      return { ok: true, path: filePath }
    } catch (e) {
      console.error('[diagnostic-report:export]', e?.message || e)
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcMain.handle('launcher:toggle-session', async () => {
    if (sessionActive) await stopSession()
    else requestSessionStart()
    return sessionActive
  })
  ipcMain.handle('launcher:open-settings', () => {
    createSettingsWindow()
    return true
  })
  ipcMain.handle('launcher:open-overlay', () => {
    showOverlay()
    return true
  })
  ipcMain.handle('global-chat:open', () => {
    createGlobalChatWindow()
    return true
  })
  ipcMain.handle('hindsight-local:status', () => ({
    running: localRecallServer.isRunning(),
    skipped: false,
    port: 8888,
  }))
  ipcMain.handle('phone-link:status', () => phoneLink.getStatus())
  ipcMain.handle('phone-link:regenerate-token', async () => {
    const token = phoneLink.regenerateToken()
    if (store.get('phoneLinkEnabled') === true) {
      await syncPhoneLinkAutoStart()
    }
    return { ok: true, token, ...phoneLink.getStatus() }
  })
  ipcMain.handle('phone-mirror:probe', () => phoneMirror.probe())
  ipcMain.handle('phone-mirror:list-devices', () => phoneMirror.listDevices())
  ipcMain.handle('phone-mirror:status', () => phoneMirror.getStatus())
  ipcMain.handle('phone-mirror:start', async (_, serial) => phoneMirror.start(serial))
  ipcMain.handle('phone-mirror:stop', () => phoneMirror.stop())
  ipcMain.handle('phone-mirror:queue-screenshot', async () => {
    try {
      const prevView = screenshotQueue.getView()
      screenshotQueue.setView('extra')
      const b64 = await phoneMirror.captureScreenshotBase64()
      screenshotQueue.setView(prevView)
      if (!b64) {
        return { ok: false, error: 'Phone mirror is not running or capture failed' }
      }
      const buf = Buffer.from(b64, 'base64')
      const filePath = await screenshotQueue.addExternalImage(buf, 'png', { namePrefix: 'phone-' })
      await emitScreenshotQueuedToOverlay(filePath, { source: 'phone' })
      return {
        ok: true,
        path: filePath,
        queueSize: screenshotQueue.getExtraQueue().length,
      }
    } catch (e) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcMain.handle('skills:list', () => skillsService.list())
  ipcMain.handle('skills:get', (_, slug) => skillsService.get(String(slug || '')))
  ipcMain.handle('skills:save', (_, slug, patch) => skillsService.save(String(slug || ''), patch || {}))
  ipcMain.handle('skills:delete', (_, slug) => skillsService.remove(String(slug || '')))
  ipcMain.handle('meeting-toast:show', (_, payload) => {
    try {
      return showMeetingToastFromMain(payload && typeof payload === 'object' ? payload : {})
    } catch (e) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcMain.on('meeting-toast:dismiss', (e, rawEventId) => {
    if (!meetingToastWindow || meetingToastWindow.isDestroyed()) return
    if (e.sender !== meetingToastWindow.webContents) return
    const dismissedId = String(rawEventId || '').trim()
    if (dismissedId) meetingToastSuppressedEventIds.add(dismissedId)
    try {
      meetingToastWindow.close()
    } catch (_) {}
  })
  ipcMain.handle('google-calendar:get-status', () => {
    return googleCalendar.getConnectionStatus((k) => store.get(k))
  })
  ipcMain.handle('google-calendar:connect', async () => {
    return googleCalendar.completeGoogleOAuthWithLoopback(
      (k) => store.get(k),
      (k, v) => store.set(k, v),
    )
  })
  ipcMain.handle('google-calendar:cancel-connect', () => {
    return googleCalendar.cancelGoogleOAuthInProgress()
  })
  ipcMain.handle('google-calendar:disconnect', () => {
    googleCalendar.disconnectGoogleCalendar((k, v) => store.set(k, v))
    return { connected: false, connectedEmail: '' }
  })
  ipcMain.handle('google-calendar:list-upcoming', async () => {
    try {
      const out = await googleCalendar.listUpcomingAcceptedMeetings(
        (k) => store.get(k),
        (k, v) => store.set(k, v),
      )
      return { ok: true, ...out }
    } catch (e) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
  // ---- Connectors ----
  // Inputs are checked here (type and size) before they reach the service. A send names a saved meeting by id and
  // the recap is built from OUR copy of that meeting, so the window can never supply the content that leaves the PC.
  const connectorIdOf = (v) => (typeof v === 'string' && v.length <= 32 ? v : '')
  const connectorFieldsOf = (v) => {
    const out = {}
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [k, val] of Object.entries(v).slice(0, 10)) {
        if (typeof val === 'string' && k.length <= 40 && val.length <= 4096) out[k] = val
      }
    }
    return out
  }
  ipcMain.handle('connectors:get-catalog', () => connectorsService.getCatalog())
  ipcMain.handle('connectors:get-status', () => ({ connectors: connectorsService.getStatus(), gmail: googleGmail.getStatus() }))
  ipcMain.handle('connectors:save', (_, p) => connectorsService.save(connectorIdOf(p?.id), connectorFieldsOf(p?.fields)))
  ipcMain.handle('connectors:remove', (_, p) => connectorsService.remove(connectorIdOf(p?.id)))
  ipcMain.handle('connectors:test', (_, p) => connectorsService.test(connectorIdOf(p?.id)))
  ipcMain.handle('connectors:send', async (_, p) => {
    const session = meetingSessions.get(typeof p?.sessionId === 'string' ? p.sessionId : '')
    if (!session) return { ok: false, error: 'That meeting could not be found.' }
    return connectorsService.send(connectorIdOf(p?.id), {
      session,
      recipientEmails: Array.isArray(p?.recipientEmails) ? p.recipientEmails.filter((x) => typeof x === 'string').slice(0, 50) : [],
      includeTranscript: p?.includeTranscript === true,
    })
  })
  // Automatic sending rules. The rules service validates and normalises every rule itself.
  ipcMain.handle('connectors:rules:list', () => connectorRules.list())
  ipcMain.handle('connectors:rules:save', (_, p) => connectorRules.save(p && typeof p.rule === 'object' && p.rule && !Array.isArray(p.rule) ? p.rule : {}))
  ipcMain.handle('connectors:rules:remove', (_, p) => connectorRules.remove(typeof p?.id === 'string' && p.id.length <= 80 ? p.id : ''))
  ipcMain.handle('connectors:rules:set-paused', (_, p) => connectorRules.setPaused(p?.paused === true))
  ipcMain.handle('connectors:rules:clear-log', () => connectorRules.clearLog())
  ipcMain.handle('gmail:get-status', () => googleGmail.getStatus())
  ipcMain.handle('gmail:connect', async () => {
    try {
      return { ok: true, ...(await googleGmail.connect()) }
    } catch (e) {
      return { ok: false, error: e instanceof GmailAuthError ? e.message : 'Google sign-in failed. Try again.' }
    }
  })
  ipcMain.handle('gmail:cancel-connect', () => googleGmail.cancel())
  ipcMain.handle('gmail:disconnect', () => googleGmail.disconnect())
  // Delete all my data: sign Gmail out with Google, erase the settings store (which holds every key, token, profile
  // and saved recap), drop the in-memory copies, remove the personal folders in userData, then restart.
  // Downloaded model files (userData/models, transformers-cache) are kept: large downloads with no personal data.
  // Each step is isolated so one failure never stops the rest; only a failed store wipe aborts the restart.
  ipcMain.handle('delete-all-data-relaunch', async () => {
    const { wipePersonalFolders, PERSONAL_FOLDERS } = require('../lib/dataWipe.cjs')
    try {
      googleGmail.cancel()
      // Revoke the Gmail grant BEFORE the tokens are erased. disconnect() drops them locally first and never throws;
      // the wait is capped so being offline cannot hold up the restart.
      await Promise.race([googleGmail.disconnect(), new Promise((resolve) => setTimeout(resolve, 5000))])
    } catch (e) {
      console.warn('[delete-data] gmail disconnect:', e?.message || e)
    }
    let storeCleared = true
    try {
      store.clear()
    } catch (e) {
      storeCleared = false
      console.error('[delete-data] store clear:', e?.message || e)
    }
    const dropMemory = [
      () => conversationMemory.clearAll(),
      () => sessionMemory.wipe(),
      () => profileContextCache.clear(),
      () => retrievalService.clearCaches?.(),
      () => invalidateBrandDataUrlCache(),
    ]
    for (const step of dropMemory) {
      try {
        step()
      } catch (e) {
        console.warn('[delete-data] memory step:', e?.message || e)
      }
    }
    try {
      await screenshotQueue.clearQueue()
    } catch (e) {
      console.warn('[delete-data] screenshot queue:', e?.message || e)
    }
    const wiped = wipePersonalFolders({ userDataPath: app.getPath('userData'), folders: PERSONAL_FOLDERS })
    if (wiped.failed.length) console.warn('[delete-data] folders not removed:', JSON.stringify(wiped.failed))
    if (!storeCleared) throw new Error('Your saved settings could not be erased. Nothing was restarted.')
    try {
      hotkeys.registerAll()
    } catch (e) {
      console.warn('[delete-data] hotkeys:', e?.message || e)
    }
    app.relaunch()
    app.exit(0)
    return true
  })
  ipcMain.handle('export-user-data', async () => {
    try {
      const { canceled, filePath } = await dialog.showSaveDialog({
        defaultPath: 'veilassist_data_export.json',
        filters: [{ name: 'JSON', extensions: ['json'] }],
      })
      if (canceled || !filePath) return { ok: false, canceled: true }
      // Profile data and non-secret preferences only (lib/dataExport.cjs lists them by name). The encrypted keys are
      // removed here before the builder ever sees them, and the builder drops secret-looking names again.
      const payload = require('../lib/dataExport.cjs').buildUserDataExport({
        getAll: () => {
          const all = store.getAll()
          for (const k of ENCRYPTED_KEYS) delete all[k]
          return all
        },
        encryptedKeys: ENCRYPTED_KEYS,
        appVersion: app.getVersion(),
      })
      await fsPromises.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8')
      return { ok: true, path: filePath }
    } catch (e) {
      console.error('[export-user-data]', e?.message || e)
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // Do not hand encrypted API keys to the renderer: it only needs presence
  // (the settings keySetMap checks `!!storeValue`). The plaintext key is
  // resolved main-side inside 'test-api' below.
  ipcMain.handle('get-store', (_, key) => {
    if (ENCRYPTED_KEYS.includes(String(key || ''))) return ''
    return store.get(key)
  })
  ipcMain.handle('set-store', (_, key, value) => {
    let stored = value
    if (key === 'assistAutoTrigger') {
      const v = value === true
      store.set('assistAutoTrigger', v)
      sendToOverlay('overlay-display-update', { assistAutoTrigger: v })
      return true
    }
    if (key === 'protectShortcutsEnabled') {
      const v = value !== false
      store.set('protectShortcutsEnabled', v)
      try {
        hotkeys.registerAll()
      } catch (_) {}
      return true
    }
    if (key === 'ambientChatEnabled') {
      const v = value === true
      store.set('ambientChatEnabled', v)
      sendToOverlay('overlay-display-update', { ambientChatEnabled: v })
      return true
    }
    if (key === 'answerStyle') {
      const v = value === 'detailed' ? 'detailed' : 'brief'
      store.set('answerStyle', v)
      sendToOverlay('overlay-display-update', { answerStyle: v })
      return true
    }
    if (key === 'answerStructure') {
      const v = normalizeAnswerStructure(value)
      store.set('answerStructure', v)
      return true
    }
    if (key === 'responseFormat') {
      const v = normalizeResponseFormat(value)
      store.set('responseFormat', v)
      // Response Format changes the Ask prompt only — panel always renders markdown (IM).
      sendToOverlay('overlay-display-update', { responseFormat: v })
      return true
    }
    if (key === 'answerLength') {
      const v = normalizeAnswerLength(value)
      store.set('answerLength', v)
      sendToOverlay('overlay-display-update', overlayPayloadForAnswerLength(v))
      return true
    }
    if (key === 'interviewCustomInstructions') {
      store.set('interviewCustomInstructions', String(value || '').trim().slice(0, 2000))
      return true
    }
    if (key === 'aiResponseLanguage') {
      store.set('aiResponseLanguage', String(value || '').trim().slice(0, 16))
      return true
    }
    if (key === 'questionDetection') {
      const v = normalizeQuestionDetection(value)
      store.set('questionDetection', v)
      sendToOverlay('overlay-display-update', { questionDetection: v })
      return true
    }
    if (key === 'questionDetectionEngine') {
      const v = normalizeDetectionEngine(value)
      store.set('questionDetectionEngine', v)
      sendToOverlay('overlay-display-update', { questionDetectionEngine: v })
      return true
    }
    if (key === 'questionRepeatSensitivity') {
      // Read by the main process at detection time — nothing to push to the overlay.
      store.set('questionRepeatSensitivity', normalizeRepeatSensitivity(value))
      return true
    }
    if (key === 'transcriptDurationSeconds') {
      const v = normalizeTranscriptDurationSeconds(value)
      store.set('transcriptDurationSeconds', v)
      sendToOverlay('overlay-display-update', { transcriptDurationSeconds: v })
      return true
    }
    if (key === 'chatFallbackProvider') {
      store.set('chatFallbackProvider', normalizeFallbackProviderId(value))
      return true
    }
    if (key === 'meetingListenLanguage') {
      const v = normalizeMeetingLanguage(value)
      store.set('meetingListenLanguage', v)
      store.set('micListenLanguage', micFromMeetingLanguage(v))
      return true
    }
    if (key === 'overlayAnswerAutoScroll') {
      const v = value === true
      store.set('overlayAnswerAutoScroll', v)
      sendToOverlay('overlay-display-update', { overlayAnswerAutoScroll: v })
      return true
    }
    if (key === 'overlayAnswerView') {
      const v = value === 'latest' ? 'latest' : 'history'
      store.set('overlayAnswerView', v)
      sendToOverlay('overlay-display-update', { overlayAnswerView: v })
      return true
    }
    if (key === 'overlayTeleprompter') {
      const v = !!value
      store.set('overlayTeleprompter', v)
      sendToOverlay('overlay-display-update', { overlayTeleprompter: v })
      return true
    }
    if (key === 'overlayFocusMode') {
      const v = !!value
      store.set('overlayFocusMode', v)
      sendToOverlay('overlay-display-update', { overlayFocusMode: v })
      return true
    }
    if (key === 'stealth_mode') {
      setStealthProtectionMode(value)
      return true
    }
    if (key === 'overlayMousePassthroughEnabled') {
      const v = !!value
      store.set('overlayMousePassthroughEnabled', v)
      syncOverlayMouseCapture()
      return true
    }
    if (key === 'hideFromTaskbarEnabled') {
      store.set('hideFromTaskbarEnabled', value === true)
      applyTaskbarVisibility()
      return true
    }
    if (key === 'hindsightAutoStartEnabled') {
      store.set('hindsightAutoStartEnabled', value === true)
      if (value === true) {
        void localRecallServer.start().catch((error) => {
          console.warn('[recall] local gateway did not start:', error?.message || error)
        })
      } else {
        localRecallServer.stop()
      }
      return true
    }
    if (key === 'processDisguiseMode') {
      const mode = normalizeDisguiseMode(value)
      store.set('processDisguiseMode', mode)
      const applied = syncProcessDisguise(mode)
      try {
        sendToSettingsWindow('disguise-changed', applied)
        sendToOverlay('disguise-changed', applied)
      } catch (_) {}
      return true
    }
    if (key === 'phoneLinkEnabled') {
      store.set('phoneLinkEnabled', !!value)
      void syncPhoneLinkAutoStart()
      return true
    }
    if (key === 'phoneLinkRemoteMicEnabled') {
      store.set('phoneLinkRemoteMicEnabled', !!value)
      phoneLink.broadcastFlags()
      return true
    }
    if (key === 'referenceVectorIndexEnabled') {
      store.set('referenceVectorIndexEnabled', value === true)
      profileContextCache.clear()
      return true
    }
    if (key === 'vectorMemoryEnabled') {
      store.set('vectorMemoryEnabled', value !== false)
      return true
    }
    if (key === 'openAtLogin') {
      const v = !!value
      store.set('openAtLogin', v)
      applyOpenAtLoginSetting(v)
      return true
    }
    if (key === 'verboseDebugLogging') {
      applyVerboseDebugLoggingSetting(!!value)
      return true
    }
    if (key === 'overlayLiveTranscriptEnabled') {
      const v = value !== false
      store.set('overlayLiveTranscriptEnabled', v)
      sendToOverlay('overlay-display-update', { overlayLiveTranscriptEnabled: v })
      return true
    }
    if (key === 'overlayAnswerPinToTop') {
      const v = value === true
      store.set('overlayAnswerPinToTop', v)
      sendToOverlay('overlay-display-update', { overlayAnswerPinToTop: v })
      return true
    }
    if (key === 'keepOverlaySize') {
      const v = value !== false
      store.set('keepOverlaySize', v)
      sendToOverlay('overlay-display-update', { keepOverlaySize: v })
      return true
    }
    if (key === 'overlayTranscriptAutoScroll') {
      const v = value !== false
      store.set('overlayTranscriptAutoScroll', v)
      sendToOverlay('overlay-display-update', { overlayTranscriptAutoScroll: v })
      return true
    }
    if (key === 'doNotSaveMeetingsEnabled') {
      store.set('doNotSaveMeetingsEnabled', !!value)
      return true
    }
    if (key === 'uiAccentTheme') {
      stored = normalizeStoredUiAccentTheme(value)
      store.set('uiAccentTheme', stored)
      sendToOverlay('ui-accent-update', stored)
      sendToSettingsWindow('ui-accent-update', stored)
      return true
    }
    if (key === 'knowledgeBase' || key === 'contextProfile') {
      stored = String(value || '').slice(0, KNOWLEDGE_BASE_MAX)
      store.set('knowledgeBase', stored)
      store.set('contextProfile', stored)
      profileContextCache.clear()
      return true
    }
    if (key === 'resumeContext') {
      stored = String(value || '').slice(0, 50000)
      store.set('resumeContext', stored)
      profileContextCache.clear()
      return true
    }
    if (key === 'resumeLibrary') {
      stored = normalizeResumeLibrary(value)
      store.set('resumeLibrary', stored)
      const activeId = String(store.get('activeResumeId') || '')
      const stillThere = stored.some((resume) => resume.id === activeId)
      const nextId = stillThere ? activeId : stored[0]?.id || ''
      store.set('activeResumeId', nextId)
      store.set('interviewTopic', topicFromResume(activeResume(stored, nextId)))
      store.set('resumeProfile', activeResume(stored, nextId) || {})
      profileContextCache.clear()
      return true
    }
    if (key === 'activeResumeId') {
      const library = normalizeResumeLibrary(store.get('resumeLibrary'))
      const nextId = library.some((resume) => resume.id === String(value || ''))
        ? String(value || '')
        : library[0]?.id || ''
      store.set('activeResumeId', nextId)
      store.set('interviewTopic', topicFromResume(activeResume(library, nextId)))
      store.set('resumeProfile', activeResume(library, nextId) || {})
      profileContextCache.clear()
      return true
    }
    if (key === 'meetingPrompt') {
      store.set('meetingPrompt', String(value || '').slice(0, 4000))
      profileContextCache.clear()
      return true
    }
    if (key === 'meetingDocuments') {
      const library = normalizeDocumentLibrary(value)
      store.set('meetingDocuments', library)
      const activeId = String(store.get('activeMeetingDocumentId') || '')
      store.set('activeMeetingDocumentId', library.some((doc) => doc.id === activeId) ? activeId : '')
      profileContextCache.clear()
      return true
    }
    if (key === 'activeMeetingDocumentId') {
      const library = normalizeDocumentLibrary(store.get('meetingDocuments'))
      const nextId = library.some((doc) => doc.id === String(value || '')) ? String(value || '') : ''
      store.set('activeMeetingDocumentId', nextId)
      profileContextCache.clear()
      return true
    }
    if (key === 'generalPurposes') {
      const library = normalizePurposeLibrary(value)
      store.set('generalPurposes', library)
      const activeId = String(store.get('activeGeneralPurposeId') || '')
      store.set('activeGeneralPurposeId', library.some((purpose) => purpose.id === activeId) ? activeId : '')
      profileContextCache.clear()
      return true
    }
    if (key === 'activeGeneralPurposeId') {
      const library = normalizePurposeLibrary(store.get('generalPurposes'))
      const nextId = library.some((purpose) => purpose.id === String(value || '')) ? String(value || '') : ''
      store.set('activeGeneralPurposeId', nextId)
      profileContextCache.clear()
      return true
    }
    if (key === 'jdContext') {
      stored = String(value || '').slice(0, 30000)
      store.set('jdContext', stored)
      profileContextCache.clear()
      return true
    }
    if (key === 'resumeSourceName') {
      stored = String(value || '').slice(0, 200)
      store.set('resumeSourceName', stored)
      return true
    }
    if (key === 'contextPrompts') {
      stored = normalizePromptsList(Array.isArray(value) ? value : [])
      store.set('contextPrompts', stored)
      profileContextCache.clear()
      const activeId = store.get('activeContextPromptId')
      if (activeId && !stored.some((p) => p.id === activeId)) {
        store.set('activeContextPromptId', stored[0]?.id || '')
      }
      return true
    }
    if (key === 'activeContextPromptId') {
      const id = value ? String(value).slice(0, 64) : ''
      store.set('activeContextPromptId', id)
      profileContextCache.clear()
      if (id) {
        const hist = pushPromptHistory(store.get('contextPromptHistory') || [], id)
        store.set('contextPromptHistory', hist)
      }
      const prompts = normalizePromptsList(store.get('contextPrompts') || [])
      const active = getActivePrompt(prompts, id)
      sendToOverlay('context-prompt-update', { activeContextPromptId: id, activeName: active?.name || '' })
      sendToSettingsWindow('context-prompt-update', { activeContextPromptId: id, activeName: active?.name || '' })
      return true
    }
    store.set(key, stored)
    if (RETRIEVAL_SETTING_KEYS.has(key)) {
      profileContextCache.clear()
      scheduleRetrievalReindex()
    }
    if (key === 'sttResponsiveness') {
      // Local STT and the overlay pick this up for the next sentence; Deepgram uses it for its next connection.
      const profile = setSttResponsiveness(stored)
      sendToOverlay('overlay-display-update', { sttResponsiveness: profile.id })
    }
    if (key === 'uiAccentTheme') {
      sendToOverlay('ui-accent-update', stored)
      sendToSettingsWindow('ui-accent-update', stored)
      if (globalChatWindow && !globalChatWindow.isDestroyed()) {
        globalChatWindow.webContents.send('ui-accent-update', stored)
      }
    }
    return true
  })
  ipcMain.handle('get-all-settings', () => {
    // Secrets never leave the main process in plaintext. The renderer only
    // needs presence ("is a key configured"), which a non-empty marker provides.
    const all = store.getAll()
    for (const k of store.ENCRYPTED_KEYS) {
      if (all[k]) all[k] = '••••configured'
    }
    // Transcripts are heavy and served on demand via meeting-sessions:list —
    // never ship them with every settings snapshot.
    if (all.meetingSessions) delete all.meetingSessions
    return all
  })
  ipcMain.handle('test-api', async (_, provider, key) => {
    // The renderer never holds the stored API key (get-store redacts it).
    // Resolve the key here: prefer the one passed in (freshly typed this
    // session), fall back to the persisted encrypted value.
    let resolved = String(key || '').trim()
    if (!resolved) {
      const meta = (require('../lib/providers').getProviderMetadataForUI() || []).find((m) => m.id === provider)
      if (meta?.keyField) resolved = String(store.get(meta.keyField) || '')
    }
    return getAiClient().testConnection(provider, resolved, (k) => store.get(k))
  })
  ipcMain.handle('get-provider-metadata', () => require('../lib/providers').getProviderMetadataForUI())
  ipcMain.handle('get-intelligence-flags', () => {
    const {
      listIntelligenceFlags,
      CORE_FLAG_KEYS,
      ADVANCED_GROUP_ORDER,
    } = require('../lib/intelligenceFlags')
    return {
      flags: listIntelligenceFlags(),
      coreFlagKeys: CORE_FLAG_KEYS,
      advancedGroupOrder: ADVANCED_GROUP_ORDER,
    }
  })
  ipcMain.handle('get-stt-provider-metadata', () => require('../lib/providers').getSttProviderMetadataForUI())
  ipcMain.handle('get-transcription-config', () => {
    const cfg = getTranscriptionRequestConfig((k) => store.get(k))
    const sttMode = store.get('sttMode') === 'cloud' ? 'cloud' : 'local'
    const sttProvider = store.get('sttProvider') || store.get('provider') || 'groq'
    if (!cfg) return { sttMode, hasApiKey: false, sttProvider }
    // The renderer must never hold the raw STT provider key — it only needs to know
    // whether one is configured. The actual REST call happens in main via
    // 'cloud-stt:transcribe-rest', which resolves the real key itself.
    const { apiKey, ...safeCfg } = cfg
    return { ...safeCfg, hasApiKey: !!apiKey, sttMode, sttProvider }
  })
  ipcMain.handle('cloud-stt:transcribe-rest', async (_, payload) => {
    try {
      const cfg = getTranscriptionRequestConfig((k) => store.get(k))
      if (!cfg?.apiKey || !cfg?.url) return { ok: false, error: 'Cloud STT not configured' }
      const raw = payload?.audio
      if (!raw) return { ok: false, error: 'No audio data' }
      const audioBuffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
      const ext = payload?.ext === 'wav' ? 'wav' : 'wav'
      const format = payload?.format === 'verbose_json' || payload?.format === 'json' ? payload.format : 'text'

      const fd = new FormData()
      fd.append('file', new Blob([audioBuffer]), `a.${ext}`)
      fd.append('model', cfg.model)
      fd.append('temperature', '0')
      if (cfg.language) fd.append('language', cfg.language)
      if (cfg.prompt) fd.append('prompt', cfg.prompt)
      if (format === 'verbose_json') {
        fd.append('response_format', 'verbose_json')
        fd.append('timestamp_granularities[]', 'segment')
      } else if (format === 'json') {
        fd.append('response_format', 'json')
      } else {
        fd.append('response_format', 'text')
      }

      const res = await fetch(cfg.url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.apiKey}` },
        body: fd,
      })
      const contentType = res.headers.get('content-type') || ''
      const bodyText = await res.text()
      return { ok: res.ok, status: res.status, contentType, bodyText }
    } catch (e) {
      console.warn('[cloud-stt:transcribe-rest]', e?.message || e)
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcMain.handle('nvidia-nim:transcribe-wav', async (_, payload) => {
    try {
      const cfg = getTranscriptionRequestConfig((k) => store.get(k))
      if (!cfg?.apiKey || cfg.sttKind !== 'nvidia_nim') {
        return { ok: false, error: 'NVIDIA NIM STT not configured' }
      }
      const raw = payload?.wav
      if (!raw) return { ok: false, error: 'No audio data' }
      const wavBuffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
      const text = await require('../lib/nvidiaNimStt').transcribeWav({
        wavBuffer,
        apiKey: cfg.apiKey,
        languageCode: cfg.languageCode || 'multi',
        functionId: cfg.nvcfFunctionId,
      })
      return { ok: true, text }
    } catch (e) {
      console.warn('[nvidia-nim:transcribe-wav]', e?.message || e)
      return { ok: false, error: e?.message || String(e) }
    }
  })
  localStt.setWhisperGateEnabled(() => store.get('localMoonshineWhisperGate') === true)
  localStt.setModelPreferenceGetter(() => store.get('localSttModelPreference') || 'auto')
  localStt.setTranscriptCallback((evt) => {
    if (evt?.text) sttStallWatchdog.noteTranscript(evt.channel)
    sendToOverlay('local-stt:transcript', evt)
    if (evt?.isFinal && evt?.text && sessionRecorder.isActive()) {
      const { speaker } = speakerFromCapture({ channel: evt.channel, speakerIndex: evt.speaker })
      appendSessionTranscriptLine(`${speaker}: ${String(evt.text).trim()}`, evt.capturedAt)
    }
  })
  ipcMain.handle('local-stt:prepare', async () => {
    try {
      const result = await localStt.prepare(getLocalSttLanguage())
      return { ok: true, ...result }
    } catch (e) {
      console.warn('[local-stt:prepare]', e?.message || e)
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcMain.handle('local-stt:feed-pcm', async (_, payload) => {
    try {
      const channel = payload?.channel === 'sys' ? 'sys' : 'mic'
      const pcm = payload?.pcm
      if (!pcm) return { ok: false, error: 'No PCM data' }
      return await localStt.feedPcm(channel, pcm, getLocalSttLanguage())
    } catch (e) {
      console.warn('[local-stt:feed-pcm]', e?.message || e)
      return { ok: false, error: e?.message || String(e), text: null }
    }
  })
  ipcMain.handle('local-stt:stream-start', async () => {
    try {
      speechEdgeTracker.reset()
      audioLevelMeter.reset()
      sttStallWatchdog.start()
      const result = await localStt.startListening(getLocalSttLanguage())
      return { ok: true, ...result }
    } catch (e) {
      console.warn('[local-stt:start]', e?.message || e)
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcMain.handle('local-stt:start', async () => {
    try {
      speechEdgeTracker.reset()
      audioLevelMeter.reset()
      sttStallWatchdog.start()
      const result = await localStt.startListening(getLocalSttLanguage())
      return { ok: true, ...result }
    } catch (e) {
      console.warn('[local-stt:start]', e?.message || e)
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcMain.handle('local-stt:stream-stop', () => {
    localStt.stopListening()
    sttStallWatchdog.stop()
    return { ok: true }
  })
  ipcMain.handle('local-stt:stop', () => {
    localStt.stopListening()
    sttStallWatchdog.stop()
    speechEdgeTracker.reset()
    return { ok: true }
  })
  ipcMain.on('local-stt:write-chunk', (_, payload) => {
    try {
      const channel = payload?.channel === 'sys' ? 'sys' : 'mic'
      const pcm = payload?.pcm
      if (!pcm) return
      const sampleRate = Number(payload?.sampleRate) || 48000
      const gated = gateSttPcm(channel, pcm, sampleRate)
      perfMarks.count('local-stt-write-chunk', `ch=${channel} bytes=${gated.byteLength || 0}`)
      localStt.writeChunk(channel, gated, sampleRate)
    } catch (e) {
      console.warn('[local-stt:write-chunk]', e?.message || e)
    }
  })
  ipcMain.on('local-stt:speech-ended', (_, payload) => {
    try {
      const channel = payload?.channel === 'sys' ? 'sys' : 'mic'
      noteSpeechEdge(channel, false)
      localStt.notifySpeechEnded(channel)
    } catch (e) {
      console.warn('[local-stt:speech-ended]', e?.message || e)
    }
  })
  ipcMain.handle('local-stt:flush', async (_, payload) => {
    const channel = payload?.channel === 'sys' ? 'sys' : 'mic'
    return localStt.flushChannel(channel)
  })
  ipcMain.handle('local-stt:stream-feed', async (_, payload) => {
    try {
      const channel = payload?.channel === 'sys' ? 'sys' : 'mic'
      const pcm = payload?.pcm
      if (!pcm) return { ok: false, error: 'No PCM data' }
      return localStt.feedStreamingPcm(channel, pcm, getLocalSttLanguage())
    } catch (e) {
      console.warn('[local-stt:stream-feed]', e?.message || e)
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcMain.handle('local-stt:status', () => localStt.getStatus())
  ipcMain.handle('local-stt:model-info', () => {
    const { resolveLocalModel, buildModelCatalog } = require('../lib/localStt/modelConfig')
    const lang = getLocalSttLanguage()
    const preference = store.get('localSttModelPreference') || 'auto'
    const spec = resolveLocalModel(lang, preference)
    const status = localStt.getStatus()
    return {
      language: lang,
      preference,
      spec,
      status,
      catalog: buildModelCatalog(lang),
    }
  })

  streamingStt.setStoreGetter((k) => store.get(k))
  streamingStt.setTranscriptCallback((evt) => {
    if (evt?.text) sttStallWatchdog.noteTranscript(evt.channel)
    let payload = evt
    // Providers without word-level diarize (Parakeet, ElevenLabs, …): when Speaker labels
    // is on, bump Speaker N on the system channel after a long gap between finals.
    if (
      evt?.isFinal &&
      evt?.text &&
      evt.speaker == null &&
      store.get('speakerDiarizationEnabled') === true
    ) {
      const prov = store.get('sttProvider') || ''
      if (!canProviderDiarize(prov)) {
        const gap = gapSpeakerTracker.noteFinal(evt.channel, true)
        if (gap.speakerIndex != null) payload = { ...evt, speaker: gap.speakerIndex }
      }
    }
    sendToOverlay('streaming-stt:transcript', payload)
  })
  ipcMain.handle('streaming-stt:start', async () => {
    try {
      speechEdgeTracker.reset()
      audioLevelMeter.reset()
      gapSpeakerTracker.reset()
      sttStallWatchdog.start()
      const prov = store.get('sttProvider') || 'groq'
      if (!streamingStt.isStreamingProvider(prov)) {
        return { ok: false, error: 'Streaming STT not configured for this provider' }
      }
      return await streamingStt.startListening(prov)
    } catch (e) {
      console.warn('[streaming-stt:start]', e?.message || e)
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcMain.on('streaming-stt:write-chunk', (_, payload) => {
    try {
      const channel = payload?.channel === 'sys' ? 'sys' : 'mic'
      const pcm = payload?.pcm
      if (!pcm) return
      const sampleRate = Number(payload?.sampleRate) || 48000
      const gated = gateSttPcm(channel, pcm, sampleRate)
      perfMarks.count('streaming-stt-write-chunk', `ch=${channel} bytes=${gated.byteLength || 0}`)
      void streamingStt.writeChunk(channel, gated, sampleRate)
    } catch (e) {
      console.warn('[streaming-stt:write-chunk]', e?.message || e)
    }
  })
  ipcMain.on('streaming-stt:speech-ended', (_, payload) => {
    try {
      const channel = payload?.channel === 'sys' ? 'sys' : 'mic'
      noteSpeechEdge(channel, false)
      streamingStt.notifySpeechEnded(channel)
    } catch (e) {
      console.warn('[streaming-stt:speech-ended]', e?.message || e)
    }
  })
  ipcMain.on('speech-edge:note', (_, payload) => {
    try {
      if (store.get('assistAutoTrigger') === true && payload && typeof payload === 'object') {
        const ch = payload.channel === 'user' || payload.channel === 'mic' ? 'user' : 'interviewer'
        if (ch === 'interviewer') {
          if (payload.speaking === true) simpleAutoAnswer.onLocalSpeechStart()
          else if (payload.speaking === false) {
            // Local STT transcribes a segment after it ends, whatever cloud provider id is still stored.
            const sttId =
              store.get('sttMode') === 'cloud'
                ? String(store.get('sttProvider') || store.get('transcriptionProvider') || 'unknown')
                : 'local-whisper'
            simpleAutoAnswer.onLocalSpeechEnd(sttId)
          }
        }
      }
    } catch (_) {
      /* speech-edge hints are best-effort */
    }
    try {
      const channel = payload?.channel === 'sys' ? 'sys' : 'mic'
      noteSpeechEdge(channel, payload?.speaking !== false, Number(payload?.atMs) || Date.now())
    } catch (e) {
      console.warn('[speech-edge:note]', e?.message || e)
    }
  })
  ipcMain.handle('transcription:set-paused', (_, paused) => {
    const changed = transcriptionPause.setPaused(!!paused)
    sendToOverlay('transcription-paused', { paused: transcriptionPause.isPaused() })
    return { ok: true, paused: transcriptionPause.isPaused(), changed }
  })
  ipcMain.handle('transcription:get-paused', () => ({ paused: transcriptionPause.isPaused() }))
  ipcMain.handle('speech-edge:get-state', () => speechEdgeTracker.getState())
  ipcMain.handle('streaming-stt:flush', async (_, payload) => {
    const channel = payload?.channel === 'sys' ? 'sys' : 'mic'
    return streamingStt.flushChannel(channel)
  })
  ipcMain.handle('streaming-stt:stop', () => {
    streamingStt.stopListening()
    speechEdgeTracker.reset()
    sttStallWatchdog.stop()
    return { ok: true }
  })

  ipcMain.handle('list-remote-models', async (_, provider) => getListRemoteModels()(provider, (k) => store.get(k)))
  ipcMain.handle('get-stt-policy', () => ({
    nativeSttProviderIds: NATIVE_STT_PROVIDER_IDS,
  }))
  ipcMain.handle('get-chat-model-catalog', () => require('../lib/chatModelCatalog.json'))
  ipcMain.handle('abort-ai', (_, meta) => {
    // Optional source so Overlay Stop does not kill Global Chat (and the reverse).
    const source = meta && typeof meta === 'object' ? meta.source : null
    if (source === 'overlay' || source === 'global_chat') {
      return { ok: askRequestState.abortSource(source) }
    }
    const had =
      !!askRequestState.getController('overlay') || !!askRequestState.getController('global_chat')
    askRequestState.abortAll()
    return { ok: had }
  })
  // Global Chat "Clear": forget that window's earlier answers (RAM only), so a follow-up cannot refer to a cleared thread.
  ipcMain.handle('global-chat:clear', () => {
    askRequestState.abortSource('global_chat')
    conversationMemory.clearSession('global_chat')
    return { ok: true }
  })
  ipcMain.handle('ask-ai-with-transcript', (_, q, t, meta) => handleAskAI(q, t, meta))
  ipcMain.handle('detect-question', (_, payload) => handleDetectQuestion(payload))
  // Auto Answer engine bridge: overlay STT → main SimpleAutoAnswer → overlay Ask.
  ipcMain.handle('auto-answer:ingest', (_, segment) => {
    try {
      if (store.get('assistAutoTrigger') !== true) return { ok: true, skipped: true }
      simpleAutoAnswer.ingest(segment || {})
      return { ok: true }
    } catch (e) {
      console.warn('[auto-answer:ingest]', e?.message || e)
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcMain.handle('auto-answer:endpoint', () => {
    try {
      simpleAutoAnswer.onProviderEndpoint()
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcMain.handle('auto-answer:mark-answered', (_, question) => {
    try {
      simpleAutoAnswer.markAnswered(question)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcMain.handle('session-active', () => sessionActive)
  ipcMain.handle('get-hotkeys', () => hotkeys.resolveHotkeysMap())
  ipcMain.handle('update-hotkey', (_, action, acc) => hotkeys.updateHotkey(action, acc))
  ipcMain.handle('hotkeys:set-suspended', (_, next) => hotkeys.setSuspended(!!next))
  ipcMain.handle('hotkeys:status', () => hotkeys.getStatus())
  ipcMain.handle('hotkeys:invoke', (_, action) => hotkeys.invoke(String(action || '')))
  ipcMain.handle('hotkeys:reregister', () => hotkeys.registerAll())
  ipcMain.handle('clear-all-data', () => { store.clear(); hotkeys.registerAll() })
  ipcMain.handle('get-desktop-source-id', () => screenCapture.getDesktopSourceId())
  /** Returns true when the current provider+model supports direct image (vision) input. */
  ipcMain.handle('provider:has-vision', () => {
    const prov = store.get('provider') || 'nvidia'
    if (!providers.supportsVision(prov)) return false
    const model = providers.getModelForProvider(prov, (k) => store.get(k))
    return isMultimodalChatModel(prov, model)
  })
  // ΓöÇΓöÇ Screenshot queue IPC (on-demand capture) ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
  ipcMain.handle('screenshot:take', async () => {
    try {
      // Same session as Ctrl+H: the overlay is not in the picture and a running capture is not raced.
      const filePath = await captureFullScreenToQueue()
      if (!filePath) return { ok: false, busy: true }
      const preview = await screenshotQueue.getBase64Preview(filePath)
      return { ok: true, path: filePath, preview, queueSize: screenshotQueue.getQueue().length }
    } catch (e) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcMain.handle('screenshot:take-selective', async () => {
    try {
      // Same flow as Ctrl+Shift+H: windows hide, the selector is capture-protected and never takes focus.
      const filePath = await captureSelectiveRegionToQueue()
      if (!filePath) return { ok: false, cancelled: true }
      const preview = await screenshotQueue.getBase64Preview(filePath)
      return { ok: true, path: filePath, preview, queueSize: screenshotQueue.getQueue().length, selective: true }
    } catch (e) {
      if (e?.code === 'cancelled' || /cancel/i.test(e?.message || '')) {
        return { ok: false, cancelled: true }
      }
      return { ok: false, error: e?.message || String(e) }
    }
  })
  ipcMain.handle('process-disguise:list', () => listDisguiseModes())
  ipcMain.handle('process-disguise:get', () => {
    const mode = normalizeDisguiseMode(store.get('processDisguiseMode'))
    return {
      mode,
      modes: listDisguiseModes(),
      applied: syncProcessDisguise(mode),
    }
  })
  ipcMain.handle('process-disguise:set', (_, mode) => {
    const next = normalizeDisguiseMode(mode)
    store.set('processDisguiseMode', next)
    const applied = syncProcessDisguise(next)
    try {
      sendToSettingsWindow('disguise-changed', applied)
      sendToOverlay('disguise-changed', applied)
    } catch (_) {}
    return { ok: true, ...applied }
  })
  ipcMain.handle('screenshot:get-queue', async () => {
    const mapPaths = async (paths, source) => {
      const items = await Promise.all(
        paths.map(async (p) => {
          try {
            const preview = await screenshotQueue.getBase64Preview(p)
            return { path: p, preview, source }
          } catch (_) {
            return null
          }
        }),
      )
      return items.filter(Boolean)
    }
    const screen = await mapPaths(screenshotQueue.getQueue(), 'screen')
    const extra = await mapPaths(screenshotQueue.getExtraQueue(), 'phone')
    return { screen, extra, items: [...screen, ...extra] }
  })
  ipcMain.handle('screenshot:set-view', (_, view) => {
    screenshotQueue.setView(view)
    return { ok: true, view: screenshotQueue.getView() }
  })
  ipcMain.handle('screenshot:get-view', () => ({ view: screenshotQueue.getView() }))
  ipcMain.handle('screenshot:clear', async () => {
    await screenshotQueue.clearQueue()
    sendToOverlay('screenshot:queue-cleared')
    return { ok: true }
  })
  ipcMain.handle('screenshot:delete', async (_, filePath) => {
    await screenshotQueue.deleteScreenshot(filePath)
    return { ok: true, queueSize: screenshotQueue.getQueue().length }
  })
  // ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ

  // Paths returned by the file-open dialog, bookmarked so parse-playbook only
  // reads files the user explicitly picked (a renderer compromise cannot use
  // parse-playbook to exfiltrate arbitrary files).
  const dialogPickedPaths = new Set()
  const dialogPickTimestamps = new Map()

  ipcMain.handle('show-open-dialog', async (_, opts) => {
    const res = await dialog.showOpenDialog(opts)
    if (!res.canceled && res.filePaths?.length) {
      for (const p of res.filePaths) {
        const abs = path.resolve(String(p || ''))
        dialogPickedPaths.add(abs)
        dialogPickTimestamps.set(abs, Date.now())
      }
    }
    return res
  })
  /** Bookmark a drag-dropped file so parse handlers accept it (same 5 min window as the picker). */
  ipcMain.handle('register-user-file', async (_, filePath) => {
    const abs = path.resolve(String(filePath || ''))
    if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      return { ok: false, error: 'File not found.' }
    }
    const ext = path.extname(abs).toLowerCase()
    if (!['.pdf', '.txt', '.md', '.markdown'].includes(ext)) {
      return { ok: false, error: 'Use a PDF, TXT, or Markdown file.' }
    }
    dialogPickedPaths.add(abs)
    dialogPickTimestamps.set(abs, Date.now())
    return { ok: true, filePath: abs, sourceName: path.basename(abs) }
  })
  ipcMain.handle('parse-playbook', async (_, filePath) => {
    try {
      const abs = path.resolve(String(filePath || ''))
      const pickedAt = dialogPickTimestamps.get(abs)
      // Only allow files the user just selected via the open dialog.
      if (!dialogPickedPaths.has(abs) || !pickedAt || Date.now() - pickedAt > 5 * 60 * 1000) {
        throw new Error('File not selected via the picker')
      }
      const text = await parsePlaybookFile(abs)
      return String(text || '')
    } catch (e) {
      console.warn('[parse-playbook]', e?.message || e)
      throw e
    }
  })
  // The panel's rectangle (width = its resting width), not the body window's: the window around it is an envelope.
  ipcMain.handle('get-window-bounds', () => getOverlayPanelBounds())
  ipcMain.handle('save-window-bounds', () => { if (overlayWindow) store.set('overlayBounds', getOverlayPanelBounds()) })
  /** Window rectangle + resting width: the renderer works out the panel's screen rectangle from the DOM. */
  ipcMain.handle('overlay:get-geometry', (event) => {
    if (!overlayWindow || overlayWindow.isDestroyed() || event.sender !== overlayWindow.webContents) return null
    return { window: overlayWindow.getBounds(), restWidth: overlayRestWidth }
  })
  /**
   * Top-center anchored resize. Width changes recenter on the anchor; height-only
   * changes keep the notch at a fixed screen position (standard HUD pattern).
   */
  ipcMain.handle('resize-window', (_, w, h, xOpt) => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return null
    const changed = applyOverlayResize(w, h, xOpt)
    if (changed && !overlayLiveResizing) requestOverlayHitRegionSync()
    // Return what was actually applied (e.g. height may have been capped to fit
    // the screen) so the renderer's bounds cache never drifts from reality.
    return getOverlayPanelBounds()
  })
  ipcMain.handle('set-overlay-position-preset', (_, preset) => {
    const d = getOverlayDisplayBounds()
    const m = 20
    // Presets place the whole group: the panel's top sits below the notch, which sits `m` from the screen's edge.
    const top = m + overlayGeometry.GROUP_TOP
    const placeFor = (w, h) =>
      ({
        'Top-Right': { x: d.x + d.width - w - m, y: d.y + top },
        'Top-Left': { x: d.x + m, y: d.y + top },
        'Bottom-Right': { x: d.x + d.width - w - m, y: d.y + d.height - h - m },
        'Bottom-Left': { x: d.x + m, y: d.y + d.height - h - m },
        'Center-Right': { x: d.x + d.width - w - m, y: d.y + Math.floor((d.height - h) / 2) },
      })[preset] || { x: d.x + d.width - w - m, y: d.y + Math.floor((d.height - h) / 2) }
    const saved = store.get('overlayBounds') || {}
    const w = saved.width || 400
    const h = saved.height || 540
    // What is saved is placed for the saved size (it is what the overlay opens at next time).
    store.set('overlayBounds', { ...saved, ...placeFor(w, h), width: w, height: h })
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      // The panel is placed by its resting width and by the window's real height.
      const live = overlayWindow.getBounds()
      const pos = placeFor(overlayRestWidth, live.height)
      placeOverlayPanel({ x: pos.x, y: pos.y, width: overlayRestWidth, height: live.height })
    }
  })
  ipcMain.on('overlay-resize-start', (event) => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    if (event.sender !== overlayWindow.webContents) return
    overlayLiveResizing = true
    suspendOverlayCaptureForInteraction()
  })
  ipcMain.on('overlay:resize-live', (event, w, h, xOpt) => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    if (event.sender !== overlayWindow.webContents) return
    applyOverlayResize(w, h, xOpt)
  })
  ipcMain.on('overlay-resize-end', (event) => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    if (event.sender != null && event.sender !== overlayWindow.webContents) return
    overlayLiveResizing = false
    syncOverlayAnchorFromBounds(overlayWindow.getBounds())
    const b = getOverlayPanelBounds()
    store.set('overlayBounds', b)
    // Keep an open Settings window's Width/Height fields in step with a drag-resize (expanded size only).
    if (b.height > 48) sendToSettingsWindow('overlay-display-update', { overlayBounds: { width: b.width, height: b.height } })
    resumeOverlayCaptureAfterInteraction()
    requestOverlayHitRegionSync()
  })
  // ── Notch + width button windows (lib/overlayAux.cjs) ─────────────────────────────────────────────────────────────
  const auxRoleOf = (event) => {
    try {
      return overlayAux ? overlayAux.roleOf(BrowserWindow.fromWebContents(event.sender)) : null
    } catch (_) {
      return null
    }
  }
  /** The panel is shown or folded away: its window goes visible/invisible and click-through, and the button follows. */
  const onOverlayBodyOpenChanged = () => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    if (overlayVisible) overlayWindow.setOpacity(overlayBodyOpacity())
    syncOverlayMouseCapture()
    overlayAux?.sync()
  }
  // The panel's page says what it shows (session on, panel open/folded, width button wanted/wide, panel's right edge).
  ipcMain.on('overlay-ui-state', (event, state) => {
    if (!overlayWindow || overlayWindow.isDestroyed() || !overlayAux) return
    if (event.sender !== overlayWindow.webContents) return
    const wasOpen = isOverlayBodyOpen()
    overlayAux.setUiState(state)
    if (wasOpen !== isOverlayBodyOpen()) onOverlayBodyOpenChanged()
  })
  // A button in the notch or the width window: only the two panel-owned actions are forwarded to the panel's page.
  // (Settings, Quit and the listen switch use their own channels, which any window may send.)
  ipcMain.on('overlay-ui-action', (event, action) => {
    if (!auxRoleOf(event)) return
    const type = String(action?.type || '')
    if (type !== 'toggle-panel' && type !== 'toggle-width') return
    sendToOverlay('overlay-ui-action', { type })
  })
  ipcMain.handle('overlay-aux:get-state', (event) => (auxRoleOf(event) ? overlayAux.snapshot() : null))
  ipcMain.on('overlay-aux:pill-size', (event, size) => {
    if (auxRoleOf(event) !== 'pill') return
    overlayAux.setPillSize(size)
  })
  // Dragging the group by the notch: pointer deltas in, window moves out (see lib/overlayAux.cjs dragEvent).
  ipcMain.on('overlay-aux:drag', (event, msg) => {
    if (auxRoleOf(event) !== 'pill' || !overlayWindow || overlayWindow.isDestroyed()) return
    const phase = String(msg?.phase || '')
    if (phase === 'start') suspendOverlayCaptureForInteraction()
    overlayAux.dragEvent(
      { phase, dx: msg?.dx, dy: msg?.dy },
      {
        clamp: (next) => {
          const panel = overlayGeometry.panelRectFromWindow(next, overlayRestWidth)
          const wa = getDisplayBoundsNear(panel.x + panel.width / 2, panel.y)
          return overlayGeometry.windowRectFromPanel(overlayGeometry.clampPanelToWorkArea(panel, wa))
        },
        // The anchor follows the group while it is dragged: a resize the panel asks for mid-drag must land where the
        // group is now, not where the drag started.
        size: () => overlayNominalSize,
        onMove: () => syncOverlayAnchorFromBounds(overlayWindow.getBounds()),
        onEnd: () => {
          syncOverlayAnchorFromBounds(overlayWindow.getBounds())
          saveOverlayPosition()
          resumeOverlayCaptureAfterInteraction()
          requestOverlayHitRegionSync()
        },
      },
    )
  })
  ipcMain.on('overlay-hide', hideOverlay)
  ipcMain.on('app-quit', quitApplication)
  ipcMain.on('open-settings', (_, navOpts) => createSettingsWindow(navOpts))
  ipcMain.on('ui-toggle-session', () => (sessionActive ? stopSession() : requestSessionStart()))
  ipcMain.on('overlay-opacity-change', (_, o) => {
    const clamped = clampOverlayOpacity(o)
    savedOpacity = clamped
    store.set('overlayOpacity', clamped)
    if (overlayWindow && overlayVisible && !overlayWindow.isDestroyed()) overlayWindow.setOpacity(overlayBodyOpacity())
    overlayAux?.sync()
    sendToOverlay('overlay-display-update', { overlayOpacity: clamped })
  })

  /** Persist + push to overlay window/renderer (opacity, font, size) */
  ipcMain.handle('apply-overlay-display', (_, opts) => {
    if (!opts || typeof opts !== 'object') return { ok: false, error: 'invalid' }
    try {
      if (typeof opts.overlayOpacity === 'number') {
        const o = clampOverlayOpacity(opts.overlayOpacity)
        store.set('overlayOpacity', o)
        savedOpacity = o
        if (overlayWindow && !overlayWindow.isDestroyed()) {
          if (overlayVisible) overlayWindow.setOpacity(overlayBodyOpacity())
          overlayAux?.sync()
        }
        sendToOverlay('overlay-display-update', { overlayOpacity: o })
      }
      if (opts.overlayFontSize && ['small', 'medium', 'large'].includes(opts.overlayFontSize)) {
        store.set('overlayFontSize', opts.overlayFontSize)
        sendToOverlay('overlay-display-update', { overlayFontSize: opts.overlayFontSize })
      }
      if (opts.answerStyle === 'brief' || opts.answerStyle === 'detailed') {
        store.set('answerStyle', opts.answerStyle)
        sendToOverlay('overlay-display-update', { answerStyle: opts.answerStyle })
      }
      if (opts.overlayAnswerView === 'latest' || opts.overlayAnswerView === 'history') {
        store.set('overlayAnswerView', opts.overlayAnswerView)
        sendToOverlay('overlay-display-update', { overlayAnswerView: opts.overlayAnswerView })
      }
      if (opts.overlayTeleprompter != null) {
        const v = !!opts.overlayTeleprompter
        store.set('overlayTeleprompter', v)
        sendToOverlay('overlay-display-update', { overlayTeleprompter: v })
      }
      if (opts.overlayFocusMode != null) {
        const v = !!opts.overlayFocusMode
        store.set('overlayFocusMode', v)
        sendToOverlay('overlay-display-update', { overlayFocusMode: v })
      }
      if (opts.overlayTranscriptAutoScroll != null) {
        const v = opts.overlayTranscriptAutoScroll !== false
        store.set('overlayTranscriptAutoScroll', v)
        sendToOverlay('overlay-display-update', { overlayTranscriptAutoScroll: v })
      }
      if (opts.overlayLiveTranscriptEnabled != null) {
        const v = opts.overlayLiveTranscriptEnabled !== false
        store.set('overlayLiveTranscriptEnabled', v)
        sendToOverlay('overlay-display-update', { overlayLiveTranscriptEnabled: v })
      }
      if (opts.overlayAnswerPinToTop != null) {
        const v = opts.overlayAnswerPinToTop === true
        store.set('overlayAnswerPinToTop', v)
        sendToOverlay('overlay-display-update', { overlayAnswerPinToTop: v })
      }
      if (opts.keepOverlaySize != null) {
        const v = opts.keepOverlaySize !== false
        store.set('keepOverlaySize', v)
        sendToOverlay('overlay-display-update', { keepOverlaySize: v })
      }
      if (opts.overlayAnswerAutoScroll != null) {
        const v = opts.overlayAnswerAutoScroll === true
        store.set('overlayAnswerAutoScroll', v)
        sendToOverlay('overlay-display-update', { overlayAnswerAutoScroll: v })
      }
      if (opts.assistAutoTrigger != null) {
        const v = opts.assistAutoTrigger === true
        store.set('assistAutoTrigger', v)
        sendToOverlay('overlay-display-update', { assistAutoTrigger: v })
      }
      if (opts.ambientChatEnabled != null) {
        const v = opts.ambientChatEnabled === true
        store.set('ambientChatEnabled', v)
        sendToOverlay('overlay-display-update', { ambientChatEnabled: v })
      }
      if (opts.questionDetection) {
        const v = normalizeQuestionDetection(opts.questionDetection)
        store.set('questionDetection', v)
        sendToOverlay('overlay-display-update', { questionDetection: v })
      }
      if (opts.questionDetectionEngine) {
        const v = normalizeDetectionEngine(opts.questionDetectionEngine)
        store.set('questionDetectionEngine', v)
        sendToOverlay('overlay-display-update', { questionDetectionEngine: v })
      }
      if (opts.answerStructure) {
        store.set('answerStructure', normalizeAnswerStructure(opts.answerStructure))
      }
      if (opts.responseFormat) {
        const v = normalizeResponseFormat(opts.responseFormat)
        store.set('responseFormat', v)
        sendToOverlay('overlay-display-update', { responseFormat: v })
      }
      if (opts.answerLength) {
        const v = normalizeAnswerLength(opts.answerLength)
        store.set('answerLength', v)
        sendToOverlay('overlay-display-update', overlayPayloadForAnswerLength(v))
      }
      if (opts.meetingListenLanguage) {
        const v = normalizeMeetingLanguage(opts.meetingListenLanguage)
        store.set('meetingListenLanguage', v)
        store.set('micListenLanguage', micFromMeetingLanguage(v))
      }
      if (opts.micSensitivity === 'boost' || opts.micSensitivity === 'standard') {
        store.set('micSensitivity', opts.micSensitivity)
        sendToOverlay('overlay-display-update', { micSensitivity: opts.micSensitivity })
      }
      if (typeof opts.width === 'number' || typeof opts.height === 'number') {
        const prev = store.get('overlayBounds') || {}
        // Saved height is the growth cap (settings will not store one under 280). The live window
        // follows content and may be shorter until an answer needs the room.
        const w = typeof opts.width === 'number'
          ? Math.min(860, Math.max(280, Math.round(opts.width)))
          : (prev.width || 400)
        const h = typeof opts.height === 'number'
          ? Math.min(940, Math.max(280, Math.round(opts.height)))
          : (prev.height > 48 ? prev.height : 540)
        // Merge into the freshly read bounds: x/y stay whatever the window really is now.
        store.set('overlayBounds', { ...prev, width: w, height: h })
        if (overlayWindow && !overlayWindow.isDestroyed()) {
          // applyOverlayResize keeps the panel anchored and the window on the screen it is on.
          applyOverlayResize(w, h)
          // The resize re-centres the panel on its anchor, so the saved x/y (from before) are now stale: without this
          // the overlay reopens at the old spot after a restart, shifted and clamped onto the screen.
          saveOverlayPosition()
          requestOverlayHitRegionSync()
        }
        sendToOverlay('overlay-display-update', { width: w, height: h })
      }
      if (opts.uiAccentTheme !== undefined) {
        const v = normalizeStoredUiAccentTheme(opts.uiAccentTheme)
        store.set('uiAccentTheme', v)
        sendToOverlay('ui-accent-update', v)
        sendToSettingsWindow('ui-accent-update', v)
      }
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  })
  ipcMain.on('complete-onboarding', () => {
    markFirstRunOpacityCurrent()
    store.set('hasCompletedOnboarding', true)
    if (!appCoreStarted) finalizeBootstrap()
    if (onboardingWindow && !onboardingWindow.isDestroyed()) {
      onboardingWindow.close()
      onboardingWindow = null
    }
    if (!overlayWindow || overlayWindow.isDestroyed()) createOverlayWindow()
    showOverlay()
  })
}

/**
 * A first run has no pre-2026-11 opacity to convert. initApp's migration treats "onboarding done" as "existing user",
 * and complete-onboarding sets that flag right before it bootstraps, so without this a brand-new user's 0.5 default was
 * squared into 0.3: a near-invisible overlay. Call it BEFORE the onboarding flag is stored.
 */
function markFirstRunOpacityCurrent() {
  if (!hasCompletedOnboardingFlag()) store.set('overlayOpacityMigrated', true)
}
async function initApp() {
  debugLog.installConsoleTap()
  try {
    // The opacity setting used to be applied twice (window x page), so the saved number looked like its square.
    // Convert it once so existing overlays keep their exact look while the slider now tells the truth.
    const migration = migrateLegacyOverlayOpacity({
      opacity: store.get('overlayOpacity'),
      existingUser: store.get('hasCompletedOnboarding') === true,
      alreadyMigrated: store.get('overlayOpacityMigrated') === true,
    })
    if (migration.opacity != null) store.set('overlayOpacity', migration.opacity)
    if (migration.done) store.set('overlayOpacityMigrated', true)
  } catch (_) {
    /* the saved value stays as it is */
  }
  try {
    // A retired NVIDIA model saved by an earlier build would keep showing in Settings (Ask already remaps it).
    const savedNvidiaModel = String(store.get('nvidiaModel') || '').trim()
    if (savedNvidiaModel && isDeprecatedNvidiaChatModel(savedNvidiaModel)) {
      store.set('nvidiaModel', DEFAULT_NVIDIA_CHAT_MODEL)
    }
  } catch (_) {
    /* cosmetic migration only */
  }
  if (debugLog.isDebugLoggingAllowed()) {
    debugLog.setVerboseDebugLogging(store.get('verboseDebugLogging') === true || process.env.VEILASSIST_DEBUG_LOG === '1')
  } else if (store.get('verboseDebugLogging') === true) {
    // A flag saved by an earlier build that still had the Diagnostics toggle: clear it so it can't linger.
    store.set('verboseDebugLogging', false)
  }
  setSttResponsiveness(store.get('sttResponsiveness'))
  // Load the on-device retrieval model in the background so the first Ask does not wait for it.
  if (store.get('retrievalEnabled') === true) {
    void retrievalService.prepare?.('embedding')
    if (store.get('rerankerProvider') === 'onnx') void retrievalService.prepare?.('reranker')
  }
  applyOpenAtLoginSetting(store.get('openAtLogin') === true)
  screenCapture.setOverlayCaptureWrapper(withOverlayExcludedFromScreenCapture)
  const { session } = require('electron')
  /** Packaged `file://` overlay: Chromium checks permissions before requesting; without this, mic/desktop capture can fail silently (dev often still works). */
  const capturePermissions = new Set(['media', 'display-capture', 'screen', 'speaker-selection'])
  const isTrustedRequestUrl = (url) => {
    const u = String(url || '')
    return u.startsWith('file:') || u.startsWith('http://localhost') || u.startsWith('http://127.0.0.1')
  }
  session.defaultSession.setPermissionCheckHandler(
    (_wc, permission, _origin, details) =>
      isTrustedRequestUrl(details?.requestingUrl) && capturePermissions.has(permission),
  )
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb, details) => {
    cb(isTrustedRequestUrl(details?.requestingUrl) && capturePermissions.has(permission))
  })
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    screenCapture
      .getDisplayMediaLoopbackPayload()
      .then((payload) => callback(payload && payload.video ? payload : {}))
      .catch(() => callback({}))
  })
  seedOverlayPositionIfNeeded()
  setupTray()
  applyRuntimeBranding()
  try {
    cropperWindowHelper.preload()
  } catch (e) {
    console.warn('[cropper] preload failed:', e?.message || e)
  }
  setupHotkeys()
  if (shouldUseBackgroundProcessGrouping()) {
    ensureBackgroundOwnerWindow()
  }
  sessionMemory.startInactivityWatcher(() => {
    // End the whole session, not just the UI: leaving sessionActive true kept the
    // mic and STT sockets running invisibly after the inactivity purge.
    if (sessionActive) {
      stopSession().catch((e) => console.warn('[inactivity] stopSession failed:', e?.message || e))
    } else {
      sendToOverlay('session-purge')
      phoneLink.handleDesktopEvent('session-purge')
    }
    lastResponse = ''
  })
  createOverlayWindow()
  // Disguise must run after windows exist so setTitle / setAppDetails stick.
  try {
    syncProcessDisguise(store.get('processDisguiseMode'))
  } catch (_) {}
  showOverlay()
  void syncPhoneLinkAutoStart()
  applyTaskbarVisibility()

  // Defer background polls until after overlay first paint — avoids PowerShell / calendar
  // competing with Chromium compositor on cold start.
  setTimeout(() => {
    startMeetingForegroundPoll()
    startCalendarReminderPoll()
  }, 3000)

  // Pre-load the AI SDK modules (~150 ms of synchronous require work) while the app is idle, so the first
  // Ask does not pay for them on its time-to-first-token. Staggered after the other deferred startup work.
  setTimeout(() => {
    try {
      getAiClient()
    } catch (e) {
      console.warn('[startup] AI client prewarm failed:', e?.message || e)
    }
  }, 7000)

  // Display topology changes: keep the overlay on-screen when monitors are
  // unplugged, rescaled, or reordered (multi-monitor support).
  screen.on('display-removed', () => {
    reseatOverlayIfOffscreen()
    applyTaskbarVisibility()
  })
  screen.on('display-metrics-changed', () => {
    reseatOverlayIfOffscreen()
    if (overlayWindow && !overlayWindow.isDestroyed() && overlayVisible) {
      presentOverlayWindow({ inactive: true })
    }
  })

  // System sleep/wake: re-assert capture protection and overlay state so the
  // assistant is not left hidden, capturable, or stuck mid-animation.
  powerMonitor.on('resume', () => {
    reassertOverlayContentProtection()
    applyContentProtectionAllWindows()
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      if (overlayVisible) presentOverlayWindow({ inactive: true })
      else {
        overlayWindow.setOpacity(0)
        overlayAux?.sync()
      }
      syncOverlayMouseCapture()
    }
    applyTaskbarVisibility()
  })
  try {
    const primary = 'CommandOrControl+Shift+Alt+M'
    const fallback = 'CommandOrControl+Shift+M'
    const triggerMeetingToastTest = () => {
      showMeetingToastFromMain({
        eventId: `dev-toast-${Date.now()}`,
        headline: 'Meeting toast test',
        platform: 'meet',
      })
    }
    const okPrimary = globalShortcut.register(primary, triggerMeetingToastTest)
    if (!okPrimary) globalShortcut.register(fallback, triggerMeetingToastTest)
  } catch (e) {
    console.warn('[meeting-toast] test hotkey register error:', e?.message || e)
  }

  // electron-updater is ~270 ms of synchronous require work. The first update check only runs ~10 s after
  // launch, so load and wire it a few seconds in instead of blocking the main thread (and the renderer's
  // startup IPC) right after the overlay is created. The first check still lands ~10 s after launch.
  if (app.isPackaged) {
    updaterSetupTimer = setTimeout(() => {
      updaterSetupTimer = null
      if (!appQuitting) setupAutoUpdater()
    }, 4000)
  }
}

function readUpdateReleaseChannel() {
  try {
    const channelPath = path.join(process.resourcesPath, 'update-channel.txt')
    if (fs.existsSync(channelPath)) {
      const raw = fs.readFileSync(channelPath, 'utf8').trim()
      if (raw) return raw
    }
  } catch (_) {}
  return 'latest-stag'
}

function setupAutoUpdater() {
  if (!app.isPackaged) return

  const { autoUpdater } = require('electron-updater')
  const channel = readUpdateReleaseChannel()
  const feedBase = `https://github.com/Shlok0095/VeilAssist/releases/download/${channel}/`

  autoUpdater.setFeedURL({ provider: 'generic', url: feedBase })
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.allowPrerelease = channel !== 'latest'

  const check = () => {
    autoUpdater.checkForUpdates().catch((err) => {
      console.error('[autoUpdater] check failed:', err?.message || err)
    })
  }

  updateCheckInterval = setInterval(check, 4 * 60 * 60 * 1000)
  // setupAutoUpdater() itself now starts ~4 s after launch, so 6 s keeps the first check at ~10 s.
  updateCheckKickoffTimer = setTimeout(check, 6000)

  autoUpdater.on('update-available', (info) => {
    showDesktopNotification({
      title: `${getBrandName()} Update`,
      body: `Version ${info.version} is downloading in the background…`,
    })
  })

  autoUpdater.on('update-downloaded', (info) => {
    dialog
      .showMessageBox({
        type: 'info',
        title: 'Update Ready',
        message: `${getBrandName()} ${info.version} has been downloaded.`,
        detail: 'Restart now to apply the update, or it will be applied next time you launch.',
        buttons: ['Restart Now', 'Later'],
        defaultId: 0,
      })
      .then(({ response }) => {
        if (response !== 0) return
        // Tear down sessions/workers first so quitAndInstall's forced quit cannot skip them.
        shutdownApplication()
          .catch(() => {})
          .finally(() => autoUpdater.quitAndInstall(false, true))
      })
      .catch((err) => console.error('[autoUpdater] dialog failed:', err?.message || err))
  })

  autoUpdater.on('error', (err) => {
    console.error('[autoUpdater] error:', err?.message || err)
  })
}

app.whenReady().then(() => {
  // Cross-origin isolation headers for renderer pages (SharedArrayBuffer / WASM if needed).
  // COEP "credentialless" allows CDN subresources without CORP headers.
  const { session } = require('electron')
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Cross-Origin-Opener-Policy': ['same-origin'],
        'Cross-Origin-Embedder-Policy': ['credentialless'],
      },
    })
  })

  setupIPC()
  applyRuntimeBranding()
  if (!hasValidConsent()) createConsentWindow()
  else continueAfterConsent()
}).catch((err) => {
  console.error('[VeilAssist-v2] bootstrap failed:', err)
  app.quit()
})

app.on('window-all-closed', () => {
  // Tray / background app stays alive on Windows/Linux — do NOT strip global
  // shortcuts here. Unregister only happens on real quit (will-quit / shutdown).
  if (process.platform === 'darwin') {
    // macOS may keep the process; keep hotkeys so Dock re-activate still works.
  }
})
// macOS convention: clicking the Dock icon re-opens the overlay.
app.on('activate', () => {
  if (overlayVisible) {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      presentOverlayWindow({ inactive: false })
    } else {
      createOverlayWindow()
      showOverlay()
    }
  } else {
    showOverlay()
  }
})
app.on('before-quit', (event) => {
  // OS-level quits (Ctrl+Q, Alt+F4, logoff) bypass quitApplication(); run the same
  // teardown once, then let quit proceed. appQuitting guards against re-entry when
  // shutdownApplication itself triggers app.quit().
  if (appQuitting) return
  event.preventDefault()
  shutdownApplication()
    .catch((e) => console.warn('[quit] shutdown failed:', e?.message || e))
    .finally(() => app.quit())
})
app.on('will-quit', () => {
  // Synchronous backstop — everything here is idempotent after shutdownApplication().
  hotkeys.unregisterAll()
  localStt.shutdown()
  streamingStt.stopListening()
  phoneLink.stop()
  phoneLinkMic.stop()
  phoneMirror.stop()
})
app.on('second-instance', () => {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    createOverlayWindow()
    showOverlay()
  } else {
    showOverlay()
    try {
      overlayWindow.focus()
    } catch (_) {}
  }
})
}
