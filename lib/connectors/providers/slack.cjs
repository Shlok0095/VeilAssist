// Copyright (c) 2026 VeilAssist. All rights reserved.
// Slack Incoming Webhook. Docs: https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks
// (the older address https://api.slack.com/messaging/webhooks redirects there).
//   POST https://hooks.slack.com/services/T.../B.../...   Content-type: application/json
//   body { text, blocks? }   success: HTTP 200 with the plain text body "ok"
//   errors come back as a short word in the body (invalid_payload, no_text, no_service, channel_not_found,
//   invalid_token, action_prohibited, ...). We read that word only to pick a fixed sentence; it is never shown.
// Block Kit limits (section text 3000 characters, 50 blocks per message): https://docs.slack.dev/reference/block-kit/blocks/section-block

const { ConnectorError, statusToCode } = require('../http.cjs')
const { validateSlack } = require('../validators.cjs')
const { markdownToSlackBlocks, escapeSlack } = require('../converters.cjs')
const { createClient } = require('./base.cjs')

const DEFAULT_BASE = 'https://hooks.slack.com'

const GONE_WORDS = new Set([
  'no_service',
  'no_service_id',
  'no_active_hooks',
  'no_team',
  'team_disabled',
  'channel_not_found',
  'channel_is_archived',
  'user_not_found',
])
const REJECTED_WORDS = new Set(['invalid_payload', 'no_text', 'too_many_attachments'])
const PERMISSION_WORDS = new Set(['action_prohibited', 'posting_to_general_channel_denied'])

function errorFor(res) {
  const word = String(res.text || '').trim().toLowerCase().slice(0, 64)
  if (res.status === 429) return new ConnectorError('rate-limit')
  if (res.status >= 500) return new ConnectorError('server')
  if (word === 'invalid_token') return new ConnectorError('auth')
  if (PERMISSION_WORDS.has(word)) return new ConnectorError('permission')
  if (GONE_WORDS.has(word) || res.status === 404 || res.status === 410) return new ConnectorError('slack-gone')
  if (REJECTED_WORDS.has(word)) return new ConnectorError('slack-rejected')
  return new ConnectorError(statusToCode(res.status))
}

async function post(ctx, payload) {
  // The stored address is checked again right before use: it must be a hooks.slack.com webhook, nothing else.
  const checked = validateSlack(ctx.creds)
  if (!checked.ok) throw new ConnectorError('bad-config')
  const path = new URL(checked.value.webhookUrl).pathname
  const client = createClient(ctx, DEFAULT_BASE)
  const res = await client.send({ method: 'POST', path, headers: { 'Content-Type': 'application/json' }, json: payload })
  if (!res.ok) throw errorFor(res)
  if (String(res.text || '').trim() !== 'ok') throw new ConnectorError('bad-response')
}

async function test(ctx) {
  await post(ctx, { text: 'Test message from VeilAssist. Your Slack connection works, and nothing else was sent.' })
  return { detail: 'Posted a test message to the channel.' }
}

async function send(ctx) {
  const recap = ctx.recap
  const blocks = markdownToSlackBlocks(recap.markdown, { title: recap.title, meta: recap.metaLine })
  await post(ctx, { text: escapeSlack(recap.title), blocks })
  return { detail: 'Posted to your Slack channel.' }
}

module.exports = { id: 'slack', validate: validateSlack, test, send }
