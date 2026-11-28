// Copyright (c) 2026 VeilAssist. All rights reserved.
// Built-in profile modes. Users pick among these; free-form custom modes are not offered.

const INTERVIEW_MODE_ID = 'mode-interview'
const MEETING_MODE_ID = 'mode-meeting'
const GENERAL_MODE_ID = 'mode-general'
const SALES_MODE_ID = 'mode-sales'
const RECRUITING_MODE_ID = 'mode-recruiting'
const LECTURE_MODE_ID = 'mode-lecture'

const BUILTIN_MODE_IDS = [
  INTERVIEW_MODE_ID,
  MEETING_MODE_ID,
  SALES_MODE_ID,
  RECRUITING_MODE_ID,
  LECTURE_MODE_ID,
  GENERAL_MODE_ID,
]

const INTERVIEW_CONTENT =
  'I am in a job interview as the interviewee. When a question appears (from audio or screen), give me the DIRECT ANSWER — do NOT coach from outside or describe the question. Structure, length, and response format are controlled by ## INTERVIEW OUTPUT CONTRACT (General → Answers settings). ' +
  'Use first person ONLY when the question is about my own experience AND "My personal information is:" is attached. ' +
  'For implementation problems, definitions, and how-it-works questions: answer from knowledge — no first-person resume stories, no invented employer/title/project/"in my last role". ' +
  'Never invent personal work history. Never narrate STAR/CAR/SOAR labels out loud.'

const MEETING_CONTENT =
  'I am in a team meeting. Help me capture decisions, action items, owners, and open questions as the conversation unfolds.'

const SALES_CONTENT =
  'I am a salesperson speaking with a prospective buyer. Help me with discovery questions, objection handling, and clear next steps. Stay concise and speakable. Do not invent product claims that are not in my documents.'

const RECRUITING_CONTENT =
  'I am interviewing a candidate. Help me evaluate answers, suggest strong follow-ups, and keep structured notes. Do not invent candidate facts.'

const LECTURE_CONTENT =
  'I am in a lecture or training session. Extract key concepts, definitions, and short summaries I can review later. Prefer clarity over fluff.'

const GENERAL_CONTENT =
  'Help me during live conversations. Answer clearly and stay concise. Do not invent personal work history.'

function notes(id, sections) {
  return {
    sections: sections.map((section, index) => ({
      id: `${id}-ns-${index}`,
      title: section.title,
      instructions: section.instructions,
    })),
  }
}

const BUILTIN_MODES = [
  {
    id: INTERVIEW_MODE_ID,
    name: 'Interview',
    content: INTERVIEW_CONTENT,
    referenceFiles: [],
    notesTemplate: notes(INTERVIEW_MODE_ID, [
      { title: 'Questions asked', instructions: 'Interview questions I was asked.' },
      { title: 'My answers', instructions: 'How I responded and what landed well.' },
      { title: 'Follow-ups', instructions: 'Topics to prepare for the next round.' },
    ]),
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: MEETING_MODE_ID,
    name: 'Meeting',
    content: MEETING_CONTENT,
    referenceFiles: [],
    notesTemplate: notes(MEETING_MODE_ID, [
      { title: 'Overview', instructions: 'Brief summary of what the meeting was about.' },
      { title: 'Decisions', instructions: 'Key decisions made and who agreed.' },
      { title: 'Action items', instructions: 'Tasks, owners, and deadlines mentioned.' },
      { title: 'Open questions', instructions: 'Unresolved topics to follow up on.' },
    ]),
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: SALES_MODE_ID,
    name: 'Sales',
    content: SALES_CONTENT,
    referenceFiles: [],
    notesTemplate: notes(SALES_MODE_ID, [
      { title: 'Discovery', instructions: 'What the prospect shared about needs and context.' },
      { title: 'Objections', instructions: 'Pushback and how it was handled.' },
      { title: 'Next steps', instructions: 'Agreed follow-ups, owners, and timing.' },
    ]),
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: RECRUITING_MODE_ID,
    name: 'Recruiting',
    content: RECRUITING_CONTENT,
    referenceFiles: [],
    notesTemplate: notes(RECRUITING_MODE_ID, [
      { title: 'Skills and experience', instructions: 'What the candidate claimed and evidence shown.' },
      { title: 'Answer quality', instructions: 'How well answers matched the bar for the role.' },
      { title: 'Next steps', instructions: 'Follow-ups, score, and process notes.' },
    ]),
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: LECTURE_MODE_ID,
    name: 'Lecture',
    content: LECTURE_CONTENT,
    referenceFiles: [],
    notesTemplate: notes(LECTURE_MODE_ID, [
      { title: 'Overview', instructions: 'Topic and learning goals.' },
      { title: 'Key concepts', instructions: 'Definitions and frameworks.' },
      { title: 'Examples', instructions: 'Worked examples worth revisiting.' },
    ]),
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: GENERAL_MODE_ID,
    name: 'General',
    content: GENERAL_CONTENT,
    referenceFiles: [],
    notesTemplate: notes(GENERAL_MODE_ID, [
      { title: 'Overview', instructions: 'Instructions for VeilAssist.' },
    ]),
    createdAt: 1,
    updatedAt: 1,
  },
]

function cloneModes() {
  return BUILTIN_MODES.map((mode) => ({
    ...mode,
    referenceFiles: [],
    notesTemplate: {
      sections: mode.notesTemplate.sections.map((section) => ({ ...section })),
    },
  }))
}

/** Modes that use meeting-style prompt + documents in Settings → Profile. */
function isMeetingLikeMode(id) {
  return (
    id === MEETING_MODE_ID ||
    id === SALES_MODE_ID ||
    id === RECRUITING_MODE_ID ||
    id === LECTURE_MODE_ID
  )
}

/**
 * Map a live-meeting detector template onto a built-in mode.
 * @param {string} template
 * @returns {string}
 */
function builtinIdForDetectorTemplate(template) {
  const id = String(template || '')
  if (id === 'looking-for-work' || id === 'technical-interview') return INTERVIEW_MODE_ID
  if (id === 'team-meet') return MEETING_MODE_ID
  if (id === 'sales') return SALES_MODE_ID
  if (id === 'recruiting') return RECRUITING_MODE_ID
  if (id === 'lecture') return LECTURE_MODE_ID
  if (id === 'general') return GENERAL_MODE_ID
  return ''
}

/**
 * @param {{ resumeText?: string, previousPrompt?: { name?: string, content?: string } | null }} input
 */
function pickActiveModeId({ resumeText, previousPrompt } = {}) {
  if (String(resumeText || '').trim()) return INTERVIEW_MODE_ID
  const name = String(previousPrompt?.name || '').toLowerCase()
  const content = String(previousPrompt?.content || '').toLowerCase()
  if (/interview|looking for work/.test(name) || /\binterviewee\b/.test(content)) return INTERVIEW_MODE_ID
  if (/sales|prospect|objection/.test(name) || /\bsalesperson\b/.test(content)) return SALES_MODE_ID
  if (/recruit|candidate interview/.test(name) || /\bcandidate\b/.test(content) && /\binterviewing\b/.test(content))
    return RECRUITING_MODE_ID
  if (/lecture|training|class/.test(name) || /\blecture\b/.test(content)) return LECTURE_MODE_ID
  if (/meeting|team meet|standup|sync/.test(name) || /team meeting/.test(content)) return MEETING_MODE_ID
  return GENERAL_MODE_ID
}

/**
 * Keep the built-in mode list current. Uses builtinModesV2 so existing installs pick up Sales/Recruiting/Lecture.
 * @param {(key: string) => any} get
 * @param {(key: string, value: any) => void} set
 * @returns {string}
 */
function ensureBuiltinModes(get, set) {
  const prevList = Array.isArray(get('contextPrompts')) ? get('contextPrompts') : []
  const prevId = String(get('activeContextPromptId') || '')
  const prev = prevList.find((prompt) => prompt && prompt.id === prevId) || null
  const alreadyV2 = get('builtinModesV2') === true
  set('contextPrompts', cloneModes())
  if (!alreadyV2) {
    const active = BUILTIN_MODE_IDS.includes(prevId)
      ? prevId
      : pickActiveModeId({
          resumeText: get('resumeContext'),
          previousPrompt: prev,
        })
    set('activeContextPromptId', active)
    set('builtinModesV1', true)
    set('builtinModesV2', true)
    return active
  }
  const active = BUILTIN_MODE_IDS.includes(prevId) ? prevId : GENERAL_MODE_ID
  if (active !== prevId) set('activeContextPromptId', active)
  return active
}

module.exports = {
  INTERVIEW_MODE_ID,
  MEETING_MODE_ID,
  GENERAL_MODE_ID,
  SALES_MODE_ID,
  RECRUITING_MODE_ID,
  LECTURE_MODE_ID,
  BUILTIN_MODE_IDS,
  BUILTIN_MODES,
  isMeetingLikeMode,
  builtinIdForDetectorTemplate,
  pickActiveModeId,
  ensureBuiltinModes,
}
