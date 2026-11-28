// Copyright (c) 2026 VeilAssist. All rights reserved.
// Notion. A new page is created under a parent page the user chose.
//   Create a page:    POST   https://api.notion.com/v1/pages                       https://developers.notion.com/reference/post-page
//   Read a page:      GET    https://api.notion.com/v1/pages/{page_id}             https://developers.notion.com/reference/retrieve-a-page
//   Append blocks:    PATCH  https://api.notion.com/v1/blocks/{block_id}/children  https://developers.notion.com/reference/patch-block-children
// Headers: Authorization: Bearer <token>, Notion-Version, Content-Type: application/json
// Limits (https://developers.notion.com/reference/request-limits): a rich text piece holds 2000 characters, arrays
// hold 100 items, and each request carries at most 100 children, so the rest are appended in follow-up requests.
// Page title with a page parent (https://developers.notion.com/docs/working-with-page-content):
//   properties: { title: { title: [ { type: 'text', text: { content } } ] } }
// Notion-Version 2022-06-28 is used on purpose. The docs (https://developers.notion.com/reference/versioning) say older
// versions stay supported ("no current plans to stop supporting older API versions"), and the request and response
// shapes used here are the same in the newer versions.

const { ConnectorError, parseJson, statusToCode, encodePathSegment } = require('../http.cjs')
const { validateNotion } = require('../validators.cjs')
const { markdownToNotionBlocks, notionTitle, chunk, NOTION_CHILDREN_PER_REQUEST } = require('../converters.cjs')
const { createClient } = require('./base.cjs')

const DEFAULT_BASE = 'https://api.notion.com'
const NOTION_VERSION = '2022-06-28'
const ID_RE = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i

function headers(token) {
  return {
    Authorization: `Bearer ${token}`,
    'Notion-Version': NOTION_VERSION,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  }
}

function errorFor(res) {
  if (res.status === 404) return new ConnectorError('notion-not-found')
  return new ConnectorError(statusToCode(res.status))
}

function checkedCreds(ctx) {
  const checked = validateNotion(ctx.creds)
  if (!checked.ok) throw new ConnectorError('bad-config')
  return checked.value
}

function safePageUrl(value) {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

async function test(ctx) {
  const creds = checkedCreds(ctx)
  const client = createClient(ctx, DEFAULT_BASE)
  const res = await client.send({ method: 'GET', path: `/v1/pages/${encodePathSegment(creds.parentPage)}`, headers: headers(creds.token) })
  if (!res.ok) throw errorFor(res)
  const page = parseJson(res.text)
  if (page.object !== 'page') throw new ConnectorError('bad-response')
  if (page.in_trash === true || page.archived === true || page.is_archived === true) throw new ConnectorError('notion-not-found')
  return { detail: 'The token can open your parent page.' }
}

async function send(ctx) {
  const creds = checkedCreds(ctx)
  const recap = ctx.recap
  const client = createClient(ctx, DEFAULT_BASE)
  const auth = headers(creds.token)

  const blocks = markdownToNotionBlocks(recap.markdown)
  const groups = chunk(blocks, NOTION_CHILDREN_PER_REQUEST)
  const first = groups.shift() || []

  const res = await client.send({
    method: 'POST',
    path: '/v1/pages',
    headers: auth,
    json: {
      parent: { type: 'page_id', page_id: creds.parentPage },
      properties: { title: { title: notionTitle(recap.title) } },
      children: first,
    },
  })
  if (!res.ok) throw errorFor(res)
  const page = parseJson(res.text)
  if (typeof page.id !== 'string' || !ID_RE.test(page.id)) throw new ConnectorError('bad-response')
  const url = safePageUrl(page.url)

  // The remaining blocks (a long transcript) are appended 100 at a time, in order.
  for (const group of groups) {
    try {
      const more = await client.send({
        method: 'PATCH',
        path: `/v1/blocks/${encodePathSegment(page.id)}/children`,
        headers: auth,
        json: { children: group },
      })
      if (!more.ok) throw errorFor(more)
    } catch {
      // The page exists already; say so instead of reporting a failure that would invite a duplicate.
      return { url, partial: true, detail: 'The page was created, but the last part of it could not be added.' }
    }
  }
  return { url, detail: 'Created a new page in Notion.' }
}

module.exports = { id: 'notion', validate: validateNotion, test, send, NOTION_VERSION }
