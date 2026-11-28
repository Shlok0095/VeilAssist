// Copyright (c) 2026 VeilAssist. All rights reserved.
// Turn a recap in the small markdown dialect (see markdownLite.cjs) into what each destination accepts:
//   Slack mrkdwn blocks, Notion blocks, safe HTML for email and CRMs, and plain text.
// Everything that came from the meeting is escaped; HTML output only ever contains h2, ul, li, p and strong
// (plus nothing else), and a link is written as "label (address)" rather than as a clickable tag.

const { parseBlocks, parseInline, stripInline, splitText } = require('./markdownLite.cjs')

const SLACK_SECTION_MAX = 3000
const SLACK_BLOCKS_MAX = 50
const NOTION_TEXT_MAX = 2000
const NOTION_CHILDREN_PER_REQUEST = 100
const NOTION_BLOCKS_MAX = 1000
const NOTION_RICH_TEXT_MAX_ITEMS = 100

// ---------------------------------------------------------------------------------------------------------
// escaping
// ---------------------------------------------------------------------------------------------------------

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Slack only needs & < > escaped in message text. */
function escapeSlack(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

// ---------------------------------------------------------------------------------------------------------
// plain text
// ---------------------------------------------------------------------------------------------------------

function markdownToPlainText(markdown) {
  const out = []
  for (const block of parseBlocks(markdown)) {
    if (block.type === 'heading') {
      if (out.length) out.push('')
      out.push(stripInline(block.text))
    } else if (block.type === 'bullet') {
      out.push(`- ${stripInline(block.text)}`)
    } else {
      out.push(stripInline(block.text))
    }
  }
  return out.join('\n')
}

// ---------------------------------------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------------------------------------

function inlineHtml(text) {
  return parseInline(text)
    .map((seg) => {
      if (seg.bold) return `<strong>${escapeHtml(seg.text)}</strong>`
      if (seg.url && seg.text !== seg.url) return `${escapeHtml(seg.text)} (${escapeHtml(seg.url)})`
      return escapeHtml(seg.text)
    })
    .join('')
}

/** Shorten the raw text until the markup built from it fits `budget` characters; null when nothing fits. */
function fitHtml(build, raw, budget) {
  let text = raw
  for (let attempts = 0; attempts < 40; attempts += 1) {
    const html = build(text)
    if (html.length <= budget) return html
    if (text.length < 24) return null
    text = `${text.slice(0, Math.floor(text.length * 0.7)).replace(/\s+$/, '')}…`
  }
  return null
}

/**
 * @param {string} markdown
 * @param {{ headingsAsBold?: boolean, maxChars?: number, title?: string, meta?: string }} [options]
 *   headingsAsBold: write headings as <p><strong>…</strong></p> (for systems that do not accept h2).
 *   maxChars: stop adding content once the markup would pass this size, and say so at the end.
 */
function markdownToHtml(markdown, { headingsAsBold = false, maxChars = Infinity, title, meta } = {}) {
  const notice = '<p>(Shortened to fit.)</p>'
  const budgetTotal = Number.isFinite(maxChars) ? maxChars : Infinity
  const parts = []
  let used = 0
  let listOpen = false
  let shortened = false
  const reserve = Number.isFinite(budgetTotal) ? notice.length + '</ul>'.length : 0

  const closeList = () => {
    if (listOpen) {
      parts.push('</ul>')
      used += 5
      listOpen = false
    }
  }
  const room = (extra = 0) => budgetTotal - reserve - used - extra

  const push = (build, raw, { listItem = false } = {}) => {
    if (shortened) return
    const openCost = listItem && !listOpen ? 4 : 0
    const html = fitHtml(build, raw, room(openCost + (listItem ? 5 : 0)))
    if (html == null) {
      shortened = true
      return
    }
    if (listItem) {
      if (!listOpen) {
        parts.push('<ul>')
        used += 4
        listOpen = true
      }
    } else {
      closeList()
    }
    parts.push(html)
    used += html.length
  }

  const headBlocks = []
  if (title) headBlocks.push({ type: 'heading', text: String(title) })
  if (meta) headBlocks.push({ type: 'paragraph', text: String(meta) })

  for (const block of [...headBlocks, ...parseBlocks(markdown)]) {
    if (block.type === 'heading') {
      push(
        (t) => (headingsAsBold ? `<p><strong>${escapeHtml(stripInline(t))}</strong></p>` : `<h2>${escapeHtml(stripInline(t))}</h2>`),
        block.text,
      )
    } else if (block.type === 'bullet') {
      push((t) => `<li>${inlineHtml(t)}</li>`, block.text, { listItem: true })
    } else {
      push((t) => `<p>${inlineHtml(t)}</p>`, block.text)
    }
    if (shortened) break
  }
  closeList()
  if (shortened) parts.push(notice)
  return parts.join('')
}

// ---------------------------------------------------------------------------------------------------------
// Slack (Block Kit sections with mrkdwn text)
// Docs: https://docs.slack.dev/reference/block-kit/blocks/section-block (text up to 3000 characters, 50 blocks per message)
// ---------------------------------------------------------------------------------------------------------

function slackInline(text) {
  return parseInline(text)
    .map((seg) => {
      if (seg.url) {
        const url = escapeSlack(seg.url)
        const label = escapeSlack(seg.text).replace(/\|/g, '¦')
        return `<${url}|${label}>`
      }
      if (seg.bold) return `*${escapeSlack(seg.text)}*`
      return escapeSlack(seg.text)
    })
    .join('')
}

function sectionBlock(text) {
  return { type: 'section', text: { type: 'mrkdwn', text } }
}

/**
 * @returns {{ type: 'section', text: { type: 'mrkdwn', text: string } }[]}
 */
function markdownToSlackBlocks(markdown, { title, meta, maxBlocks = SLACK_BLOCKS_MAX, maxChars = SLACK_SECTION_MAX } = {}) {
  const blocks = []
  if (title) {
    const head = `*${escapeSlack(title)}*${meta ? `\n${escapeSlack(meta)}` : ''}`
    for (const piece of splitText(head, maxChars)) blocks.push(sectionBlock(piece))
  }

  let current = ''
  const flush = () => {
    if (current) blocks.push(sectionBlock(current))
    current = ''
  }
  const addLine = (line, startsSection) => {
    if (startsSection) flush()
    const pieces = splitText(line, maxChars)
    for (const piece of pieces) {
      if (current && current.length + 1 + piece.length > maxChars) flush()
      current = current ? `${current}\n${piece}` : piece
      if (pieces.length > 1) flush()
    }
  }

  for (const block of parseBlocks(markdown)) {
    if (block.type === 'heading') addLine(`*${escapeSlack(stripInline(block.text))}*`, true)
    else if (block.type === 'bullet') addLine(`• ${slackInline(block.text)}`, false)
    else addLine(slackInline(block.text), false)
  }
  flush()

  if (blocks.length > maxBlocks) {
    const kept = blocks.slice(0, Math.max(0, maxBlocks - 1))
    kept.push(sectionBlock("_The rest was left out to fit Slack's size limit._"))
    return kept
  }
  return blocks
}

// ---------------------------------------------------------------------------------------------------------
// Notion
// Docs: https://developers.notion.com/reference/request-limits (rich text content 2000 characters, arrays 100 items)
//       https://developers.notion.com/reference/post-page (children up to 100 per request)
// ---------------------------------------------------------------------------------------------------------

function notionRichText(text) {
  const items = []
  for (const seg of parseInline(text)) {
    const link = seg.url && seg.url.length <= 2000 ? { url: seg.url } : null
    for (const piece of splitText(seg.text, NOTION_TEXT_MAX)) {
      const item = { type: 'text', text: link ? { content: piece, link } : { content: piece } }
      if (seg.bold) item.annotations = { bold: true }
      items.push(item)
    }
  }
  return items.slice(0, NOTION_RICH_TEXT_MAX_ITEMS)
}

/** A title as the Notion "title" property value: rich text pieces of at most 2000 characters. */
function notionTitle(text) {
  return splitText(String(text || '').replace(/\s+/g, ' ').trim(), NOTION_TEXT_MAX).map((piece) => ({ type: 'text', text: { content: piece } }))
}

function notionBlock(type, richText) {
  return { object: 'block', type, [type]: { rich_text: richText } }
}

function markdownToNotionBlocks(markdown, { maxBlocks = NOTION_BLOCKS_MAX } = {}) {
  const blocks = []
  for (const block of parseBlocks(markdown)) {
    const richText = notionRichText(block.type === 'heading' ? stripInline(block.text) : block.text)
    if (!richText.length) continue
    const type = block.type === 'heading' ? 'heading_2' : block.type === 'bullet' ? 'bulleted_list_item' : 'paragraph'
    blocks.push(notionBlock(type, richText))
  }
  if (blocks.length > maxBlocks) {
    const kept = blocks.slice(0, Math.max(0, maxBlocks - 1))
    kept.push(notionBlock('paragraph', notionRichText("The rest was left out to fit Notion's size limit.")))
    return kept
  }
  return blocks
}

/** Split an array into groups of at most `size` (Notion accepts 100 children per request). */
function chunk(list, size = NOTION_CHILDREN_PER_REQUEST) {
  const groups = []
  for (let i = 0; i < list.length; i += size) groups.push(list.slice(i, i + size))
  return groups
}

module.exports = {
  SLACK_SECTION_MAX,
  SLACK_BLOCKS_MAX,
  NOTION_TEXT_MAX,
  NOTION_CHILDREN_PER_REQUEST,
  NOTION_BLOCKS_MAX,
  escapeHtml,
  escapeSlack,
  markdownToPlainText,
  markdownToHtml,
  markdownToSlackBlocks,
  markdownToNotionBlocks,
  notionTitle,
  notionRichText,
  chunk,
}
