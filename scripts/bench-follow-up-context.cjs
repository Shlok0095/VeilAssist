#!/usr/bin/env node
// Copyright (c) 2026 VeilAssist. All rights reserved.
// Benchmark provider-aligned follow-up context vs the previous dump style.
//
// Offline (default): prompt-size / token estimate / contract accuracy.
// Live (optional): set BENCH_LIVE=1 and have NVIDIA or Groq keys configured via electron-store
// or env VEILASSIST_BENCH_API_KEY + VEILASSIST_BENCH_PROVIDER + VEILASSIST_BENCH_MODEL.
//
//   node scripts/bench-follow-up-context.cjs
//   BENCH_LIVE=1 node scripts/bench-follow-up-context.cjs

const {
  MAX_CODING_PRIOR_ANSWER_CHARS,
  MAX_CODING_PRIOR_QUESTION_CHARS,
  MAX_TURN_ANSWER_CHARS,
  buildContextBlock,
  detectExplicitCodingContract,
  maxTokensForCodingContract,
  resolveConversationFollowUp,
} = require('../lib/followUpResolver')
const { createConversationMemoryService } = require('../lib/conversationMemoryService')

const estimateTokens = (s) => Math.ceil(String(s || '').length / 4)

/** Previous VeilAssist dumps (pre-alignment). */
function buildLegacyContextBlock(kind, turn, currentQuestion) {
  const clip = (value, limit) => {
    const text = String(value || '').trim()
    return text.length > limit ? `${text.slice(0, limit)}\n…` : text
  }
  if (kind === 'coding') {
    return [
      '## PRIOR CODING PROBLEM IN THIS CONVERSATION',
      'Resolve the new message against this exact problem and solution; do not ask which problem.',
      `Previous question:\n${clip(turn.userMessage, 600)}`,
      `Previous answer/solution:\n${clip(turn.assistantAnswer, 4200)}`,
      `## CURRENT FOLLOW-UP\n${currentQuestion}`,
    ].join('\n\n')
  }
  return [
    '## PRIOR EXCHANGE IN THIS CONVERSATION',
    `User asked:\n${clip(turn.userMessage, 800)}`,
    `You answered:\n${clip(turn.assistantAnswer, 3600)}`,
    `## CURRENT FOLLOW-UP\n${currentQuestion}`,
  ].join('\n\n')
}

const PRIOR_CODE = `\`\`\`python
def second_largest(nums):
    uniq = sorted(set(nums))
    if len(uniq) < 2:
        return None
    return uniq[-2]
\`\`\`

## Approach
Sort unique values and take the second from the end.

## Complexity
Time O(n log n), space O(n).

## Dry Run
[1, 3, 2, 3] → {1,2,3} → 2

## Interviewer Follow-up Points
- Can we do this in one pass?
- What about negatives?
${'// padding to simulate a long first answer\n'.repeat(80)}`

const PRIOR_Q = 'provide me the python code to find the second largest number from the list.'

const CASES = [
  { q: 'Give the time and space complexity', expectKind: 'coding', expectContract: 'complexity_only' },
  { q: 'other solution to do the same code?', expectKind: 'coding', expectContract: null },
  { q: 'just the code', expectKind: 'coding', expectContract: 'code_only' },
  { q: 'make it shorter', expectKind: 'refinement', expectContract: null },
  { q: 'Continue.', expectKind: 'bare', expectContract: null },
  { q: 'dry run it', expectKind: 'coding', expectContract: 'dry_run_only' },
]

const LEGACY_PROFILE_CHARS = 3657 // measured live with useResume=false mode template still attached

function pctSaved(before, after) {
  if (!before) return 0
  return Math.round(((before - after) / before) * 1000) / 10
}

function offlineBench() {
  const turn = { userMessage: PRIOR_Q, assistantAnswer: PRIOR_CODE }
  const memory = createConversationMemoryService()
  memory.record({ sessionId: 'overlay', ...turn, mode: 'coding_answer' })

  console.log('\n=== Follow-up context benchmark (offline) ===\n')
  console.log(
    'case'.padEnd(42),
    'legacyTok'.padStart(10),
    'newTok'.padStart(8),
    'saved%'.padStart(8),
    'kind'.padStart(12),
    'contract'.padStart(16),
    'maxTok'.padStart(8),
  )

  let totalLegacy = 0
  let totalNew = 0
  let accuracyOk = 0

  for (const c of CASES) {
    const resolved = resolveConversationFollowUp({
      question: c.q,
      sessionId: 'overlay',
      memory,
    })
    const kind = resolved?.kind || 'none'
    const contract = resolved?.explicitCodingContract || detectExplicitCodingContract(c.q)
    const newBlock = resolved?.contextBlock || buildContextBlock(kind === 'none' ? 'bare' : kind, turn, c.q, contract)
    const legacyBlock = buildLegacyContextBlock(kind === 'refinement' ? 'bare' : kind === 'coding' ? 'coding' : 'bare', turn, c.q)
    const legacyChars = legacyBlock.length + (kind === 'coding' ? LEGACY_PROFILE_CHARS : 0)
    const newChars = newBlock.length // coding already forbids profile; others stay thin
    const legacyTok = Math.ceil(legacyChars / 4)
    const newTok = Math.ceil(newChars / 4)
    totalLegacy += legacyTok
    totalNew += newTok

    const kindOk = kind === c.expectKind
    const contractOk = (contract || null) === c.expectContract
    if (kindOk && contractOk) accuracyOk += 1

    console.log(
      c.q.slice(0, 40).padEnd(42),
      String(legacyTok).padStart(10),
      String(newTok).padStart(8),
      `${pctSaved(legacyTok, newTok)}%`.padStart(8),
      kind.padStart(12),
      String(contract || '-').padStart(16),
      String(maxTokensForCodingContract(contract) ?? '-').padStart(8),
      kindOk && contractOk ? 'OK' : 'MISS',
    )
  }

  console.log('\n--- totals ---')
  console.log(`legacy prompt tokens (est.): ${totalLegacy}`)
  console.log(`aligned prompt tokens (est.): ${totalNew}`)
  console.log(`saved: ${pctSaved(totalLegacy, totalNew)}%`)
  console.log(`classification accuracy: ${accuracyOk}/${CASES.length}`)
  console.log(`coding prior caps: Q=${MAX_CODING_PRIOR_QUESTION_CHARS} A=${MAX_CODING_PRIOR_ANSWER_CHARS}`)
  console.log(`ring caps: Q/A=${MAX_TURN_ANSWER_CHARS}`)

  // Hard gain check: coding complexity case must drop profile + clip answer
  const complexity = resolveConversationFollowUp({
    question: 'Give the time and space complexity',
    sessionId: 'overlay',
    memory,
  })
  const legacyComplexity =
    buildLegacyContextBlock('coding', turn, 'Give the time and space complexity').length + LEGACY_PROFILE_CHARS
  const alignedComplexity = complexity.contextBlock.length
  const gain = pctSaved(legacyComplexity, alignedComplexity)
  console.log(`\ncomplexity follow-up chars: legacy≈${legacyComplexity} → aligned=${alignedComplexity} (${gain}% smaller)`)
  if (gain < 30) {
    console.error('FAIL: expected ≥30% smaller complexity prompt vs legacy+profile')
    process.exitCode = 1
  } else {
    console.log('PASS: context size gain ≥30% on complexity follow-up')
  }
  if (accuracyOk !== CASES.length) {
    console.error('FAIL: classification accuracy incomplete')
    process.exitCode = 1
  } else {
    console.log('PASS: all bench cases classified correctly')
  }
  return { totalLegacy, totalNew, accuracyOk, gain }
}

async function liveBench() {
  if (process.env.BENCH_LIVE !== '1') {
    console.log('\n(live bench skipped — set BENCH_LIVE=1 to call a provider)')
    return null
  }
  const provider = process.env.VEILASSIST_BENCH_PROVIDER || 'groq'
  const apiKey = process.env.VEILASSIST_BENCH_API_KEY || process.env.GROQ_API_KEY || process.env.NVIDIA_API_KEY
  const model =
    process.env.VEILASSIST_BENCH_MODEL ||
    (provider === 'nvidia' ? 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' : 'qwen/qwen3.8-27b')
  if (!apiKey) {
    console.warn('live bench: no API key — skipped')
    return null
  }

  const { streamChat } = require('../lib/aiClient')
  const memory = createConversationMemoryService()
  memory.record({
    sessionId: 'overlay',
    userMessage: PRIOR_Q,
    assistantAnswer: PRIOR_CODE.slice(0, 1200),
    mode: 'coding_answer',
  })

  const cases = [
    { q: 'Give the time and space complexity', expect: /O\s*\(\s*n/i },
    { q: 'other solution to do the same code?', expect: /```/ },
  ]

  console.log(`\n=== Live follow-up bench (${provider}/${model}) ===\n`)
  const rows = []
  for (const c of cases) {
    const resolved = resolveConversationFollowUp({ question: c.q, sessionId: 'overlay', memory })
    const system =
      'You are an interview coding copilot. Follow ANSWER FORMAT if present. No resume stories.'
    const user = resolved.contextBlock
    const started = Date.now()
    let first = 0
    let text = ''
    const maxTokens = maxTokensForCodingContract(resolved.explicitCodingContract) || 600
    try {
      for await (const tok of streamChat(
        provider,
        apiKey,
        {
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          model,
          maxTokens,
          firstTokenTimeoutMs: 15000,
        },
        () => undefined,
      )) {
        if (!first) first = Date.now()
        text += tok
      }
    } catch (e) {
      console.warn(`live fail ${c.q}:`, e?.message || e)
      rows.push({ q: c.q, ok: false, error: String(e?.message || e) })
      continue
    }
    const ttft = first ? first - started : -1
    const total = Date.now() - started
    const ok = c.expect.test(text)
    rows.push({ q: c.q, ok, ttft, total, chars: text.length, preview: text.slice(0, 120).replace(/\s+/g, ' ') })
    console.log(
      `${ok ? 'PASS' : 'FAIL'}  ${c.q}  ttft=${ttft}ms  total=${total}ms  out=${text.length}c  prompt≈${estimateTokens(user)}tok`,
    )
    console.log(`  preview: ${text.slice(0, 160).replace(/\s+/g, ' ')}`)
  }
  return rows
}

async function main() {
  offlineBench()
  await liveBench()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
