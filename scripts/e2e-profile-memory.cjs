#!/usr/bin/env node
// Copyright (c) 2026 VeilAssist. All rights reserved.
// Profile modes, resume extract, and session memory — no vector / embedding / Hindsight on the ask path.
//   node scripts/e2e-profile-memory.cjs

const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const {
  INTERVIEW_MODE_ID,
  MEETING_MODE_ID,
  GENERAL_MODE_ID,
  SALES_MODE_ID,
  RECRUITING_MODE_ID,
  LECTURE_MODE_ID,
  BUILTIN_MODES,
  BUILTIN_MODE_IDS,
  ensureBuiltinModes,
  pickActiveModeId,
} = require('../lib/builtinModes.cjs')
const {
  formatResumeProfile,
  parseResumeProfileResponse,
  shouldAttachPersonalInfo,
  personalInfoAppendix,
  activeResume,
  topicFromResume,
} = require('../lib/resumeProfile.cjs')
const { modeTemplateFromPrompt } = require('../lib/answerPlanner')
const { buildDetectionMessages } = require('../lib/questionDetector.cjs')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

let passed = 0
function check(name, fn) {
  fn()
  passed += 1
  console.log('ok', name)
}

const sample = {
  name: 'Ada Lovelace',
  professionalSummary: 'Builds analytical engines.',
  workHistory: [
    {
      role: 'Engineer',
      company: 'Analytical Engines',
      dates: '2020-2024',
      description: 'Designed difference engines.',
    },
  ],
  skills: ['Mathematics', 'Algorithms'],
  projects: ['Note G'],
  education: ['University of London'],
  suggestedInterviewType: 'Machine learning engineer',
  additionalContext: 'Enjoys poetry.',
}

check('resume fields format like InterviewMan and the title is the topic', () => {
  const parsed = parseResumeProfileResponse('```json\n' + JSON.stringify(sample) + '\n```')
  assert.ok(parsed)
  const block = formatResumeProfile(parsed)
  assert.match(block, /^Name: Ada Lovelace/m)
  assert.match(block, /^Professional Summary: Builds analytical engines\./m)
  assert.match(block, /^Work History:/m)
  assert.match(block, /Role: Engineer, Company: Analytical Engines, Duration: 2020-2024/)
  assert.match(block, /Description: Designed difference engines\./)
  assert.match(block, /^Skills: Mathematics, Algorithms/m)
  assert.match(block, /Project: Note G/)
  assert.match(block, /Degree: University of London/)
  assert.match(block, /^Additional Context: Enjoys poetry\./m)
  assert.equal(topicFromResume(parsed), 'Machine learning engineer')
})

check('Interview attaches personal info only when the question needs it', () => {
  const personal = personalInfoAppendix({
    isInterview: true,
    requiresPersonalInfo: true,
    question: 'tell me about yourself',
    profile: sample,
  })
  assert.match(personal, /My personal information is:/)
  assert.match(personal, /Name: Ada Lovelace/)
  assert.doesNotMatch(personal, /## JOB DESCRIPTION/)

  const manual = personalInfoAppendix({
    isInterview: true,
    question: 'tell me about your experience',
    profile: sample,
  })
  assert.match(manual, /My personal information is:/)

  // InterviewMan: router useResume attaches even without detector meta.
  const routed = personalInfoAppendix({
    isInterview: true,
    useResume: true,
    question: 'how would you lead a team?',
    profile: sample,
  })
  assert.match(routed, /My personal information is:/)

  const definition = personalInfoAppendix({
    isInterview: true,
    requiresPersonalInfo: false,
    question: 'what is a transformer?',
    profile: sample,
    jdText: 'Looking for an engineer.',
  })
  assert.equal(definition, '')
  assert.equal(shouldAttachPersonalInfo({ isInterview: true, requiresPersonalInfo: false, question: 'what is a transformer?' }), false)
})

check('Meeting and General never attach personal info', () => {
  for (const isInterview of [false]) {
    const block = personalInfoAppendix({
      isInterview,
      requiresPersonalInfo: true,
      question: 'tell me about yourself',
      profile: sample,
      jdText: 'A job description',
    })
    assert.equal(block, '')
  }
  assert.equal(modeTemplateFromPrompt(BUILTIN_MODES.find((m) => m.id === MEETING_MODE_ID)), 'team-meet')
  assert.equal(modeTemplateFromPrompt(BUILTIN_MODES.find((m) => m.id === GENERAL_MODE_ID)), 'general')
  assert.equal(modeTemplateFromPrompt(BUILTIN_MODES.find((m) => m.id === INTERVIEW_MODE_ID)), 'looking-for-work')
})

check('a saved resume selects Interview; otherwise the previous name maps', () => {
  assert.equal(pickActiveModeId({ resumeText: 'Ada Lovelace, engineer', previousPrompt: { name: 'Team meet' } }), INTERVIEW_MODE_ID)
  assert.equal(pickActiveModeId({ resumeText: '', previousPrompt: { name: 'Team meet', content: 'standup' } }), MEETING_MODE_ID)
  assert.equal(pickActiveModeId({ resumeText: '', previousPrompt: { name: 'Looking for work', content: 'I am the interviewee' } }), INTERVIEW_MODE_ID)
  assert.equal(pickActiveModeId({ resumeText: '', previousPrompt: { name: 'Sales call', content: 'close the deal' } }), SALES_MODE_ID)
  assert.equal(pickActiveModeId({ resumeText: '', previousPrompt: { name: 'Recruiting', content: 'interviewing a candidate' } }), RECRUITING_MODE_ID)
  assert.equal(pickActiveModeId({ resumeText: '', previousPrompt: { name: 'Lecture notes', content: 'training session' } }), LECTURE_MODE_ID)

  const mem = {
    resumeContext: 'Ada resume',
    contextPrompts: [{ id: 'custom', name: 'Sales call', content: 'close the deal' }],
    activeContextPromptId: 'custom',
  }
  const get = (key) => mem[key]
  const set = (key, value) => {
    mem[key] = value
  }
  ensureBuiltinModes(get, set)
  assert.equal(mem.builtinModesV1, true)
  assert.equal(mem.builtinModesV2, true)
  assert.equal(mem.activeContextPromptId, INTERVIEW_MODE_ID)
  assert.deepEqual(mem.contextPrompts.map((mode) => mode.id), BUILTIN_MODE_IDS)
  assert.equal(mem.contextPrompts.some((mode) => mode.id === 'custom'), false)

  mem.activeContextPromptId = MEETING_MODE_ID
  ensureBuiltinModes(get, set)
  assert.equal(mem.activeContextPromptId, MEETING_MODE_ID)
  assert.equal(mem.contextPrompts.length, 6)
})

check('ask path: vector memory and recall are wired, gated by smart routing, failure-safe and bounded; no embedding client in main', () => {
  const main = read('main', 'index.js')
  const pkg = read('package.json')
  // wired: the stores exist in main and the ask path passes them to the recall ports
  assert.match(main, /require\(['"]\.\.\/lib\/vectorMemory['"]\)/)
  assert.match(main, /require\(['"]\.\.\/lib\/hindsightAdapter['"]\)/)
  assert.match(main, /vectorMemory,\s*\n\s*retrievalService,\s*\n\s*hindsight: hindsightAdapter,/)
  // gated: only while smart routing is on, never for Global Chat; failure-safe: a failure only logs; bounded: 4200 chars
  assert.match(main, /intelligenceRoutingEnabled'\) !== false && askSource !== 'global_chat'\) \{\s*\n\s*try \{[\s\S]*?gatherRetrievalPorts\([\s\S]*?\} catch \(e\) \{\s*\n\s*console\.warn\('\[retrieval-ports\]'/)
  assert.match(main, /portBlock\.slice\(0, 4200\)/)
  // indexing a finished session only happens while the vector memory setting is on, and a failure never reaches the user
  assert.match(main, /store\.get\('vectorMemoryEnabled'\) === true\) \{\s*\n\s*void vectorMemory\.indexSession\(record\)\.catch/)
  assert.match(read('lib', 'store.js'), /vectorMemoryEnabled: \{ type: 'boolean', default: true \}/)
  // the heavy pieces stay out of main: no on-device embedding client, no profile evidence ranking
  assert.doesNotMatch(main, /require\(['"]\.\.\/lib\/embedding\//)
  assert.doesNotMatch(main, /embeddingClient/)
  assert.doesNotMatch(main, /retrieveProfileEvidence/)
  assert.doesNotMatch(main, /hybridRecall/)
  assert.doesNotMatch(main, /contextVectorStore/)
  assert.match(main, /resumeLibrary: store\.get\('resumeLibrary'\)/)
  assert.match(main, /useResume: routeDecision\?\.useResume === true/)
  assert.match(main, /profileHasContent/)
  assert.match(main, /buildAnswerContext\(/)
  assert.match(read('lib', 'resumeProfile.cjs'), /My personal information is:/)
  assert.match(main, /resume-profile:parse/)
  assert.match(read('preload.js'), /'resume-profile:parse'/)
  assert.match(main, /INTERVIEW_MODE_ID/)
  assert.match(main, /interviewTopic/)
  assert.doesNotMatch(pkg, /sqlite-vec/)
  assert.doesNotMatch(pkg, /hindsight-client/)
  assert.match(pkg, /@huggingface\/transformers/)
  assert.match(pkg, /onnxruntime-node/)
})

check('the next detector prompt lists the answered question and not the previous answer', () => {
  const previousAnswer = 'I designed difference engines at Analytical Engines and shipped Note G.'
  const messages = buildDetectionMessages({
    transcript: 'what is a transformer?',
    topic: 'Machine learning engineer',
    answeredQuestions: ['tell me about yourself'],
  })
  const system = messages[0].content
  assert.match(system, /Machine learning engineer/)
  assert.match(system, /- tell me about yourself/)
  assert.equal(system.includes(previousAnswer), false)
  assert.equal(messages[1].content.includes(previousAnswer), false)

  const main = read('main', 'index.js')
  const askStart = main.indexOf('async function handleAskAI')
  const askBody = main.slice(askStart, askStart + 28000)
  assert.match(askBody, /isAutoSpeechAsk/)
  assert.match(askBody, /\$\{systemPrompt\}\$\{profileBlock\}/)
  assert.match(main, /buildAnswerContext\(\{/)
  assert.match(main, /resumeLibrary: store\.get\('resumeLibrary'\)/)
  assert.match(main, /meetingPrompt: store\.get\('meetingPrompt'\)/)
  assert.match(main, /generalPurposes: store\.get\('generalPurposes'\)/)
  // No earlier answer reaches an ordinary ask or the question detector; only a recognised typed/hotkey follow-up
  // gets the previous exchange (scripts/test-follow-up-wiring.cjs), and the old default-off toggle stays gone.
  assert.doesNotMatch(askBody, /conversationFollowUpsEnabled/)
  assert.match(main, /const mayBeFollowUp = !isAutoSpeechAsk && !!followUpText && \(!isActionChipAsk \|\| chipRefersToLastAnswer\)/)
  assert.doesNotMatch(read('renderer', 'settings', 'DisplaySettingsPanel.jsx'), /Conversation follow-ups/)
})

check('profile UI is the built-in modes and has no create or delete action', () => {
  const ui = read('renderer', 'settings', 'ProfileModesPanel.jsx')
  const profile = read('renderer', 'settings', 'ProfileSettingsPanel.jsx')
  assert.match(ui, /Interview/)
  assert.match(ui, /Meeting/)
  assert.match(ui, /Sales/)
  assert.match(ui, /Recruiting/)
  assert.match(ui, /Lecture/)
  assert.match(ui, /General/)
  assert.match(ui, /mode-interview/)
  assert.match(ui, /mode-meeting/)
  assert.match(ui, /mode-sales/)
  assert.match(ui, /mode-recruiting/)
  assert.match(ui, /mode-lecture/)
  assert.match(ui, /mode-general/)
  assert.doesNotMatch(ui, /onAddEmptyMode|onDeletePrompt|Trash2|onAddFromTemplate/)
  assert.match(profile, /modeId === 'mode-interview'/)
  assert.match(profile, /InterviewResumesSection/)
  assert.match(profile, /GeneralPurposeSection/)
  assert.match(profile, /SkillsSettingsPanel/)
  assert.match(profile, /PersonalBackgroundSection/)
  assert.match(read('renderer', 'settings', 'ModeMaterialsSection.jsx'), /Additional documents/)
  const resumesUi = read('renderer', 'settings', 'InterviewResumesSection.jsx')
  assert.match(resumesUi, /Upload resume/)
  assert.match(resumesUi, /Work Experience/)
  assert.match(resumesUi, /Add one more experience/)
  // Two controls, two jobs: the radio dot PICKS the resume, the whole bar OPENS it (SelectRow).
  assert.match(resumesUi, /<SelectRow[\s\S]{0,420}onSelect=\{\(\) => onSelect\?\.\(resume\.id\)\}[\s\S]{0,120}onToggle=\{\(\) => setOpenId\(expanded \? '' : resume\.id\)\}/)
  assert.match(resumesUi, /role="radiogroup" aria-label="Resumes"/)
  assert.doesNotMatch(resumesUi, /onSelect\?\.\(resume\.id\)\}[^\n]*setOpenId|setOpenId[^\n]*onSelect\?\.\(resume\.id\)/, 'picking must not toggle the details, nor opening change the pick')
  assert.doesNotMatch(resumesUi, /\bCheck\b/, 'the tick mark is gone: the selected resume is shown by the radio dot')
  const ada = { ...sample, id: 'resume-ada', name: 'Ada Lovelace' }
  const other = { ...sample, id: 'resume-other', name: 'Other Person', summary: 'Someone else.' }
  const selected = activeResume([ada, other], 'resume-other')
  assert.equal(selected.name, 'Other Person')
  assert.match(formatResumeProfile(selected), /Name: Other Person/)
  assert.doesNotMatch(formatResumeProfile(selected), /Name: Ada Lovelace/)
  const intel = read('renderer', 'settings', 'IntelligenceSettingsPanel.jsx')
  assert.match(intel, /Enable smart features/)
  assert.match(intel, /Customize/)
  const general = read('renderer', 'settings', 'DisplaySettingsPanel.jsx')
  assert.match(general, /Conversation Memory/)
  assert.match(general, /30s/)
  assert.match(general, /3m/)
})

console.log(`e2e-profile-memory: ${passed} passed`)
