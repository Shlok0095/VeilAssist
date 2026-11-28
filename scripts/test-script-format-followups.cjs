// Copyright (c) 2026 VeilAssist. All rights reserved.
// 100 spoken coding follow-ups: script-vs-function format must stay aligned.
//
//   node --test scripts/test-script-format-followups.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const {
  buildContextBlock,
  detectExplicitCodingContract,
  isCodingContinuation,
  resolveConversationFollowUp,
} = require('../lib/followUpResolver')
const {
  buildCodingContractPrompt,
  codingFormatDirective,
  inheritInlineScript,
} = require('../lib/codingFollowup.cjs')
const { resolveCodingPromptSignals } = require('../lib/codingPromptSignals.cjs')
const { createConversationMemoryService } = require('../lib/conversationMemoryService')

const LIVE = [
  'instead of writing this code in function, i want it as a normal program.',
  'instead of instead of making it as a function, can you provide the same code in normal program?',
  'can you provide me the same code without using the definition keyword or function? like instead of binding it as a function, i need the normal python program to find the second largest number.',
  'provide the python code to find the second largest number from the list.',
]

const SCRIPT = [
  ...LIVE.slice(0, 3),
  'can you do the same code in simplistic way without function keywords?',
  'same code without using def',
  'give me a normal program',
  'i need a plain python program',
  'standalone program please',
  'do not use a function',
  'no function definition',
  'never use def',
  'without the definition keyword',
  'bind it as a function? no, top-level script',
  'uh can you rewrite it as a normal program',
  'not a function, a regular program',
  'instead of a function write it at the top',
  'the same solution without functions',
  'python script with top-level statements',
  'do not use def at all',
]

const NOT_SCRIPT = [
  'just the code',
  'Give the time and space complexity',
  'dry run it',
  'explain only, no code',
  'write a function to find the second largest number',
  'what is binary search',
  'make it shorter',
  'why that approach',
  'other solution to do the same code?',
  'now in java',
  'optimize it',
  'walk me through your solution',
  'handle duplicates',
  'constant space',
  'tell me more',
]

const FILLERS = ['uh ', 'um, ', 'hmm ', 'so ', 'okay ', 'and ', 'please ', 'can you ', 'could you ', 'yeah ']
const SPOKEN_SCRIPT = FILLERS.map((f) => `${f}give me the same code as a normal program`)

const PROBLEMS = [
  ['second largest', 'second_largest'],
  ['maximum subarray', 'max_subarray'],
  ['two sum', 'two_sum'],
  ['binary search', 'binary_search'],
  ['reverse a linked list', 'reverse_list'],
]

function memoryWith(format, question) {
  const memory = createConversationMemoryService()
  memory.record({
    sessionId: 'overlay',
    userMessage: question,
    assistantAnswer: '```python\ndef find_max_subarray(nums):\n    return nums[0]\n```',
    answerType: 'coding_question_answer',
    looksLikeCodingAnswer: true,
    codingFormat: format,
  })
  return memory
}

test('100 coding follow-ups keep script format, problem switch, and inheritance aligned', () => {
  const cases = []

  for (const q of SCRIPT) {
    cases.push({
      name: `script: ${q.slice(0, 48)}`,
      run() {
        assert.equal(detectExplicitCodingContract(q), 'inline_script_only', q)
        assert.equal(isCodingContinuation(q), true, q)
      },
    })
  }

  for (const q of NOT_SCRIPT) {
    cases.push({
      name: `not-script: ${q}`,
      run() {
        assert.notEqual(detectExplicitCodingContract(q), 'inline_script_only', q)
      },
    })
  }

  for (const q of SPOKEN_SCRIPT) {
    cases.push({
      name: `spoken: ${q.slice(0, 40)}`,
      run() {
        assert.equal(detectExplicitCodingContract(q), 'inline_script_only', q)
      },
    })
  }

  cases.push({
    name: 'shape code does not wipe inline script',
    run() {
      const signals = resolveCodingPromptSignals({
        question: LIVE[0],
        answerType: 'coding_question_answer',
        priorCodingTurnExists: true,
        explicitFormat: 'inline_script_only',
      })
      assert.equal(signals.codingFormat, 'inline_script_only')
      assert.match(buildCodingContractPrompt('inline_script_only'), /Forbidden: def/)
      assert.doesNotMatch(buildCodingContractPrompt('inline_script_only'), /## Approach/)
    },
  })

  cases.push({
    name: 'second largest replaces the previous algorithm',
    run() {
      const block = buildContextBlock(
        'coding',
        {
          userMessage: 'find the maximum subarray',
          assistantAnswer: 'def find_max_subarray(nums):\n    return 0',
        },
        LIVE[2],
        'inline_script_only',
      )
      assert.match(block, /changed the problem/)
      assert.match(block, /second largest/i)
      assert.doesNotMatch(block, /find_max_subarray/)
      assert.match(block, /Forbidden: def/)
    },
  })

  cases.push({
    name: 'same problem keeps the prior solution',
    run() {
      const block = buildContextBlock(
        'coding',
        {
          userMessage: 'find the maximum subarray',
          assistantAnswer: 'def find_max_subarray(nums):\n    return 0',
        },
        LIVE[0],
        'inline_script_only',
      )
      assert.match(block, /PRIOR CODING PROBLEM/)
      assert.match(block, /find_max_subarray/)
    },
  })

  cases.push({
    name: 'live thread: script ask then plain code ask stays a script',
    run() {
      const memory = memoryWith('inline_script_only', 'find the maximum subarray')
      const first = resolveConversationFollowUp({
        question: LIVE[2],
        sessionId: 'overlay',
        memory,
      })
      assert.equal(first.explicitCodingContract, 'inline_script_only')
      assert.equal(inheritInlineScript(LIVE[3], 'inline_script_only'), 'inline_script_only')
      assert.equal(inheritInlineScript('Give the time and space complexity', 'inline_script_only'), null)
      assert.equal(inheritInlineScript('write a function for two sum', 'inline_script_only'), null)
    },
  })

  for (const [phrase] of PROBLEMS) {
    cases.push({
      name: `new problem script: ${phrase}`,
      run() {
        const q = `normal python program to find ${phrase}`
        assert.equal(detectExplicitCodingContract(q), 'inline_script_only', q)
        const block = buildContextBlock(
          'coding',
          { userMessage: 'find the maximum subarray', assistantAnswer: 'def kadane():\n    pass' },
          phrase === 'maximum subarray' ? 'normal program for maximum subarray' : q,
          'inline_script_only',
        )
        if (phrase === 'maximum subarray') assert.match(block, /PRIOR CODING PROBLEM/)
        else assert.match(block, /changed the problem/)
      },
    })
  }

  const extraHeads = ['please ', 'uh ', 'so ', 'can you ', 'now ', 'okay ', 'and ', 'just ', 'yeah ', 'hmm ']
  const extraTails = [
    'give it as a normal program',
    'do it without using def',
    'write it with no function',
    'make it a plain python program',
    'do it without the definition keyword',
  ]
  for (const head of extraHeads) {
    for (const tail of extraTails) {
      if (cases.length >= 96) break
      const q = `${head}${tail}`
      cases.push({
        name: `extra: ${q}`,
        run() {
          assert.equal(detectExplicitCodingContract(q), 'inline_script_only', q)
        },
      })
    }
  }

  for (const q of ['provide the python code', 'show the python script', 'give me the program', 'implement it in python']) {
    cases.push({
      name: `inherit: ${q}`,
      run() {
        assert.equal(inheritInlineScript(q, 'inline_script_only'), 'inline_script_only')
        assert.equal(inheritInlineScript(q, 'code_only'), null)
      },
    })
  }

  assert.equal(cases.length, 100, `expected 100 questions, got ${cases.length}`)
  const failed = []
  for (const item of cases) {
    try {
      item.run()
    } catch (err) {
      failed.push(`${item.name}: ${err.message}`)
    }
  }
  assert.deepEqual(failed, [])
})

test('directive forbids the model from arguing for a function', () => {
  const text = codingFormatDirective('inline_script_only')
  assert.match(text, /if __name__/)
  assert.match(text, /Do not apologize/)
  assert.match(text, /top-level/)
})
