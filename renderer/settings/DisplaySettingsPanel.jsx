// Copyright (c) 2026 VeilAssist. All rights reserved.
// General tab — layout aligned to reference General settings (VeilAssist features only).
// App rows → Show advanced (Do not save meetings + Process Disguise tiles) → Answers.

import React, { useMemo, useState } from 'react'
import { ChevronDown } from './icons'
import { DEFAULT_HOTKEYS_MAP, SETTINGS_DEFAULTS } from './settingsConstants'
import {
  CheckmarkSelect,
  SegmentedControl,
  SettingsFieldHint,
  SettingsFieldLabel,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  ToggleSwitch,
} from './SettingsComponents'
import {
  ANSWER_STRUCTURES,
  RESPONSE_FORMATS,
  ANSWER_LENGTHS,
} from '../shared/interviewSettings'
import { listAiResponseLanguages } from '../../lib/aiResponseLanguage.js'
import { useBrand } from '../shared/branding'
import { inlineAccelerator } from './hotkeyUtils'
import { normalizeProcessDisguiseId } from './processDisguiseOptions'
import DisguiseTilePicker from './DisguiseTilePicker'

const THEME_OPTS = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
]

const STRUCTURE_OPTS = ANSWER_STRUCTURES.map((o) => ({ id: o.value, label: o.label, detail: o.detail }))
const FORMAT_OPTS = RESPONSE_FORMATS.map((o) => ({ id: o.value, label: o.label, detail: o.detail }))
const LENGTH_OPTS = ANSWER_LENGTHS.map((o) => ({ id: o.value, label: o.label, detail: o.detail }))
const MEMORY_OPTS = [
  { id: '30', label: '30s' },
  { id: '60', label: '1m' },
  { id: '120', label: '2m' },
  { id: '180', label: '3m' },
]

const CUSTOM_INSTRUCTIONS_MAX = 2000
const CUSTOM_INSTRUCTIONS_ID = 'settings-custom-instructions'

export default function DisplaySettingsPanel({
  answerStructureUi,
  onAnswerStructureChange,
  responseFormatUi,
  onResponseFormatChange,
  answerLengthUi,
  onAnswerLengthChange,
  interviewCustomInstructionsUi,
  onInterviewCustomInstructionsChange,
  onInterviewCustomInstructionsBlur,
  aiResponseLanguageUi,
  onAiResponseLanguageChange,
  transcriptDurationSeconds = 30,
  onTranscriptDurationChange,
  openAtLoginUi,
  onOpenAtLoginChange,
  uiColorSchemeUi = 'system',
  onUiColorSchemeChange,
  hotkeysMap,
  hideFromCaptureEnabled = false,
  onHideFromCaptureChange,
  processDisguiseMode = 'off',
  onProcessDisguiseModeChange,
  doNotSaveMeetingsEnabled = false,
  onDoNotSaveMeetingsChange,
  protectShortcutsEnabled = true,
  onProtectShortcutsChange,
  assistAutoTriggerUi = false,
  onAssistAutoTriggerChange,
  ambientChatEnabled = false,
  onAmbientChatChange,
  questionDetectionUi = 'high',
  onQuestionDetectionChange,
  questionDetectionEngineUi = 'ai',
  onQuestionDetectionEngineChange,
  appVersion = '',
  onCheckForUpdates,
}) {
  const { name } = useBrand()
  const disguiseId = normalizeProcessDisguiseId(processDisguiseMode)
  const [advancedOpen, setAdvancedOpen] = useState(
    disguiseId !== 'off' || doNotSaveMeetingsEnabled || hideFromCaptureEnabled,
  )
  const [answersOpen, setAnswersOpen] = useState(false)

  const DETECTION_SENSITIVITY_OPTS = [
    { id: 'high', label: 'Strict', detail: 'Fewer false triggers' },
    { id: 'medium', label: 'Balanced', detail: 'Default' },
    { id: 'low', label: 'Lenient', detail: 'Fires on weaker cues' },
  ]
  const DETECTION_ENGINE_OPTS = [
    { id: 'ai', label: 'AI judge', detail: 'Uses your chat model to decide' },
    { id: 'rules', label: 'Rules only', detail: 'No extra model call' },
  ]

  const languageOpts = useMemo(
    () => listAiResponseLanguages().map((opt) => ({ id: opt.id, label: opt.label })),
    [],
  )
  const keys = hotkeysMap || DEFAULT_HOTKEYS_MAP
  const askKeys = inlineAccelerator(keys.askAI || DEFAULT_HOTKEYS_MAP.askAI)
  const shotKeys = inlineAccelerator(keys.captureScreenshot || DEFAULT_HOTKEYS_MAP.captureScreenshot)
  const selectiveKeys = inlineAccelerator(
    keys.captureSelectiveScreenshot || DEFAULT_HOTKEYS_MAP.captureSelectiveScreenshot,
  )
  const captureAskKeys = inlineAccelerator(
    keys.askAINoScreen || DEFAULT_HOTKEYS_MAP.askAINoScreen,
  )
  const customText = interviewCustomInstructionsUi || ''
  const detectable = !hideFromCaptureEnabled
  const disguiseLocked = hideFromCaptureEnabled === true

  const resetAll = async () => {
    await onUiColorSchemeChange?.(SETTINGS_DEFAULTS.uiColorScheme)
    await onOpenAtLoginChange?.(SETTINGS_DEFAULTS.openAtLogin)
    await onTranscriptDurationChange?.(SETTINGS_DEFAULTS.transcriptDurationSeconds)
    onInterviewCustomInstructionsChange?.(SETTINGS_DEFAULTS.interviewCustomInstructions)
    await onAnswerStructureChange?.(SETTINGS_DEFAULTS.answerStructure)
    await onResponseFormatChange?.(SETTINGS_DEFAULTS.responseFormat)
    await onAnswerLengthChange?.(SETTINGS_DEFAULTS.answerLength)
    await onAiResponseLanguageChange?.(SETTINGS_DEFAULTS.aiResponseLanguage)
    await onHideFromCaptureChange?.(SETTINGS_DEFAULTS.stealth_mode)
    await onProcessDisguiseModeChange?.(SETTINGS_DEFAULTS.processDisguiseMode)
    await onDoNotSaveMeetingsChange?.(SETTINGS_DEFAULTS.doNotSaveMeetingsEnabled)
    await onProtectShortcutsChange?.(SETTINGS_DEFAULTS.protectShortcutsEnabled)
    await onAssistAutoTriggerChange?.(SETTINGS_DEFAULTS.assistAutoTrigger)
    await onAmbientChatChange?.(SETTINGS_DEFAULTS.ambientChatEnabled)
    await onQuestionDetectionChange?.(SETTINGS_DEFAULTS.questionDetection)
    await onQuestionDetectionEngineChange?.(SETTINGS_DEFAULTS.questionDetectionEngine)
  }

  return (
    <SettingsPage
      title="General"
      description={`Customize how ${name} works for you.`}
      onReset={resetAll}
    >
      <SettingsSection>
        <SettingsRow
          label={`Protect ${name} shortcuts`}
          hint="Keeps shortcuts from typing into the app below. Turn off if antivirus flags it."
          anchor="protect-shortcuts"
        >
          <ToggleSwitch
            checked={protectShortcutsEnabled !== false}
            onChange={onProtectShortcutsChange}
            aria-label="Protect shortcuts"
          />
        </SettingsRow>

        <SettingsRow
          label="Auto Answer (BETA)"
          hint="Answers appear as soon as the interviewer finishes a question."
          anchor="auto-answer"
        >
          <ToggleSwitch
            checked={assistAutoTriggerUi}
            onChange={onAssistAutoTriggerChange}
            aria-label="Auto Answer"
          />
        </SettingsRow>

        <SettingsRow
          label="Ambient AI Chat"
          hint="Meetings start without capturing mic or system audio."
          anchor="ambient-chat"
        >
          <ToggleSwitch
            checked={ambientChatEnabled === true}
            onChange={onAmbientChatChange}
            aria-label="Ambient AI Chat"
          />
        </SettingsRow>

        <SettingsRow
          label="Theme"
          hint={`Customize how ${name} looks on your device.`}
          anchor="theme"
        >
          <SegmentedControl
            value={['system', 'light', 'dark'].includes(uiColorSchemeUi) ? uiColorSchemeUi : 'system'}
            onChange={onUiColorSchemeChange}
            options={THEME_OPTS}
          />
        </SettingsRow>

        <SettingsRow
          label="Language"
          hint={`Interface language for ${name}.`}
          anchor="response-language"
        >
          <CheckmarkSelect
            value={aiResponseLanguageUi || ''}
            onChange={(id) => onAiResponseLanguageChange?.(id)}
            options={languageOpts}
            menuMinWidth={260}
            aria-label="Language"
          />
        </SettingsRow>

        <SettingsRow
          label="Version"
          hint={
            appVersion
              ? `You are currently using ${name} version ${appVersion}.`
              : `Installed ${name} build.`
          }
          anchor="version"
        >
          <button
            type="button"
            className="btn-ghost settings-version-check px-3 py-1.5 text-xs font-medium"
            onClick={() => onCheckForUpdates?.()}
          >
            Check
          </button>
        </SettingsRow>
      </SettingsSection>

      <div className="settings-advanced-block" data-settings-anchor="advanced-settings">
        <button
          type="button"
          className="settings-advanced-toggle"
          aria-expanded={advancedOpen}
          aria-controls="general-advanced-settings"
          onClick={() => setAdvancedOpen((v) => !v)}
        >
          <ChevronDown
            size={14}
            strokeWidth={2.25}
            className={`settings-advanced-chevron${advancedOpen ? ' is-open' : ''}`}
            aria-hidden="true"
          />
          {advancedOpen ? 'Hide advanced settings' : 'Show advanced settings'}
        </button>

        {advancedOpen ? (
          <div id="general-advanced-settings" className="settings-advanced-body">
            <SettingsRow
              label={detectable ? 'Detectable' : 'Undetectable'}
              hint={
                detectable
                  ? `${name} can appear in screen shares and recordings. Turn this on to hide the overlay from capture.`
                  : `${name} is hidden from screen shares and recordings.`
              }
              anchor="detectable"
            >
              <ToggleSwitch
                checked={hideFromCaptureEnabled}
                onChange={onHideFromCaptureChange}
                aria-label="Hide from screen capture"
              />
            </SettingsRow>

            <SettingsRow
              label={`Open ${name} when you log in`}
              hint={`${name} will open automatically when you log in to your computer.`}
              anchor="open-at-login"
            >
              <ToggleSwitch checked={openAtLoginUi} onChange={onOpenAtLoginChange} />
            </SettingsRow>

            {assistAutoTriggerUi ? (
              <>
                <SettingsRow
                  label="Question detection"
                  hint="How readily a finished utterance is treated as a question."
                  anchor="question-detection"
                >
                  <CheckmarkSelect
                    value={['low', 'medium', 'high'].includes(questionDetectionUi) ? questionDetectionUi : 'high'}
                    onChange={onQuestionDetectionChange}
                    options={DETECTION_SENSITIVITY_OPTS}
                    menuMinWidth={220}
                    aria-label="Question detection"
                  />
                </SettingsRow>
                <SettingsRow
                  label="Detection engine"
                  hint="AI judge calls your chat model; Rules uses local heuristics only."
                  anchor="question-detection-engine"
                >
                  <CheckmarkSelect
                    value={questionDetectionEngineUi === 'rules' ? 'rules' : 'ai'}
                    onChange={onQuestionDetectionEngineChange}
                    options={DETECTION_ENGINE_OPTS}
                    menuMinWidth={240}
                    aria-label="Detection engine"
                  />
                </SettingsRow>
              </>
            ) : null}

            <SettingsSection title="Session">
              <SettingsRow
                label="Do not save meetings"
                hint="Nothing is saved after the meeting ends."
                anchor="do-not-save-meetings"
              >
                <ToggleSwitch
                  checked={doNotSaveMeetingsEnabled}
                  onChange={onDoNotSaveMeetingsChange}
                  aria-label="Do not save meetings"
                />
              </SettingsRow>
            </SettingsSection>

            <div className="disguise-picker-card">
              <DisguiseTilePicker
                value={disguiseId}
                onChange={onProcessDisguiseModeChange}
                locked={disguiseLocked}
                brandName={name}
              />
            </div>
          </div>
        ) : null}
      </div>

      <div data-settings-anchor="answer-preferences">
        <button
          type="button"
          className="settings-advanced-toggle mt-2"
          aria-expanded={answersOpen}
          onClick={() => setAnswersOpen((v) => !v)}
        >
          <ChevronDown
            size={14}
            strokeWidth={2.25}
            className={`settings-advanced-chevron${answersOpen ? ' is-open' : ''}`}
            aria-hidden="true"
          />
          {answersOpen ? 'Hide answer preferences' : 'Show answer preferences'}
        </button>
      </div>

      {answersOpen ? (
      <SettingsSection
        title="Answers"
        description="How Ask AI writes what you say next."
        anchor="answers"
      >
        <SettingsRow
          label="Conversation Memory"
          anchor="conversation-memory"
          hint={
            Number(transcriptDurationSeconds) > 60
              ? 'How much of the conversation the AI remembers. Longer memory may slow responses.'
              : 'How much of the conversation the AI remembers. Longer = better context but slower.'
          }
        >
          <SegmentedControl
            value={['30', '60', '120', '180'].includes(String(transcriptDurationSeconds)) ? String(transcriptDurationSeconds) : '30'}
            onChange={(id) => onTranscriptDurationChange?.(Number(id))}
            options={MEMORY_OPTS}
            ariaLabel="Conversation Memory"
          />
        </SettingsRow>

        <div className="border-b border-white/[0.06] py-3.5" data-settings-anchor="custom-instructions">
          <SettingsFieldLabel htmlFor={CUSTOM_INSTRUCTIONS_ID}>Custom instructions</SettingsFieldLabel>
          <SettingsFieldHint>Optional. Appended to every answer.</SettingsFieldHint>
          <textarea
            id={CUSTOM_INSTRUCTIONS_ID}
            value={customText}
            onChange={(e) => onInterviewCustomInstructionsChange?.(e.target.value.slice(0, CUSTOM_INSTRUCTIONS_MAX))}
            onBlur={() => onInterviewCustomInstructionsBlur?.()}
            rows={3}
            maxLength={CUSTOM_INSTRUCTIONS_MAX}
            placeholder="How should the AI craft your answers? e.g. Add filler words to sound natural"
            className="input-shadow mt-2 min-h-[64px] w-full max-w-2xl resize-y px-3 py-2.5 text-[13px] leading-relaxed"
          />
          <p className="mt-1 text-[11px]" style={{ color: 'var(--text-tertiary)' }} aria-hidden="true">
            {customText.length.toLocaleString()} / {CUSTOM_INSTRUCTIONS_MAX.toLocaleString()}
          </p>
        </div>

        <SettingsRow label="Answer structure" hint="Framework for behavioral answers." anchor="answer-structure">
          <CheckmarkSelect
            value={answerStructureUi}
            onChange={onAnswerStructureChange}
            options={STRUCTURE_OPTS}
            menuMinWidth={280}
            aria-label="Answer structure"
          />
        </SettingsRow>

        <SettingsRow label="Response format" hint="Bullets, spoken (hmm/uh), or example-driven." anchor="response-format">
          <CheckmarkSelect
            value={responseFormatUi}
            onChange={onResponseFormatChange}
            options={FORMAT_OPTS}
            menuMinWidth={300}
            aria-label="Response format"
          />
        </SettingsRow>

        <SettingsRow
          label="Answer length"
          hint="How much the AI writes (short / medium / long). Does not change overlay font size."
          anchor="answer-length"
        >
          <CheckmarkSelect
            value={answerLengthUi}
            onChange={onAnswerLengthChange}
            options={LENGTH_OPTS}
            aria-label="Answer length"
          />
        </SettingsRow>

        <p className="py-3 text-[11px] leading-relaxed text-zinc-500">
          <strong className="font-semibold text-zinc-400">{shotKeys}</strong> takes a screenshot into the queue (no answer yet).{' '}
          <strong className="font-semibold text-zinc-400">{askKeys}</strong> processes the queue / asks from the transcript — it does not grab a new frame. Use both (
          {shotKeys} then {askKeys}) for screen questions.{' '}
          <strong className="font-semibold text-zinc-400">{captureAskKeys}</strong> captures the full screen and
          sends it with the ask. It is not added to the screenshot queue.{' '}
          <strong className="font-semibold text-zinc-400">{selectiveKeys}</strong> hides the overlay so you can drag an
          area (or click for the whole screen). That shot stays in the queue until you process it.
        </p>
      </SettingsSection>
      ) : null}
    </SettingsPage>
  )
}
