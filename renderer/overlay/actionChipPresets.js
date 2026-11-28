// Copyright (c) 2026 VeilAssist. All rights reserved.
// Phase 3 — quick actions (preset prompts → existing handleAsk path).

/** @typedef {{ id: string, label: string, prompt: string }} ActionChipPreset */

/** @type {ActionChipPreset[]} */
export const ACTION_CHIP_PRESETS = [
  {
    id: 'clarify',
    label: 'Clarify',
    // Natively TINY_CLARIFY_PROMPT: one first-person clarifying question to put to the other party.
    prompt:
      'The conversation is ambiguous. Give me exactly ONE short clarifying question I could ask the other party — first person, one sentence. Start with "Could I ask...", "Could you clarify...", or "Just to make sure I understand...", never a third-person frame like "Did they...". Nothing else.',
  },
  {
    id: 'followup',
    label: 'Follow Up Question',
    // Natively TINY_FOLLOW_UP_QUESTIONS_PROMPT: three questions the user asks, never questions for the user.
    prompt:
      'Suggest 3 smart follow-up questions I could ask the other person about the current topic — never questions the other person would ask me. If I am being interviewed, make them questions for the interviewer about their own team and systems. Numbered list, each question on one line, no preamble.',
  },
  {
    id: 'recap',
    label: 'Recap',
    // Natively TINY_RECAP_PROMPT: 3-5 past-tense third-person bullets, no preamble.
    prompt:
      'Recap the conversation so far in 3-5 concise bullet points. Plain markdown bullets, no preamble, no "here is the summary". Every bullet in past tense, third person — not "Sam owns the migration" but "Sam took ownership of the migration".',
  },
  {
    id: 'shorten',
    label: 'Shorten',
    prompt: 'Make your last answer shorter — keep the meaning, cut filler, ready to say out loud.',
  },
  {
    id: 'codeHint',
    label: 'Code hint',
    prompt: 'Give a short coding hint for the current problem: approach first, then a small sketch — not a full dump unless I ask.',
  },
  {
    id: 'brainstorm',
    label: 'Brainstorm',
    prompt: 'Brainstorm 3 concise angles or talking points for the current topic. Keep each to one line.',
  },
  {
    id: 'summarize',
    label: 'Summarize',
    prompt: 'Summarize the key points from the transcript and discussion so far.',
  },
  {
    id: 'whatToSay',
    label: 'What to answer',
    // Natively TINY_WHAT_TO_ANSWER_PROMPT: strategic response to the latest question, ready to speak aloud.
    prompt:
      'What should I say in response to the most recent question or implicit ask from the other party? Answer that latest question as me, in first person, ready to speak aloud. Do not summarize the conversation. Do not greet. Just the spoken answer, avoiding phrasing you already used in earlier answers.',
    // Used instead of `prompt` when a screenshot is waiting in the queue (Ctrl+H / Ctrl+Shift+H): it goes out with the ask.
    screenPrompt:
      'What should I say about this? Use the attached screenshot. If it shows a question, task or message, answer it in a ready-to-speak way; otherwise say what I should say about what it shows.',
  },
]

/** The text a chip sends: its screenshot-aware version when a screenshot is queued and the chip has one. */
export function promptForChip(chip, hasScreenshot) {
  if (!chip) return ''
  return hasScreenshot && chip.screenPrompt ? chip.screenPrompt : chip.prompt
}
