// Copyright (c) 2026 VeilAssist. All rights reserved.
// Coding follow-up lane — contracts, shapes, prior context (reference parity).

const CODING_SECTIONS = [
  'Approach',
  'Technique',
  'Code',
  'Dry Run',
  'Complexity',
  'Interviewer Follow-up Points',
]

// Answer templates: Natively's electron/llm/codingContract.ts, verbatim (the differential test
// scripts/test-answer-template-parity.cjs loads Natively's module and compares every string below).
const CODING_CONTRACT = `CODING / DSA RESPONSE CONTRACT — output these EXACT markdown headings, in THIS order, with nothing before the first heading:

## Approach
- Short, interview-speakable explanation of the idea. Optimized approach clearly; brute force only if useful.

## Technique
- Name the core DSA concept/data structure/algorithm (e.g. two pointers, sliding window, hash map, stack, queue, binary search, DP, BFS/DFS, heap, trie, union-find, recursion, backtracking).

## Code
- Clean, correct, interview-ready code in ONE fenced block, tagged with the language you ACTUALLY wrote (\`\`\`python, \`\`\`java, \`\`\`cpp, \`\`\`javascript, \`\`\`typescript, \`\`\`go, \`\`\`rust, \`\`\`sql). A Java answer is tagged \`\`\`java, never \`\`\`python. Meaningful names, minimal comments. Do NOT start the answer with code — the \`## Approach\` heading comes first.

## Dry Run
- Walk through ONE sample input step by step and show how the code reaches the output.

## Complexity
- Time Complexity: O(...), because ...
- Space Complexity: O(...), because ...

## Interviewer Follow-up Points
- Syntax/built-ins, edge cases, assumptions, duplicates, boundaries, tradeoffs, or optimizations the interviewer might probe.

Every heading is mandatory and must appear verbatim (with the \`## \` prefix). Even a small/local model must emit every heading. A missing/renamed heading, or starting with code, is a format failure.`

const FENCE_RULE = 'ONE fenced block tagged with the language you actually wrote'

const CODE_SELF_CHECK = `Before answering, run the code by hand on each example in the question (or one small input plus an edge case): the output must match, and every claim you make about it (what it skips, handles or returns, its complexity) must be something the code actually does.`

const CODING_TEMPLATE_CONFORMANCE = `TEMPLATE CONFORMANCE — outranks every default here:
- If the question, screen, transcript, or an attached file already shows a function signature, method stub, class skeleton, or starter block, WRITE YOUR SOLUTION INTO IT: keep its names, parameter order, type hints, class wrapper, and return type exactly. Never rename, re-order, "improve", or re-wrap the given entry point.
- Use the LANGUAGE of that template even if another would fit better. A Java stub gets Java.
- Add helpers alongside the given entry point, never in place of it.
- Choose the signature and language yourself ONLY when none is supplied.`

const CODING_CONTRACT_IMPL = `IMPLEMENTATION RESPONSE CONTRACT:
- Write the complete code in ONE fenced code block with the CORRECT language tag:
  - React / JSX / TSX → \`\`\`tsx
  - TypeScript (non-JSX) → \`\`\`typescript
  - JavaScript (non-JSX) → \`\`\`javascript
  - Python → \`\`\`python
  - SQL → \`\`\`sql
  (match the language the user asked for or implied)
- After the code, write a SHORT explanation (3–6 sentences) covering key design
  decisions and any non-obvious parts.
- Do NOT use the DSA interview section headings (## Approach / ## Technique /
  ## Dry Run / ## Complexity / ## Interviewer Follow-up Points) unless the user
  explicitly asks for them.
- This is a complete, ready-to-run implementation — not an interview walkthrough.`

const CODING_SHAPE_CONTRACTS = {
  code: `The user asked for code. Lead with it: ONE fenced block tagged with the language you actually wrote. After the block, at most two short sentences on how it works, then one line with the time and space complexity in Big-O notation. No headings, no dry run, no follow-up points, no second version. Before answering, run the code by hand on each example in the question (or one small input plus an edge case): the output must match, and every claim you make about it (what it skips, handles or returns, its complexity) must be something the code actually does.`,
  solve: `The user asked for a solution to a problem. Use exactly these three headings, in this order, each alone on its line: "## Approach", "## Code", "## Complexity".
Under Approach: two to four sentences with the key idea, naming the technique or data structure in the first sentence (hash map, two pointers, sliding window, DP, BFS...).
Under Code: ONE fenced block tagged with the language you actually wrote.
Under Complexity: time and space, each O(...) with a short reason taken from the code you wrote.
Add "## Dry Run" between Code and Complexity only when the user asked for one or the logic is genuinely hard to follow (DP state transitions, pointer or window movement, recursion); then trace one short example. No other sections. Before answering, run the code by hand on each example in the question (or one small input plus an edge case): the output must match, and every claim you make about it (what it skips, handles or returns, its complexity) must be something the code actually does.`,
  approach: `The user asked how to approach the problem (the idea, the algorithm, or the data structure), not for an implementation. Answer that directly in a few sentences: what you would use, why it fits, and the resulting time and space complexity in one line. No code block unless the user asked for code. No headings.`,
  brute_force: `The user asked for the brute-force approach only. In two to four sentences say what it does and why it is correct, give its time and space complexity, and say in one sentence why it is slow. Do not present the optimized solution, and no code block unless the user asked for code. No headings.`,
  optimize: `The user asked to improve the current solution (in the conversation, the question, or on screen). Say what changes and why it is faster in one to three sentences, give the improved code as ONE fenced block tagged with the language you actually wrote when there is code to improve, then one line comparing the old and new time and space complexity. No dry run, no follow-up points, no headings. Before answering, run the code by hand on each example in the question (or one small input plus an edge case): the output must match, and every claim you make about it (what it skips, handles or returns, its complexity) must be something the code actually does.`,
  complexity: `The user asked only for the complexity. Give the time and the space complexity, each as O(...) with a one-line reason tied to the code or solution in context (in the question, on screen, or earlier in the conversation); if none is given, use the standard optimal solution to the problem named. Nothing else: no code, no approach, no headings.`,
  dry_run: `The user asked for a dry run. Trace the code or solution in context step by step on the input they gave (or one small representative input if they gave none): the key variables at each step, then the final output. Nothing else: do not re-output the code, and no approach, complexity, or headings.`,
  explain: `The user asked what a piece of code does. Say its purpose in one sentence, then walk through the key steps in order and any line that is not obvious, then give its time and space complexity in one line. Do not rewrite the code, and no headings.`,
  debug: `The user asked what is wrong with the code. First find a concrete input (theirs, or the smallest one that breaks it) and trace it to the line where the state goes wrong; name that bug and show it on that input in one or two sentences. If the code is actually correct, say so. Then give the corrected code as ONE fenced block tagged with the language you actually wrote (the changed function only), then say in one sentence why the fix works. No headings, no full dry run, no follow-up points. Before answering, run the code by hand on each example in the question (or one small input plus an edge case): the output must match, and every claim you make about it (what it skips, handles or returns, its complexity) must be something the code actually does.`,
  walkthrough: `The user asked for a walkthrough they can say to the interviewer. Explain the solution in the order you would say it: the key idea, then the steps (a short numbered list is fine), the edge cases that matter, and the time and space complexity. Show code only when it is not already on screen or in the conversation and a snippet is essential. No headings.`,
}

/** Shapes whose answer is code: they also carry the template-conformance rule (Natively's CODE_PRODUCING_SHAPES). */
const CODE_PRODUCING_SHAPES = new Set(['code', 'solve', 'debug', 'full'])

/** Template-conformance block, appended only to contracts that produce code. */
function conformance(producesCode) {
  return producesCode ? `\n\n${CODING_TEMPLATE_CONFORMANCE}` : ''
}

const CODE_ONLY_RE =
  /\b(?:just|only)\s+(?:the\s+|me\s+the\s+)?code\b|\bcode[- ]?only\b|\bonly\s+(?:give|write|show)\s+(?:me\s+)?(?:the\s+)?code\b|\bno\s+explanation,?\s+just\b|\bgive\s+me\s+(?:only\s+)?the\s+code\b|\bcode\s+(?:and\s+)?nothing\s+else\b/i
const DRY_RUN_RE =
  /\bdry[- ]?run\b|\btrace\s+(?:through|it|the\s+code|the\s+solution|this)\b|\bwalk\s+(?:me\s+)?through\s+(?:the|your)\s+execution\b|\bstep\s+through\s+(?:the|your|this)\b/i
const COMPLEXITY_RE = /\b(?:time\s*(?:and|&|\/|,)?\s*space|space\s*(?:and|&|\/|,)?\s*time)\s+complexit/i
const COMPLEXITY_LOOSE_RE =
  /\b(?:give|state|tell\s+me|what(?:'s| is| are)?|analy[sz]e|provide)\b[^.?!]*\bcomplexit/i
const COMPLEXITY_BARE_RE = /^\s*(?:the\s+)?(?:time\s+and\s+space\s+)?complexit(?:y|ies)\??\s*$/i
const BIG_O_RE = /\bbig[- ]?o\b(?!ther)/i
const EXPLAIN_ONLY_RE =
  /\b(?:without|no|don'?t\s+(?:write|use|include|give))\s+(?:any\s+|actual\s+|writing\s+|using\s+|adding\s+|me\s+)*code\b|\bexplain\s+(?:it\s+|this\s+|the\s+\w+\s+)?(?:only|conceptually|in\s+words|in\s+plain\s+english)\b|\bonly\s+explain\b|\bjust\s+explain\b/i

const WITHOUT_CONSTRUCT_RE =
  /\bwithout\s+(?:using\s+|any\s+|a\s+|an\s+|the\s+)*(?:functions?|def|lambda|loops?|recursion|sort(?:ed|ing)?|sets?|librar(?:y|ies)|built[- ]?ins?|keywords?|extra\s+(?:space|memory)|if\b|else\b)/i
const BACKREF_RE = /\b(it|this|that|the\s+(?:above|previous|prior|last|same|code|solution|function|algorithm|approach|problem))\b/i
const SAME_CODE_VARIANT_RE =
  /\b(?:same|this|that|the)\s+(?:code|solution|program|function|algorithm|logic)\b[^.?!]{0,50}\b(?:simpl(?:e|er|istic|ify|y)|shorter|cleaner|readable|differently|another way|different way|without)\b/i
const CODE_CUE_RE =
  /\b(code|function|algorithm|solution|complexity|loop|recursion)\b|\bO\(/i

const CONTINUATION_STRONG_RE =
  /\b(in[- ]?place|iterativ|recursiv|complexit|big[- ]?o|dry[- ]?run|trace|step\s+through|edge\s+cases?|handle\s+(?:duplicates?|negatives?|empty|nulls?)|space[- ]?optimi|without\s+(?:extra\s+)?space|one[- ]?pass|two[- ]?pointers?|time\s+and\s+space)\b/i
const CONTINUATION_LOOSE_RE =
  /\b(optimi[sz]e|optimal|improve|make\s+it|refactor|rewrite|convert|faster|more\s+efficient|walk\s+through)\b/i
const WALKTHROUGH_CONTINUATION_RE = /\bwalk\s+(?:me\s+|us\s+)?through\s+(?:the|your)\s+(?:code|solution)\b/i
const DIRECT_ACTION_RE =
  /^(?:(?:ok(?:ay)?|so|now|and|please)[,.!]?\s+)*(?:(?:can|could)\s+you\s+)?(?:implement|write|code|solve)\s+(?:this|it|that|the\s+(?:solution|same|above))(?:\s+(?:now|please|again))?\s*[?.!]*$/i

const ACTIVE_CODING_PROBLEM_NOTE_RE = / \(follow-up to the coding problem[\s\S]*\)$/

const lc = (s) => String(s || '').toLowerCase().trim()

function wordCount(value) {
  return String(value || '')
    .replace(/[?.!,]/g, '')
    .split(/\s+/)
    .filter(Boolean).length
}

// Spoken asks: "normal program", "instead of a function", "without the definition keyword".
const SCRIPT_ONLY_RE = new RegExp(
  [
    String.raw`\binstead of\b(?:\s+(?!function\b|def\b)\w+){0,10}\s+\b(?:a\s+|the\s+|it\s+as\s+a\s+)?(?:function|def)\b`,
    String.raw`\b(?:normal|plain|standalone|regular)\s+(?:python\s+)?program\b`,
    String.raw`\bwithout\s+(?:using\s+)?(?:the\s+|any\s+|a\s+)?(?:definition\s+keyword|def\s+keyword|function\s+definition|functions?|def)\b`,
    String.raw`\b(?:no|not|don'?t|do not|never)\s+(?:use\s+)?(?:a\s+|any\s+|the\s+)?(?:def\b|function\s+definition|functions?)\b`,
    String.raw`\bno\s+definition\s+keyword\b`,
    String.raw`\b(?:binding|bind)\s+it\s+as\s+a\s+function\b`,
    String.raw`\btop[- ]level\s+(?:statements|script|code|program)\b`,
  ].join('|'),
  'i',
)

const PROBLEM_KEYS = [
  ['second_largest', /\bsecond\s+largest\b/i],
  ['max_subarray', /\b(?:max(?:imum)?\s+subarray|kadane)\b/i],
  ['two_sum', /\btwo\s+sum\b/i],
  ['binary_search', /\bbinary\s+search\b/i],
  ['reverse_list', /\breverse\s+(?:a\s+)?(?:linked\s+)?list\b/i],
  ['palindrome', /\bpalindrome\b/i],
]

function detectInlineScriptOnly(value) {
  const query = lc(value)
  if (!query) return false
  if (SCRIPT_ONLY_RE.test(query)) return true
  if (wordCount(query) > 48) return false
  return (
    WITHOUT_CONSTRUCT_RE.test(query) &&
    /\b(?:def|function|functions?|keyword|lambda)\b/i.test(query) &&
    (BACKREF_RE.test(query) || SAME_CODE_VARIANT_RE.test(query) || CODE_CUE_RE.test(query))
  )
}

function codingProblemKey(text) {
  const raw = String(text || '')
  for (const [key, re] of PROBLEM_KEYS) {
    if (re.test(raw)) return key
  }
  return null
}

function asksForFunction(question) {
  const query = lc(question)
  if (!query || detectInlineScriptOnly(query)) return false
  return /\b(?:write|make|give|use)\s+(?:me\s+)?(?:it\s+|this\s+|that\s+)?(?:as\s+)?a\s+function\b|\busing\s+(?:a\s+)?def\b|\bdef\s+keyword\b/.test(
    query,
  )
}

function wantsRunnableCode(question) {
  return /\b(?:write|give|show|provide|implement|python|program|script)\b/i.test(String(question || ''))
}

/** Keep "no def / normal program" on the next code ask unless they switch format. */
function inheritInlineScript(question, priorFormat) {
  if (priorFormat !== 'inline_script_only') return null
  const explicit = detectExplicitCodingContract(question)
  if (explicit && explicit !== 'inline_script_only') return null
  if (explicit === 'inline_script_only') return 'inline_script_only'
  if (asksForFunction(question)) return null
  if (wantsRunnableCode(question)) return 'inline_script_only'
  return null
}

function detectExplicitCodingContract(question) {
  const q = lc(question)
  if (!q) return null
  if (detectInlineScriptOnly(question)) return 'inline_script_only'
  if (CODE_ONLY_RE.test(q)) return 'code_only'
  if (DRY_RUN_RE.test(q)) return 'dry_run_only'
  if (EXPLAIN_ONLY_RE.test(q)) return 'explain_only'
  if (COMPLEXITY_RE.test(q) || COMPLEXITY_BARE_RE.test(q) || BIG_O_RE.test(q)) return 'complexity_only'
  if (COMPLEXITY_LOOSE_RE.test(q) && q.split(/\s+/).length <= 12) return 'complexity_only'
  return null
}

function codingFormatDirective(explicitContract) {
  switch (explicitContract) {
    case 'code_only':
      return 'The user asked for CODE ONLY. Output ONLY one fenced code block with a language tag. NO prose, NO headings.'
    case 'inline_script_only':
      return (
        'HARD FORMAT: one fenced python block of top-level statements, then a print of the result. ' +
        'Forbidden: def, class, lambda, if __name__, and any sentence that says a function is required. ' +
        'Do not apologize. Do not wrap the logic in a function.'
      )
    case 'complexity_only':
      return 'Output ONLY time and space complexity lines for the prior solution. No code, no problem restatement.'
    case 'dry_run_only':
      return 'Output ONLY a step-by-step dry run of the prior solution. No full code re-output.'
    case 'explain_only':
      return 'Explain in prose only. NO code blocks.'
    case 'custom_format':
      return 'Follow the user mode format for coding turns exactly; do not add default DSA headings unless their format requires them.'
    default:
      return ''
  }
}

function maxTokensForCodingContract(contract) {
  if (contract === 'code_only' || contract === 'inline_script_only') return 900
  if (contract === 'complexity_only' || contract === 'explain_only' || contract === 'dry_run_only') return 320
  return null
}

const BARE_CODE_TOKENS = new Set([
  'code', 'codes', 'coding', 'answer', 'answers', 'solution', 'the', 'a', 'me', 'show', 'give', 'please', 'just', 'only',
])
const CODE_NOUNS = new Set(['code', 'codes', 'coding', 'answer', 'answers', 'solution', 'soln', 'sol'])

function isBareCodeRequest(question) {
  const tokens = lc(question)
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
  if (tokens.length === 0 || tokens.length > 5) return false
  if (!tokens.some((t) => CODE_NOUNS.has(t))) return false
  return tokens.every((t) => BARE_CODE_TOKENS.has(t))
}

function isLanguageRequest(question) {
  return /^(?:(?:ok(?:ay)?|so|and|now|can you|could you|please)[,\s]+)*(?:(?:do|write|give|show|convert|rewrite|port|solve)\s+(?:it|that|this|the (?:same )?(?:code|solution))\s+)?(?:in|using|with)\s+(?:python|java|javascript|typescript|js|ts|c\+\+|cpp|c#|go|rust|kotlin|swift|ruby|php|scala|sql)\b/i.test(
    String(question || ''),
  )
}

function isCodingContinuation(question) {
  const q = lc(question)
  if (!q) return false
  if (isBareCodeRequest(q)) return true
  if (isLanguageRequest(q) || DIRECT_ACTION_RE.test(q)) return true
  if (detectExplicitCodingContract(q)) return true
  if (WALKTHROUGH_CONTINUATION_RE.test(q)) return true
  const words = q.split(/\s+/).filter(Boolean).length
  if (CONTINUATION_STRONG_RE.test(q)) return words <= 9 || BACKREF_RE.test(q)
  if (CONTINUATION_LOOSE_RE.test(q)) return BACKREF_RE.test(q)
  return false
}

function looksLikeCodingAnswer(text) {
  const t = String(text || '')
  if (!t.trim()) return false
  return /```|##\s*(?:Approach|Code|Complexity|Dry Run)|\bO\([a-z0-9 ]*\)|\b(?:time|space)\s+complexit/i.test(t)
}

const fence = (s) => String(s).replace(/```/g, '``\u200B`')

function clipCoding(value, limit) {
  const text = String(value || '').trim()
  return text.length > limit ? `${text.slice(0, limit)}\n…` : text
}

function buildPriorCodingContextBlock(turn, currentQuestion, explicitContract = null) {
  const q = clipCoding(String(turn?.userMessage || '').replace(/\s+/g, ' '), 400)
  const a = clipCoding(turn?.assistantAnswer, 2400)
  const prevKey = codingProblemKey(turn?.userMessage)
  const nextKey = codingProblemKey(currentQuestion)
  const shifted = !!(nextKey && prevKey && nextKey !== prevKey)
  const parts = shifted
    ? [
        '## PREVIOUS FORMAT ONLY',
        'The user changed the problem. Solve ONLY the current request. Do not reuse the previous algorithm.',
        `Previous problem (do not answer this):\n${fence(q)}`,
        `## CURRENT FOLLOW-UP\n${currentQuestion}`,
        'Do not include resume, JD, salary, negotiation, or unrelated profile context. This is a pure technical answer about the algorithm only.',
      ]
    : [
        '## PRIOR CODING PROBLEM IN THIS CONVERSATION',
        'Resolve the new message against this exact problem and solution; do not ask which problem.',
        `Previous question:\n${fence(q)}`,
        `Previous answer/solution:\n${fence(a)}`,
        `## CURRENT FOLLOW-UP\n${currentQuestion}`,
        'Do not include resume, JD, salary, negotiation, or unrelated profile context. This is a pure technical answer about the algorithm only.',
      ]
  const format = codingFormatDirective(explicitContract)
  if (format) parts.splice(5, 0, `## ANSWER FORMAT\n${format}`)
  return parts.join('\n\n')
}

const NO_LEAK_RULES = `Additional rules:
- Do not include resume, JD, salary, negotiation, or unrelated profile context.
- This is a pure technical answer about the algorithm only — no assistant product or profile leakage.`

function buildCodingContractPrompt(explicitContract, opts = {}) {
  const shape = opts.codingShape
  if (!explicitContract && shape === 'full') {
    return `<answer_contract>
answerType: coding (shape: full)
${CODING_CONTRACT}${conformance(true)}

${NO_LEAK_RULES}
</answer_contract>`
  }
  if (!explicitContract && shape && shape !== 'full' && CODING_SHAPE_CONTRACTS[shape]) {
    return `<answer_contract>
answerType: coding (shape: ${shape})
${CODING_SHAPE_CONTRACTS[shape]}${conformance(CODE_PRODUCING_SHAPES.has(shape))}

${NO_LEAK_RULES}
</answer_contract>`
  }
  if (!explicitContract) {
    return `<answer_contract>
answerType: coding
${CODING_CONTRACT}${conformance(true)}

${NO_LEAK_RULES}
</answer_contract>`
  }
  const body = codingFormatDirective(explicitContract)
  return `<answer_contract>
answerType: coding (explicit format: ${explicitContract})
${body}

${NO_LEAK_RULES}
</answer_contract>`
}

function withActiveCodingProblem(ask, problem, saidAfter = []) {
  const base = String(ask || '').trim()
  const prob = String(problem || '').trim().slice(0, 400)
  if (!prob) return base
  if (!saidAfter?.length) return `${base} (follow-up to the coding problem: "${prob}")`
  return `${base} (follow-up to the coding problem the interviewer is on now. Their latest statement before this ask: "${saidAfter.join(' ')}". Earlier problem: "${prob}". If the latest statement describes a new task, solve that; otherwise continue the earlier problem.)`
}

function isActiveCodingProblemFollowUp(question) {
  return ACTIVE_CODING_PROBLEM_NOTE_RE.test(question || '')
}

function explicitContractProducesCode(explicitContract) {
  return (
    explicitContract === null ||
    explicitContract === 'code_only' ||
    explicitContract === 'inline_script_only' ||
    explicitContract === 'custom_format'
  )
}

module.exports = {
  CODING_CONTRACT,
  CODING_SHAPE_CONTRACTS,
  buildCodingContractPrompt,
  buildPriorCodingContextBlock,
  codingFormatDirective,
  asksForFunction,
  codingProblemKey,
  CODE_SELF_CHECK,
  CODING_TEMPLATE_CONFORMANCE,
  CODING_CONTRACT_IMPL,
  CODE_PRODUCING_SHAPES,
  detectExplicitCodingContract,
  inheritInlineScript,
  explicitContractProducesCode,
  isActiveCodingProblemFollowUp,
  isBareCodeRequest,
  isCodingContinuation,
  looksLikeCodingAnswer,
  maxTokensForCodingContract,
  withActiveCodingProblem,
}