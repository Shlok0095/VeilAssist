// Copyright (c) 2026 VeilAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.

import React, { useState, useRef, useEffect, memo, forwardRef, useImperativeHandle, useCallback, useSyncExternalStore } from 'react'
import { ArrowUp, Mic } from 'lucide-react'
import AppIcon from '../../shared/AppIcon'
import { createIpcShim } from '../../shared/ipcShim'
import OverlayModelPicker from './OverlayModelPicker'
import { getQueueSnapshot, subscribeQueue } from './ScreenshotQueueStrip'
import {
  filterSkills,
  isSkillPickerOpen,
  skillPickerQuery,
  applySkillPick,
  moveSkillHighlight,
} from '../../../lib/skillPicker.js'

const ipc = createIpcShim()

// Quick action row: What should I say?, Clarify, Recap (+ Speak). "Follow Up Question" is no longer a chip (saves a line of
// overlay height): type it, or let the follow-up detector handle it.
const QUICK_ACTIONS = [
  { id: 'what_to_answer', label: 'What should I say?' },
  { id: 'clarify', label: 'Clarify' },
  { id: 'recap', label: 'Recap' },
]

function InputBarInner(
  { onAsk, onAbort, isThinking, sessionOn = false, focusMode = false, onQuickAction, onSpeak, activeQuickAction = null },
  ref,
) {
  const [value, setValue] = useState('')
  // Screenshots waiting in the queue: Send can ask about them with nothing typed (an empty send with none does nothing).
  const queue = useSyncExternalStore(subscribeQueue, getQueueSnapshot, getQueueSnapshot)
  const hasShots = Math.max(queue.queuedCount, queue.items.length) > 0
  const [nudge, setNudge] = useState(false)
  const [notice, setNotice] = useState('')
  const [skills, setSkills] = useState([])
  const [highlight, setHighlight] = useState(0)
  const noticeTimerRef = useRef(null)
  const textRef = useRef(null)
  const skillsLoadedRef = useRef(false)

  useImperativeHandle(ref, () => ({
    focus() {
      textRef.current?.focus()
    },
  }))

  const placeholder = sessionOn ? 'Type a question or click Speak' : 'Start listening to ask a question'
  const pickerOpen = isSkillPickerOpen(value)
  const filtered = pickerOpen ? filterSkills(skills, skillPickerQuery(value)) : []

  useEffect(() => () => clearTimeout(noticeTimerRef.current), [])

  const ensureSkills = useCallback(async () => {
    if (!ipc || skillsLoadedRef.current) return
    try {
      const list = await ipc.invoke('skills:list')
      setSkills(Array.isArray(list) ? list : [])
      skillsLoadedRef.current = true
    } catch {
      setSkills([])
    }
  }, [])

  useEffect(() => {
    if (pickerOpen) void ensureSkills()
  }, [pickerOpen, ensureSkills])

  useEffect(() => {
    setHighlight(0)
  }, [value, filtered.length])

  /** The ask was not taken (the same question a moment ago, or an answer is still being replaced): keep the text and say why. */
  const flagRejected = () => {
    setNudge(true)
    setNotice('One moment — your text is kept. Press Enter again.')
    clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = setTimeout(() => setNotice(''), 3000)
  }

  const pickSkill = (slug) => {
    setValue(applySkillPick(value, slug))
    requestAnimationFrame(() => textRef.current?.focus())
  }

  const submitText = () => {
    if (!sessionOn) return
    const trimmed = value.trim()
    if (trimmed) {
      // handleAsk returns false when it silently rejected the request; only an accepted ask clears the box.
      const accepted = onAsk(trimmed, { source: 'typed', bypassCaptureCooldown: true })
      if (accepted === false) flagRejected()
      else setValue('')
    } else if (hasShots) {
      onAsk(null, { source: 'screen-read', bypassCaptureCooldown: true })
    }
  }

  const handleKeyDown = (e) => {
    if (pickerOpen && filtered.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setHighlight((i) => moveSkillHighlight(i, 1, filtered.length))
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setHighlight((i) => moveSkillHighlight(i, -1, filtered.length))
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        const choice = filtered[Math.max(0, Math.min(highlight, filtered.length - 1))]
        if (choice?.slug) pickSkill(choice.slug)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setValue('')
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      submitText()
    }
    if (e.key === 'Escape' && focusMode) {
      setValue('')
      textRef.current?.blur()
    }
  }

  return (
    <div className="relative flex shrink-0 flex-col gap-2 px-3 py-2.5">
      {pickerOpen ? (
        <div
          role="listbox"
          aria-label="Skills"
          className="absolute bottom-full left-3 right-3 z-40 mb-1 max-h-40 overflow-y-auto rounded-lg border border-white/10 bg-zinc-950/95 py-1 shadow-lg backdrop-blur-sm"
        >
          {filtered.length === 0 ? (
            <p className="px-3 py-2 text-[10px] text-zinc-500" role="status">
              {skills.length ? 'No matching skill' : 'No skills yet — add one in Settings → Profile → Skills'}
            </p>
          ) : (
            filtered.map((s, i) => (
              <button
                key={s.slug}
                type="button"
                role="option"
                aria-selected={i === highlight}
                className={[
                  'flex w-full flex-col gap-0.5 px-3 py-1.5 text-left transition-colors',
                  i === highlight ? 'bg-white/[0.08]' : 'hover:bg-white/[0.04]',
                ].join(' ')}
                onMouseEnter={() => setHighlight(i)}
                onClick={() => pickSkill(s.slug)}
              >
                <span className="font-mono text-[11px] text-accent">/{s.slug}</span>
                <span className="truncate text-[10px] text-zinc-400">{s.description || s.name || ''}</span>
              </button>
            ))
          )}
        </div>
      ) : null}
      <div className="overlay-quick-actions" role="toolbar" aria-label="Quick actions">
        {QUICK_ACTIONS.map((action) => (
          <button
            key={action.id}
            type="button"
            // Stays pressable while an answer streams: the press is refused with one quiet line, never silently.
            disabled={!sessionOn}
            aria-pressed={activeQuickAction === action.id}
            onClick={(e) => {
              e.stopPropagation()
              onQuickAction?.(action.id)
            }}
            className={[
              'crystal-pill crystal-suggestion-pill overlay-quick-action',
              activeQuickAction === action.id ? 'crystal-suggestion-pill-active' : '',
              !sessionOn ? 'opacity-40 cursor-not-allowed' : 'cursor-default',
            ].join(' ')}
          >
            {action.label}
          </button>
        ))}
        <button
          type="button"
          disabled={!sessionOn}
          aria-label="Speak — ask out loud"
          onClick={(e) => {
            e.stopPropagation()
            onSpeak?.()
          }}
          className={[
            'crystal-pill crystal-suggestion-pill overlay-quick-action overlay-quick-action-speak',
            !sessionOn ? 'opacity-40 cursor-not-allowed' : 'cursor-default',
          ].join(' ')}
        >
          <AppIcon icon={Mic} size={11} strokeWidth={2.25} className="shrink-0" />
          Speak
        </button>
      </div>
      {/* Input, model picker and send share one line (saves a row of overlay height). */}
      <div className="flex items-end gap-1.5">
      <textarea
        ref={textRef}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        aria-label="Ask a question"
        aria-autocomplete={pickerOpen ? 'list' : undefined}
        aria-expanded={pickerOpen || undefined}
        rows={1}
        disabled={!sessionOn}
        className={[
          'crystal-input min-w-0 flex-1 min-h-[34px] max-h-[72px] resize-none rounded-xl px-3 py-2',
          'text-[12.5px] transition-colors duration-150',
          'disabled:opacity-45 disabled:cursor-not-allowed',
          nudge ? 'crystal-input-nudge' : '',
        ].join(' ')}
        style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
        onAnimationEnd={() => setNudge(false)}
      />
        <OverlayModelPicker disabled={!sessionOn} />
        <button
          type="button"
          onClick={submitText}
          disabled={!sessionOn || (!value.trim() && !hasShots)}
          aria-label="Send"
          className={[
            'crystal-send-btn cursor-default flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full transition duration-150 active:scale-95',
            'disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100',
            isThinking && !value.trim() ? 'opacity-50' : '',
          ].join(' ')}
        >
          <AppIcon icon={ArrowUp} size={16} strokeWidth={2.25} className="text-white" />
        </button>
      </div>
    </div>
  )
}

const InputBar = memo(forwardRef(InputBarInner))
export default InputBar