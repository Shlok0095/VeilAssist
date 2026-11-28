#!/usr/bin/env node
/**
 * Answer templates and answer-text cleanup, diffed against Natively's own modules (loaded as the oracle from
 * nativelyevidences/sources/llm). What the answer panel shows is decided here, before any renderer code runs:
 * the section template the model is told to follow, and what is stripped from the stream.
 */
const assert = require('node:assert/strict')
const path = require('node:path')

const natContract = require(path.join('..', 'nativelyevidences', 'sources', 'llm', 'codingContract.js'))
const natFilter = require(path.join('..', 'nativelyevidences', 'sources', 'llm', 'reasoningTagFilter.js'))
const ours = require('../lib/codingFollowup.cjs')
const { StreamingReasoningFilter, stripLeadingReasoningBlock } = require('../lib/reasoningTagFilter.cjs')

function test(name, fn) {
  fn()
  console.log(`  PASS  ${name}`)
}

// ── Coding templates ────────────────────────────────────────────────────────
test('full DSA contract is byte-identical to Natively (six headings, in order)', () => {
  assert.equal(ours.CODING_CONTRACT, natContract.CODING_CONTRACT)
  assert.deepEqual(natContract.CODING_SECTIONS, ['Approach', 'Technique', 'Code', 'Dry Run', 'Complexity', 'Interviewer Follow-up Points'])
})

test('every per-shape contract is byte-identical to Natively', () => {
  assert.deepEqual(Object.keys(ours.CODING_SHAPE_CONTRACTS).sort(), Object.keys(natContract.CODING_SHAPE_CONTRACTS).sort())
  for (const [shape, text] of Object.entries(natContract.CODING_SHAPE_CONTRACTS)) {
    assert.equal(ours.CODING_SHAPE_CONTRACTS[shape], text, `shape ${shape}`)
  }
})

test('self-check, template-conformance and implementation contracts are identical', () => {
  assert.equal(ours.CODE_SELF_CHECK, natContract.CODE_SELF_CHECK)
  assert.equal(ours.CODING_TEMPLATE_CONFORMANCE, natContract.CODING_TEMPLATE_CONFORMANCE)
  assert.equal(ours.CODING_CONTRACT_IMPL, natContract.CODING_CONTRACT_IMPL)
  assert.deepEqual([...ours.CODE_PRODUCING_SHAPES].sort(), [...natContract.CODE_PRODUCING_SHAPES].sort())
})

test('code-producing contracts carry template conformance, the others do not (as in Natively)', () => {
  for (const shape of natContract.CODE_PRODUCING_SHAPES) {
    const p = ours.buildCodingContractPrompt(null, { codingShape: shape })
    assert.ok(p.includes(natContract.CODING_TEMPLATE_CONFORMANCE), `${shape} has conformance`)
  }
  for (const shape of ['approach', 'brute_force', 'complexity', 'dry_run', 'explain', 'walkthrough', 'optimize']) {
    const p = ours.buildCodingContractPrompt(null, { codingShape: shape })
    assert.ok(!p.includes('TEMPLATE CONFORMANCE'), `${shape} has none`)
  }
  assert.ok(ours.buildCodingContractPrompt(null, {}).includes('TEMPLATE CONFORMANCE'), 'default contract has it')
})

test('a screen / spoken coding problem gets the three-heading solve contract', () => {
  const p = ours.buildCodingContractPrompt(null, { codingShape: 'solve' })
  assert.match(p, /"## Approach", "## Code", "## Complexity"/)
  assert.match(p, /run the code by hand/)
})

// ── Reasoning filter ────────────────────────────────────────────────────────
function run(Filter, chunks) {
  const f = new Filter()
  let out = ''
  for (const c of chunks) out += f.feed(c)
  out += f.finish()
  return out
}

function splitEvery(text, n) {
  const out = []
  for (let i = 0; i < text.length; i += n) out.push(text.slice(i, i + n))
  return out
}

const CORPUS = [
  '<think>I should compute the answer carefully.</think>\n\n## Approach\nUse a hash map.',
  '<thinking>step 1\nstep 2</thinking>Plain answer.',
  '  \n<reasoning>x</reasoning>   Answer after spaces',
  '<reason>short</reason>ok',
  '<mm:think>namespaced</mm:think>\nAnswer',
  '<THINK>upper</THINK>Answer',
  'No reasoning here, just an answer.',
  '<b>bold html</b> is not reasoning',
  '<think>never closed so it is shown rather than lost',
  '<think></think>',
  '',
  '< not a tag at all',
  '<div>layout</div> text',
  'Answer first, then <think>this is later and must stay</think>',
]

test('filter output equals Natively for every sample at every chunk size', () => {
  for (const sample of CORPUS) {
    for (const n of [1, 2, 3, 5, 7, 13, 1000]) {
      const chunks = splitEvery(sample, n)
      assert.equal(run(StreamingReasoningFilter, chunks), run(natFilter.StreamingReasoningFilter, chunks), JSON.stringify({ sample, n }))
    }
  }
})

test('filter output equals Natively for random chunkings', () => {
  let seed = 12345
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  for (const sample of CORPUS) {
    for (let k = 0; k < 40; k++) {
      const chunks = []
      let i = 0
      while (i < sample.length) {
        const len = 1 + Math.floor(rnd() * 9)
        chunks.push(sample.slice(i, i + len))
        i += len
      }
      assert.equal(run(StreamingReasoningFilter, chunks), run(natFilter.StreamingReasoningFilter, chunks), JSON.stringify(sample))
    }
  }
})

test('a leading reasoning block is removed, an unclosed one is kept, a later one is left alone', () => {
  assert.equal(stripLeadingReasoningBlock('<think>secret</think>\n\nThe answer.'), 'The answer.')
  assert.equal(stripLeadingReasoningBlock('<think>half'), 'half')
  assert.equal(stripLeadingReasoningBlock('Answer <think>kept</think>'), 'Answer <think>kept</think>')
  assert.equal(stripLeadingReasoningBlock('plain'), 'plain')
  assert.equal(stripLeadingReasoningBlock('plain'), natFilter.stripLeadingReasoningBlock('plain'))
})

test('main routes every streamed token through the filter', () => {
  const fs = require('node:fs')
  const main = fs.readFileSync(path.join(__dirname, '..', 'main', 'index.js'), 'utf8')
  assert.match(main, /new StreamingReasoningFilter\(\)/)
  assert.match(main, /reasoningFilter\.feed\(token\)/)
  assert.match(main, /reasoningFilter\.finish\(\)/)
})
