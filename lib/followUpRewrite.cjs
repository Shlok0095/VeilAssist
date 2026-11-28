// Copyright (c) 2026 VeilAssist. All rights reserved.
// Type-aware follow-up rewrites (reference FollowUpResolver parity — no vendor internals).

const NONE = Object.freeze({ resolvedQuestion: '', confidence: 0, reason: 'not_a_followup' })

const BARE_FOLLOWUP_RE =
  /^(?:ok(?:ay)?,?\s*|so,?\s*|hmm,?\s*|right,?\s*|well,?\s*|and,?\s*|but,?\s*)*(?:why|why not|how so|how come|how|and|and\?|so|that|this|it|what about (?:it|that|this)|what about|continue|go on|carry on|keep going|tell me more|more|explain|expand|elaborate|can you (?:expand|elaborate|explain|go on)|go deeper|in more detail|then\??)[\s?.!]*$/i

const EXPAND_RE =
  /^(?:ok(?:ay)?,?\s*|so,?\s*|hmm,?\s*|right,?\s*)*(?:why|how so|how come|can you (?:expand|elaborate|go deeper)|expand|elaborate|tell me more|go on|continue|in more detail)\b[\s?.!]*$/i

const TOPIC_SHIFT_RE = /\b(?:and|what about|how about|what's your|and your)\s+([a-z0-9+#.\- ]{2,30}?)\s*\??$/i

const SKILL_TOKEN_RE =
  /\b(python|sql|java(?:script)?|typescript|react|node(?:\.?js)?|c\+\+|go(?:lang)?|rust|aws|gcp|azure|docker|kubernetes|graphql|rest|fastapi|django|flask|spring|pandas|numpy|spark|hadoop|tableau|power\s?bi|excel|tensorflow|pytorch|coding|backend|frontend|full[\s-]?stack|data|analytics|databases?|dashboards?|machine learning|ml|statistics?)\b/i

const PROJECT_DRILLIN_RE =
  /^(?:ok(?:ay)?,?\s*|so,?\s*|and,?\s*)*(?:how (?:is|was|are|were) (?:it|that|this)|how (?:is|was) (?:it|that) (?:developed|built|made|designed|implemented)|that project|the project|what (?:stack|backend|database|tech)|your role|why did you build|how did you (?:build|make|optimi[sz]e))\b/i

const NARROW_RE =
  /^(?:(?:and|but|so|okay|ok|sorry|yes|no)[,.!]?\s+)*(?:i\s+meant?\s+)?(?:(?:more\s+)?specifically|in\s+particular|particularly)[,]?\s+(?:about\s+)?(.+?)[?.!\s]*$/i

const CORRECTION_RE = /^(?:(?:sorry|no|actually|wait)[,.!]?\s+)+i\s+meant?\s+(.+?)[?.!\s]*$/i

const lc = (s) => String(s || '').trim().toLowerCase()

function buildContextFreeClarification(surface) {
  switch (surface) {
    case 'what_to_answer':
      return 'I need the previous question or topic to answer that — what was just asked?'
    case 'meeting':
      return "I don't have enough prior meeting context to resolve that follow-up — which point do you mean?"
    case 'lecture':
      return 'Which part of the lecture should I expand on?'
    case 'sales':
      return 'Which point should I expand on — the objection, the pricing, or something else?'
    case 'interview':
      return 'Could you clarify which question you want me to answer?'
    case 'coding':
      return 'Which part of the problem or solution should I expand on?'
    case 'manual':
    default:
      return 'Can you clarify what you want me to explain?'
  }
}

function isBareFollowUp(question) {
  const q = lc(question)
  if (!q) return false
  const words = q.replace(/[?.!,]/g, '').split(/\s+/).filter(Boolean)
  if (words.length > 6) return false
  return BARE_FOLLOWUP_RE.test(q)
}

function prevWasSkill(ctx) {
  const t = lc(ctx.previousQuestion)
  return (
    ctx.previousAnswerType === 'skill_experience_answer' ||
    ctx.previousAnswerType === 'skills_answer' ||
    /\b(rate|out of (?:10|ten)|how (?:good|comfortable|proficient)|have you used|experience with|how have you used)\b/.test(
      t,
    )
  )
}

function prevWasCoding(ctx) {
  return (
    ctx.previousAnswerType === 'coding_question_answer' ||
    ctx.previousAnswerType === 'dsa_question_answer' ||
    ctx.looksLikeCodingAnswer === true ||
    /\b(solve|implement|write (?:code|a|the)|two sum|binary search|reverse|palindrome|leetcode)\b/.test(
      lc(ctx.previousQuestion),
    )
  )
}

function prevWasProject(ctx) {
  return (
    ctx.previousAnswerType === 'project_answer' ||
    ctx.previousAnswerType === 'project_followup_answer' ||
    !!ctx.lastEntity ||
    /\bproject|built|developed|app\b/.test(lc(ctx.previousQuestion))
  )
}

function prevWasJdFit(ctx) {
  return ctx.previousAnswerType === 'jd_fit_answer' || /\bfit|hire|role|why (?:this|you)|data analyst\b/.test(lc(ctx.previousQuestion))
}

function prevWasTechnicalConcept(ctx) {
  return (
    ctx.previousAnswerType === 'technical_concept_answer' ||
    ctx.previousAnswerType === 'system_design_answer' ||
    ctx.previousAnswerType === 'debugging_question_answer' ||
    /\b(explain|what is|how does|difference between|bfs|dfs|deadlock|complexity|rest|graphql|index)\b/.test(
      lc(ctx.previousQuestion),
    )
  )
}

function followUpContextFromTurn(turn) {
  if (!turn) return null
  const entities = Array.isArray(turn.entities) ? turn.entities : []
  return {
    latestQuestion: '',
    previousQuestion: turn.userMessage || '',
    previousAnswerType: turn.answerType || '',
    lastEntity: entities[0] || '',
    lastSkill: entities.find((e) => SKILL_TOKEN_RE.test(e)) || '',
    looksLikeCodingAnswer: turn.looksLikeCodingAnswer === true,
    hasPriorContext: true,
  }
}

function resolveFollowUp(ctx) {
  const q = lc(ctx.latestQuestion)
  if (!q) return NONE

  const raw = String(ctx.latestQuestion || '').trim()
  const prevRaw = String(ctx.previousQuestion || '').trim()
  const refWords = raw.split(/\s+/).filter(Boolean).length

  if (refWords <= 14) {
    const narrow = raw.match(NARROW_RE)
    if (narrow?.[1]) {
      const focus = narrow[1].trim()
      if (prevRaw) {
        return {
          resolvedQuestion: `${prevRaw.replace(/[?.!\s]+$/, '')} — specifically, ${focus}?`,
          resolvedAnswerType: ctx.previousAnswerType,
          confidence: 0.75,
          reason: 'narrowing_refinement',
        }
      }
      if (ctx.lastEntity) {
        return {
          resolvedQuestion: `Tell me more about ${ctx.lastEntity} — specifically, ${focus}.`,
          resolvedAnswerType: ctx.previousAnswerType,
          confidence: 0.7,
          reason: 'narrowing_refinement_entity',
        }
      }
    }
    const corr = raw.match(CORRECTION_RE)
    if (corr?.[1] && prevRaw) {
      const focus = corr[1].trim()
      // "sorry I meant GraphQL" after "difference between REST and gRPC": swap the LAST proper noun (not the first word)
      // for the correction, so the model gets a clean corrected question instead of two names glued together.
      if (focus.split(/\s+/).length <= 4) {
        let swapTarget = null
        const properRe = /\b[A-Z][A-Za-z0-9+#.]*\b/g
        let m
        while ((m = properRe.exec(prevRaw)) !== null) {
          if (m.index > 0) swapTarget = m[0]
        }
        if (swapTarget) {
          const lastIdx = prevRaw.lastIndexOf(swapTarget)
          return {
            resolvedQuestion: prevRaw.slice(0, lastIdx) + focus + prevRaw.slice(lastIdx + swapTarget.length),
            resolvedAnswerType: ctx.previousAnswerType,
            resolvedEntity: focus,
            confidence: 0.75,
            reason: 'correction_entity_swap',
          }
        }
      }
      return {
        resolvedQuestion: `${prevRaw.replace(/[?.!\s]+$/, '')} — I mean ${focus}?`,
        resolvedAnswerType: ctx.previousAnswerType,
        resolvedEntity: ctx.lastEntity,
        confidence: 0.7,
        reason: 'correction_no_swap',
      }
    }
  }

  const wordCount = q.split(/\s+/).filter(Boolean).length
  if (wordCount > 8) return NONE

  const shift = q.match(TOPIC_SHIFT_RE)
  if (shift) {
    const skillRaw = shift[1].trim()
    const skillMatch = skillRaw.match(SKILL_TOKEN_RE)
    if (skillMatch && prevWasSkill(ctx)) {
      const rawShift = raw.match(TOPIC_SHIFT_RE)
      const phrase = (rawShift ? rawShift[1] : skillRaw).trim().replace(/[?.!,\s]+$/, '')
      const wasRating = /\brate|out of (?:10|ten)|scale\b/.test(lc(ctx.previousQuestion))
      return {
        resolvedQuestion: wasRating ? `Rate your ${phrase} skills out of 10.` : `What is your experience with ${phrase}?`,
        resolvedAnswerType: 'skill_experience_answer',
        resolvedSkill: skillMatch[0],
        confidence: 0.9,
        reason: 'topic_shift_skill',
      }
    }
    if (/\b(data|analytics|stakeholders?|metrics?)\b/.test(skillRaw) && prevWasJdFit(ctx)) {
      return {
        resolvedQuestion: `How does my ${skillRaw} experience fit this role?`,
        resolvedAnswerType: 'jd_fit_answer',
        confidence: 0.7,
        reason: 'topic_shift_jdfit',
      }
    }
    if (skillMatch) {
      return {
        resolvedQuestion: `What is your experience with ${skillMatch[0]}?`,
        resolvedAnswerType: 'skill_experience_answer',
        resolvedSkill: skillMatch[0],
        confidence: 0.6,
        reason: 'topic_shift_skill_weak',
      }
    }
  }

  if (PROJECT_DRILLIN_RE.test(q) && (ctx.lastEntity || prevWasProject(ctx))) {
    const rawDrillin = raw
    const drillinWords = rawDrillin.split(/\s+/).filter(Boolean).length
    return {
      resolvedQuestion: ctx.lastEntity
        ? `${rawDrillin.replace(/\b(it|that|this)\b/i, ctx.lastEntity).trim().replace(/\?*$/, '?')}`
        : drillinWords >= 4
          ? rawDrillin.replace(/\?*$/, '?')
          : 'Can you go deeper on that project?',
      resolvedAnswerType: 'project_followup_answer',
      confidence: 0.85,
      reason: 'project_drillin',
    }
  }

  if (EXPAND_RE.test(q)) {
    if (prevWasCoding(ctx)) {
      const aboutComplexity = /\bcomplexity\b/.test(q)
      return {
        resolvedQuestion: aboutComplexity
          ? 'What is the time and space complexity of the previous solution?'
          : 'Can you explain the previous solution in more detail?',
        resolvedAnswerType: 'technical_concept_answer',
        confidence: 0.8,
        reason: 'expand_coding',
      }
    }
    if (prevWasProject(ctx)) {
      return {
        resolvedQuestion: ctx.lastEntity ? `Can you expand on ${ctx.lastEntity}?` : 'Can you expand on that project?',
        resolvedAnswerType: 'project_followup_answer',
        confidence: 0.75,
        reason: 'expand_project',
      }
    }
    if (prevWasJdFit(ctx)) {
      return {
        resolvedQuestion: 'Can you expand on why you fit this role?',
        resolvedAnswerType: 'jd_fit_answer',
        confidence: 0.7,
        reason: 'expand_jdfit',
      }
    }
    if (prevWasTechnicalConcept(ctx)) {
      return {
        resolvedQuestion: ctx.previousQuestion
          ? `Can you explain that in more detail: ${ctx.previousQuestion}`
          : 'Can you explain that in more detail?',
        resolvedAnswerType: 'technical_concept_answer',
        confidence: 0.7,
        reason: 'expand_technical',
      }
    }
    if (ctx.previousAnswerType) {
      return {
        resolvedQuestion: ctx.previousQuestion
          ? `Can you expand on: ${ctx.previousQuestion}`
          : 'Can you expand on that?',
        resolvedAnswerType: ctx.previousAnswerType,
        confidence: 0.6,
        reason: 'expand_inherit',
      }
    }
  }

  if (/\bcomplexity\b/.test(q) && prevWasCoding(ctx)) {
    return {
      resolvedQuestion: 'What is the time and space complexity of the previous solution?',
      resolvedAnswerType: 'technical_concept_answer',
      confidence: 0.8,
      reason: 'complexity_followup',
    }
  }

  // "where?" after a skill or project answer: where the candidate used it.
  if (
    /^(?:and\s+)?where\b[\s?.!]*$|^where have (?:you|i) used (?:it|that|this)\b/.test(q) &&
    (prevWasSkill(ctx) || ctx.lastSkill || prevWasProject(ctx))
  ) {
    const skill = ctx.lastSkill
    return {
      resolvedQuestion: skill ? `Where have you used ${skill}?` : 'Where have you applied that?',
      resolvedAnswerType: 'skill_experience_answer',
      resolvedSkill: skill,
      confidence: 0.8,
      reason: 'where_skill_evidence',
    }
  }

  // "how are you improving on that?" after a weakness / challenge answer.
  if (
    /^how (?:are|do) (?:you|i) (?:improv|work|address|fix|develop|get better)\w*\b/.test(q) &&
    (ctx.previousAnswerType === 'behavioral_interview_answer' ||
      /\b(weakness|struggle|challenge|difficult|conflict|fail)\b/.test(lc(ctx.previousQuestion)))
  ) {
    return {
      resolvedQuestion: 'How are you improving on that?',
      resolvedAnswerType: 'behavioral_interview_answer',
      confidence: 0.75,
      reason: 'behavioral_improvement_followup',
    }
  }

  return NONE
}

function resolveFollowUpOrClarify(ctx) {
  const normal = resolveFollowUp(ctx)
  const hasPrior =
    ctx.hasPriorContext || !!lc(ctx.previousQuestion) || !!ctx.lastEntity || !!ctx.lastSkill
  if (normal.confidence >= 0.7) return { ...normal, isClarification: false }
  if (isBareFollowUp(ctx.latestQuestion) && !hasPrior) {
    const clarificationText = buildContextFreeClarification(ctx.surface || 'interview')
    return {
      resolvedQuestion: clarificationText,
      resolvedAnswerType: 'unknown_answer',
      confidence: 1,
      reason: 'context_free_clarification',
      isClarification: true,
      clarificationText,
    }
  }
  return { ...normal, isClarification: false }
}

module.exports = {
  NONE,
  buildContextFreeClarification,
  followUpContextFromTurn,
  isBareFollowUpRewrite: isBareFollowUp,
  resolveFollowUp,
  resolveFollowUpOrClarify,
}