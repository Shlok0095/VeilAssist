// Copyright (c) 2026 ShadowAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.

const { contextBridge, ipcRenderer, webUtils } = require('electron')

// IPC allowlist — the renderer must never be able to invoke/send/listen on an
// arbitrary main-process channel (a single XSS in any privileged window would
// otherwise gain the full local IPC surface). These three lists are the exact
// channel names the renderer codebase calls today (renderer -> main direction
// for invoke/send, main -> renderer direction for on/removeAllListeners).
// Extend them here — deliberately, one name at a time — when new IPC is added.
const INVOKE_CHANNELS = new Set([
  'abort-ai', 'accept-mode-suggestion', 'apply-overlay-display', 'ask-ai-with-transcript',
  'auto-answer:endpoint', 'auto-answer:ingest', 'auto-answer:mark-answered',
  'branding:get', 'clipboard-write-text', 'cloud-stt:transcribe-rest', 'consent:complete', 'consent:decline',
  'delete-all-data-relaunch', 'detect-question', 'dismiss-mode-suggestion', 'export-user-data',
  'app:check-for-updates', 'get-all-settings', 'get-app-info', 'get-chat-model-catalog', 'get-desktop-source-id', 'get-hotkeys',
  'get-intelligence-flags', 'get-provider-metadata', 'get-store', 'get-stt-policy',
  'get-stt-provider-metadata', 'get-transcription-config', 'get-window-bounds', 'overlay-aux:get-state', 'overlay:get-geometry', 'global-chat:clear',
  'google-calendar:cancel-connect', 'google-calendar:connect', 'google-calendar:disconnect',
  'google-calendar:get-status', 'google-calendar:list-upcoming', 'help:get-doc',
  'connectors:get-catalog', 'connectors:get-status', 'connectors:remove', 'connectors:rules:clear-log', 'connectors:rules:list',
  'connectors:rules:remove', 'connectors:rules:save', 'connectors:rules:set-paused', 'connectors:save', 'connectors:send', 'connectors:test',
  'gmail:cancel-connect', 'gmail:connect', 'gmail:disconnect', 'gmail:get-status',
  'hindsight-local:status', 'hotkeys:invoke', 'hotkeys:reregister', 'hotkeys:set-suspended', 'hotkeys:status',
  'launcher:open-overlay', 'launcher:open-settings',
  'launcher:toggle-session', 'legal:open', 'list-remote-models', 'local-stt:feed-pcm', 'local-stt:flush',
  'local-stt:model-info', 'local-stt:prepare', 'local-stt:stop', 'local-stt:stream-start',
  'diagnostic-report:export',
  'long-term-memory:clear', 'meeting-sessions:ask', 'meeting-sessions:clear', 'meeting-sessions:delete',
  'meeting-sessions:export', 'meeting-sessions:follow-up-draft', 'meeting-sessions:get',
  'meeting-sessions:list', 'meeting-sessions:update-speakers', 'memory:search-past-meetings',
  'usage:clear', 'usage:get',
  'mode-document:parse', 'nvidia-nim:transcribe-wav', 'overlay:set-ignore-mouse-events', 'parse-playbook', 'register-user-file',
  'resume-profile:parse',
  'retrieval:get-catalog', 'retrieval:get-status', 'retrieval:prepare', 'retrieval:reindex', 'retrieval:remove-model', 'retrieval:test',
  'phone-link:regenerate-token', 'phone-link:status', 'phone-mirror:list-devices', 'phone-mirror:probe',
  'phone-mirror:queue-screenshot', 'phone-mirror:start', 'phone-mirror:status', 'phone-mirror:stop',
  'process-disguise:get', 'process-disguise:list', 'process-disguise:set',
  'protection:get', 'protection:set',
  'quit-confirm:ready', 'resize-window', 'screenshot:clear', 'screenshot:delete', 'screenshot:get-queue',
  'screenshot:get-view', 'screenshot:set-view',
  'screenshot:take', 'screenshot:take-selective',
  'session-active', 'session-start-confirmed', 'session-transcript-append',
  'set-overlay-position-preset', 'set-store', 'show-open-dialog', 'skills:delete', 'skills:get',
  'skills:list', 'skills:save', 'streaming-stt:flush', 'streaming-stt:start', 'streaming-stt:stop',
  'speech-edge:get-state', 'transcription:get-paused', 'transcription:set-paused',
  'test-api', 'update-hotkey', 'window:close', 'window:is-maximized', 'window:maximize-toggle', 'window:minimize',
])
const SEND_CHANNELS = new Set([
  'app-quit', 'complete-onboarding', 'local-stt:speech-ended', 'local-stt:write-chunk', 'open-settings',
  'overlay-hide', 'overlay-aux:drag', 'overlay-aux:pill-size', 'overlay-ui-action', 'overlay-ui-state', 'overlay-resize-end', 'overlay-resize-start', 'overlay:resize-live',
  'overlay:update-hit-regions', 'quit-confirm:decide', 'shadowassist-stream-ended',
  'speech-edge:note', 'streaming-stt:speech-ended', 'streaming-stt:write-chunk', 'ui-toggle-session',
])
const ON_CHANNELS = new Set([
  'ai-aborted', 'ai-error', 'ai-no-output', 'ai-start', 'ai-thinking', 'ai-token', 'audio-levels', 'auto-answer-dispatch', 'branding-updated',
  'clear-conversation', 'context-prompt-update', 'disguise-changed', 'local-stt:transcript',
  'connectors:auto-send-result', 'meeting-summary-status', 'mode-suggestion', 'overlay-display-update', 'overlay-mouse-passthrough',
  'overlay-aux:state', 'overlay-request-hit-regions', 'overlay-ui-action', 'overlay-visibility', 'overlay:focus-input', 'prompt-audio-consent',
  'quit-confirm-payload', 'screenshot:capture-phase', 'screenshot:error', 'screenshot:queue-cleared', 'screenshot:queued', 'scroll', 'scroll-code',
  'session-purge', 'session-status', 'settings-navigate', 'settings-toast', 'speech-edge', 'stt-stall', 'stt-stall-recover',
  'stealth-mode-update', 'streaming-stt:transcript', 'transcription-paused', 'trigger-ask-ai',
  'trigger-follow-up', 'ui-accent-update', 'verbose-logging-changed', 'window:maximize-changed',
])

let verboseLogging = false

function setVerboseLoggingFlag(v) {
  verboseLogging = !!v
}

ipcRenderer.invoke('get-store', 'verboseDebugLogging').then((v) => setVerboseLoggingFlag(v === true)).catch(() => {})
ipcRenderer.on('verbose-logging-changed', (_e, v) => setVerboseLoggingFlag(v))

function patchConsoleForward() {
  const orig = {
    log: console.log.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
  }
  const forward = (level, origFn, args) => {
    origFn(...args)
    if (!verboseLogging) return
    try {
      const text = args
        .map((a) => {
          if (a instanceof Error) return a.stack || a.message
          if (typeof a === 'object') {
            try {
              return JSON.stringify(a)
            } catch {
              return String(a)
            }
          }
          return String(a)
        })
        .join(' ')
      ipcRenderer.send('debug-log:forward', level, text)
    } catch (_) {}
  }
  console.log = (...args) => forward('LOG', orig.log, args)
  console.warn = (...args) => forward('WARN', orig.warn, args)
  console.error = (...args) => forward('ERROR', orig.error, args)
}

patchConsoleForward()

contextBridge.exposeInMainWorld('shadowAPI', {
  setProtection: (enabled) => ipcRenderer.invoke('protection:set', enabled),
  getProtection: () => ipcRenderer.invoke('protection:get'),
  /** Absolute path for a drag-dropped File (Electron webUtils). */
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || ''
    } catch {
      return ''
    }
  },
  invoke: (channel, ...args) => {
    if (!INVOKE_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`Blocked IPC invoke on unlisted channel: ${channel}`))
    }
    return ipcRenderer.invoke(channel, ...args)
  },
  send: (channel, ...args) => {
    if (!SEND_CHANNELS.has(channel)) {
      console.warn(`[preload] Blocked IPC send on unlisted channel: ${channel}`)
      return
    }
    ipcRenderer.send(channel, ...args)
  },
  /** Synchronous brand snapshot (sendSync) so first paint shows the custom brand. */
  getBrandingSync: () => {
    try {
      return ipcRenderer.sendSync('branding:get-sync')
    } catch (_) {
      return null
    }
  },
  on: (channel, listener) => {
    if (!ON_CHANNELS.has(channel)) {
      console.warn(`[preload] Blocked IPC listener on unlisted channel: ${channel}`)
      return () => {}
    }
    const wrapped = (_event, ...args) => listener(...args)
    ipcRenderer.on(channel, wrapped)
    return () => {
      try {
        ipcRenderer.removeListener(channel, wrapped)
      } catch (_) {}
    }
  },
  removeAllListeners: (channel) => {
    if (!ON_CHANNELS.has(channel)) return
    ipcRenderer.removeAllListeners(channel)
  },
})
