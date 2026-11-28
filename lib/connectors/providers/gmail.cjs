// Copyright (c) 2026 VeilAssist. All rights reserved.
// Gmail. Creates a DRAFT in the user's own mailbox. Nothing is ever sent: the user reviews and sends it in Gmail.
//   Create draft:  POST https://gmail.googleapis.com/gmail/v1/users/me/drafts
//       https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/create
//       https://developers.google.com/workspace/gmail/api/guides/drafts
//       body { message: { raw } } where raw is the whole RFC 2822 message, base64url encoded
//       accepted scopes: https://mail.google.com/, gmail.modify or gmail.compose (we ask only for gmail.compose)
//       reply: a Draft { id, message: { id, threadId } }
//   Test:          GET  https://gmail.googleapis.com/gmail/v1/users/me/profile
//       https://developers.google.com/workspace/gmail/api/reference/rest/v1/users/getProfile
//       reply { emailAddress, messagesTotal, threadsTotal, historyId }; gmail.compose is among the scopes that allow it.
// The OAuth access token is not stored here: it comes from the injected `googleGmail` helper
// ({ isConnected(), getAccessToken(), getEmail() }) owned by the main process.

const crypto = require('node:crypto')
const { ConnectorError, parseJson, statusToCode, cleanHeaderValue } = require('../http.cjs')
const { validateGmail, normalizeRecipients } = require('../validators.cjs')
const { markdownToHtml } = require('../converters.cjs')
const { createClient, shortLabel } = require('./base.cjs')

const DEFAULT_BASE = 'https://gmail.googleapis.com'
const DRAFTS_URL = 'https://mail.google.com/mail/u/0/#drafts'
const CRLF = '\r\n'

/** RFC 2047 encoded words ("=?UTF-8?B?...?="), each at most 75 characters, split on character boundaries. */
function encodeHeaderText(text) {
  const clean = cleanHeaderValue(text) || ' '
  const words = []
  let current = ''
  let bytes = 0
  for (const ch of clean) {
    const size = Buffer.byteLength(ch, 'utf8')
    if (bytes + size > 45) {
      words.push(current)
      current = ''
      bytes = 0
    }
    current += ch
    bytes += size
  }
  if (current) words.push(current)
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join(`${CRLF} `)
}

/** Base64 of UTF-8 text, wrapped at 76 characters with CRLF. */
function wrapBase64(text) {
  const b64 = Buffer.from(String(text), 'utf8').toString('base64')
  const lines = []
  for (let i = 0; i < b64.length; i += 76) lines.push(b64.slice(i, i + 76))
  return lines.join(CRLF)
}

/**
 * The full message as a string (CRLF line ends). `recipients` must already be validated addresses.
 * @param {{ subject: string, to?: string[], text: string, html: string, boundary?: string }} parts
 */
function buildMime({ subject, to = [], text, html, boundary }) {
  const safeTo = (to || []).map((a) => cleanHeaderValue(a)).filter(Boolean)
  const edge = boundary || `veilassist-${crypto.randomBytes(12).toString('hex')}`
  const headers = ['MIME-Version: 1.0']
  if (safeTo.length) headers.push(`To: ${safeTo.join(`,${CRLF} `)}`)
  headers.push(`Subject: ${encodeHeaderText(subject)}`)
  headers.push(`Content-Type: multipart/alternative; boundary="${edge}"`)
  const part = (type, body) =>
    [`--${edge}`, `Content-Type: ${type}; charset="UTF-8"`, 'Content-Transfer-Encoding: base64', '', wrapBase64(body), ''].join(CRLF)
  return `${headers.join(CRLF)}${CRLF}${CRLF}${part('text/plain', text)}${part('text/html', html)}--${edge}--${CRLF}`
}

function toRaw(mime) {
  return Buffer.from(mime, 'utf8').toString('base64url')
}

async function accessToken(ctx) {
  const google = ctx.googleGmail
  if (!google || typeof google.isConnected !== 'function' || typeof google.getAccessToken !== 'function') {
    throw new ConnectorError('google-not-connected')
  }
  let connected = false
  try {
    connected = Boolean(google.isConnected())
  } catch {
    connected = false
  }
  if (!connected) throw new ConnectorError('google-not-connected')
  let token
  try {
    token = await google.getAccessToken()
  } catch {
    throw new ConnectorError('google-not-connected')
  }
  const clean = cleanHeaderValue(token)
  if (!clean || clean !== token) throw new ConnectorError('google-not-connected')
  return clean
}

function errorFor(res) {
  if (res.status === 401) return new ConnectorError('google-not-connected')
  if (res.status === 403) return new ConnectorError('google-permission')
  return new ConnectorError(statusToCode(res.status))
}

function headers(token, withBody) {
  const h = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (withBody) h['Content-Type'] = 'application/json'
  return h
}

async function test(ctx) {
  const token = await accessToken(ctx)
  const client = createClient(ctx, DEFAULT_BASE)
  const res = await client.send({ method: 'GET', path: '/gmail/v1/users/me/profile', headers: headers(token, false) })
  if (!res.ok) throw errorFor(res)
  const json = parseJson(res.text)
  const email = shortLabel(json.emailAddress)
  if (!email) throw new ConnectorError('bad-response')
  return { detail: `Connected as ${email}.` }
}

async function send(ctx) {
  const token = await accessToken(ctx)
  const recap = ctx.recap
  const recipients = normalizeRecipients(ctx.recipientEmails)
  if (recipients.invalid) throw new ConnectorError('bad-email')
  const html = markdownToHtml(recap.markdown, { title: recap.title, meta: recap.metaLine, maxChars: 400000 })
  const mime = buildMime({ subject: recap.title, to: recipients.emails, text: recap.plainText, html })
  const client = createClient(ctx, DEFAULT_BASE)
  const res = await client.send({
    method: 'POST',
    path: '/gmail/v1/users/me/drafts',
    headers: headers(token, true),
    json: { message: { raw: toRaw(mime) } },
  })
  if (!res.ok) throw errorFor(res)
  const draft = parseJson(res.text)
  if (typeof draft.id !== 'string' || !draft.id) throw new ConnectorError('bad-response')
  return { url: DRAFTS_URL, detail: 'Saved as a draft in Gmail. Open your Drafts folder to review it and send it yourself.' }
}

module.exports = { id: 'gmail', validate: validateGmail, test, send, buildMime, encodeHeaderText, wrapBase64, toRaw }
