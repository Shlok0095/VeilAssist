// Copyright (c) 2026 VeilAssist. All rights reserved.
// Separate retrieval ports (profile, mode, meeting, live transcript, screen, external recall).
// Each port keeps its own hits. They are not re-sorted against each other.

const { searchMeetingSessions } = require('./meetingRecall')
const { rewriteQueryForRetry } = require('./retrieval/queryRewrite.cjs')
const {
  indexAllPrompts,
  retrieveChunksAsync,
} = require('./contextVectorStore')

const PORT_ORDER = ['profile', 'mode', 'meeting', 'live', 'screen', 'external']

function termsOf(query) {
  return String(query || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter((word) => word.length > 3)
}

function keywordLines(query, text, limit) {
  const terms = termsOf(query)
  if (!terms.length) return []
  return String(text || '')
    .split(/\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 12)
    .map((line) => ({
      text: line.slice(0, 400),
      score: terms.filter((term) => line.toLowerCase().includes(term)).length,
    }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((hit) => hit.text)
}

function linesOf(hits, pick) {
  return (Array.isArray(hits) ? hits : [])
    .map((hit) => String(pick ? pick(hit) : hit?.text || hit || '').trim())
    .filter(Boolean)
    .slice(0, 3)
}

/**
 * @returns {Promise<string>}
 */
async function gatherRetrievalPorts(opts = {}) {
  const query = String(opts.query || '').trim()
  const store = opts.store
  if (!query || !store || store.get('intelligenceRoutingEnabled') === false) return ''

  const buckets = {
    profile: [],
    mode: [],
    meeting: [],
    live: keywordLines(query, opts.transcript, 2),
    screen: keywordLines(query, opts.screenText, 2),
    external: [],
  }

  if (!opts.skipProfile && opts.retrievalService && store.get('retrievalEnabled') === true && opts.resume) {
    try {
      const corpus = opts.retrievalService.buildCorpus({ resume: opts.resume })
      const found = await opts.retrievalService.search({ query, corpus, topK: 3, budgetMs: 500 })
      buckets.profile = linesOf(found?.passages)
    } catch {
      buckets.profile = []
    }
  }

  const prompt = opts.activePrompt
  if (prompt?.id && !opts.skipProfile) {
    try {
      const meta = store.get('contextIndexMeta') || {}
      if (!meta[prompt.id] && Array.isArray(prompt.referenceFiles) && prompt.referenceFiles.length) {
        indexAllPrompts(opts.prompts || [prompt], store)
      }
      const chunks = await retrieveChunksAsync(prompt.id, query, { topK: 3, maxChars: 1800 }, store, opts.embedClient || null)
      buckets.mode = linesOf(chunks, (chunk) => chunk?.text)
      // Nothing came back: one targeted retry by exact identifier / position (Natively's rewriteQueryForRetry).
      if (!buckets.mode.length) {
        const retry = rewriteQueryForRetry(query, '')
        if (retry && retry.query !== query) {
          const again = await retrieveChunksAsync(prompt.id, retry.query, { topK: 3, maxChars: 1800 }, store, opts.embedClient || null)
          buckets.mode = linesOf(again, (chunk) => chunk?.text)
        }
      }
    } catch {
      buckets.mode = []
    }
  }

  if (store.get('doNotSaveMeetingsEnabled') !== true && store.get('longTermMemoryEnabled') !== false) {
    try {
      if (opts.vectorMemory && store.get('vectorMemoryEnabled') === true && opts.vectorMemory.searchPastMeetings) {
        buckets.meeting = linesOf(
          await opts.vectorMemory.searchPastMeetings(query, {
            meetingSessions: opts.meetingSessions || [],
            maxResults: 3,
          }),
        )
      } else {
        buckets.meeting = linesOf(
          searchMeetingSessions(opts.meetingSessions || [], query, { maxResults: 3 }),
          (hit) => hit.summary || hit.transcriptPreview,
        )
      }
    } catch {
      buckets.meeting = []
    }
  }

  if (opts.hindsight && store.get('hindsightProvider') === 'hindsight' && opts.hindsight.recall) {
    try {
      buckets.external = linesOf(await opts.hindsight.recall(query, { maxResults: 3, timeoutMs: 800 }))
    } catch {
      buckets.external = []
    }
  }

  const titles = {
    profile: 'Profile',
    mode: 'Mode / reference files',
    meeting: 'Meeting memory',
    live: 'Live transcript',
    screen: 'Screen',
    external: 'External recall',
  }
  const sections = []
  for (const id of PORT_ORDER) {
    if (!buckets[id].length) continue
    sections.push(`### ${titles[id]}\n${buckets[id].map((line) => `- ${line}`).join('\n')}`)
  }
  if (!sections.length) return ''
  return [
    '## RETRIEVAL PORTS',
    'Each port keeps its own passages. Do not reorder one port above another.',
    sections.join('\n\n'),
  ].join('\n\n')
}

module.exports = { gatherRetrievalPorts, PORT_ORDER, keywordLines }
