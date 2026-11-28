// Copyright (c) 2026 VeilAssist. All rights reserved.
// Every provider exports { id, validate(fields), test(ctx), send(ctx) }.
// ctx = { fetch, creds, recap, recipientEmails, baseUrl, timeoutMs, now, googleGmail }

const slack = require('./slack.cjs')
const notion = require('./notion.cjs')
const gmail = require('./gmail.cjs')
const hubspot = require('./hubspot.cjs')
const affinity = require('./affinity.cjs')
const webhook = require('./webhook.cjs')

const providers = Object.freeze({ slack, notion, gmail, hubspot, affinity, webhook })

module.exports = providers
