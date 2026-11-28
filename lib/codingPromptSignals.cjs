// Copyright (c) 2026 VeilAssist. All rights reserved.
// Picks coding format + shape for a turn (Natively codingPromptSignals parity).
//
// Screen-coding promotion: a blind screenshot press (empty / "What should I say about this?")
// with an attached image must enter the coding lane — otherwise Conversational hmm/uh wins and
// the model narrates the problem instead of solving it. Ported from Natively's
// isPromotedScreenCodingTurn / screenPromotedCodingSignals (not the rejected TASK rewrite that
// forced every screenshot into coding via instruction text).

const { detectCodingShape, namesCodingShape, NARROW_CODING_SHAPES } = require('./codingShape.cjs')
const { detectExplicitCodingContract } = require('./codingFollowup.cjs')

const CONTINUATION_ONLY_FORMATS = new Set([
  'complexity_only',
  'dry_run_only',
  'explain_only',
  'inline_script_only',
])

/** Explicit "no def / normal program" must survive a code-shaped ask. */
const STICKY_FORMATS = new Set(['inline_script_only'])

const PRODUCING_SHAPES = new Set(['code', 'solve', 'optimize', 'debug', 'full'])

function isCodingAnswerType(answerType) {
  return /coding|dsa/i.test(String(answerType || ''))
}

const FENCED_BLOCK_RE = /```[\s\S]*?```/
const SIGNATURE_RE = new RegExp(
  [
    String.raw`\bdef\s+\w+\s*\(`,
    String.raw`\bclass\s+[A-Z]\w*\s*(?:\([^)]*\))?\s*[:{]`,
    String.raw`\bconstructor\s*\(`,
    String.raw`\bfunction\s+\w+\s*\(`,
    String.raw`\b(?:const|let|var)\s+\w+\s*(?::[^=]+)?=\s*(?:async\s*)?\([^)]*\)\s*(?::[^=]+)?=>`,
    String.raw`\b(?:public|private|protected|static)\s+[\w<>\[\],\s]+\s+\w+\s*\(`,
    String.raw`\bfunc\s+(?:\([^)]*\)\s*)?\w+\s*\(`,
    String.raw`\bfn\s+\w+\s*\(`,
    String.raw`\b(?:int|void|bool|double|float|char|string|vector<[^>]+>)\s+\w+\s*\([^)]*\)\s*[;{]`,
    String.raw`(?:^|\n)[ \t]*[\w$]+\s*\([^)\n]*\)\s*\{`,
  ].join('|'),
  'i',
)

/** Structural stub only (fenced block or declaration). Phrase matches alone must NOT promote. */
function detectStructuralCodeTemplate(question) {
  const q = String(question || '').trim()
  if (!q) return false
  return FENCED_BLOCK_RE.test(q) || SIGNATURE_RE.test(q)
}

const DEICTIC_ASK_RE = /\b(this|that|these|it|here|the above|the screen)\b/i
const BARE_TRIGGER_ASK_RE =
  /^\s*what\s+(?:should|do|would|can)\s+i\s+(?:say|answer|respond|reply)\s*[?.!]*\s*$/i
const RETROSPECTIVE_FRAME_RE = /\b(did|was|were|went|has|have)\b/i

function isDeicticAsk(question) {
  const q = String(question || '').trim()
  if (!q) return false
  const words = q.split(/\s+/).filter(Boolean).length
  if (words > 12) return false
  if (RETROSPECTIVE_FRAME_RE.test(q)) return false
  if (BARE_TRIGGER_ASK_RE.test(q)) return true
  return DEICTIC_ASK_RE.test(q)
}

const SCREEN_ONLY_WORDS = new Set([
  'what', 'whats', 'how', 'hows', 'do', 'does', 'i', 'im', 'you', 'we', 'me', 'my', 'us',
  'should', 'would', 'could', 'can', 'will', 'say', 'answer', 'respond', 'reply',
  'about', 'this', 'that', 'these', 'those', 'it', 'its', 'here', 'the', 'above', 'screen',
  'one', 'a', 'an', 'go', 'goes', 'to', 'with', 'on', 'for', 'of', 'in', 'is', 'are', 'be',
  'please', 'so', 'ok', 'okay', 'now', 'next', 'um', 'uh', 'and', 'then', 'just',
  'help', 'solve', 'give', 'tell', 'question', 'problem', 'task', 'part',
])

const CODE_NOUN_RE =
  /\b(?:code|function|snippet|program|method|class|algorithm|solution|implementation|bug|compile[sd]?|tests?|leetcode|hackerrank|query|sql|regex|stack\s*trace|output)\b/i

function isScreenOnlyAsk(question) {
  const q = String(question || '').trim()
  if (!q) return true
  if (BARE_TRIGGER_ASK_RE.test(q)) return true
  if (!isDeicticAsk(q)) return false
  const words = q.toLowerCase().replace(/['’]/g, '').split(/[^a-z]+/).filter(Boolean)
  return words.length > 0 && words.every((w) => SCREEN_ONLY_WORDS.has(w))
}

/** Empty / deictic screen-only / names code — room for an attached image to be a coding problem. */
function isImageCodingAsk(question) {
  const q = String(question || '').trim()
  if (!q) return true
  if (!isDeicticAsk(q)) return false
  return isScreenOnlyAsk(q) || CODE_NOUN_RE.test(q) || namesCodingShape(q)
}

function isRepeatPressAsk(question, shape) {
  return shape === 'solve' && isScreenOnlyAsk(question)
}

const BUILD_TASK_RE = new RegExp(
  [
    String.raw`\b(component|hook|endpoint|route|middleware|controller|service|micro-?service|server|api|sdk|client|cli|script|utility|util|helper|wrapper|decorator|plugin|extension|migration|dashboard|form|page|screen|website|web ?app|app|daemon|cron|job|pipeline|workflow|scraper|crawler|bot|parser|serializer|validator|logger|config|boilerplate|scaffold)\b`,
    String.raw`\b(react|preact|vue|svelte|angular|next\.?js|nuxt|remix|express|fastify|nest\.?js|django|flask|fastapi|rails|spring boot|laravel|node\.?js|deno|bun|electron|tailwind|bootstrap|graphql|rest|grpc|websocket|redis|postgres|mysql|mongo|sqlite|prisma|sequelize|docker|kubernetes|terraform|github action|aws|s3|lambda|firebase|supabase|stripe)\b`,
    String.raw`\b(upload|download|fetch|scrape|render|deploy|authenticate|authorize|paginate|migrate|seed|integrate|connect to|call the)\b`,
    String.raw`\b(csv|json|xml|yaml|pdf|excel|xlsx|markdown|html|css|regex|env file)\b`,
    String.raw`\b(sql|query|queries|stored procedure|schema|table|join)\b`,
  ].join('|'),
  'i',
)

function isBuildTask(question) {
  return BUILD_TASK_RE.test(question || '')
}

/**
 * Signals for a promoted screen-coding turn. The words decide the shape ("explain this" → explain,
 * empty → solve); the screen grounds the problem.
 */
function screenPromotedCodingSignals(question) {
  return {
    codingTask: true,
    codingTaskKind: isBuildTask(question) ? 'impl' : 'dsa',
    codingShape: detectCodingShape(question),
  }
}

/**
 * Should this turn be promoted into the coding lane?
 * Images: only when the words leave room for code (isImageCodingAsk).
 * Text-only: only when screenText has a real structural stub — not any captured page.
 */
function isPromotedScreenCodingTurn(input) {
  if (input?.alreadyCoding) return false
  const q = String(input?.question || '').trim()
  if (q && !isDeicticAsk(q)) return false
  if (input?.hasImages && isImageCodingAsk(q)) return true
  return detectStructuralCodeTemplate(input?.screenText)
}

/**
 * @param {{ question?: string, answerType?: string, priorCodingTurnExists?: boolean, explicitFormat?: string|null, surroundingText?: string }} input
 */
function resolveCodingPromptSignals(input) {
  const question = String(input?.question || '').trim()
  const answerType = String(input?.answerType || '').trim()
  let codingTask = isCodingAnswerType(answerType)
  if (!codingTask && /```[\s\S]*```/.test(question)) codingTask = true
  if (!codingTask && /\b(?:leetcode|two sum|binary search|reverse linked list|implement|write\s+(?:a\s+)?function)\b/i.test(question)) {
    codingTask = true
  }
  // Surrounding screen text with a structural stub can tip a still-open ask into coding
  // (Natively resolveCodingPromptSignals surroundingText branch) — but never alone promote a
  // non-deictic personal question; promotion uses isPromotedScreenCodingTurn for that gate.
  if (!codingTask && detectStructuralCodeTemplate(input?.surroundingText)) {
    codingTask = true
  }
  if (!codingTask) return { codingTask: false }

  let codingFormat = input.explicitFormat ?? detectExplicitCodingContract(question)
  const codingShape = detectCodingShape(question)

  const sticky = codingFormat && STICKY_FORMATS.has(codingFormat)
  if (
    codingFormat &&
    !sticky &&
    CONTINUATION_ONLY_FORMATS.has(codingFormat) &&
    !input.priorCodingTurnExists
  ) {
    codingFormat = null
  }
  if (
    codingFormat &&
    !sticky &&
    CONTINUATION_ONLY_FORMATS.has(codingFormat) &&
    PRODUCING_SHAPES.has(codingShape)
  ) {
    codingFormat = null
  }

  return {
    codingTask: true,
    codingFormat: codingFormat || undefined,
    codingShape: codingFormat ? undefined : codingShape === 'full' ? 'full' : codingShape,
    narrowShape: NARROW_CODING_SHAPES.has(codingShape),
    codingTaskKind: isBuildTask(question) ? 'impl' : 'dsa',
  }
}

module.exports = {
  CONTINUATION_ONLY_FORMATS,
  STICKY_FORMATS,
  PRODUCING_SHAPES,
  resolveCodingPromptSignals,
  detectStructuralCodeTemplate,
  isDeicticAsk,
  isScreenOnlyAsk,
  isImageCodingAsk,
  isRepeatPressAsk,
  isBuildTask,
  screenPromotedCodingSignals,
  isPromotedScreenCodingTurn,
}
