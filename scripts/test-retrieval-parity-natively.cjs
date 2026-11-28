// Copyright (c) 2026 VeilAssist. All rights reserved.
// Differential test: retrieval pieces against Natively's real modules (nativelyevidences/sources/context-intelligence).
//   node --test scripts/test-retrieval-parity-natively.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const BASE = path.join(__dirname, '..', 'nativelyevidences', 'sources', 'context-intelligence', 'retrieval')
const skip = fs.existsSync(path.join(BASE, 'query-rewrite.js')) ? false : 'nativelyevidences is not on disk'

const oursRewrite = require('../lib/retrieval/queryRewrite.cjs')
const { bm25Rank } = require('../lib/retrieval/bm25.cjs')

const QUESTIONS = [
  'What does ACME-2024-17 say about termination?',
  'Summarise SOW-9 and PO-2024-0031 for me',
  'what is in the first page',
  'read me the last section',
  'the opening paragraph of the offer letter',
  'and the closing lines?',
  'what is in the middle chunk',
  'a well-known state-of-the-art approach',
  'Who would be my manager?',
  'tell me about your experience with Kubernetes',
  'what did ACME-2024-17 and the first page cover',
  'FY-2025-Q3 targets',
  'last-page summary',
  'compare Terraform-v1-2 with the first section',
  'what is covered in the final page',
  '',
]

test('query rewrite is identical to Natively on every question (identifiers, positions, none)', { skip }, () => {
  const n = require(path.join(BASE, 'query-rewrite.js'))
  assert.ok(QUESTIONS.length >= 16)
  for (const q of QUESTIONS) {
    assert.deepEqual(oursRewrite.extractIdentifiers(q), n.extractIdentifiers(q), `ids: ${q}`)
    assert.equal(oursRewrite.positionalDirection(q), n.positionalDirection(q), `direction: ${q}`)
    assert.deepEqual(oursRewrite.rewriteQueryForRetry(q), n.rewriteQueryForRetry(q), `rewrite: ${q}`)
    assert.deepEqual(oursRewrite.rewriteQueryForRetry(q, 'ACME-2024-17 appears here'), n.rewriteQueryForRetry(q, 'ACME-2024-17 appears here'), `covered: ${q}`)
  }
})

const CORPUS = [
  { id: 'resume-skills', text: 'Python SQL Airflow dbt and Spark for data pipelines. Built dashboards in Tableau.' },
  { id: 'resume-job1', text: 'Data engineer at Contoso: owned the ingestion platform, cut batch latency by forty percent.' },
  { id: 'resume-job2', text: 'Analyst at Fabrikam: stakeholder reporting, KPI definitions, quarterly business reviews.' },
  { id: 'jd-req', text: 'Required: five years of SQL, experience with Airflow, communication with stakeholders.' },
  { id: 'jd-nice', text: 'Nice to have: Kubernetes, Terraform, and experience mentoring junior engineers.' },
  { id: 'ref-offer', text: 'Compensation: base salary one hundred forty thousand, bonus ten percent, start date in March.' },
  { id: 'ref-policy', text: 'Remote policy: three days in office, laptop stipend, home office budget each year.' },
  { id: 'proj', text: 'ShadowAssist is an Electron overlay with live transcription, retrieval and screenshot capture.' },
]
const BM25_QUERIES = [
  ['Airflow experience', 'jd-req'],
  ['what is the base salary', 'ref-offer'],
  ['remote work policy', 'ref-policy'],
  ['stakeholder reporting', 'resume-job2'],
  ['Kubernetes and Terraform', 'jd-nice'],
  ['ingestion platform latency', 'resume-job1'],
  ['Electron overlay transcription', 'proj'],
  ['five years of SQL', 'jd-req'],
]

test('BM25 ranking agrees with Natively on the top result for each query (same k1/b/idf; stemming only adds recall)', { skip }, () => {
  const { Bm25Index, DEFAULT_BM25 } = require(path.join(BASE, 'bm25.js'))
  assert.deepEqual(DEFAULT_BM25, { k1: 1.5, b: 0.75 })
  const index = new Bm25Index(CORPUS)
  const rows = []
  for (const [query, want] of BM25_QUERIES) {
    const theirs = index.score(query)[0].id
    const ours = bm25Rank(query, CORPUS)[0]?.id
    rows.push({ query, theirs, ours, want })
  }
  const disagree = rows.filter((r) => r.theirs !== r.ours || r.ours !== r.want)
  assert.deepEqual(disagree, [], JSON.stringify(disagree, null, 1))
})

test('BM25: a query with no overlapping word returns nothing (Natively returns all-zero scores)', { skip }, () => {
  const { Bm25Index } = require(path.join(BASE, 'bm25.js'))
  const index = new Bm25Index(CORPUS)
  assert.ok(index.scoreNormalized('zebra quantum').every((s) => s.score === 0))
  assert.deepEqual(bm25Rank('zebra quantum', CORPUS), [])
})
