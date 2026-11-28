// Copyright (c) 2026 VeilAssist. All rights reserved.
// Smart retrieval for the Ask context: swap a LARGE resume or document block for the passages that answer THIS
// question. It is conservative by design: it only replaces the block when retrieval fully worked, and on any
// failure, timeout, missing key or empty result the original block is kept exactly as before.

const { formatResumeProfile, displayName } = require('./resumeProfile.cjs')
const { formatDocument } = require('./modeContext.cjs')

const RESUME_BLOCK_MAX_CHARS = 12000 // matches the cap personalInfoAppendix applies
const DEFAULTS = Object.freeze({ resumeMinChars: 4000, documentMinChars: 6000, topK: 6, budgetMs: 700 })

/**
 * A retrieval result is only trusted when the hosted pipeline did its job. A failed reranker is fine (the fused
 * embedding + keyword order is still good). A failed or missing embedding stage, an empty result or a timeout is
 * not: picking six keyword hits out of a whole resume would lose facts the full block has.
 */
function isUsable(result) {
  if (!result || !Array.isArray(result.passages) || result.passages.length === 0) return false
  if (!result.degraded) return true
  return result.degradedStage === 'reranker' && result.method !== 'lexical'
}

function clip(text, max) {
  const t = String(text || '').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

function resumeReplacement(resume, passages) {
  const lines = [`Name: ${displayName(resume)}`, '(Only the parts that matter for this question are shown.)']
  for (const p of passages) lines.push(`- ${clip(p.text, 1200)}`)
  return lines.join('\n')
}

function documentReplacement(document, passages) {
  const lines = []
  if (document?.title) lines.push(`Title: ${document.title}`)
  lines.push('(Only the passages that matter for this question are shown.)')
  for (const p of passages) {
    if (p.title) lines.push(`### ${p.title}`)
    lines.push(clip(p.text, 1500))
  }
  return lines.join('\n')
}

/**
 * @param {{
 *   appendix: string,            // what buildAnswerContext produced
 *   modeId: string,
 *   question: string,
 *   resume?: object|null,        // active resume profile (Interview mode)
 *   document?: object|null,      // active structured document (Meeting mode)
 *   service: { buildCorpus: Function, search: Function },
 *   resumeMinChars?: number, documentMinChars?: number, topK?: number, budgetMs?: number,
 * }} opts
 * @returns {Promise<{ appendix: string, retrieval: null | { target: 'resume'|'document', method: string, passages: number, latencyMs: number, fromChars: number, toChars: number } }>}
 */
async function applyRetrievalToContext(opts = {}) {
  const { appendix, modeId, question, resume, document, service } = opts
  const keep = { appendix: String(appendix || ''), retrieval: null }
  try {
    const query = String(question || '').trim()
    if (!service || typeof service.search !== 'function' || !keep.appendix || !query) return keep
    const o = { ...DEFAULTS, ...opts }

    let target = null
    let original = ''
    let corpus = null
    if (modeId === 'mode-interview' && resume) {
      const block = formatResumeProfile(resume).slice(0, RESUME_BLOCK_MAX_CHARS)
      if (block.length >= o.resumeMinChars && keep.appendix.includes(block)) {
        target = 'resume'
        original = block
        corpus = service.buildCorpus({ resume })
      }
    } else if (document) {
      const body = formatDocument(document)
      if (body.length >= o.documentMinChars && keep.appendix.includes(body)) {
        target = 'document'
        original = body
        corpus = service.buildCorpus({ documents: [document] })
      }
    }
    if (!target || !Array.isArray(corpus) || corpus.length === 0) return keep

    const result = await service.search({ query, corpus, topK: o.topK, budgetMs: o.budgetMs })
    if (!isUsable(result)) return { appendix: keep.appendix, retrieval: null }

    const replacement = target === 'resume' ? resumeReplacement(resume, result.passages) : documentReplacement(document, result.passages)
    if (!replacement || replacement.length >= original.length) return keep // nothing saved: keep the full text
    return {
      appendix: keep.appendix.replace(original, () => replacement),
      retrieval: {
        target,
        method: result.method,
        passages: result.passages.length,
        latencyMs: Number(result.latencyMs) || 0,
        fromChars: original.length,
        toChars: replacement.length,
      },
    }
  } catch {
    return keep
  }
}

module.exports = { applyRetrievalToContext, isUsable, DEFAULTS }
