// Copyright (c) 2026 VeilAssist. All rights reserved.
// Differential test: our follow-up resolver against Natively's REAL FollowUpResolver (nativelyevidences/sources/llm).
//
// The evidence pack says follow-ups feel right because of a deterministic pre-LLM pipeline, not a better model. So this
// runs the same follow-ups through both implementations and compares what the model would be handed: is it a follow-up,
// which rewrite fired, how sure, the resolved question, the inherited answer type.
//
//   node --test scripts/test-followup-parity-natively.cjs
//
// Skipped when the evidence pack is not on disk.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const NATIVELY = path.join(ROOT, 'nativelyevidences', 'sources', 'llm', 'FollowUpResolver.js')
const present = fs.existsSync(NATIVELY)

const ours = require('../lib/followUpRewrite.cjs')
const oursResolver = require('../lib/followUpResolver.js')

const skip = present ? false : 'nativelyevidences is not on disk'

/** Previous-turn shapes, spelled the way main hands them to the resolver. */
const SKILL = { previousQuestion: 'Rate your Python skills out of 10.', previousAnswerType: 'skill_experience_answer', lastSkill: 'Python', hasPriorContext: true }
const SKILL_NO_RATING = { previousQuestion: 'What is your experience with Python?', previousAnswerType: 'skill_experience_answer', lastSkill: 'Python', hasPriorContext: true }
const CODING = { previousQuestion: 'Solve two sum.', previousAnswerType: 'coding_question_answer', hasPriorContext: true }
const PROJECT = { previousQuestion: 'Tell me about a project you built.', previousAnswerType: 'project_answer', lastEntity: 'ShadowAssist', hasPriorContext: true }
const PROJECT_NO_ENTITY = { previousQuestion: 'Tell me about a project you built.', previousAnswerType: 'project_answer', hasPriorContext: true }
const JDFIT = { previousQuestion: 'Why are you a fit for this data analyst role?', previousAnswerType: 'jd_fit_answer', hasPriorContext: true }
const TECH = { previousQuestion: 'Explain how REST APIs work.', previousAnswerType: 'technical_concept_answer', hasPriorContext: true }
const TECH_PROPER = { previousQuestion: 'What is the difference between REST and gRPC?', previousAnswerType: 'technical_concept_answer', hasPriorContext: true }
const BEHAVIORAL = { previousQuestion: 'What is your biggest weakness?', previousAnswerType: 'behavioral_interview_answer', hasPriorContext: true }
const GENERIC = { previousQuestion: 'Tell me about a time you led a team.', previousAnswerType: 'behavioral_interview_answer', hasPriorContext: true }
const NOTHING = {}

/** [label, latest question, previous-turn ctx, surface] */
const CASES = [
  ['bare why after a concept', 'why?', TECH],
  ['bare tell me more after a project', 'tell me more', PROJECT],
  ['go on after code', 'go on', CODING],
  ['expand after JD fit', 'expand', JDFIT],
  ['elaborate after a behavioral answer', 'elaborate', GENERIC],
  ['filler opener + why', 'ok so why', SKILL],
  ['complexity after code', 'complexity?', CODING],
  ['complexity wording after code', 'what about the complexity', CODING],
  ['bare why with no prior: clarify', 'why?', NOTHING, 'what_to_answer'],
  ['bare go on with no prior (interview surface)', 'go on', NOTHING, 'interview'],
  ['bare go on with no prior (coding surface)', 'go on', NOTHING, 'coding'],
  ['topic shift after a rating', 'and what about SQL?', SKILL],
  ['topic shift after a rating (React)', 'what about React', SKILL],
  ['topic shift after an experience question', 'how about Docker?', SKILL_NO_RATING],
  ['topic shift to a skill with no skill prior (weak)', 'and what about docker?', TECH],
  ['topic shift stakeholders after JD fit', 'and stakeholders?', JDFIT],
  ['topic shift analytics after JD fit', 'what about analytics', JDFIT],
  ['project drill-in with an entity', 'how was it built?', PROJECT],
  ['project drill-in without an entity (long)', 'what stack did you use for it', PROJECT_NO_ENTITY],
  ['project drill-in short', 'your role', PROJECT_NO_ENTITY],
  ['project: why did you build', 'why did you build it', PROJECT],
  ['narrowing', 'specifically about caching', TECH],
  ['narrowing with "and" opener', 'and more specifically the indexes', TECH],
  ['narrowing, only an entity', 'in particular the latency', { lastEntity: 'ShadowAssist' }],
  ['correction swaps the proper noun', 'sorry I meant GraphQL', TECH_PROPER],
  ['correction swaps a skill', 'no I meant Kubernetes', { previousQuestion: 'What is your experience with Docker?', previousAnswerType: 'skill_experience_answer', hasPriorContext: true }],
  ['correction without a proper noun', 'actually I meant the second one', { previousQuestion: 'explain how caching works', previousAnswerType: 'technical_concept_answer', hasPriorContext: true }],
  ['where after a skill', 'where?', SKILL_NO_RATING],
  ['where have you used it', 'where have you used it', SKILL_NO_RATING],
  ['where after a project', 'and where', PROJECT],
  ['behavioral improvement', 'how are you improving on it', BEHAVIORAL],
  ['behavioral: how do you work on that', 'how do you address that', BEHAVIORAL],
  ['long question is not a follow-up', 'what is machine learning and how does it differ from deep learning', TECH],
  ['fresh question is not a follow-up', 'tell me about yourself', TECH],
  ['a fragment without back-reference is not rewritten', 'of using those?', TECH],
  ['edit request is not a rewrite', 'make it shorter', TECH],
]

const QUESTIONS = [
  // [question, expected for isBare, isRefinement] are read from Natively itself; this list is what both are asked.
  'why?', 'how so', 'go on', 'tell me more', 'can you expand on that', 'and?', 'then?', 'so', 'continue',
  'with a code example', 'show an example', 'add a snippet for that',
  'make it shorter', 'make it more casual', 'shorten that', 'rewrite the intro', 'tighten the answer',
  'explain like i am five', 'explain it like i\'m five', 'eli5', 'in simpler words', 'in plain english', 'simply put', 'tl;dr',
  'dumb it down', 'as a one-liner', 'in a nutshell', 'in two sentences', 'the spoken version', 'as bullets',
  'make this meeting summary shorter', 'summarize this call in two lines', 'shorten the transcript',
  'say it more naturally', 'give me the final version', 'less formal',
  'of using those?', 'what is machine learning', 'tell me about yourself', 'what about it', 'what about that?',
  'can you go deeper', 'in more detail', 'how come',
]

function sameResult(a, b) {
  return (
    a.reason === b.reason &&
    a.confidence === b.confidence &&
    a.resolvedQuestion === b.resolvedQuestion &&
    (a.resolvedAnswerType || '') === (b.resolvedAnswerType || '') &&
    !!a.isClarification === !!b.isClarification
  )
}

test('the oracle loads', { skip }, () => {
  const n = require(NATIVELY)
  for (const fn of ['resolveFollowUp', 'resolveFollowUpOrClarify', 'isBareFollowUp', 'isRefinementFollowUp', 'isSameSessionFollowUp', 'buildContextFreeClarification']) {
    assert.equal(typeof n[fn], 'function', fn)
  }
})

test('the rewrite is identical to Natively on every case (reason, confidence, resolved question, answer type)', { skip }, () => {
  const n = require(NATIVELY)
  assert.ok(CASES.length >= 35, `${CASES.length} cases`)
  const diffs = []
  for (const [label, latest, ctx, surface = 'interview'] of CASES) {
    const input = { ...ctx, latestQuestion: latest, surface }
    const want = n.resolveFollowUpOrClarify(input)
    const got = ours.resolveFollowUpOrClarify(input)
    if (!sameResult(want, got)) {
      diffs.push(`- ${label}: "${latest}"\n    natively: ${JSON.stringify({ r: want.reason, c: want.confidence, q: want.resolvedQuestion, t: want.resolvedAnswerType })}\n    ours:     ${JSON.stringify({ r: got.reason, c: got.confidence, q: got.resolvedQuestion, t: got.resolvedAnswerType })}`)
    }
  }
  assert.equal(diffs.length, 0, `\n${diffs.length} of ${CASES.length} differ:\n${diffs.join('\n')}`)
})

test('classification: whatever Natively treats as a follow-up, we do too (ours may add spoken variants)', { skip }, () => {
  const n = require(NATIVELY)
  const missing = []
  for (const q of QUESTIONS) {
    const natively = n.isSameSessionFollowUp(q)
    const mine = oursResolver.isBareFollowUp(q) || oursResolver.isRefinementFollowUp(q)
    if (natively && !mine) missing.push(`"${q}" (bare=${n.isBareFollowUp(q)}, refinement=${n.isRefinementFollowUp(q)})`)
  }
  assert.deepEqual(missing, [], `Natively sees these as follow-ups, we do not:\n${missing.join('\n')}`)
})

test('classification: we never call something a follow-up that Natively and the evidence call a fresh question', { skip }, () => {
  const n = require(NATIVELY)
  const extra = []
  for (const q of QUESTIONS) {
    const natively = n.isSameSessionFollowUp(q)
    const mine = oursResolver.isBareFollowUp(q) || oursResolver.isRefinementFollowUp(q)
    if (mine && !natively) extra.push(q)
  }
  // Documented supersets only (spoken variants Natively's anchored regexes miss).
  const allowed = new Set(['can you go deeper', 'how come', 'can you expand on that'])
  const surprising = extra.filter((q) => !allowed.has(q))
  assert.deepEqual(surprising, [], `we over-trigger on: ${surprising.join(' | ')}`)
})
