// Copyright (c) 2026 VeilAssist. All rights reserved.
// Screenshots that went out with an ask are shown on YOUR message (a right-aligned bubble with the thumbnails above the
// text), the way a message with attachments looks in a chat. Pure helpers, so they can be tested without a window.

/** What the bubble says when the ask had no typed text: a screen-only ask (Ctrl+Enter or Ctrl+Shift+Enter). */
export const SCREEN_ASK_TEXT = 'What should I say about this?'
export const WHAT_TO_SAY_TEXT = 'What should I say?'

const MAX_THUMBS = 4

export function isImageDataUrl(value) {
  return typeof value === 'string' && value.startsWith('data:image')
}

/**
 * Put the screenshots the model used on this ask's user bubble.
 * - the ask had text (typed, a chip, a skill): its bubble is the last message, so the thumbnails go on it
 * - the ask had no text (screen-only): add a bubble saying SCREEN_ASK_TEXT with the thumbnails
 * - the same ask announced twice (a retry or fallback restarts the stream): never add them twice
 */
export function attachScreenshotsToAsk(messages, previews, nextId) {
  const list = Array.isArray(messages) ? messages : []
  const shots = (Array.isArray(previews) ? previews : []).filter(isImageDataUrl).slice(0, MAX_THUMBS)
  if (!shots.length) return list
  const last = list[list.length - 1]
  if (last && last.role === 'user') {
    if (Array.isArray(last.attachments) && last.attachments.length) return list
    // The press left "What should I say?" as its card; with a screenshot going out it reads "…about this?".
    const text = last.quickLabel === true && last.text === WHAT_TO_SAY_TEXT ? SCREEN_ASK_TEXT : last.text
    return [...list.slice(0, -1), { ...last, text, attachments: shots }]
  }
  const id = typeof nextId === 'function' ? nextId() : Date.now()
  return [...list, { role: 'user', text: SCREEN_ASK_TEXT, attachments: shots, id }]
}

/** The text a chip shows in the bubble (the long prompt it sends stays out of sight). */
export function chipBubbleText(chip, hasScreenshot) {
  if (!chip) return ''
  // The chip and the bubble both read as the question Natively shows: "What should I say?"
  if (chip.id === 'whatToSay') return hasScreenshot ? SCREEN_ASK_TEXT : WHAT_TO_SAY_TEXT
  return chip.label || chip.prompt || ''
}
