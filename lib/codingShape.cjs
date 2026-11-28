// Copyright (c) 2026 VeilAssist. All rights reserved.
// Coding answer shape detection (reference codingShape parity).

const stripCode = (q) =>
  String(q || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/```[\s\S]*$/, ' ')
    .replace(/`[^`\n]*`/g, ' ')

const FULL_RE =
  /\b(?:full|complete|entire|whole)\s+(?:interview\s+)?(?:walk-?through|write-?up|answer\s+format|breakdown|template|treatment)\b|\ball\s+(?:the\s+|six\s+|6\s+)?sections\b/i
const WRITE_RE =
  /\b(?:write|implement|program|code\s+(?:it|this|that|up|for|to|a|an|the)\b|give\s+(?:me\s+)?(?:the\s+)?code|show\s+(?:me\s+)?(?:the\s+)?code|(?:the\s+)?code\s+for)\b/i
const SOLVE_RE = /\b(?:solve|solution\s+(?:for|to)|leetcode|hackerrank|codeforces)\b/i
const DEBUG_RE =
  /\bwhat(?:'s|\s+is)\s+wrong\b|\b(?:debug|bug|buggy|fix|broken|wrong\s+(?:output|answer|result)|(?:does\s*n[o']?t|doesn'?t|isn'?t|not)\s+(?:work|run|pass)|fails?|throws?|exception)\b/i
const DRY_RUN_RE =
  /\bdry[- ]?run\b|\btrace\b|\bstep\s+through\b|\bwalk\s+(?:me\s+)?through\s+(?:the\s+|its\s+)?execution\b/i
const COMPLEXITY_RE = /\bcomplexit(?:y|ies)\b|\bbig[- ]?o\b|\bhow\s+(?:fast|efficient|slow)\s+is\b/i
const BRUTE_RE = /\bbrute[- ]?force\b|\bnaive\s+(?:approach|solution|way)\b/i
const OPTIMIZE_RE =
  /\boptimi[sz](?:e|ed|ing|ation)\b|\bmore\s+efficient\b|\bfaster\b|\bimprove\s+(?:it|this|that|the\s+(?:code|solution))\b/i
const WALKTHROUGH_RE =
  /\bwalk-?\s*(?:me\s+|us\s+)?through\b|\btalk\s+(?:me\s+|us\s+)?through\b|\bexplain\s+(?:your|the|this|my)\s+(?:solution|answer)\b/i
const EXPLAIN_RE =
  /\bexplain\b|\bwhat\s+(?:does|is)\s+(?:this|that|the|my)\s+(?:code|function|snippet|program)\b|\bhow\s+does\s+(?:this|that|the|my)\s+(?:code|function)?\s*work\b/i
const EXPLAIN_IDEA_RE =
  /\bexplain\s+(?:the\s+|your\s+)?(?:approach|idea|intuition|logic|algorithm|strategy)\b/i
const APPROACH_RE =
  /\b(?:what|which)\s+(?:approach|data\s+structures?|algorithms?|technique|pattern|strategy)\b|\bhow\s+(?:would|should|do|can|could)\s+(?:you|i|we)\s+(?:approach|tackle|start)\b|\bhint\b|\bhigh[- ]level\s+(?:idea|approach|plan)\b/i

const NARROW_CODING_SHAPES = new Set([
  'approach',
  'brute_force',
  'complexity',
  'dry_run',
  'explain',
  'walkthrough',
])

function namesCodingShape(question) {
  const q = stripCode(question).trim()
  if (!q) return false
  return [
    FULL_RE,
    DEBUG_RE,
    WRITE_RE,
    SOLVE_RE,
    DRY_RUN_RE,
    COMPLEXITY_RE,
    BRUTE_RE,
    OPTIMIZE_RE,
    EXPLAIN_IDEA_RE,
    WALKTHROUGH_RE,
    EXPLAIN_RE,
    APPROACH_RE,
  ].some((re) => re.test(q))
}

function detectCodingShape(question) {
  const q = stripCode(question).trim()
  if (!q) return 'solve'
  if (FULL_RE.test(q)) return 'full'
  if (DEBUG_RE.test(q)) return 'debug'
  const writes = WRITE_RE.test(q)
  const solves = SOLVE_RE.test(q)
  if (writes || solves) {
    if (OPTIMIZE_RE.test(q)) return 'optimize'
    return solves ? 'solve' : 'code'
  }
  if (DRY_RUN_RE.test(q)) return 'dry_run'
  if (COMPLEXITY_RE.test(q)) return 'complexity'
  if (BRUTE_RE.test(q)) return 'brute_force'
  if (OPTIMIZE_RE.test(q)) return 'optimize'
  if (EXPLAIN_IDEA_RE.test(q)) return 'approach'
  if (WALKTHROUGH_RE.test(q)) return 'walkthrough'
  if (EXPLAIN_RE.test(q)) return 'explain'
  if (APPROACH_RE.test(q)) return 'approach'
  return 'solve'
}

module.exports = {
  NARROW_CODING_SHAPES,
  detectCodingShape,
  namesCodingShape,
}