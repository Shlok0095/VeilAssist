// Copyright (c) 2026 VeilAssist. All rights reserved.
// Generic webhook: POST JSON to a URL the user controls (Zapier, Make, n8n, their own server).
// This is the only connector whose destination is not a fixed host: the host is whatever the user saved, and the
// request may only ever go to exactly that host. https is required; http is accepted only for localhost.
//
// Request:  POST <user url>   Content-Type: application/json   User-Agent: VeilAssist-Connector/1
//   X-VeilAssist-Timestamp: unix seconds (string)
//   X-VeilAssist-Signature: sha256=<hex>   only when a signing secret is saved;
//     hex( HMAC-SHA256( secret, timestamp + '.' + rawBody ) ) so the receiver can verify who sent it and reject replays.
// Body (recap): { event: 'meeting.recap', app: 'VeilAssist', version: 1, title, startedAt, endedAt, durationMinutes,
//   summaryMarkdown, actionItems, transcript? }      Body (test): { event: 'test', app: 'VeilAssist', version: 1, sentAt }
// Any 2xx reply counts as delivered; the reply body is ignored. Redirects are never followed.

const crypto = require('node:crypto')
const { ConnectorError, statusToCode, request } = require('../http.cjs')
const { validateWebhook, checkWebhookUrl } = require('../validators.cjs')

const USER_AGENT = 'VeilAssist-Connector/1'

function sign(secret, timestamp, body) {
  return `sha256=${crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex')}`
}

function errorFor(res) {
  if (res.status === 401 || res.status === 403) return new ConnectorError('webhook-rejected')
  if (res.status === 404 || res.status === 410) return new ConnectorError('webhook-not-found')
  return new ConnectorError(statusToCode(res.status))
}

async function post(ctx, payload) {
  const checked = validateWebhook(ctx.creds)
  if (!checked.ok) throw new ConnectorError('bad-config')
  const url = checkWebhookUrl(checked.value.url)
  if (!url) throw new ConnectorError('bad-config')
  const now = typeof ctx.now === 'function' ? ctx.now : Date.now
  const timestamp = String(Math.floor(now() / 1000))
  const body = JSON.stringify(payload)
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': USER_AGENT,
    'X-VeilAssist-Timestamp': timestamp,
  }
  if (checked.value.secret) headers['X-VeilAssist-Signature'] = sign(checked.value.secret, timestamp, body)
  const res = await request({
    fetch: ctx.fetch,
    url: url.toString(),
    method: 'POST',
    headers,
    body,
    timeoutMs: ctx.timeoutMs,
    allowedHosts: [url.host],
    allowHttp: url.protocol === 'http:',
  })
  if (!res.ok) throw errorFor(res)
}

async function test(ctx) {
  const now = typeof ctx.now === 'function' ? ctx.now : Date.now
  await post(ctx, { event: 'test', app: 'VeilAssist', version: 1, sentAt: new Date(now()).toISOString() })
  return { detail: 'Your URL accepted the test message.' }
}

async function send(ctx) {
  const recap = ctx.recap
  const payload = {
    event: 'meeting.recap',
    app: 'VeilAssist',
    version: 1,
    title: recap.title,
    startedAt: recap.startedAt,
    endedAt: recap.endedAt,
    durationMinutes: recap.durationMinutes,
    summaryMarkdown: recap.summaryMarkdown,
    actionItems: recap.actionItems,
  }
  if (recap.transcriptText) payload.transcript = recap.transcriptText
  await post(ctx, payload)
  return { detail: 'Sent to your webhook URL.' }
}

module.exports = { id: 'webhook', validate: validateWebhook, test, send, sign, USER_AGENT }
