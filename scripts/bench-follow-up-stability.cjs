#!/usr/bin/env node
// Copyright (c) 2026 VeilAssist. All rights reserved.
// Same 5 follow-up questions × 2 runs — checks answer stability after Groq sampling.
//
//   GROQ_API_KEY=… node scripts/bench-follow-up-stability.cjs

const assert = require('node:assert/strict')
const { groqFastVisionInferParams, streamChat } = require('../lib/aiClient')
const {
  resolveConversationFollowUp,
  maxTokensForCodingContract,
} = require('../lib/followUpResolver')
const { createConversationMemoryService } = require('../lib/conversationMemoryService')

const params = groqFastVisionInferParams()
assert.equal(params.temperature, 0.2)
assert.equal(params.seed, 7)
console.log('groqFastVisionInferParams', params)

const apiKey = process.env.GROQ_API_KEY || process.env.VEILASSIST_BENCH_API_KEY
if (!apiKey) {
  console.error('Set GROQ_API_KEY (or VEILASSIST_BENCH_API_KEY) to run live stability')
  process.exit(1)
}

const PRIOR_Q = 'provide me the python code to find the second largest number from the list.'
const PRIOR_CODE = [
  '```python',
  'def second_largest(nums):',
  '    uniq = sorted(set(nums))',
  '    if len(uniq) < 2:',
  '        return None',
  '    return uniq[-2]',
  '```',
  '',
  'Time O(n log n), space O(n).',
].join('\n')

const QUESTIONS = [
  'Give the time and space complexity',
  'other solution to do the same code?',
  'just the code',
  'make it shorter',
  'Continue.',
]

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^\w\s.()\-+*/=<>]/g, '')
    .trim()
}

function similar(a, b) {
  const na = norm(a)
  const nb = norm(b)
  if (!na || !nb) return false
  if (na === nb) return true
  const head = Math.min(120, Math.min(na.length, nb.length))
  if (na.slice(0, head) === nb.slice(0, head)) return true
  // Complexity answers: same big-O is enough
  const oa = na.match(/o\s*\(\s*[^)]+\)/g) || []
  const ob = nb.match(/o\s*\(\s*[^)]+\)/g) || []
  if (oa.length && ob.length && oa.join('|') === ob.join('|')) return true
  // Code answers: same def name
  const da = na.match(/def\s+\w+/)?.[0]
  const db = nb.match(/def\s+\w+/)?.[0]
  if (da && db && da === db) return true
  return na.includes(nb.slice(0, Math.min(80, nb.length))) || nb.includes(na.slice(0, Math.min(80, na.length)))
}

async function once(user, maxTokens) {
  const started = Date.now()
  let first = 0
  let text = ''
  for await (const tok of streamChat(
    'groq',
    apiKey,
    {
      messages: [
        {
          role: 'system',
          content:
            'You are an interview coding copilot. Follow ANSWER FORMAT if present. No resume stories.',
        },
        { role: 'user', content: user },
      ],
      model: 'qwen/qwen3.8-27b',
      maxTokens: maxTokens || 600,
      firstTokenTimeoutMs: 15000,
    },
    () => undefined,
  )) {
    if (!first) first = Date.now()
    text += tok
  }
  return { text, ttft: first ? first - started : -1, total: Date.now() - started }
}

async function main() {
  const memory = createConversationMemoryService()
  memory.record({
    sessionId: 'overlay',
    userMessage: PRIOR_Q,
    assistantAnswer: PRIOR_CODE,
    mode: 'coding_answer',
  })

  console.log('\n=== Same 5 questions × 2 (stability) ===\n')
  let pass = 0
  for (const q of QUESTIONS) {
    const resolved = resolveConversationFollowUp({
      question: q,
      sessionId: 'overlay',
      memory,
    })
    assert.ok(resolved?.contextBlock, `missing context for ${q}`)
    const maxTokens = maxTokensForCodingContract(resolved.explicitCodingContract) || 600
    const a = await once(resolved.contextBlock, maxTokens)
    const b = await once(resolved.contextBlock, maxTokens)
    const ok = similar(a.text, b.text)
    if (ok) pass += 1
    console.log(`${ok ? 'PASS' : 'DIFF'}  ${q}  kind=${resolved.kind} contract=${resolved.explicitCodingContract || '-'}`)
    console.log(`  run1 ttft=${a.ttft}ms out=${a.text.length}c :: ${a.text.slice(0, 100).replace(/\s+/g, ' ')}`)
    console.log(`  run2 ttft=${b.ttft}ms out=${b.text.length}c :: ${b.text.slice(0, 100).replace(/\s+/g, ' ')}`)
  }
  console.log(`\nstability ${pass}/${QUESTIONS.length}`)
  if (pass < QUESTIONS.length) process.exitCode = 1
  else console.log('PASS: all 5 questions stable across two runs')
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
