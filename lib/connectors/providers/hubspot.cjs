// Copyright (c) 2026 VeilAssist. All rights reserved.
// HubSpot. Finds each contact by email, then adds one note to that contact. Contacts are never created.
//   Auth: a private app access token as "Authorization: Bearer <token>" on https://api.hubapi.com
//   Find a contact:  POST /crm/v3/objects/contacts/search
//       https://developers.hubspot.com/docs/api-reference/crm-contacts-v3/search/post-crm-v3-objects-contacts-search
//       body { filterGroups: [{ filters: [{ propertyName: 'email', operator: 'EQ', value }] }], properties, limit, after, sorts }
//       reply { total, results: [{ id, properties }] }
//   Create a note:   POST /crm/v3/objects/notes
//       https://developers.hubspot.com/docs/api-reference/crm-notes-v3/basic/post-crm-v3-objects-notes
//       body { properties: { hs_timestamp, hs_note_body }, associations: [{ to: { id }, types: [{ associationCategory:
//       'HUBSPOT_DEFINED', associationTypeId: 202 }] }] }
//       hs_timestamp: required, "Unix timestamp in milliseconds or UTC format" (the docs show 2021-11-12T15:48:22Z)
//       hs_note_body: limited to 65,536 characters
//   Association type id 202 = "Note to contact" (HubSpot-defined), from the association type table in
//       https://developers.hubspot.com/docs/api-reference/crm-associations-v4/guide
//   Test: GET /crm/v3/objects/contacts?limit=1  https://developers.hubspot.com/docs/api-reference/crm-contacts-v3/basic/get-crm-v3-objects-contacts

const { ConnectorError, toConnectorError, parseJson, statusToCode } = require('../http.cjs')
const { validateHubspot } = require('../validators.cjs')
const { markdownToHtml } = require('../converters.cjs')
const { createClient } = require('./base.cjs')

const DEFAULT_BASE = 'https://api.hubapi.com'
const NOTE_TO_CONTACT = 202
const NOTE_BODY_BUDGET = 60000 // the documented limit is 65,536; leave room for the shortened notice

function headers(token) {
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' }
}

function checkedToken(ctx) {
  const checked = validateHubspot(ctx.creds)
  if (!checked.ok) throw new ConnectorError('bad-config')
  return checked.value.token
}

function fail(res) {
  return new ConnectorError(statusToCode(res.status))
}

async function test(ctx) {
  const token = checkedToken(ctx)
  const client = createClient(ctx, DEFAULT_BASE)
  const res = await client.send({ method: 'GET', path: '/crm/v3/objects/contacts?limit=1', headers: headers(token) })
  if (!res.ok) throw fail(res)
  const json = parseJson(res.text)
  if (!Array.isArray(json.results)) throw new ConnectorError('bad-response')
  return { detail: 'HubSpot accepted the token and could read contacts.' }
}

/** @returns {Promise<string | null>} the contact id, or null when no contact has that email */
async function findContactId(client, token, email) {
  const res = await client.send({
    method: 'POST',
    path: '/crm/v3/objects/contacts/search',
    headers: headers(token),
    json: {
      filterGroups: [{ filters: [{ propertyName: 'email', operator: 'EQ', value: email }] }],
      properties: ['email'],
      limit: 1,
      after: '0',
      sorts: [],
    },
  })
  if (!res.ok) throw fail(res)
  const json = parseJson(res.text)
  if (!Array.isArray(json.results)) throw new ConnectorError('bad-response')
  const hit = json.results[0]
  if (!hit) return null
  const id = hit.id
  if (typeof id !== 'string' && typeof id !== 'number') throw new ConnectorError('bad-response')
  return String(id)
}

function timestampFor(recap, now) {
  const iso = recap.endedAt || recap.startedAt || new Date(now()).toISOString()
  return iso.replace(/\.\d{3}Z$/, 'Z')
}

async function send(ctx) {
  const token = checkedToken(ctx)
  const emails = Array.isArray(ctx.recipientEmails) ? ctx.recipientEmails : []
  if (!emails.length) throw new ConnectorError('no-recipient')
  const recap = ctx.recap
  const client = createClient(ctx, DEFAULT_BASE)
  const now = typeof ctx.now === 'function' ? ctx.now : Date.now
  const body = markdownToHtml(recap.markdown, { title: recap.title, meta: recap.metaLine, maxChars: NOTE_BODY_BUDGET })
  const timestamp = timestampFor(recap, now)

  const matched = []
  const unmatched = []
  try {
    for (const email of emails) {
      const contactId = await findContactId(client, token, email)
      if (contactId == null) {
        unmatched.push(email)
        continue
      }
      const toId = /^[0-9]{1,15}$/.test(contactId) ? Number(contactId) : contactId
      const res = await client.send({
        method: 'POST',
        path: '/crm/v3/objects/notes',
        headers: headers(token),
        json: {
          properties: { hs_timestamp: timestamp, hs_note_body: body },
          associations: [{ to: { id: toId }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: NOTE_TO_CONTACT }] }],
        },
      })
      if (!res.ok) throw fail(res)
      matched.push(email)
    }
  } catch (err) {
    const e = toConnectorError(err)
    if (matched.length) e.detail = `A note was added for ${matched.length} of ${emails.length} contacts before this error.`
    throw e
  }

  if (!matched.length) {
    const err = new ConnectorError('no-contact')
    err.unmatched = unmatched
    throw err
  }
  const parts = [`Added a note to ${matched.length === 1 ? '1 contact' : `${matched.length} contacts`}.`]
  if (unmatched.length) parts.push(`No contact was found for: ${unmatched.join(', ')}.`)
  return { matched, unmatched, detail: parts.join(' ') }
}

module.exports = { id: 'hubspot', validate: validateHubspot, test, send, NOTE_TO_CONTACT }
