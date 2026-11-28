// Copyright (c) 2026 VeilAssist. All rights reserved.
// Deterministic follow-up classification and context construction.

const { isIncompleteSpokenQuestion } = require('./utteranceReady.cjs')
const {
  detectExplicitCodingContract: detectCodingContract,
  inheritInlineScript,
  codingFormatDirective: codingFormatFromModule,
  maxTokensForCodingContract: maxTokensForCodingContractFromModule,
  buildPriorCodingContextBlock,
  isCodingContinuation: isCodingContinuationBase,
  looksLikeCodingAnswer,
} = require('./codingFollowup.cjs')
const {
  buildContextFreeClarification,
  followUpContextFromTurn,
  resolveFollowUpOrClarify,
} = require('./followUpRewrite.cjs')

const BARE_FOLLOW_UP_RE =
  /^(?:ok(?:ay)?,?\s*|so,?\s*|hmm,?\s*|right,?\s*|well,?\s*|and,?\s*|but,?\s*)*(?:why|why not|how so|how come|how|and|so|that|this|it|what about (?:it|that|this)|what about|continue|go on|carry on|keep going|tell me more|more|explain|expand|elaborate|can you (?:expand|elaborate|explain|go on)(?:\s+(?:on\s+)?(?:that|it|this))?(?:\s+(?:a bit|a little))?(?:\s+(?:more|further|again|in more detail|in detail))?|go deeper|in more detail|then)[\s?.!]*$/i
const ADDEND_RE =
  /^(?:with|show|include|add|using|also\s+(?:show|add|include))\b[^.?!]{0,40}?\b(?:code(?:\s+(?:example|snippet|sample|for\s+that|for\s+it|please|too))?|example|snippet|an?\s+example|a\s+(?:code\s+)?(?:example|snippet))\s*[?.!]?\s*$/i
const EDIT_VERB =
  '(?:make|keep|shorten|lengthen|expand|trim|cut|condense|tighten|rewrite|reword|rephrase|redo|simplify|soften|punch up|polish|clean up|fix|improve|remove|drop|delete|add|emphasi[sz]e|change|adjust|tweak|reduce|summari[sz]e|say|phrase|give me|turn (?:it|that|this) into)'
const REFINEMENT_RE = new RegExp(
  `^(?:ok(?:ay)?,?\\s*|so,?\\s*|and,?\\s*|now,?\\s*|also,?\\s*)*${EDIT_VERB}\\b`,
  'i',
)
// Natively REFINEMENT_COMPARATIVE_RE, whole: length/tone comparatives plus the plain-language asks ("in simpler words",
// "dumb it down", "eli5", "tl;dr", "in a nutshell", "as a one-liner") that people type after an answer they could not follow.
const REFINEMENT_COMPARATIVE_RE =
  /\b(shorter|longer|briefer|tighter|punchier|simpler|clearer|more\s+\w+|less\s+\w+|the\s+(?:final|spoken|short|long|concise|polished|natural)\s+version|in\s+(?:one|two|three)\s+(?:line|lines|sentence|sentences)|as\s+bullets?|spoken version|final version|in\s+(?:simple|simpler|plain|easy|easier|layman'?s|everyday|normal)\s+(?:words|terms|english|language)|dumb(?:ed)?\s+(?:it|that|this)?\s*down|eli5|like\s+i'?m\s+(?:five|5)|simply\s+put|in\s+a\s+nutshell|tl;?dr|one[- ]liner|as\s+a\s+(?:one[- ]liner|headline|tweet))\b/i
const PRIOR_PRONOUN_RE = /\b(it|that|this|those|them)\b/i
const PRIOR_NOUN_RE =
  /\bthe\s+(answer|response|reply|intro|introduction|version|wording|phrasing|tone|exaggeration|claim|sentence|paragraph|opening|closing|ending|last\s+(?:line|part|bit|sentence)|first\s+(?:line|part|bit|sentence)|part|bit|pitch|summary|bullet|bullets|list|story|hook|point|points)\b/i
// "make THIS MEETING summary shorter" names a new subject; "this"/"that" there does not point back at the last answer.
const NEW_SUBJECT_DEMONSTRATIVE_RE =
  /\b(?:this|that|these|those)\s+(?:meeting|call|conversation|discussion|session|transcript|interview|lecture|class|chat|thread|document|doc|file|deck|slide|page|screen|email|agenda|week|month|quarter|year|morning|afternoon)s?\b/gi
const refersToPriorAnswer = (query) =>
  PRIOR_PRONOUN_RE.test(query.replace(NEW_SUBJECT_DEMONSTRATIVE_RE, ' ')) || PRIOR_NOUN_RE.test(query)
const CODE_ONLY_RE =
  /\b(?:just|only)\s+(?:the\s+|me\s+the\s+)?code\b|\bcode[- ]?only\b|\bonly\s+(?:give|write|show)\s+(?:me\s+)?(?:the\s+)?code\b|\bno\s+explanation,?\s+just\b|\bgive\s+me\s+(?:only\s+)?the\s+code\b|\bcode\s+(?:and\s+)?nothing\s+else\b/i
const DRY_RUN_RE =
  /\bdry[- ]?run\b|\btrace\s+(?:through|it|the\s+code|the\s+solution|this)\b|\bwalk\s+(?:me\s+)?through\s+(?:the|your)\s+(?:code|solution|execution)\b|\bstep\s+through\s+(?:the|your|this)\b/i
const COMPLEXITY_RE =
  /\b(?:time\s*(?:and|&|\/|,)?\s*space|space\s*(?:and|&|\/|,)?\s*time)\s+complexit|\bbig[- ]?o\b(?!ther)|^\s*(?:the\s+)?(?:time\s+and\s+space\s+)?complexit(?:y|ies)\??\s*$/i
const COMPLEXITY_LOOSE_RE =
  /\b(?:give|state|tell\s+me|what(?:'s| is| are)?|analy[sz]e|provide)\b[^.?!]*\bcomplexit/i
const EXPLAIN_ONLY_RE =
  /\b(?:without|no|don'?t\s+(?:write|use|include|give))\s+(?:any\s+|actual\s+|writing\s+|using\s+|adding\s+|me\s+)*code\b|\bexplain\s+(?:it\s+|this\s+|the\s+\w+\s+)?(?:only|conceptually|in\s+words|in\s+plain\s+english)\b|\bonly\s+explain\b|\bjust\s+explain\b/i
const CODING_STRONG_RE =
  /\b(in[- ]?place|iterativ|recursiv|complexit|big[- ]?o|dry[- ]?run|trace|step\s+through|edge\s+cases?|handle\s+(?:duplicates?|negatives?|empty|nulls?)|space[- ]?optimi|without\s+(?:extra\s+)?space|one[- ]?pass|two[- ]?pointers?|time\s+and\s+space)\b/i
const CODING_LOOSE_RE =
  /\b(optimi[sz]e|optimal|improve|make\s+it|refactor|rewrite|convert|faster|more\s+efficient|walk\s+through)\b/i
const BACK_REFERENCE_RE =
  /\b(it|this|that|the\s+(?:above|previous|prior|last|same|code|solution|function|algorithm|approach|problem))\b/i
const REFERENTIAL_FOLLOW_UP_RE =
  /\b(previous|prior|earlier|last|before)\b.{0,60}\b(question|answer|response|topic|problem|solution|thing|discussion)\b|\b(question|answer|response|topic|problem|solution)\b.{0,60}\b(previous|prior|earlier|last|before)\b/i

/** "give me another solution", "any other approach", "a faster algorithm": a different way to solve the same problem. */
const ALT_CODING_RE =
  /^(?:(?:ok(?:ay)?|so|and|now|can you|could you|please)[,\s]+)*(?:(?:give me|show me|try|is there|any|got|have)\s+)?(?:an?\s+)?(?:other|another|different|alternative|alternate|better|simpler|faster|cleaner|second)\s+(?:solutions?|approach(?:es)?|algorithms?|implementations?|methods?|codes?)\b/i
/** "same code differently", "do it another way": the same problem again, solved differently. */
const SAME_PROBLEM_DIFFERENTLY_RE =
  /\bsame\s+(?:code|solution|problem|thing)\b.{0,30}\b(?:differently|another way|different way)\b|\b(?:do|solve|write|implement|redo)\s+(?:it|that|this)\s+(?:differently|another way|in (?:a )?different way)\b/i
/** "other solution to do the same code?": the loose wording people actually type. */
const OTHER_SOLUTION_RE = /\b(?:other|another|different|alternative)\s+(?:solutions?|approach(?:es)?|ways?)\b.{0,40}\b(?:same|this|that|it)\b/i
/** "now in Java", "do it in Python": the same solution in another language. */
const LANGUAGE_SWITCH_RE =
  /^(?:(?:ok(?:ay)?|so|and|now|can you|could you|please)[,\s]+)*(?:(?:do|write|give|show|convert|rewrite|port|solve)\s+(?:it|that|this|the (?:same )?(?:code|solution))\s+)?(?:in|using|with)\s+(?:python|java|javascript|typescript|js|ts|c\+\+|cpp|c#|csharp|go|golang|rust|kotlin|swift|ruby|php|scala|sql|bash)\b[\s?.!]*$/i
/** A complexity or space target: "do it in O(n)", "constant space". */
const COMPLEXITY_TARGET_RE =
  /\bO\(\s*(?:1|n|k|m|log\s*n|n\s*log\s*n|n\s*\^?\s*2)\s*\)|\b(?:constant|linear|logarithmic)\s+(?:time|space)\b/i
/** "another way", "another version": a different take on the previous ANSWER (not code). */
const ALT_GENERIC_RE = /^(?:(?:ok(?:ay)?|so|and|now|can you|could you|please)[,\s]+)*(?:(?:give me|show me|try|any)\s+)?(?:an?\s+)?(?:other|another|different|alternative)\s+(?:ways?|versions?|takes?|answers?|wordings?|phrasings?)\b/i
/** Tone or length edits are edits to the previous answer, whatever kind of answer it was. */
const EDIT_STYLE_RE =
  /\b(casual|formal|confident|friendly|professional|warmer|natural|polite|assertive|humble|enthusiastic|conversational|punchier|softer|shorter|longer|brief|briefer|concise|simpler|simplify|shorten|lengthen|trim)\b/i
/** "the same code in a simpler way", "this solution without ...": the previous code again, changed. SPOKEN wording is looser. */
const SAME_CODE_VARIANT_RE =
  /\b(?:same|this|that|the)\s+(?:code|solution|program|function|algorithm|logic)\b[^.?!]{0,50}\b(?:simpl(?:e|er|istic|ify|y)|shorter|cleaner|readable|differently|another way|different way|without)\b/i
/** "without function keywords", "without using sort", "without a loop": the same task with a construct removed. */
const WITHOUT_CONSTRUCT_RE =
  /\bwithout\s+(?:using\s+|any\s+|a\s+|an\s+|the\s+)*(?:functions?|def|lambda|loops?|recursion|sort(?:ed|ing)?|sets?|librar(?:y|ies)|built[- ]?ins?|keywords?|extra\s+(?:space|memory)|if\b|else\b)/i
/** Fillers an interviewer's speech leaves at the start of a question: "uh, can you ...". */
const LEADING_FILLER_RE = /^(?:(?:uh|um|er|ah|hmm+)[,.\s]+)+/i
/** Words that make an edit request about code rather than prose. */
const CODE_CUE_RE =
  /\b(code|function|algorithm|solution|complexity|loop|recursion|recursive|iterative|space|time|big[- ]?o|edge cases?|test cases?|variable|class|method)\b|\bO\(/i

function normalizeFollowUpQuestion(value) {
  const raw = String(value || '').replace(/\r\n/g, '\n').trim()
  if (!raw) return ''
  const active = raw.match(/## ACTIVE QUESTION[^\n]*\n([\s\S]*?)(?=\n## |\n\n## |$)/i)
  const question = raw.match(/## QUESTION[^\n]*\n([\s\S]*?)(?=\n## |\n\n## |$)/i)
  const candidate = active?.[1] || question?.[1] || raw
  return candidate
    .replace(/^(Me|Participant|You|Interviewer|Speaker)\s*:\s*/i, '')
    .replace(/^##\s+[^\n]+\n/, '')
    .trim()
    .replace(LEADING_FILLER_RE, '')
    .trim()
}

/**
 * The latest thing someone SAID in a pasted transcript ("Participant: ...\nMe: ..."): follow-ups are judged on that
 * line alone, so a long transcript never looks like a short follow-up (or hides one).
 */
function lastSpokenLine(transcript) {
  const lines = String(transcript || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const last = lines[lines.length - 1] || ''
  return last.replace(/^(Me|Participant|You|Interviewer|Speaker)\s*:\s*/i, '').trim()
}

function wordCount(value) {
  return String(value || '').replace(/[?.!,]/g, '').split(/\s+/).filter(Boolean).length
}

function isBareFollowUp(value) {
  const query = normalizeFollowUpQuestion(value)
  if (!query) return false
  const words = wordCount(query)
  if (words > 8) return false
  if (BARE_FOLLOW_UP_RE.test(query) || ADDEND_RE.test(query)) return true
  // Spoken: "can you explain that a bit more?" (≤8 words) without matching the anchored bare regex.
  if (words <= 8 && /^(?:can you|could you)\s+explain\s+(?:that|it)(\s+a bit)?\s*more\??$/i.test(query)) return true
  return false
}

function isRefinementFollowUp(value) {
  const query = normalizeFollowUpQuestion(value)
  const words = wordCount(query)
  if (!query || words === 0 || words > 9) return false
  if (ALT_GENERIC_RE.test(query)) return true
  const refersPrior = refersToPriorAnswer(query)
  const hasEditVerb = REFINEMENT_RE.test(query)
  const hasComparative = REFINEMENT_COMPARATIVE_RE.test(query)
  if (hasEditVerb && (refersPrior || hasComparative)) return true
  if (hasComparative && refersPrior) return true
  return hasComparative && words <= 5
}

function detectExplicitCodingContract(value) {
  return detectCodingContract(normalizeFollowUpQuestion(value))
}

function isCodingContinuation(value) {
  const query = normalizeFollowUpQuestion(value)
  if (!query) return false
  // "rewrite this meeting summary" names a new, non-code subject: it is not about the last solution.
  if (new RegExp(NEW_SUBJECT_DEMONSTRATIVE_RE.source, 'i').test(query) && !CODE_CUE_RE.test(query)) return false
  const words = wordCount(query)
  // "make it more casual" / "make it shorter" edit the last answer, whatever it was; they are not code requests
  // just because "make it" + "it" looks like "optimize it".
  if (EDIT_STYLE_RE.test(query) && !CODE_CUE_RE.test(query)) return false
  if (EDIT_STYLE_RE.test(query) && CODE_CUE_RE.test(query)) return true
  if (isRefinementFollowUp(query)) return false
  if (isCodingContinuationBase(query)) return true
  if (detectExplicitCodingContract(query)) return true
  if (words <= 12 && (OTHER_SOLUTION_RE.test(query) || SAME_PROBLEM_DIFFERENTLY_RE.test(query))) return true
  // Spoken follow-ups run longer: "can you do the same code in simplistic way without function keywords".
  if (words <= 20 && SAME_CODE_VARIANT_RE.test(query)) return true
  if (words <= 16 && WITHOUT_CONSTRUCT_RE.test(query) && (BACK_REFERENCE_RE.test(query) || CODE_CUE_RE.test(query))) return true
  if (words <= 14 && EDIT_STYLE_RE.test(query) && CODE_CUE_RE.test(query)) return true
  if (words <= 10 && (ALT_CODING_RE.test(query) || LANGUAGE_SWITCH_RE.test(query))) return true
  if (words <= 9 && COMPLEXITY_TARGET_RE.test(query)) return true
  if (CODING_STRONG_RE.test(query)) return words <= 9 || BACK_REFERENCE_RE.test(query)
  return CODING_LOOSE_RE.test(query) && BACK_REFERENCE_RE.test(query)
}

function isReferentialFollowUp(value) {
  const query = normalizeFollowUpQuestion(value)
  return !!query && wordCount(query) <= 16 && REFERENTIAL_FOLLOW_UP_RE.test(query)
}

function clip(value, limit) {
  const text = String(value || '').trim()
  return text.length > limit ? `${text.slice(0, limit)}\n…` : text
}

// Follow-up context caps — prior answers are REFERENTS, not full dumps.
/** Coding prior question. */
const MAX_CODING_PRIOR_QUESTION_CHARS = 400
/** Coding prior solution kept for analysis (2400 chars). */
const MAX_CODING_PRIOR_ANSWER_CHARS = 2400
/** Non-coding ring caps (MAX_TURN_*_CHARS = 1200). */
const MAX_TURN_QUESTION_CHARS = 1200
const MAX_TURN_ANSWER_CHARS = 1200
/** Spoken auto follow-up: newest answer referent. */
const MAX_AUTO_PRIOR_ANSWER_CHARS = 1200

/**
 * Minimal format body for an explicit coding follow-up contract.
 * Shrinks the ask so the model does not re-emit a full DSA template.
 */
function codingFormatDirective(contract) {
  return codingFormatFromModule(contract)
}

function maxTokensForCodingContract(contract) {
  return maxTokensForCodingContractFromModule(contract)
}

function buildContextBlock(kind, turn, currentQuestion, explicitCodingContract = null) {
  if (kind === 'coding') {
    return buildPriorCodingContextBlock(turn, currentQuestion, explicitCodingContract)
  }
  if (kind === 'refinement') {
    return [
      '## PRIOR ANSWER IN THIS CONVERSATION',
      'The user wants you to edit this exact answer, not produce an unrelated new one.',
      `Original question:\n${clip(turn.userMessage, MAX_TURN_QUESTION_CHARS)}`,
      `Previous answer:\n${clip(turn.assistantAnswer, MAX_TURN_ANSWER_CHARS)}`,
      `## CURRENT REFINEMENT\n${currentQuestion}`,
      'Keep the same facts and change only what was requested.',
    ].join('\n\n')
  }
  return [
    '## PRIOR EXCHANGE IN THIS CONVERSATION',
    `User asked:\n${clip(turn.userMessage, MAX_TURN_QUESTION_CHARS)}`,
    `You answered:\n${clip(turn.assistantAnswer, MAX_TURN_ANSWER_CHARS)}`,
    `## CURRENT FOLLOW-UP\n${currentQuestion}`,
    'Resolve the new message against the prior exchange.',
  ].join('\n\n')
}

// ── Auto-answer follow-ups ───────────────────────────────────────────────────────────────────────
// A spoken follow-up in an interview rarely matches the typed-chat patterns above ("why that
// choice?", "and what was the hardest part there?"). Every ask is a single-turn model call and the
// answered question's transcript is consumed, so without the prior exchange the model answers it cold.

/** A follow-up asked long after the previous answer is almost certainly a new topic. */
const AUTO_FOLLOW_UP_MAX_AGE_MS = 10 * 60 * 1000
const AUTO_FOLLOW_UP_MAX_TURNS = 2
const AUTO_FOLLOW_UP_MAX_WORDS = 24

// "now" and "okay" are left out on purpose: "Okay. Now, how does garbage collection work?" opens a new topic.
const SPOKEN_OPENER_RE = /^(?:(?:so|and|but|well|also|then)\b[\s,]*)+\S/i
// An explicit change of subject wins over any cue word.
const TOPIC_SWITCH_RE =
  /\b(?:switch(?:ing)? gears|moving on|move on|next (?:question|topic)|different (?:topic|note)|change (?:of )?(?:topic|subject)|let'?s (?:talk about|turn to|switch to|move to)|on a (?:different|separate) note)\b/i
const SPOKEN_BACK_REFERENCE_RE =
  /\b(?:that|those|this|it|them|there|the same|you mentioned|you said|you described|earlier|before|previously|tell me more|go deeper|dig deeper|elaborate|expand on|an example of|example of that|more detail)\b/i

/**
 * Rule-based guess used when the model gave no verdict (rules engine, or a degraded check): does a
 * spoken question build on what was just discussed? Errs toward "yes" — an unneeded context block is
 * labelled optional, a missing one produces a generic answer.
 */
function looksLikeSpokenFollowUp(value) {
  const query = normalizeFollowUpQuestion(value)
  if (!query || wordCount(query) > AUTO_FOLLOW_UP_MAX_WORDS) return false
  if (TOPIC_SWITCH_RE.test(query)) return false
  return SPOKEN_OPENER_RE.test(query) || SPOKEN_BACK_REFERENCE_RE.test(query)
}

/**
 * What to remember as "the question" for a turn answered from the screen. "What should I say about this?" names
 * nothing, so a later "of using those?" had no referent and the model answered that it lacked information. Keep
 * the generic ask, but attach the gist of what was actually answered.
 */
function describeScreenTurnQuestion(question, answer) {
  const q = String(question || '').replace(/\s+/g, ' ').trim()
  const generic =
    !q || /^assist$/i.test(q) || (wordCount(q) <= 8 && /\b(this|that|these|those|it|screen|here|question)\b/i.test(q))
  if (!generic) return q
  const gist = String(answer || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .split('\n')
    .map((line) => line.replace(/^[\s>*#-]+/, '').replace(/\*\*/g, '').trim())
    .find((line) => line.length >= 12)
  const base = q || 'Question shown on screen'
  return gist ? `${base} (the screen question; your answer began: ${clip(gist, 160)})` : base
}

function buildAutoFollowUpBlock(turns) {
  const lines = [
    '## PRIOR EXCHANGE (earlier in this conversation — context only)',
    'The question above is a follow-up. Use this exchange to resolve what "that", "it", "those" or "there" refers to, and build on it instead of repeating it. If the question is really about something new, ignore this block.',
    'If the question is a fragment or a trailing clause (for example "of using those?"), finish it from this exchange and answer that. Never reply that you lack context or enough information when this exchange gives a plausible meaning.',
  ]
  turns.forEach((turn, i) => {
    const newest = i === turns.length - 1
    lines.push(`Asked${newest ? ' (most recent)' : ''}: ${clip(turn.userMessage, MAX_CODING_PRIOR_QUESTION_CHARS)}`)
    lines.push(`You answered: ${clip(turn.assistantAnswer, newest ? MAX_AUTO_PRIOR_ANSWER_CHARS : 500)}`)
  })
  return lines.join('\n')
}

/**
 * Is an auto-answered question a follow-up? The model's flag OR the cue-word guess.
 *
 * Measured against a real model (see scripts/eval): the model's flag alone caught 53% of follow-ups
 * (and, with no sight of the earlier answer, 2 of 12 when the question names no back-reference), the
 * cue words alone 67%, either of them 77% — at 88% precision. A wrong "yes" only attaches a block that
 * is labelled optional; a wrong "no" produces a generic answer, so the model's "no" does not override cues.
 */
function isAutoFollowUp(question, detectorSaysFollowUp = null) {
  return detectorSaysFollowUp === true || looksLikeSpokenFollowUp(question)
}

/**
 * Prior-exchange context for an auto-answered follow-up (see isAutoFollowUp for when).
 *
 * @returns {{ kind: 'auto', currentQuestion: string, turns: object[], contextBlock: string,
 *             routingText: string } | null}
 */
function resolveAutoFollowUp({
  question,
  sessionId,
  memory,
  detectorSaysFollowUp = null,
  now = Date.now(),
  maxAgeMs = AUTO_FOLLOW_UP_MAX_AGE_MS,
  maxTurns = AUTO_FOLLOW_UP_MAX_TURNS,
}) {
  const currentQuestion = normalizeFollowUpQuestion(question)
  if (!currentQuestion || !memory) return null
  if (!isAutoFollowUp(currentQuestion, detectorSaysFollowUp)) return null
  const turns = memory
    .getRecentTurns(sessionId, maxTurns)
    .filter((turn) => now - Number(turn.timestamp || 0) <= maxAgeMs)
  if (!turns.length) return null
  // A completed restatement after a premature fragment is the real question, not a follow-up
  // to that fragment — otherwise "and how" + "how do we use generative AI…?" mixes two answers.
  const lastAsked = String(turns[turns.length - 1]?.userMessage || '')
  if (isIncompleteSpokenQuestion(lastAsked) && !isIncompleteSpokenQuestion(currentQuestion)) {
    return null
  }
  return Object.freeze({
    kind: 'auto',
    currentQuestion,
    turns,
    contextBlock: buildAutoFollowUpBlock(turns),
    routingText: turns[turns.length - 1].userMessage,
  })
}

/**
 * type-aware rewrite for bare expand/why/go-on asks.
 * Returns a fuller resolvedQuestion the model should treat as the real ask.
 */
function rewriteBareFollowUp(surface, turn) {
  const q = String(surface || '').trim()
  const priorQ = String(turn?.userMessage || '').trim()
  const answerType = String(turn?.answerType || '')
  const coding = turn?.looksLikeCodingAnswer === true || /coding/i.test(answerType)
  const entity = Array.isArray(turn?.entities) && turn.entities[0] ? String(turn.entities[0]) : ''

  if (coding) {
    if (/\b(why|how come|how so)\b/i.test(q)) {
      return `Explain why this approach works for the previous coding problem: ${clip(priorQ, 240)}`
    }
    if (/\b(complexit|big[- ]?o)\b/i.test(q)) {
      return `What is the time and space complexity of the previous solution?`
    }
    return `Expand on the previous coding solution and explain the approach clearly: ${clip(priorQ, 240)}`
  }
  if (/jd_fit|behavioral|interview|skill|project/i.test(answerType) || entity) {
    if (/\b(why|how come|how so)\b/i.test(q)) {
      return `Why is that — expand on your previous answer${entity ? ` about ${entity}` : ''}.`
    }
    if (entity) return `Tell me more about ${entity} from your previous answer.`
    return `Expand on your previous answer to: ${clip(priorQ, 240)}`
  }
  if (/\b(why|how come|how so)\b/i.test(q)) {
    return `Why is that, given your previous answer to: ${clip(priorQ, 240)}`
  }
  return `Expand on your previous answer to: ${clip(priorQ, 240)}`
}

function resolveConversationFollowUp({ question, sessionId, memory, surface = 'interview' }) {
  const currentQuestion = normalizeFollowUpQuestion(question)
  if (!currentQuestion || !memory) return null
  const kind = isCodingContinuation(currentQuestion)
    ? 'coding'
    : isRefinementFollowUp(currentQuestion)
      ? 'refinement'
      : isBareFollowUp(currentQuestion)
        ? 'bare'
        : isReferentialFollowUp(currentQuestion)
          ? 'reference'
          : null
  // A follow-up continues the turn right before it (Natively's SessionMemory does the same). Word overlap is only a
  // tiebreaker for referential asks: "tell me more" shares "more" with some older answer, and "sorry I meant GraphQL"
  // shares nothing with the question it corrects.
  const latestTurn = memory.getRecentTurns?.(sessionId, 1)?.[0] || null
  const lastCodingTurn = memory.getLastCodingTurn?.(sessionId) || null
  const complexityAsk = /\bcomplexity\b/i.test(currentQuestion)
  const bindsToLatest = wordCount(currentQuestion) <= 9
  const turnForRewrite =
    (complexityAsk && lastCodingTurn) ||
    (bindsToLatest && latestTurn) ||
    lastCodingTurn ||
    memory.resolveSameSession?.(sessionId, currentQuestion) ||
    null
  let rewrite = null
  if (!kind && turnForRewrite) {
    rewrite = resolveFollowUpOrClarify({
      ...followUpContextFromTurn(turnForRewrite),
      latestQuestion: currentQuestion,
      surface,
    })
    if (rewrite.isClarification) {
      return Object.freeze({
        kind: 'clarify',
        currentQuestion,
        needsClarification: true,
        clarificationText: rewrite.clarificationText,
      })
    }
    if (rewrite.confidence >= 0.7 && rewrite.resolvedQuestion) {
      const inferredKind = prevWasCodingLike(turnForRewrite) ? 'coding' : 'rewrite'
      return Object.freeze({
        kind: inferredKind,
        currentQuestion,
        resolvedQuestion: rewrite.resolvedQuestion,
        resolvedAnswerType: rewrite.resolvedAnswerType || turnForRewrite.answerType || null,
        turn: turnForRewrite,
        needsClarification: false,
        rewriteReason: rewrite.reason,
        explicitCodingContract:
          inferredKind === 'coding' ? detectExplicitCodingContract(currentQuestion) : null,
        forbidProfileContext:
          inferredKind === 'coding' || turnForRewrite.looksLikeCodingAnswer === true,
        contextBlock: buildContextBlock(
          inferredKind === 'coding' ? 'coding' : 'reference',
          turnForRewrite,
          rewrite.resolvedQuestion,
          inferredKind === 'coding' ? detectExplicitCodingContract(currentQuestion) : null,
        ),
      })
    }
  }
  if (!kind) return null
  const turn =
    kind === 'coding'
      ? memory.getLastCodingTurn(sessionId)
      : kind === 'bare' || kind === 'refinement'
        ? latestTurn || memory.resolveSameSession(sessionId, currentQuestion)
        : memory.resolveSameSession(sessionId, currentQuestion)
  if (!turn) {
    return Object.freeze({
      kind,
      currentQuestion,
      needsClarification: true,
      clarificationText: buildContextFreeClarification(kind === 'coding' ? 'coding' : surface),
    })
  }
  let explicitCodingContract = kind === 'coding' ? detectExplicitCodingContract(currentQuestion) : null
  if (kind === 'coding' && !explicitCodingContract) {
    explicitCodingContract = inheritInlineScript(currentQuestion, turn.codingFormat)
  }
  let resolvedQuestion = currentQuestion
  if (kind === 'bare') {
    resolvedQuestion = rewriteBareFollowUp(currentQuestion, turn)
  } else if (kind === 'refinement' || kind === 'reference') {
    const r = resolveFollowUpOrClarify({
      ...followUpContextFromTurn(turn),
      latestQuestion: currentQuestion,
      surface,
    })
    if (r.confidence >= 0.7 && r.resolvedQuestion) resolvedQuestion = r.resolvedQuestion
  }
  return Object.freeze({
    kind,
    currentQuestion,
    resolvedQuestion,
    previousAnswerType: turn.answerType || null,
    turn,
    needsClarification: false,
    explicitCodingContract,
    forbidProfileContext: kind === 'coding' || turn.looksLikeCodingAnswer === true,
    contextBlock: buildContextBlock(kind, turn, resolvedQuestion, explicitCodingContract),
  })
}

function prevWasCodingLike(turn) {
  return (
    turn?.looksLikeCodingAnswer === true ||
    turn?.answerType === 'coding_question_answer' ||
    turn?.answerType === 'dsa_question_answer'
  )
}

/** A reply that says "I can't tell" is not an exchange to build on; remembering it would poison the next follow-up. */
function looksLikeNonAnswer(text) {
  const t = String(text || '').trim()
  if (t.length < 10) return true
  return (
    /^\s*(?:i'?m not sure|i (?:can ?not|can't|cannot) answer)/i.test(t) ||
    /\b(?:don'?t|do not|doesn'?t|does not) have (?:enough|sufficient) (?:information|context|details)\b/i.test(t) ||
    /\b(?:not enough|insufficient) (?:information|context|details) (?:to|for)\b/i.test(t)
  )
}

module.exports = {
  describeScreenTurnQuestion,
  looksLikeNonAnswer,
  buildContextFreeClarification,
  looksLikeCodingAnswer,
  AUTO_FOLLOW_UP_MAX_AGE_MS,
  MAX_AUTO_PRIOR_ANSWER_CHARS,
  MAX_CODING_PRIOR_ANSWER_CHARS,
  MAX_CODING_PRIOR_QUESTION_CHARS,
  MAX_TURN_ANSWER_CHARS,
  MAX_TURN_QUESTION_CHARS,
  buildAutoFollowUpBlock,
  buildContextBlock,
  codingFormatDirective,
  detectExplicitCodingContract,
  isAutoFollowUp,
  isBareFollowUp,
  isCodingContinuation,
  isReferentialFollowUp,
  isRefinementFollowUp,
  looksLikeSpokenFollowUp,
  lastSpokenLine,
  maxTokensForCodingContract,
  normalizeFollowUpQuestion,
  resolveAutoFollowUp,
  resolveConversationFollowUp,
  rewriteBareFollowUp,
}
