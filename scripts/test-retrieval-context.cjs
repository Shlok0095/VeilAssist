// Copyright (c) 2026 VeilAssist. All rights reserved.
// Smart retrieval in the Ask context: a LARGE resume/document block is replaced by the passages that answer the
// question, and ONLY when retrieval fully worked. Any failure keeps today's whole block.
//
//   node --test scripts/test-retrieval-context.cjs

const test = require('node:test')
const assert = require('node:assert/strict')

const { applyRetrievalToContext, isUsable } = require('../lib/retrievalContext.cjs')
const { normalizeResumeProfile, formatResumeProfile } = require('../lib/resumeProfile.cjs')
const { buildAnswerContext, normalizeDocument, formatDocument, INTERVIEW_MODE_ID, MEETING_MODE_ID } = require('../lib/modeContext.cjs')

const filler = (word, n) => Array.from({ length: n }, (_, i) => `${word} detail ${i + 1} about delivery, scope and measurable results for the team`).join('. ')

const resume = normalizeResumeProfile({
  id: 'r1',
  name: 'Ada Lovelace',
  summary: 'ML engineer with a decade of experience.',
  experience: Array.from({ length: 8 }, (_, i) => ({
    id: `e${i}`, title: `Engineer ${i}`, company: `Company ${i}`, dateRange: `20${10 + i}-20${11 + i}`, bullets: filler(`Role${i}`, 6),
  })),
  skills: ['Python', 'PyTorch', 'FAISS', 'Kubernetes'],
})
const bigAppendix = buildAnswerContext({
  modeId: INTERVIEW_MODE_ID, question: 'tell me about your RAG project', requiresPersonalInfo: true, useResume: true,
  resumeLibrary: [resume], activeResumeId: resume.id,
})

const passage = (id, text, extra = {}) => ({ id, text, source: 'resume', score: 1, ...extra })
function fakeService(result, calls = []) {
  return {
    buildCorpus: (input) => { calls.push(['buildCorpus', input]); return [passage('a', 'x'), passage('b', 'y')] },
    search: async (args) => { calls.push(['search', args]); if (result instanceof Error) throw result; return result },
  }
}
const good = { method: 'voyage', latencyMs: 310, passages: [passage('p1', 'Built a RAG chatbot on FAISS and LangChain; cut p95 latency by 30 percent.'), passage('p2', 'Skills: Python, PyTorch, FAISS, Kubernetes.')] }

test('the fixture really is a large resume block', () => {
  assert.ok(formatResumeProfile(resume).length > 4000)
  assert.ok(bigAppendix.includes('My personal information is:'))
})

test('a large resume is replaced by the relevant passages when retrieval worked', async () => {
  const calls = []
  const out = await applyRetrievalToContext({ appendix: bigAppendix, modeId: INTERVIEW_MODE_ID, question: 'tell me about your RAG project', resume, service: fakeService(good, calls) })
  assert.ok(out.appendix.length < bigAppendix.length / 2, 'prompt shrinks')
  assert.ok(out.appendix.includes('My personal information is:'), 'header kept')
  assert.ok(out.appendix.includes('Name: Ada Lovelace'))
  assert.ok(out.appendix.includes('Built a RAG chatbot on FAISS'))
  assert.ok(!out.appendix.includes('Role5 detail 3'), 'unrelated entries are gone')
  assert.deepEqual({ target: out.retrieval.target, method: out.retrieval.method, passages: out.retrieval.passages }, { target: 'resume', method: 'voyage', passages: 2 })
  assert.equal(calls.find((c) => c[0] === 'search')[1].query, 'tell me about your RAG project')
})

test('a small resume is left alone and costs no search call', async () => {
  const tiny = normalizeResumeProfile({ id: 'r2', name: 'Bob', summary: 'Short.', skills: ['Go'] })
  const appendix = buildAnswerContext({ modeId: INTERVIEW_MODE_ID, question: 'about you', requiresPersonalInfo: true, useResume: true, resumeLibrary: [tiny], activeResumeId: 'r2' })
  const calls = []
  const out = await applyRetrievalToContext({ appendix, modeId: INTERVIEW_MODE_ID, question: 'about you', resume: tiny, service: fakeService(good, calls) })
  assert.equal(out.appendix, appendix)
  assert.equal(out.retrieval, null)
  assert.equal(calls.filter((c) => c[0] === 'search').length, 0)
})

test('only trusted results replace the block: embedding failure, timeout, no match and keyword-only fallbacks keep the original', async () => {
  const bad = [
    { ...good, degraded: 'no-key', degradedStage: 'embedding' },
    { ...good, degraded: 'timeout', degradedStage: 'embedding' },
    { ...good, method: 'lexical', degraded: 'model', degradedStage: 'embedding' },
    { method: 'lexical', passages: [], degraded: 'no-match', degradedStage: 'lexical' },
    { method: 'voyage', passages: [] },
    { ...good, method: 'lexical', degraded: 'timeout', degradedStage: 'reranker' },
  ]
  for (const r of bad) {
    const out = await applyRetrievalToContext({ appendix: bigAppendix, modeId: INTERVIEW_MODE_ID, question: 'q', resume, service: fakeService(r) })
    assert.equal(out.appendix, bigAppendix, JSON.stringify({ d: r.degraded, m: r.method }))
    assert.equal(out.retrieval, null)
  }
})

test('a failed reranker is fine when embeddings worked (the fused order is still good)', async () => {
  const out = await applyRetrievalToContext({ appendix: bigAppendix, modeId: INTERVIEW_MODE_ID, question: 'q', resume, service: fakeService({ ...good, degraded: 'rate-limit', degradedStage: 'reranker' }) })
  assert.ok(out.appendix.length < bigAppendix.length)
  assert.equal(isUsable({ ...good, degraded: 'rate-limit', degradedStage: 'reranker' }), true)
  assert.equal(isUsable({ ...good, degraded: 'rate-limit', degradedStage: 'embedding' }), false)
})

test('it never throws and never loses the original: throwing service, missing service, empty question, wrong mode', async () => {
  for (const args of [
    { service: fakeService(new Error('boom')), question: 'q' },
    { service: null, question: 'q' },
    { service: fakeService(good), question: '   ' },
    { service: fakeService(good), question: 'q', appendix: '' },
  ]) {
    const out = await applyRetrievalToContext({ appendix: bigAppendix, modeId: INTERVIEW_MODE_ID, resume, ...args })
    assert.equal(out.appendix, args.appendix === '' ? '' : bigAppendix)
    assert.equal(out.retrieval, null)
  }
  const out = await applyRetrievalToContext({ appendix: bigAppendix, modeId: 'mode-general', question: 'q', resume, service: fakeService(good) })
  assert.equal(out.appendix, bigAppendix, 'general mode has no resume or document block to replace')
})

test('without the resume block in the prompt (the question did not need it) nothing is searched', async () => {
  const calls = []
  const noResume = buildAnswerContext({ modeId: INTERVIEW_MODE_ID, question: 'what is a mutex', requiresPersonalInfo: false, useResume: false, resumeLibrary: [resume], activeResumeId: resume.id })
  const out = await applyRetrievalToContext({ appendix: noResume, modeId: INTERVIEW_MODE_ID, question: 'what is a mutex', resume, service: fakeService(good, calls) })
  assert.equal(out.appendix, noResume)
  assert.equal(calls.filter((c) => c[0] === 'search').length, 0)
})

test('Meeting mode: a large document is replaced by relevant passages with their headings', async () => {
  const document = normalizeDocument({
    id: 'd1', title: 'Q3 launch plan', summary: filler('Summary', 3),
    sections: Array.from({ length: 10 }, (_, i) => ({ heading: `Section ${i}`, body: filler(`Part${i}`, 8) })),
  })
  const appendix = buildAnswerContext({ modeId: MEETING_MODE_ID, question: 'when do we launch', meetingPrompt: 'Be brief.', meetingDocuments: [document], activeMeetingDocumentId: 'd1' })
  assert.ok(formatDocument(document).length > 6000)
  const result = { method: 'voyage', latencyMs: 200, passages: [{ id: 'd1', source: 'document', title: 'Timeline', text: 'Launch is planned for 14 October after the beta closes.' }] }
  const out = await applyRetrievalToContext({ appendix, modeId: MEETING_MODE_ID, question: 'when do we launch', document, service: fakeService(result) })
  assert.ok(out.appendix.includes('## MEETING INSTRUCTIONS'), 'instructions kept')
  assert.ok(out.appendix.includes('Title: Q3 launch plan'))
  assert.ok(out.appendix.includes('### Timeline') && out.appendix.includes('Launch is planned for 14 October'))
  assert.ok(!out.appendix.includes('Part7 detail 4'))
  assert.equal(out.retrieval.target, 'document')
  const small = normalizeDocument({ id: 'd2', title: 'Tiny', summary: 'One line.' })
  const a2 = buildAnswerContext({ modeId: MEETING_MODE_ID, question: 'x', meetingDocuments: [small], activeMeetingDocumentId: 'd2' })
  assert.equal((await applyRetrievalToContext({ appendix: a2, modeId: MEETING_MODE_ID, question: 'x', document: small, service: fakeService(result) })).appendix, a2)
})

test('if the passages would not be shorter than the original, the original is kept', async () => {
  const huge = { method: 'voyage', passages: Array.from({ length: 6 }, (_, i) => passage(`h${i}`, 'z'.repeat(1200))) }
  const out = await applyRetrievalToContext({ appendix: bigAppendix, modeId: INTERVIEW_MODE_ID, question: 'q', resume, service: fakeService(huge), resumeMinChars: 100 })
  assert.ok(out.appendix.length <= bigAppendix.length)
})
