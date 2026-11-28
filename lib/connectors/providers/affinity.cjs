// Copyright (c) 2026 VeilAssist. All rights reserved.
// Affinity (API v1). Finds a person by email, then adds one note to that person.
// Docs: https://api-docs.affinity.co  (base https://api.affinity.co)
//   Auth: HTTP Basic with an EMPTY username and the API key as the password ("curl -u :$APIKEY").
//   Test:         GET  /auth/whoami         reply { tenant: {...}, user: { id, firstName, lastName, email }, grant: {...} }
//   Find person:  GET  /persons?term=<email>  reply { persons: [{ id, first_name, last_name, primary_email, emails }], next_page_token }
//                 (pass next_page_token as page_token, with the same other parameters, for the next page)
//   Create note:  POST /notes  body { person_ids, content, type }
//                 "At least one person_id, organization_id, opportunity_id, or parent_id must be specified."
//                 type 0 = plain text (default), type 2 = HTML. The only HTML tags the docs list are p, strong, em, u, ol,
//                 ul, li and span with colour styles, so headings are written as bold paragraphs (no h2).
//                 reply: the note object { id, content, type, person_ids, ... }
// (The docs do not state a maximum note length.)

const { ConnectorError, parseJson, statusToCode } = require('../http.cjs')
const { validateAffinity } = require('../validators.cjs')
const { markdownToHtml } = require('../converters.cjs')
const { createClient, shortLabel } = require('./base.cjs')

const DEFAULT_BASE = 'https://api.affinity.co'
const MAX_SEARCH_PAGES = 3
const NOTE_TYPE_HTML = 2

function headers(apiKey, withBody) {
  const h = {
    Authorization: `Basic ${Buffer.from(`:${apiKey}`, 'utf8').toString('base64')}`,
    Accept: 'application/json',
  }
  if (withBody) h['Content-Type'] = 'application/json'
  return h
}

function checkedKey(ctx) {
  const checked = validateAffinity(ctx.creds)
  if (!checked.ok) throw new ConnectorError('bad-config')
  return checked.value.apiKey
}

function fail(res) {
  return new ConnectorError(statusToCode(res.status))
}

async function test(ctx) {
  const apiKey = checkedKey(ctx)
  const client = createClient(ctx, DEFAULT_BASE)
  const res = await client.send({ method: 'GET', path: '/auth/whoami', headers: headers(apiKey, false) })
  if (!res.ok) throw fail(res)
  const json = parseJson(res.text)
  if (!json.user || typeof json.user !== 'object') throw new ConnectorError('bad-response')
  const email = shortLabel(json.user.email)
  return { detail: email ? `Affinity accepted the key (${email}).` : 'Affinity accepted the key.' }
}

function personHasEmail(person, email) {
  if (!person || typeof person !== 'object') return false
  const all = [person.primary_email, ...(Array.isArray(person.emails) ? person.emails : [])]
  return all.some((e) => typeof e === 'string' && e.trim().toLowerCase() === email)
}

/** @returns {Promise<number[]>} ids of people whose email is exactly `email` */
async function findPersonIds(client, apiKey, email) {
  let pageToken = null
  for (let page = 0; page < MAX_SEARCH_PAGES; page += 1) {
    let path = `/persons?term=${encodeURIComponent(email)}`
    if (pageToken) path += `&page_token=${encodeURIComponent(pageToken)}`
    const res = await client.send({ method: 'GET', path, headers: headers(apiKey, false) })
    if (!res.ok) throw fail(res)
    const json = parseJson(res.text)
    if (!Array.isArray(json.persons)) throw new ConnectorError('bad-response')
    const ids = json.persons.filter((p) => personHasEmail(p, email) && Number.isSafeInteger(p.id)).map((p) => p.id)
    if (ids.length) return ids
    pageToken = typeof json.next_page_token === 'string' && json.next_page_token ? json.next_page_token : null
    if (!pageToken) break
  }
  return []
}

async function send(ctx) {
  const apiKey = checkedKey(ctx)
  const emails = Array.isArray(ctx.recipientEmails) ? ctx.recipientEmails : []
  if (!emails.length) throw new ConnectorError('no-recipient')
  const recap = ctx.recap
  const client = createClient(ctx, DEFAULT_BASE)

  const personIds = []
  const matched = []
  const unmatched = []
  for (const email of emails) {
    const ids = await findPersonIds(client, apiKey, email)
    if (!ids.length) {
      unmatched.push(email)
      continue
    }
    matched.push(email)
    for (const id of ids) if (!personIds.includes(id)) personIds.push(id)
  }
  if (!personIds.length) {
    const err = new ConnectorError('no-contact')
    err.unmatched = unmatched
    throw err
  }

  const content = markdownToHtml(recap.markdown, { title: recap.title, meta: recap.metaLine, headingsAsBold: true, maxChars: 200000 })
  const res = await client.send({
    method: 'POST',
    path: '/notes',
    headers: headers(apiKey, true),
    json: { person_ids: personIds, content, type: NOTE_TYPE_HTML },
  })
  if (!res.ok) throw fail(res)
  const note = parseJson(res.text)
  if (note.id == null) throw new ConnectorError('bad-response')
  const parts = [`Added a note to ${personIds.length === 1 ? '1 person' : `${personIds.length} people`} in Affinity.`]
  if (unmatched.length) parts.push(`No person was found for: ${unmatched.join(', ')}.`)
  return { matched, unmatched, detail: parts.join(' ') }
}

module.exports = { id: 'affinity', validate: validateAffinity, test, send, NOTE_TYPE_HTML }
