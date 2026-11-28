// Copyright (c) 2026 VeilAssist. All rights reserved.
// Static index behind the in-window settings search. Every `anchor` / `data-settings-anchor` in
// renderer/settings/*.jsx has exactly one entry here (scripts/test-settings-ux-contract.cjs enforces it),
// so a row that exists in the UI can always be found, opened and focused from the search box.
//
// Entry: { section, tab, label, hint, keywords?, via? }
//   section  the anchor id on the row / section / collapsible
//   tab      the tab id from SETTINGS_TABS
//   via      anchor of an enclosing collapsible that is not mounted while closed; search opens that instead
// Plain JS with explicit .js imports so Node can load it in tests.

import { HOTKEY_DEFS } from './settingsConstants.js'

/** @type {{ section: string, tab: string, label: string, hint: string, keywords?: string }[]} */
const STATIC_ENTRIES = [
  // Profile
  { tab: 'profile', section: 'personal-background', label: 'Personal background', hint: 'Resume text and job description for interview answers', keywords: 'resume cv jd job description personal background interview' },
  { tab: 'profile', section: 'skills', label: 'Skills', hint: 'Custom /skill instructions for the overlay', keywords: 'skills slash command skill.md humanize' },
  { tab: 'profile', section: 'modes', label: 'Modes', hint: 'Interview, Meeting or General', keywords: 'mode interview meeting general switch' },
  { tab: 'profile', section: 'mode-materials', label: 'Resumes and documents', hint: 'Upload a resume, meeting prompt or purpose documents', keywords: 'resume cv upload document purpose prompt pdf docx word' },

  // AI Provider
  { tab: 'ai', section: 'provider', label: 'AI provider', hint: 'Choose the service that writes answers', keywords: 'openai claude anthropic groq nvidia gemini deepseek vendor llm' },
  { tab: 'ai', section: 'api-key', label: 'API key', hint: 'Save the key for your AI provider', keywords: 'secret token credential' },
  { tab: 'ai', section: 'model', label: 'Model', hint: 'Pick the chat model and sync the list', keywords: 'chat model sync vision' },
  { tab: 'ai', section: 'test-connection', label: 'Test connection', hint: 'Check that your key and model work', keywords: 'verify sync models' },
  { tab: 'ai', section: 'fallback-provider', label: 'Fallback provider', hint: 'Backup provider if the main one fails', keywords: 'backup rate limit 403 timeout' },

  // Retrieval
  { tab: 'retrieval', section: 'retrieval-toggle', label: 'Find the right passages', hint: 'Use only the resume and document passages that answer each question', keywords: 'retrieval smart retrieval embeddings reranker documents passages resume rag on off' },
  { tab: 'retrieval', section: 'retrieval-stage-tabs', label: 'Embedding or Reranker', hint: 'Switch between embedding and reranker settings', keywords: 'retrieval embedding reranker tabs' },
  { tab: 'retrieval', section: 'embedding-provider', label: 'Embedding provider', hint: 'Where passages are matched to your question', keywords: 'embeddings on device onnx ai model voyage nvidia local keywords hosted retrieval documents passages' },
  { tab: 'retrieval', section: 'embedding-model', label: 'Embedding model', hint: 'The model that matches passages to a question', keywords: 'embeddings voyage retrieval documents passages vector' },
  { tab: 'retrieval', section: 'embedding-models', label: 'On-device embedding models', hint: 'Browse, download, switch to, test or remove a model that runs on this PC', keywords: 'models list download install remove delete use switch test onnx on device ai model hugging face size languages license multilingual recommended installed embeddings retrieval local' },
  { tab: 'retrieval', section: 'embedding-dimensions', label: 'Embedding dimensions', hint: 'Size of each passage fingerprint', keywords: 'embeddings voyage retrieval vector size' },
  { tab: 'retrieval', section: 'voyage-key', label: 'Voyage API key', hint: 'Key for embeddings and the reranker', keywords: 'api key secret token voyage embeddings reranker retrieval' },
  { tab: 'retrieval', section: 'embedding-test', label: 'Test embedding model', hint: 'Check that your key and model work', keywords: 'embeddings voyage verify retrieval api key' },
  { tab: 'retrieval', section: 'reranker-provider', label: 'Reranker provider', hint: 'Optional: who re-orders the best passages', keywords: 'reranker rerank optional on device onnx voyage nvidia local keywords retrieval documents passages' },
  { tab: 'retrieval', section: 'reranker-model', label: 'Reranker model', hint: 'The model that orders the best passages', keywords: 'reranker rerank voyage retrieval documents passages' },
  { tab: 'retrieval', section: 'reranker-models', label: 'On-device reranker models', hint: 'Browse, download, switch to, test or remove a reranker, or choose no reranker', keywords: 'models list download install remove delete use switch test onnx on device ai model hugging face size license recommended installed reranker rerank no reranker none retrieval local' },
  { tab: 'retrieval', section: 'custom-reranker', label: 'Custom reranker server', hint: 'Rank passages with a server you run yourself (TEI, Infinity, LM Studio)', keywords: 'custom reranker server tei infinity lm studio llama.cpp cohere jina self hosted own server address url endpoint api key model name request format rerank local network retrieval passages', via: 'reranker-provider' },
  { tab: 'retrieval', section: 'reranker-test', label: 'Test reranker', hint: 'Check that your key and model work', keywords: 'reranker rerank voyage verify retrieval api key' },
  { tab: 'retrieval', section: 'fallback-local', label: 'Fall back to local ranking', hint: 'Rank on this device if a hosted call fails', keywords: 'retrieval embeddings reranker fallback offline keyword documents passages' },
  { tab: 'retrieval', section: 'reindex', label: 'Re-index documents', hint: 'Rebuild the passage index for your resumes and documents', keywords: 'retrieval embeddings reranker index passages documents rebuild refresh' },
  { tab: 'intelligence', section: 'smart-features', label: 'Enable smart features', hint: 'Master switch for routing, memory, mode detect and follow-up continuity', keywords: 'intelligence smart features master routing memory' },
  { tab: 'intelligence', section: 'intelligence-master', label: 'Smart features overview', hint: 'Master card for intelligence features', keywords: 'intelligence master overview' },
  { tab: 'intelligence', section: 'intel-routing', label: 'Smart context routing', hint: 'Include resume and documents only when needed', keywords: 'intelligence routing resume jd context' },
  { tab: 'intelligence', section: 'intel-ltm', label: 'Long-term memory', hint: 'Recall past meeting summaries', keywords: 'intelligence memory recall meetings' },
  { tab: 'intelligence', section: 'intel-modeDetect', label: 'Auto-detect meeting type', hint: 'Suggest profile modes from live speech', keywords: 'intelligence mode detect meeting' },
  { tab: 'intelligence', section: 'intel-followUpContinuity', label: 'Follow-up source continuity', hint: 'Keep the same evidence on bare follow-ups', keywords: 'intelligence follow-up continuity sources' },
  { tab: 'intelligence', section: 'intel-followUpDraft', label: 'Smart follow-up drafts', hint: 'Generate a follow-up email from session decisions', keywords: 'intelligence follow-up draft email' },
  { tab: 'intelligence', section: 'intel-vectorMemory', label: 'Vector memory', hint: 'Semantic recall over past meetings', keywords: 'intelligence vector memory semantic' },
  { tab: 'intelligence', section: 'intel-globalMeetingSearch', label: 'Search past meetings', hint: 'Past-meeting search pill in the overlay', keywords: 'intelligence search meetings' },
  { tab: 'intelligence', section: 'intel-profileTreeV2', label: 'Stronger candidate voice', hint: 'Anchor answers to resume and JD sections', keywords: 'intelligence profile tree voice' },
  { tab: 'intelligence', section: 'intel-answerDiversity', label: 'Answer diversity', hint: 'Slight phrasing variation across similar asks', keywords: 'intelligence diversity phrasing' },
  { tab: 'intelligence', section: 'intel-referenceVectorIndex', label: 'Reference file vectors', hint: 'Embed playbook and reference chunks', keywords: 'intelligence reference vectors' },
  { tab: 'intelligence', section: 'external-recall', label: 'External recall', hint: 'Optional gateway or Hindsight-compatible service', keywords: 'intelligence hindsight recall gateway' },
  { tab: 'intelligence', section: 'recall-provider', label: 'Recall provider', hint: 'Local only, gateway, or external recall', keywords: 'intelligence recall provider' },
  { tab: 'intelligence', section: 'recall-url', label: 'Recall URL', hint: 'Gateway or external recall endpoint', keywords: 'intelligence recall url' },
  { tab: 'intelligence', section: 'recall-key', label: 'Recall API key', hint: 'Bearer token for external recall', keywords: 'intelligence recall api key' },
  { tab: 'intelligence', section: 'recall-autostart', label: 'Auto-start local gateway', hint: 'Start the local recall gateway when Listen starts', keywords: 'intelligence gateway autostart' },
  { tab: 'intelligence', section: 'clear-memory', label: 'Clear long-term memory', hint: 'Wipe local recall entries', keywords: 'intelligence clear memory wipe' },
  { tab: 'intelligence', section: 'clear-memory-action', label: 'Clear memory button', hint: 'Wipe local recall entries now', keywords: 'intelligence clear memory action' },
  { tab: 'intelligence', section: 'customize', label: 'Customize', hint: 'Optional advanced intelligence flags', keywords: 'intelligence customize advanced vector diversity' },

  // Audio
  { tab: 'audio', section: 'microphone', label: 'Microphone settings', hint: 'What Listen captures', keywords: 'mic capture audio' },
  { tab: 'audio', section: 'microphone-toggle', label: 'Microphone on or off', hint: 'Turn off to use screen questions only', keywords: 'mic mute audio listen' },
  { tab: 'audio', section: 'mic-device', label: 'Microphone device', hint: 'Choose which input Listen uses', keywords: 'input device refresh' },
  { tab: 'audio', section: 'transcript-speed', label: 'Transcript speed', hint: 'How quickly a sentence counts as finished', keywords: 'latency delay pause silence flush fast balanced responsiveness live transcript' },
  { tab: 'audio', section: 'transcription-pause', label: 'Pause transcription', hint: 'Feed silence to STT while Listen stays connected', keywords: 'pause transcription mute captions soft mute silence listen' },
  { tab: 'audio', section: 'mic-sensitivity', label: 'Mic sensitivity', hint: 'Boost quiet microphones', keywords: 'gain boost quiet volume' },
  { tab: 'audio', section: 'listen-language', label: 'Speech language', hint: 'The language you speak', keywords: 'listen language accent recognition stt' },
  { tab: 'audio', section: 'speech-recognition', label: 'Speech recognition', hint: 'Where your voice is turned into text', keywords: 'stt transcription whisper' },
  { tab: 'audio', section: 'processing', label: 'Processing: local or cloud', hint: 'Transcribe on this PC or with a cloud provider', keywords: 'local cloud on-device stt' },
  { tab: 'audio', section: 'local-model', label: 'Local speech model', hint: 'Moonshine model used on this PC', keywords: 'moonshine whisper offline' },
  { tab: 'audio', section: 'stt-provider', label: 'Speech provider', hint: 'Cloud provider for speech recognition', keywords: 'deepgram elevenlabs azure google soniox groq stt' },
  { tab: 'audio', section: 'stt-key', label: 'Speech provider API key', hint: 'Key for the cloud speech provider', keywords: 'stt secret token' },
  { tab: 'audio', section: 'stt-model', label: 'Speech model', hint: 'Model or region for the cloud provider', keywords: 'stt region azure soniox deepgram' },
  { tab: 'audio', section: 'stt-nvidia-function', label: 'NVIDIA function ID (advanced)', hint: 'Override the built-in Parakeet speech function', keywords: 'nvidia parakeet nvcf function id override replaced stt' },
  { tab: 'audio', section: 'stt-azure-language', label: 'Azure language (advanced)', hint: 'Override the Listen language with an Azure locale', keywords: 'azure locale en-gb en-us hi-in en-in language override stt' },
  { tab: 'audio', section: 'backup-keys', label: 'Backup provider keys', hint: 'Keys for providers you are not using now', keywords: 'stt keys deepgram elevenlabs azure soniox' },
  { tab: 'audio', section: 'speaker-diarization', label: 'Speaker labels', hint: 'Label who is speaking in the live transcript', keywords: 'diarization speakers labels who said deepgram soniox parakeet' },

  // General
  { tab: 'display', section: 'detectable', label: 'Detectable', hint: 'Hide the overlay from screen shares and recordings', keywords: 'undetectable stealth screen share capture hide' },
  { tab: 'display', section: 'theme', label: 'Theme', hint: 'Customize how VeilAssist looks on your device', keywords: 'appearance dark light mode color system' },
  { tab: 'display', section: 'open-at-login', label: 'Open when you log in', hint: 'Opens automatically when you log in to your computer', keywords: 'startup boot autostart login' },
  { tab: 'display', section: 'response-language', label: 'Language', hint: 'Language used for AI answers', keywords: 'translate hindi spanish language output interface' },
  { tab: 'display', section: 'version', label: 'Version', hint: 'Installed VeilAssist version', keywords: 'build release about' },
  { tab: 'display', section: 'advanced-settings', label: 'Show advanced settings', hint: 'Auto Answer, Process Disguise and other advanced options', keywords: 'advanced process disguise auto answer' },
  { tab: 'display', section: 'protect-shortcuts', label: 'Protect shortcuts', hint: 'Keeps shortcuts from typing into the app below', keywords: 'hotkeys global shortcut protect antivirus' },
  { tab: 'display', section: 'auto-answer', label: 'Auto Answer', hint: 'Answers appear when the interviewer finishes a question', keywords: 'auto answer detect question listen speech beta' },
  { tab: 'display', section: 'ambient-chat', label: 'Ambient AI Chat', hint: 'Meetings start without capturing mic or system audio', keywords: 'ambient chat no capture mic system audio' },
  { tab: 'display', section: 'question-detection', label: 'Question detection', hint: 'Strict, balanced or lenient question sensitivity', keywords: 'sensitivity strict lenient' },
  { tab: 'display', section: 'question-detection-engine', label: 'Detection engine', hint: 'AI judge or rules-only detection', keywords: 'rules ai judge engine' },
  { tab: 'display', section: 'process-disguise', label: 'Process Disguise', hint: 'Show another name in Task Manager', keywords: 'disguise process title command prompt task manager settings stealth' },
  { tab: 'display', section: 'answer-preferences', label: 'Answer preferences', hint: 'How Ask AI writes what you say next', keywords: 'answers writing structure format length', via: 'answer-preferences' },
  { tab: 'display', section: 'answers', label: 'Answer settings', hint: 'How Ask AI writes what you say next', keywords: 'answers writing', via: 'answer-preferences' },
  { tab: 'display', section: 'conversation-memory', label: 'Conversation memory', hint: 'How much of the conversation the AI remembers', keywords: 'context window transcript history 30s 1m' },
  { tab: 'display', section: 'custom-instructions', label: 'Custom instructions', hint: 'Extra guidance appended to every answer', keywords: 'prompt style tone filler' },
  { tab: 'display', section: 'answer-structure', label: 'Answer structure', hint: 'STAR, CAR, SOAR and other frameworks', keywords: 'star car soar par behavioral' },
  { tab: 'display', section: 'response-format', label: 'Response format', hint: 'Bullets, conversational or example-driven', keywords: 'bullets spoken style' },
  { tab: 'display', section: 'answer-length', label: 'Answer length', hint: 'Short, medium or long answers', keywords: 'tokens verbose brief' },

  // Overlay
  { tab: 'overlay', section: 'opacity', label: 'Window opacity', hint: 'How see-through the overlay is', keywords: 'transparency transparent subtle clear' },
  { tab: 'overlay', section: 'font-size', label: 'Font size', hint: 'Size of answer and question text', keywords: 'text small large standard' },
  { tab: 'overlay', section: 'show-transcript', label: 'Show transcript', hint: 'Live captions in the overlay', keywords: 'captions live transcript' },
  { tab: 'overlay', section: 'teleprompter', label: 'Teleprompter', hint: 'Larger type, minimal chrome', keywords: 'reading mode' },
  { tab: 'overlay', section: 'focus-mode', label: 'Focus mode', hint: 'Hide the input for more answer space', keywords: 'reading mode input' },
  { tab: 'overlay', section: 'answer-history', label: 'Answer history', hint: 'Whole thread, or only the newest exchange', keywords: 'latest full history thread exchange' },
  { tab: 'overlay', section: 'pin-answers', label: 'Pin answers to top', hint: 'Open a new answer at its first line instead of following it', keywords: 'scroll stream reading' },
  { tab: 'overlay', section: 'mouse-passthrough', label: 'Mouse passthrough', hint: 'Clicks pass through the overlay', keywords: 'click through' },
  { tab: 'overlay', section: 'hide-from-taskbar', label: 'Hide from taskbar', hint: 'Keep the app off the Windows taskbar', keywords: 'stealth taskbar icon' },
  { tab: 'overlay', section: 'panel-size', label: 'Panel size', hint: 'Width and height of the expanded overlay', keywords: 'width height resize dimensions' },
  { tab: 'overlay', section: 'keep-overlay-size', label: 'Keep overlay size', hint: 'Stay as wide and tall as it got, instead of shrinking back', keywords: 'width height shrink expand resize remember' },
  { tab: 'overlay', section: 'move-overlay', label: 'Move overlay to', hint: 'Snap the overlay to a screen corner', keywords: 'position snap corner top right left bottom center' },

  // Shortcuts (one entry per action is added below)
  { tab: 'keybinds', section: 'shortcuts', label: 'Keyboard shortcuts', hint: 'Change a shortcut, or reset them all to default', keywords: 'hotkeys keybinds keys restore reset defaults' },

  // Meetings
  { tab: 'meetings', section: 'calendar', label: 'Google Calendar', hint: 'Upcoming meetings and reminders', keywords: 'gcal connect disconnect' },
  { tab: 'meetings', section: 'calendar-account', label: 'Google account', hint: 'Connect, refresh or disconnect', keywords: 'sign in google calendar connect' },
  { tab: 'meetings', section: 'calendar-developer-setup', label: 'Google OAuth credentials', hint: 'Developer setup for builds without bundled credentials', keywords: 'oauth client id secret developer' },
  { tab: 'meetings', section: 'reminders', label: 'Start-time reminders', hint: 'Notify before accepted meetings start', keywords: 'notification calendar' },
  { tab: 'meetings', section: 'reminder-time', label: 'Reminder time', hint: 'How early the reminder appears', keywords: 'minutes before' },
  { tab: 'meetings', section: 'meeting-detection', label: 'Meeting app detection', hint: 'Toast when Zoom, Teams, Meet or Webex is active', keywords: 'zoom teams meet webex toast' },
  { tab: 'meetings', section: 'follow-up-drafts', label: 'Smart follow-up drafts', hint: 'AI follow-up email from session decisions', keywords: 'email summary action items' },
  { tab: 'meetings', section: 'upcoming-meetings', label: 'Upcoming meetings', hint: 'Your next accepted calendar events', keywords: 'schedule events join link' },
  { tab: 'meetings', section: 'upcoming-day', label: 'Upcoming meetings day', hint: 'Choose which day to list', keywords: 'date calendar picker' },
  { tab: 'meetings', section: 'session-recaps', label: 'Session recaps', hint: 'Saved notes from past sessions', keywords: 'recap summary export delete notes' },

  // Connectors
  { tab: 'connectors', section: 'send-recap', label: 'Send a recap', hint: 'Open a saved meeting and choose Send to, then pick a tool', keywords: 'connectors integrations send share export recap meeting slack notion gmail hubspot affinity webhook' },
  { tab: 'connectors', section: 'connector-slack', label: 'Slack', hint: 'Post the meeting recap to a Slack channel', keywords: 'connector integration webhook channel message incoming webhook' },
  { tab: 'connectors', section: 'connector-notion', label: 'Notion', hint: 'Save the meeting recap as a new Notion page', keywords: 'connector integration token page workspace notes' },
  { tab: 'connectors', section: 'connector-gmail', label: 'Gmail', hint: 'Create a draft email with the meeting recap', keywords: 'connector integration google email draft mail connect' },
  { tab: 'connectors', section: 'connector-hubspot', label: 'HubSpot', hint: 'Log the meeting recap as a note on a contact', keywords: 'connector integration crm contact note token private app' },
  { tab: 'connectors', section: 'connector-affinity', label: 'Affinity', hint: 'Add the meeting recap as a note on a person', keywords: 'connector integration crm person note api key' },
  { tab: 'connectors', section: 'connector-webhook', label: 'Webhook', hint: 'Send the recap as JSON to a web address you control', keywords: 'connector integration zapier make n8n json url signing secret automation' },
  { tab: 'connectors', section: 'connectors-master', label: 'Connections overview', hint: 'How many connectors are ready and where Send lives', keywords: 'connections ready send recap overview' },
  { tab: 'connectors', section: 'automatic-sending', label: 'Automatic sending', hint: 'Rules that send a recap to a connector when a saved meeting matches', keywords: 'automatic auto send rules recap connector slack notion gmail hubspot affinity webhook meeting mode minutes transcript summary' },
  { tab: 'connectors', section: 'automatic-sending-pause', label: 'Pause automatic sending', hint: 'Stop every automatic rule at once; your rules stay saved', keywords: 'pause stop automatic sending rules off switch disable' },
  { tab: 'connectors', section: 'automatic-send-log', label: 'Recent automatic sends', hint: 'What the automatic rules sent, and what failed or was skipped', keywords: 'automatic log history recent sent failed skipped clear rules recap' },

  // Companion (Phone Link) — Android mirror tools/device/size/include/window live under via: 'android-mirror'
  { tab: 'phone', section: 'companion-master', label: 'Companion', hint: 'Phone teleprompter companion on your LAN', keywords: 'companion phone link mobile pair qr wifi teleprompter' },
  { tab: 'phone', section: 'phone-link', label: 'Phone Link', hint: 'Pair a phone over Wi-Fi with a QR code', keywords: 'companion mobile pair qr wifi phone' },
  { tab: 'phone', section: 'phone-link-toggle', label: 'Phone Link on or off', hint: 'Let a phone connect to this PC', keywords: 'companion mobile' },
  { tab: 'phone', section: 'remote-mic', label: 'Remote mic', hint: "Use the phone's microphone while linked", keywords: 'phone microphone audio companion' },
  { tab: 'phone', section: 'pairing-qr', label: 'Pairing QR code', hint: 'Scan with the phone to link it', keywords: 'qr scan token companion' },
  { tab: 'phone', section: 'phone-server', label: 'Phone Link server', hint: 'Port and connected phones', keywords: 'status firewall port running companion' },
  { tab: 'phone', section: 'android-mirror', label: 'Android mirror', hint: 'Mirror an Android phone over USB with scrcpy', keywords: 'scrcpy adb usb screen mirror companion' },
  { tab: 'phone', section: 'mirror-tools', label: 'adb and scrcpy tools', hint: 'Check the required tools are installed', keywords: 'android mirror adb scrcpy path', via: 'android-mirror' },
  { tab: 'phone', section: 'mirror-device', label: 'Android device', hint: 'Pick which phone to mirror', keywords: 'android mirror usb debugging', via: 'android-mirror' },
  { tab: 'phone', section: 'mirror-max-size', label: 'Mirror max width', hint: 'Largest mirror dimension in pixels', keywords: 'android mirror scrcpy size resolution', via: 'android-mirror' },
  { tab: 'phone', section: 'mirror-include-in-ask', label: 'Include phone in Ask', hint: 'Attach the phone screen to Ask', keywords: 'android mirror screenshot', via: 'android-mirror' },
  {
    tab: 'phone',
    section: 'mirror-queue-screenshot',
    label: 'Queue phone screenshot',
    hint: 'Add the current phone screen to the overlay Ask queue',
    keywords: 'android mirror screenshot queue ctrl',
    via: 'android-mirror',
  },
  { tab: 'phone', section: 'mirror-window', label: 'Mirror window', hint: 'Start or stop the scrcpy window', keywords: 'android mirror start stop', via: 'android-mirror' },

  // Privacy
  { tab: 'privacy', section: 'process-disguise', label: 'Process Disguise', hint: 'Show another name in Task Manager', keywords: 'disguise process title command prompt task manager settings stealth' },
  { tab: 'privacy', section: 'hide-from-capture', label: 'Hide from screen capture', hint: 'Harder to capture in shares and recordings', keywords: 'stealth invisible content protection undetectable' },
  { tab: 'privacy', section: 'do-not-save-meetings', label: "Don't save meeting recaps", hint: 'Stop Listen will not write a recap', keywords: 'recap history privacy' },
  { tab: 'privacy', section: 'sent-to-services', label: 'What can be sent to other services', hint: 'Your AI provider and smart retrieval', keywords: 'third party provider voyage nvidia upload send data retrieval embeddings' },
  { tab: 'privacy', section: 'your-data', label: 'Your data', hint: 'Export or delete local data', keywords: 'gdpr local storage' },
  { tab: 'privacy', section: 'export-data', label: 'Export my data', hint: 'Save your profile, recaps and preferences to a file', keywords: 'download backup json' },
  { tab: 'privacy', section: 'delete-data', label: 'Delete all my data', hint: 'Erase your profile, recaps, keys and sign-ins from this device', keywords: 'wipe remove reset erase' },

  // Help
  { tab: 'help', section: 'faq', label: 'FAQ', hint: 'Common questions', keywords: 'questions answers help' },
  { tab: 'help', section: 'guide', label: 'Full guide', hint: 'The complete user guide', keywords: 'documentation manual docs' },
  { tab: 'help', section: 'support', label: 'Support', hint: 'Fixes and where to get help', keywords: 'problem bug contact troubleshooting' },
  { tab: 'help', section: 'app-version', label: 'App version', hint: 'Include this when you contact support', keywords: 'version build number' },

  // About
  { tab: 'about', section: 'usage', label: 'Usage on this device', hint: 'Local ask counters only', keywords: 'usage asks counters local' },
  { tab: 'about', section: 'usage-asks', label: 'Asks completed', hint: 'Successful answers from the overlay or Global Chat', keywords: 'usage asks completed' },
  { tab: 'about', section: 'usage-screen', label: 'Asks with screen', hint: 'Asks that included a screenshot', keywords: 'usage vision screen' },
  { tab: 'about', section: 'usage-last-provider', label: 'Last provider', hint: 'Most recent AI provider used for an ask', keywords: 'usage last provider model' },
  { tab: 'about', section: 'diagnostic', label: 'Diagnostic report', hint: 'Export a non-secret settings snapshot for support', keywords: 'diagnostic export json support' },
]

const HOTKEY_ENTRIES = HOTKEY_DEFS.map((d) => ({
  tab: 'keybinds',
  section: `hotkey-${d.action}`,
  label: d.label,
  hint: 'Keyboard shortcut',
  keywords: 'shortcut hotkey keybind keys',
}))

export const SETTINGS_REGISTRY = [...STATIC_ENTRIES, ...HOTKEY_ENTRIES]

function norm(text) {
  return String(text || '').toLowerCase()
}

/**
 * Rank registry entries for a query. Every query word must appear somewhere in the entry
 * (label, hint, keywords, tab name). Label hits rank above hint hits; word-start hits above substrings.
 * @param {string} query
 * @param {{ tabLabels?: Record<string, string>, limit?: number, registry?: typeof SETTINGS_REGISTRY }} [opts]
 */
export function searchSettings(query, opts = {}) {
  const { tabLabels = {}, limit = 8, registry = SETTINGS_REGISTRY } = opts
  const words = norm(query).split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const scored = []
  for (const entry of registry) {
    const label = norm(entry.label)
    const hint = norm(entry.hint)
    const keywords = norm(entry.keywords)
    const tabName = norm(tabLabels[entry.tab] || entry.tab)
    let score = 0
    let all = true
    for (const w of words) {
      let s = 0
      if (label.startsWith(w)) s = 100
      else if (label.includes(` ${w}`)) s = 80
      else if (label.includes(w)) s = 60
      else if (keywords.includes(w) || hint.includes(w)) s = 30
      else if (tabName.includes(w)) s = 10
      if (!s) {
        all = false
        break
      }
      score += s
    }
    if (all) scored.push({ entry, score })
  }
  scored.sort((a, b) => b.score - a.score || a.entry.label.localeCompare(b.entry.label))
  return scored.slice(0, limit).map((x) => x.entry)
}
