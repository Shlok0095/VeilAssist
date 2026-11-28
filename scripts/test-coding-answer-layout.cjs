// Copyright (c) 2026 VeilAssist. All rights reserved.
// The overlay shows a coding answer in the order the contract wrote it. A real Approach / Code / Complexity answer
// must keep its code under "Code", not in a separate section after "Complexity".
//   node --test scripts/test-coding-answer-layout.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const ROOT = path.join(__dirname, '..')
const load = () => import(pathToFileURL(path.join(ROOT, 'renderer', 'overlay', 'codingAnswerLayout.js')).href)
const panel = fs.readFileSync(path.join(ROOT, 'renderer', 'overlay', 'components', 'ResponsePanel.jsx'), 'utf8')

const h2 = (content) => ({ type: 'h2', content })
const p = (content) => ({ type: 'p', content })
const code = (content) => ({ type: 'code', lang: 'python', content })

test('the three-heading answer is recognised', async () => {
  const { isStructuredCodingAnswer } = await load()
  assert.equal(isStructuredCodingAnswer([h2('Approach'), p('Use a hash map.'), h2('Code'), code('x = 1'), h2('Complexity'), p('O(n)')]), true)
})

test('the full contract (Technique, Dry Run, Interviewer Follow-up Points) is recognised', async () => {
  const { isStructuredCodingAnswer } = await load()
  assert.equal(isStructuredCodingAnswer([h2('Approach'), h2('Technique'), h2('Code'), h2('Dry Run'), h2('Complexity'), h2('Interviewer Follow-up Points')]), true)
})

test('code-only, prose, Takeaway/Details and a single stray heading keep the existing brief layout', async () => {
  const { isStructuredCodingAnswer } = await load()
  assert.equal(isStructuredCodingAnswer([code('x = 1'), p('O(n)')]), false)
  assert.equal(isStructuredCodingAnswer([p('Machine learning learns from data.')]), false)
  assert.equal(isStructuredCodingAnswer([h2('Takeaway'), p('Short.'), h2('Details'), p('Long.')]), false)
  assert.equal(isStructuredCodingAnswer([h2('Code'), code('x = 1')]), false)
  assert.equal(isStructuredCodingAnswer(null), false)
})

test('the panel keeps a structured answer in order and still hides code when code is not allowed', () => {
  assert.match(panel, /from '\.\.\/codingAnswerLayout\.js'/)
  assert.match(panel, /if \(isStructuredCodingAnswer\(nodes\)\) \{\s*return \{ takeaway: '', prose: nodes\.slice\(\), code: \[\], details: \[\], ordered: true \}/)
  assert.match(panel, /!allowCode && p\.ordered[\s\S]{0,120}filter\(\(n\) => n\.type !== 'code'\)/)
})
