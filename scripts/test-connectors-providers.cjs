// Copyright (c) 2026 VeilAssist. All rights reserved.
// Connectors: each provider against a REAL local HTTP server that imitates the remote service. The tests check the
// method, path, headers (including auth) and JSON body against the documented API, plus every error category.
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')

const { createConnectorsService } = require('../lib/connectors/index.cjs')
const { buildMime } = require('../lib/connectors/providers/gmail.cjs')
const { startServer, createMemoryStore, sampleSession, HINDI_SESSION, SECRETS, fakeGoogle, NOON_UTC } = require('./test-connectors-kit.cjs')

const FIXED_NOW = 1_800_000_000_000
const OK_NOTION_PAGE = { object: 'page', id: '3d2b8c1e-6f4a-4b7e-9a10-5c2d8e7f1a90', url: 'https://www.notion.so/Sales-call-3d2b8c1e6f4a4b7e9a105c2d8e7f1a90' }

const AUTH = 'The token was rejected. Check it and try again.'
const PERM = 'The token is missing a permission this action needs.'
const NOT_FOUND = 'Not found. Check the page or contact.'
const RATE = 'The service is rate limiting requests. Try again in a minute.'
const BAD_REPLY = 'Unexpected reply from the service.'
const GOOGLE_FIRST = 'Connect Google first (Settings, Meetings)'

function fieldsFor(id, server) {
  switch (id) {
    case 'slack':
      return { webhookUrl: SECRETS.slack }
    case 'notion':
      return { token: SECRETS.notionToken, parentPage: SECRETS.notionPage }
    case 'hubspot':
      return { token: SECRETS.hubspot }
    case 'affinity':
      return { apiKey: SECRETS.affinity }
    case 'webhook':
      return { url: `${server.url}/hook`, secret: SECRETS.webhookSecret }
    default:
      return {}
  }
}

async function using(id, handler, optsOrFn, maybeFn) {
  const fn = typeof optsOrFn === 'function' ? optsOrFn : maybeFn
  const opts = typeof optsOrFn === 'function' ? {} : optsOrFn
  const server = await startServer(handler)
  const store = createMemoryStore()
  const svc = createConnectorsService({
    getStore: store.get,
    setStore: store.set,
    baseUrls: { [id]: server.url },
    googleGmail: id === 'gmail' ? (opts.google === undefined ? fakeGoogle() : opts.google) : null,
    timeoutMs: opts.timeoutMs || 3000,
    now: () => FIXED_NOW,
  })
  if (id !== 'gmail') assert.equal(svc.save(id, opts.fields || fieldsFor(id, server)).ok, true)
  try {
    return await fn({ svc, server, store })
  } finally {
    await server.close()
  }
}

const ok = (text = 'ok') => () => ({ status: 200, text })

function allTags(html) {
  return [...html.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9]*)/g)].map((m) => m[1].toLowerCase())
}

// ---------------------------------------------------------------------------------------------------------
// Slack
// ---------------------------------------------------------------------------------------------------------

test('Slack: send posts the recap blocks to the webhook path', async () => {
  await using('slack', ok(), async ({ svc, server }) => {
    const res = await svc.send('slack', { session: sampleSession() })
    assert.equal(res.ok, true)
    assert.equal(server.requests.length, 1)
    const req = server.requests[0]
    assert.equal(req.method, 'POST')
    assert.equal(req.path, '/services/T01ABCDEF/B01ABCDEF/SLACKSECRETabcdefgh12345678')
    assert.match(req.headers['content-type'], /^application\/json/)
    assert.equal(typeof req.json.text, 'string')
    assert.ok(req.json.text.startsWith('Sales call - '))
    assert.ok(Array.isArray(req.json.blocks))
    assert.ok(req.json.blocks.length >= 2 && req.json.blocks.length <= 50)
    assert.ok(req.json.blocks.every((b) => b.type === 'section' && b.text.type === 'mrkdwn' && b.text.text.length <= 3000))
    const all = req.json.blocks.map((b) => b.text.text).join('\n')
    assert.ok(all.includes('*Summary*'))
    assert.ok(all.includes('• Send the contract to Priya'))
    assert.ok(!req.body.includes('PRIVATE-ASSISTANT-ANSWER'))
    assert.ok(!all.includes('Thanks for joining')) // transcript is off by default
  })
})

test('Slack: the transcript is added only when asked for', async () => {
  await using('slack', ok(), async ({ svc, server }) => {
    await svc.send('slack', { session: sampleSession(), includeTranscript: true })
    const all = server.requests[0].json.blocks.map((b) => b.text.text).join('\n')
    assert.ok(all.includes('Asha: Thanks for joining.'))
    assert.ok(all.includes('Ravi: Happy to be here.'))
  })
})

test('Slack: Hindi title and body arrive intact', async () => {
  await using('slack', ok(), async ({ svc, server }) => {
    const res = await svc.send('slack', { session: HINDI_SESSION(), includeTranscript: true })
    assert.equal(res.ok, true)
    const all = server.requests[0].json.blocks.map((b) => b.text.text).join('\n')
    assert.ok(all.includes('टीम बैठक'))
    assert.ok(all.includes('कीमत पर सहमति बनी।'))
    assert.ok(all.includes('धन्यवाद, आज की बैठक शुरू करते हैं।'))
    assert.ok(server.requests[0].json.text.startsWith('टीम बैठक - '))
  })
})

test('Slack: a huge recap respects 3000 characters per section and 50 blocks', async () => {
  const summary = Array.from({ length: 1200 }, (_, i) => `- ${'point '.repeat(35)}${i}`).join('\n')
  await using('slack', ok(), async ({ svc, server }) => {
    const res = await svc.send('slack', { session: sampleSession({ summary }) })
    assert.equal(res.ok, true)
    const blocks = server.requests[0].json.blocks
    assert.ok(blocks.length <= 50)
    assert.ok(blocks.every((b) => b.text.text.length <= 3000))
  })
})

test('Slack: test() posts a clearly labelled test message', async () => {
  await using('slack', ok(), async ({ svc, server }) => {
    const res = await svc.test('slack')
    assert.equal(res.ok, true)
    assert.equal(typeof res.latencyMs, 'number')
    assert.ok(server.requests[0].json.text.startsWith('Test message from VeilAssist'))
    assert.equal(server.requests[0].json.blocks, undefined)
  })
})

test('Slack: error words map to fixed sentences', async () => {
  const table = [
    [400, 'invalid_payload', 'Slack did not accept this message.'],
    [400, 'no_text', 'Slack did not accept this message.'],
    [403, 'invalid_token', AUTH],
    [403, 'action_prohibited', PERM],
    [404, 'no_service', 'That Slack webhook is no longer active. Create a new one in Slack and save it here.'],
    [404, 'channel_not_found', 'That Slack webhook is no longer active. Create a new one in Slack and save it here.'],
    [410, 'channel_is_archived', 'That Slack webhook is no longer active. Create a new one in Slack and save it here.'],
    [429, 'rate_limited', RATE],
    [500, 'boom', 'The service had a problem on its side. Try again in a minute.'],
  ]
  for (const [status, word, expected] of table) {
    await using('slack', () => ({ status, text: word }), async ({ svc }) => {
      const res = await svc.send('slack', { session: sampleSession() })
      assert.equal(res.ok, false, `${status} ${word}`)
      assert.equal(res.error, expected, `${status} ${word}`)
    })
  }
  await using('slack', ok('something else'), async ({ svc }) => {
    assert.equal((await svc.test('slack')).error, BAD_REPLY)
  })
})

// ---------------------------------------------------------------------------------------------------------
// Notion
// ---------------------------------------------------------------------------------------------------------

function notionHandler(extra = {}) {
  return (rec) => {
    if (rec.method === 'POST' && rec.path === '/v1/pages') return { status: 200, json: OK_NOTION_PAGE }
    if (rec.method === 'PATCH' && rec.path === `/v1/blocks/${OK_NOTION_PAGE.id}/children`) return extra.patch ? extra.patch(rec) : { status: 200, json: { object: 'list', results: [] } }
    if (rec.method === 'GET' && rec.path === `/v1/pages/${SECRETS.notionPageId}`) return extra.get ? extra.get(rec) : { status: 200, json: { object: 'page', id: SECRETS.notionPageId } }
    return { status: 404, json: { object: 'error', code: 'object_not_found' } }
  }
}

test('Notion: send creates a page under the parent with the documented headers and body', async () => {
  await using('notion', notionHandler(), async ({ svc, server }) => {
    const res = await svc.send('notion', { session: sampleSession() })
    assert.equal(res.ok, true)
    assert.equal(res.url, OK_NOTION_PAGE.url)
    assert.equal(server.requests.length, 1)
    const req = server.requests[0]
    assert.equal(req.method, 'POST')
    assert.equal(req.path, '/v1/pages')
    assert.equal(req.headers.authorization, `Bearer ${SECRETS.notionToken}`)
    assert.equal(req.headers['notion-version'], '2022-06-28')
    assert.match(req.headers['content-type'], /^application\/json/)
    assert.deepEqual(req.json.parent, { type: 'page_id', page_id: SECRETS.notionPageId })
    assert.ok(req.json.properties.title.title[0].text.content.startsWith('Sales call - '))
    assert.ok(req.json.children.length >= 3)
    assert.deepEqual(req.json.children.map((b) => b.type).slice(0, 2), ['heading_2', 'bulleted_list_item'])
    assert.ok(!req.body.includes('PRIVATE-ASSISTANT-ANSWER'))
  })
})

test('Notion: more than 100 blocks are appended 100 at a time, in order', async () => {
  const lines = Array.from({ length: 250 }, (_, i) => ({ at: NOON_UTC + i * 1000, speaker: i % 2 ? 'me' : 'other', text: `line ${i}` }))
  await using('notion', notionHandler(), async ({ svc, server }) => {
    const res = await svc.send('notion', { session: sampleSession({ transcriptLines: lines }), includeTranscript: true })
    assert.equal(res.ok, true)
    assert.equal(res.partial, undefined)
    const [create, ...appends] = server.requests
    assert.equal(create.path, '/v1/pages')
    assert.equal(create.json.children.length, 100)
    assert.ok(appends.length >= 2)
    assert.ok(appends.every((r) => r.method === 'PATCH' && r.path === `/v1/blocks/${OK_NOTION_PAGE.id}/children`))
    assert.ok(appends.every((r) => r.json.children.length <= 100 && r.json.children.length > 0))
    assert.ok(appends.every((r) => r.headers['notion-version'] === '2022-06-28' && r.headers.authorization === `Bearer ${SECRETS.notionToken}`))
    const ordered = [create, ...appends].flatMap((r) => r.json.children).map((b) => JSON.stringify(b))
    assert.ok(ordered.join('').indexOf('line 0') < ordered.join('').indexOf('line 249'))
    assert.ok(ordered.length >= 250)
  })
})

test('Notion: a failed append still reports the page that was created', async () => {
  const lines = Array.from({ length: 150 }, (_, i) => ({ at: NOON_UTC, speaker: 'me', text: `line ${i}` }))
  await using('notion', notionHandler({ patch: () => ({ status: 500, text: 'LEAKME' }) }), async ({ svc }) => {
    const res = await svc.send('notion', { session: sampleSession({ transcriptLines: lines }), includeTranscript: true })
    assert.equal(res.ok, true)
    assert.equal(res.partial, true)
    assert.equal(res.url, OK_NOTION_PAGE.url)
    assert.ok(!JSON.stringify(res).includes('LEAKME'))
  })
})

test('Notion: long text is split into 2000 character pieces', async () => {
  await using('notion', notionHandler(), async ({ svc, server }) => {
    await svc.send('notion', { session: sampleSession({ summary: `## Long\n${'x'.repeat(4500)}` }) })
    const para = server.requests[0].json.children[1].paragraph.rich_text
    assert.deepEqual(para.map((p) => p.text.content.length), [2000, 2000, 500])
  })
})

test('Notion: Hindi title and body arrive intact', async () => {
  await using('notion', notionHandler(), async ({ svc, server }) => {
    await svc.send('notion', { session: HINDI_SESSION() })
    const body = server.requests[0].json
    assert.ok(body.properties.title.title[0].text.content.startsWith('टीम बैठक - '))
    assert.ok(JSON.stringify(body.children).includes('कीमत पर सहमति बनी।'))
  })
})

test('Notion: test() reads the parent page and creates nothing', async () => {
  await using('notion', notionHandler(), async ({ svc, server }) => {
    const res = await svc.test('notion')
    assert.equal(res.ok, true)
    assert.equal(server.requests.length, 1)
    assert.equal(server.requests[0].method, 'GET')
    assert.equal(server.requests[0].path, `/v1/pages/${SECRETS.notionPageId}`)
    assert.equal(server.requests[0].headers.authorization, `Bearer ${SECRETS.notionToken}`)
    assert.equal(server.requests[0].headers['notion-version'], '2022-06-28')
  })
  await using('notion', notionHandler({ get: () => ({ status: 200, json: { object: 'page', id: SECRETS.notionPageId, in_trash: true } }) }), async ({ svc }) => {
    assert.match((await svc.test('notion')).error, /^Not found\./)
  })
})

// ---------------------------------------------------------------------------------------------------------
// HubSpot
// ---------------------------------------------------------------------------------------------------------

function hubspotHandler(known = { 'known@x.com': '501', 'second@x.com': '502' }) {
  return (rec) => {
    if (rec.method === 'POST' && rec.path === '/crm/v3/objects/contacts/search') {
      const email = rec.json.filterGroups[0].filters[0].value
      return { status: 200, json: known[email] ? { total: 1, results: [{ id: known[email], properties: { email } }] } : { total: 0, results: [] } }
    }
    if (rec.method === 'POST' && rec.path === '/crm/v3/objects/notes') return { status: 201, json: { id: '9001', properties: {} } }
    if (rec.method === 'GET' && rec.path === '/crm/v3/objects/contacts') return { status: 200, json: { results: [] } }
    return { status: 404, json: { status: 'error' } }
  }
}

test('HubSpot: finds the contact by email, then adds a note associated to it', async () => {
  await using('hubspot', hubspotHandler(), async ({ svc, server }) => {
    const res = await svc.send('hubspot', { session: sampleSession(), recipientEmails: ['Known@X.com'] })
    assert.equal(res.ok, true)
    assert.equal(server.requests.length, 2)
    const [search, note] = server.requests
    assert.equal(search.headers.authorization, `Bearer ${SECRETS.hubspot}`)
    assert.deepEqual(search.json.filterGroups, [{ filters: [{ propertyName: 'email', operator: 'EQ', value: 'known@x.com' }] }])
    assert.equal(search.json.limit, 1)
    assert.equal(note.headers.authorization, `Bearer ${SECRETS.hubspot}`)
    assert.match(note.headers['content-type'], /^application\/json/)
    assert.match(note.json.properties.hs_timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
    assert.equal(note.json.properties.hs_timestamp, new Date(NOON_UTC + 45 * 60000).toISOString().replace('.000Z', 'Z'))
    assert.ok(note.json.properties.hs_note_body.includes('Send the contract to Priya'))
    assert.ok(note.json.properties.hs_note_body.length <= 65536)
    assert.deepEqual(note.json.associations, [{ to: { id: 501 }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 202 }] }])
    assert.deepEqual(res.matched, ['known@x.com'])
  })
})

test('HubSpot: one note per matched contact, and the unmatched emails are reported (no contact is created)', async () => {
  await using('hubspot', hubspotHandler(), async ({ svc, server }) => {
    const res = await svc.send('hubspot', { session: sampleSession(), recipientEmails: ['known@x.com', 'ghost@x.com', 'second@x.com'] })
    assert.equal(res.ok, true)
    const notes = server.requests.filter((r) => r.path === '/crm/v3/objects/notes')
    assert.equal(notes.length, 2)
    assert.deepEqual(notes.map((n) => n.json.associations[0].to.id), [501, 502])
    assert.deepEqual(res.unmatched, ['ghost@x.com'])
    assert.ok(res.detail.includes('ghost@x.com'))
    assert.ok(server.requests.every((r) => !r.path.endsWith('/contacts') || r.method === 'GET'))
    assert.ok(!server.requests.some((r) => r.method === 'POST' && r.path === '/crm/v3/objects/contacts'))
  })
})

test('HubSpot: no matching contact is a clear error and no note is written', async () => {
  await using('hubspot', hubspotHandler(), async ({ svc, server }) => {
    const res = await svc.send('hubspot', { session: sampleSession(), recipientEmails: ['ghost@x.com'] })
    assert.equal(res.ok, false)
    assert.equal(res.error, 'No contact with that email was found.')
    assert.deepEqual(res.unmatched, ['ghost@x.com'])
    assert.ok(!server.requests.some((r) => r.path === '/crm/v3/objects/notes'))
  })
})

test('HubSpot: the note body never passes 65,536 characters and holds only simple tags', async () => {
  const lines = Array.from({ length: 400 }, (_, i) => ({ at: NOON_UTC, speaker: 'me', text: `${'&<>'.repeat(300)} ${i}` }))
  await using('hubspot', hubspotHandler(), async ({ svc, server }) => {
    const res = await svc.send('hubspot', { session: sampleSession({ transcriptLines: lines }), recipientEmails: ['known@x.com'], includeTranscript: true })
    assert.equal(res.ok, true)
    const body = server.requests[1].json.properties.hs_note_body
    assert.ok(body.length <= 65536)
    assert.ok(body.endsWith('(Shortened to fit.)</p>'))
    assert.ok(allTags(body).every((t) => ['h2', 'ul', 'li', 'p', 'strong'].includes(t)))
  })
})

test('HubSpot: test() makes a tiny contacts read', async () => {
  await using('hubspot', hubspotHandler(), async ({ svc, server }) => {
    const res = await svc.test('hubspot')
    assert.equal(res.ok, true)
    assert.equal(server.requests.length, 1)
    assert.equal(server.requests[0].method, 'GET')
    assert.equal(server.requests[0].url, '/crm/v3/objects/contacts?limit=1')
    assert.equal(server.requests[0].headers.authorization, `Bearer ${SECRETS.hubspot}`)
  })
})

test('HubSpot: a recipient is required', async () => {
  await using('hubspot', hubspotHandler(), async ({ svc, server }) => {
    const res = await svc.send('hubspot', { session: sampleSession(), recipientEmails: [] })
    assert.equal(res.error, 'Add at least one email address.')
    assert.equal(server.requests.length, 0)
    assert.equal((await svc.send('hubspot', { session: sampleSession(), recipientEmails: ['not-an-email'] })).error, 'One of the email addresses is not valid.')
    assert.equal(server.requests.length, 0)
  })
})

// ---------------------------------------------------------------------------------------------------------
// Affinity
// ---------------------------------------------------------------------------------------------------------

function affinityHandler() {
  return (rec) => {
    if (rec.method === 'GET' && rec.path === '/auth/whoami') return { status: 200, json: { tenant: { id: 1, name: 'Acme', subdomain: 'acme' }, user: { id: 5, firstName: 'A', lastName: 'B', email: 'ab@acme.com' }, grant: { type: 'api_key' } } }
    if (rec.method === 'GET' && rec.path === '/persons') {
      const term = new URL(rec.url, 'http://x').searchParams.get('term')
      const page = new URL(rec.url, 'http://x').searchParams.get('page_token')
      if (term === 'paged@x.com') {
        if (!page) return { status: 200, json: { persons: [{ id: 1, primary_email: 'other@x.com', emails: ['other@x.com'] }], next_page_token: 'tok2' } }
        return { status: 200, json: { persons: [{ id: 321, primary_email: 'paged@x.com', emails: ['paged@x.com'] }], next_page_token: null } }
      }
      if (term === 'known@x.com') {
        return { status: 200, json: { persons: [{ id: 99, primary_email: 'known@x.com.au', emails: ['known@x.com.au'] }, { id: 123, primary_email: 'Known@X.com', emails: ['known@x.com'] }], next_page_token: null } }
      }
      return { status: 200, json: { persons: [], next_page_token: null } }
    }
    if (rec.method === 'POST' && rec.path === '/notes') return { status: 200, json: { id: 77, content: rec.json.content, type: 2 } }
    return { status: 404, text: 'nope' }
  }
}

test('Affinity: basic auth with an empty username, person search, then a note', async () => {
  await using('affinity', affinityHandler(), async ({ svc, server }) => {
    const res = await svc.send('affinity', { session: sampleSession(), recipientEmails: ['known@x.com'] })
    assert.equal(res.ok, true)
    const expectedAuth = `Basic ${Buffer.from(`:${SECRETS.affinity}`).toString('base64')}`
    const [search, note] = server.requests
    assert.equal(search.method, 'GET')
    assert.equal(search.path, '/persons')
    assert.equal(new URL(search.url, 'http://x').searchParams.get('term'), 'known@x.com')
    assert.equal(search.headers.authorization, expectedAuth)
    assert.equal(note.method, 'POST')
    assert.equal(note.path, '/notes')
    assert.equal(note.headers.authorization, expectedAuth)
    assert.deepEqual(note.json.person_ids, [123]) // exact email match only, not the look-alike
    assert.equal(note.json.type, 2) // HTML note
    assert.ok(note.json.content.includes('Send the contract to Priya'))
    assert.ok(allTags(note.json.content).every((t) => ['p', 'strong', 'ul', 'li'].includes(t)))
    assert.ok(!note.json.content.includes('<h2'))
  })
})

test('Affinity: finds the person on a later result page', async () => {
  await using('affinity', affinityHandler(), async ({ svc, server }) => {
    const res = await svc.send('affinity', { session: sampleSession(), recipientEmails: ['paged@x.com'] })
    assert.equal(res.ok, true)
    const searches = server.requests.filter((r) => r.path === '/persons')
    assert.equal(searches.length, 2)
    assert.equal(new URL(searches[1].url, 'http://x').searchParams.get('page_token'), 'tok2')
    assert.deepEqual(server.requests.find((r) => r.path === '/notes').json.person_ids, [321])
  })
})

test('Affinity: person not found is a clear error and nothing is written', async () => {
  await using('affinity', affinityHandler(), async ({ svc, server }) => {
    const res = await svc.send('affinity', { session: sampleSession(), recipientEmails: ['ghost@x.com'] })
    assert.equal(res.ok, false)
    assert.equal(res.error, 'No contact with that email was found.')
    assert.ok(!server.requests.some((r) => r.method === 'POST'))
    const partial = await svc.send('affinity', { session: sampleSession(), recipientEmails: ['ghost@x.com', 'known@x.com'] })
    assert.equal(partial.ok, true)
    assert.deepEqual(partial.unmatched, ['ghost@x.com'])
  })
})

test('Affinity: test() asks whoami', async () => {
  await using('affinity', affinityHandler(), async ({ svc, server }) => {
    const res = await svc.test('affinity')
    assert.equal(res.ok, true)
    assert.ok(res.detail.includes('ab@acme.com'))
    assert.equal(server.requests[0].path, '/auth/whoami')
    assert.equal(server.requests[0].method, 'GET')
  })
})

test('Affinity: Hindi content arrives intact', async () => {
  await using('affinity', affinityHandler(), async ({ svc, server }) => {
    await svc.send('affinity', { session: HINDI_SESSION(), recipientEmails: ['known@x.com'] })
    const note = server.requests.find((r) => r.path === '/notes')
    assert.ok(note.json.content.includes('टीम बैठक'))
    assert.ok(note.json.content.includes('कीमत पर सहमति बनी।'))
  })
})

// ---------------------------------------------------------------------------------------------------------
// Webhook
// ---------------------------------------------------------------------------------------------------------

function verifySignature(secret, headers, rawBody) {
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(`${headers['x-veilassist-timestamp']}.${rawBody}`).digest('hex')}`
  const given = String(headers['x-veilassist-signature'] || '')
  return given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))
}

test('Webhook: posts the documented JSON with a verifiable HMAC signature', async () => {
  await using('webhook', ok('accepted'), async ({ svc, server }) => {
    const res = await svc.send('webhook', { session: sampleSession() })
    assert.equal(res.ok, true)
    const req = server.requests[0]
    assert.equal(req.method, 'POST')
    assert.equal(req.path, '/hook')
    assert.equal(req.headers['user-agent'], 'VeilAssist-Connector/1')
    assert.match(req.headers['content-type'], /^application\/json/)
    assert.equal(req.headers['x-veilassist-timestamp'], String(Math.floor(FIXED_NOW / 1000)))
    assert.deepEqual(Object.keys(req.json), ['event', 'app', 'version', 'title', 'startedAt', 'endedAt', 'durationMinutes', 'summaryMarkdown', 'actionItems'])
    assert.equal(req.json.event, 'meeting.recap')
    assert.equal(req.json.app, 'VeilAssist')
    assert.equal(req.json.version, 1)
    assert.equal(req.json.durationMinutes, 45)
    assert.deepEqual(req.json.actionItems, ['Send the contract to Priya', 'Book the kickoff call'])
    assert.equal(req.json.transcript, undefined)
    assert.ok(verifySignature(SECRETS.webhookSecret, req.headers, req.body))
    assert.ok(!verifySignature(SECRETS.webhookSecret, req.headers, `${req.body} `)) // a changed body fails
    assert.ok(!verifySignature('another-secret', req.headers, req.body))
    assert.ok(!req.body.includes('PRIVATE-ASSISTANT-ANSWER'))
  })
})

test('Webhook: transcript only when asked; no signature header without a secret', async () => {
  const server = await startServer(ok('{}'))
  try {
    const store = createMemoryStore()
    const svc = createConnectorsService({ getStore: store.get, setStore: store.set, now: () => FIXED_NOW })
    assert.equal(svc.save('webhook', { url: `${server.url}/h` }).ok, true)
    const res = await svc.send('webhook', { session: sampleSession(), includeTranscript: true })
    assert.equal(res.ok, true)
    const req = server.requests[0]
    assert.equal(req.headers['x-veilassist-signature'], undefined)
    assert.ok(req.headers['x-veilassist-timestamp'])
    assert.ok(req.json.transcript.includes('Asha: Thanks for joining.'))
  } finally {
    await server.close()
  }
})

test('Webhook: Hindi payload round-trips as UTF-8 JSON', async () => {
  await using('webhook', ok('accepted'), async ({ svc, server }) => {
    await svc.send('webhook', { session: HINDI_SESSION(), includeTranscript: true })
    const body = server.requests[0].json
    assert.ok(body.title.startsWith('टीम बैठक - '))
    assert.ok(body.summaryMarkdown.includes('कीमत पर सहमति बनी।'))
    assert.deepEqual(body.actionItems, ['प्रिया को अनुबंध भेजें'])
    assert.ok(body.transcript.includes('धन्यवाद'))
  })
})

test('Webhook: test() posts a test event and any 2xx counts', async () => {
  await using('webhook', () => ({ status: 204 }), async ({ svc, server }) => {
    const res = await svc.test('webhook')
    assert.equal(res.ok, true)
    assert.equal(server.requests[0].json.event, 'test')
    assert.ok(verifySignature(SECRETS.webhookSecret, server.requests[0].headers, server.requests[0].body))
  })
})

// ---------------------------------------------------------------------------------------------------------
// Gmail
// ---------------------------------------------------------------------------------------------------------

function decodeEncodedWords(value) {
  return value
    .replace(/\r\n[ \t]+/g, ' ')
    .split(' ')
    .map((word) => {
      const m = word.match(/^=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=$/)
      assert.ok(m, `not an encoded word: ${word}`)
      assert.ok(word.length <= 75, `encoded word too long: ${word.length}`)
      return Buffer.from(m[1], 'base64')
    })
    .reduce((all, buf) => Buffer.concat([all, buf]), Buffer.alloc(0))
    .toString('utf8')
}

/** The unfolded value of one header: continuation lines (CRLF + space) are joined with a single space. */
function headerOf(head, name) {
  const line = head
    .replace(/\r\n[ \t]+/g, ' ')
    .split('\r\n')
    .find((l) => l.startsWith(`${name}: `))
  return line ? line.slice(name.length + 2) : null
}

function parseMime(raw) {
  const mime = Buffer.from(raw, 'base64url').toString('utf8')
  const [head, ...rest] = mime.split('\r\n\r\n')
  const body = rest.join('\r\n\r\n')
  const headerText = head.replace(/\r\n[ \t]+/g, (m) => m) // keep folds for the subject decoder
  const boundary = head.match(/boundary="([^"]+)"/)[1]
  const parts = body
    .split(`--${boundary}`)
    .slice(1)
    .filter((p) => !p.startsWith('--'))
    .map((p) => {
      const [ph, ...pb] = p.replace(/^\r\n/, '').split('\r\n\r\n')
      return { headers: ph, text: Buffer.from(pb.join('\r\n\r\n').replace(/\s+/g, ''), 'base64').toString('utf8') }
    })
  return { mime, head: headerText, boundary, parts }
}

function gmailHandler() {
  return (rec) => {
    if (rec.method === 'POST' && rec.path === '/gmail/v1/users/me/drafts') return { status: 200, json: { id: 'r-123', message: { id: 'm1', threadId: 't1' } } }
    if (rec.method === 'GET' && rec.path === '/gmail/v1/users/me/profile') return { status: 200, json: { emailAddress: 'me@gmail.com', messagesTotal: 5, threadsTotal: 3, historyId: '1' } }
    return { status: 404, text: 'nope' }
  }
}

test('Gmail: creates a draft (never sends) with a valid multipart/alternative message', async () => {
  await using('gmail', gmailHandler(), async ({ svc, server }) => {
    const res = await svc.send('gmail', { session: sampleSession(), recipientEmails: ['Priya@Example.com', 'dev@example.org'] })
    assert.equal(res.ok, true)
    assert.equal(res.url, 'https://mail.google.com/mail/u/0/#drafts')
    assert.equal(server.requests.length, 1)
    const req = server.requests[0]
    assert.equal(req.method, 'POST')
    assert.equal(req.path, '/gmail/v1/users/me/drafts')
    assert.equal(req.headers.authorization, `Bearer ${SECRETS.google}`)
    assert.deepEqual(Object.keys(req.json), ['message'])
    assert.deepEqual(Object.keys(req.json.message), ['raw'])
    assert.match(req.json.message.raw, /^[A-Za-z0-9_-]+$/) // base64url alphabet only
    const mime = parseMime(req.json.message.raw)
    assert.match(mime.head, /^MIME-Version: 1\.0/m)
    assert.match(mime.head, /^Content-Type: multipart\/alternative; boundary=/m)
    assert.equal(headerOf(mime.head, 'To'), 'priya@example.com, dev@example.org')
    assert.equal(decodeEncodedWords(headerOf(mime.head, 'Subject')), `Sales call - ${new Date(NOON_UTC).getFullYear()}-${String(new Date(NOON_UTC).getMonth() + 1).padStart(2, '0')}-${String(new Date(NOON_UTC).getDate()).padStart(2, '0')}`)
    assert.equal(mime.parts.length, 2)
    assert.match(mime.parts[0].headers, /Content-Type: text\/plain; charset="UTF-8"/)
    assert.match(mime.parts[1].headers, /Content-Type: text\/html; charset="UTF-8"/)
    assert.ok(mime.parts[0].text.includes('- Send the contract to Priya'))
    assert.ok(mime.parts[1].text.includes('<h2>Action items</h2>'))
    assert.ok(allTags(mime.parts[1].text).every((t) => ['h2', 'ul', 'li', 'p', 'strong'].includes(t)))
    assert.ok(!mime.mime.includes('PRIVATE-ASSISTANT-ANSWER'))
    assert.ok(!mime.parts[0].text.includes('Thanks for joining'))
  })
})

test('Gmail: Hindi subject and body survive the base64url / MIME round trip', async () => {
  await using('gmail', gmailHandler(), async ({ svc, server }) => {
    const res = await svc.send('gmail', { session: HINDI_SESSION(), includeTranscript: true })
    assert.equal(res.ok, true)
    const mime = parseMime(server.requests[0].json.message.raw)
    assert.ok(!/^To:/m.test(mime.head)) // no recipients given: the draft has an empty To
    const subject = decodeEncodedWords(headerOf(mime.head, 'Subject'))
    assert.ok(subject.startsWith('टीम बैठक - '))
    assert.ok(mime.parts[0].text.includes('कीमत पर सहमति बनी।'))
    assert.ok(mime.parts[0].text.includes('धन्यवाद, आज की बैठक शुरू करते हैं।'))
    assert.ok(mime.parts[1].text.includes('<li>प्रिया को अनुबंध भेजें</li>'))
  })
})

test('Gmail: a long non-ASCII subject is split into encoded words of at most 75 characters', () => {
  const subject = 'बैठक का सारांश '.repeat(12).trim()
  const raw = buildMime({ subject, to: ['a@b.co'], text: 'hi', html: '<p>hi</p>', boundary: 'b1' })
  const head = raw.split('\r\n\r\n')[0]
  assert.equal(decodeEncodedWords(headerOf(head, 'Subject')), subject)
  assert.ok(raw.endsWith('--b1--\r\n'))
})

test('Gmail: addresses and subject cannot inject headers', () => {
  const raw = buildMime({ subject: 'Hello\r\nBcc: evil@x.com', to: ['a@b.co\r\nBcc: evil@x.com', 'ok@b.co'], text: 't', html: 'h', boundary: 'b2' })
  const head = raw.split('\r\n\r\n')[0]
  assert.ok(!/^Bcc:/im.test(head))
  assert.ok(!head.includes('evil@x.com\r\n'))
  assert.equal(head.split('\r\n').filter((l) => /^[A-Za-z-]+:/.test(l)).length, 4) // MIME-Version, To, Subject, Content-Type
})

test('Gmail: addresses with line breaks are refused before any request', async () => {
  await using('gmail', gmailHandler(), async ({ svc, server }) => {
    const res = await svc.send('gmail', { session: sampleSession(), recipientEmails: ['a@b.co\r\nBcc: evil@x.com'] })
    assert.equal(res.ok, false)
    assert.equal(res.error, 'One of the email addresses is not valid.')
    assert.equal(server.requests.length, 0)
  })
})

test('Gmail: test() reads the profile; connection is required', async () => {
  await using('gmail', gmailHandler(), async ({ svc, server }) => {
    const res = await svc.test('gmail')
    assert.equal(res.ok, true)
    assert.equal(res.detail, 'Connected as me@gmail.com.')
    assert.equal(server.requests[0].method, 'GET')
    assert.equal(server.requests[0].path, '/gmail/v1/users/me/profile')
    assert.equal(server.requests[0].headers.authorization, `Bearer ${SECRETS.google}`)
  })
  for (const google of [null, fakeGoogle({ connected: false })]) {
    await using('gmail', gmailHandler(), { google }, async ({ svc, server }) => {
      assert.equal((await svc.test('gmail')).error, GOOGLE_FIRST)
      assert.equal((await svc.send('gmail', { session: sampleSession() })).error, GOOGLE_FIRST)
      assert.equal(server.requests.length, 0)
    })
  }
})

test('Gmail: a failing token provider gives the friendly message, never its own text', async () => {
  const google = { isConnected: () => true, getAccessToken: async () => { throw new Error('refresh failed for secret-refresh-token-123') }, getEmail: () => 'me@gmail.com' }
  await using('gmail', gmailHandler(), { google }, async ({ svc, server }) => {
    const res = await svc.send('gmail', { session: sampleSession() })
    assert.equal(res.error, GOOGLE_FIRST)
    assert.ok(!JSON.stringify(res).includes('secret-refresh-token'))
    assert.equal(server.requests.length, 0)
  })
})

// ---------------------------------------------------------------------------------------------------------
// error categories, for every provider
// ---------------------------------------------------------------------------------------------------------

const SERVER_ERR = 'The service had a problem on its side. Try again in a minute.'

const SCENARIOS = {
  slack: { send: (svc) => svc.send('slack', { session: sampleSession() }), test: (svc) => svc.test('slack'), expect: { 401: AUTH, 403: PERM, 404: 'That Slack webhook is no longer active. Create a new one in Slack and save it here.', 429: RATE, 500: SERVER_ERR } },
  notion: { send: (svc) => svc.send('notion', { session: sampleSession() }), test: (svc) => svc.test('notion'), expect: { 401: AUTH, 403: PERM, 404: 'Not found. Check the page, and make sure it is shared with your Notion integration.', 429: RATE, 500: SERVER_ERR } },
  hubspot: { send: (svc) => svc.send('hubspot', { session: sampleSession(), recipientEmails: ['known@x.com'] }), test: (svc) => svc.test('hubspot'), expect: { 401: AUTH, 403: PERM, 404: NOT_FOUND, 429: RATE, 500: SERVER_ERR } },
  affinity: { send: (svc) => svc.send('affinity', { session: sampleSession(), recipientEmails: ['known@x.com'] }), test: (svc) => svc.test('affinity'), expect: { 401: AUTH, 403: PERM, 404: NOT_FOUND, 429: RATE, 500: SERVER_ERR } },
  webhook: { send: (svc) => svc.send('webhook', { session: sampleSession() }), test: (svc) => svc.test('webhook'), expect: { 401: 'The receiver rejected the message. Check the URL and your signing secret.', 403: 'The receiver rejected the message. Check the URL and your signing secret.', 404: 'The webhook address was not found. Check the URL.', 429: RATE, 500: SERVER_ERR } },
  gmail: { send: (svc) => svc.send('gmail', { session: sampleSession() }), test: (svc) => svc.test('gmail'), expect: { 401: GOOGLE_FIRST, 403: 'Google has not allowed drafts yet. Reconnect Google and allow Gmail drafts.', 404: NOT_FOUND, 429: RATE, 500: SERVER_ERR } },
}

function leakyBody(status) {
  return { status, text: JSON.stringify({ message: `LEAKME ${Object.values(SECRETS).join(' ')}`, code: 'LEAKME' }) }
}

test('every provider: 401, 403, 404, 429 and 500 become fixed sentences that leak nothing', async () => {
  for (const [id, scenario] of Object.entries(SCENARIOS)) {
    for (const [status, expected] of Object.entries(scenario.expect)) {
      for (const action of ['send', 'test']) {
        await using(id, () => leakyBody(Number(status)), async ({ svc, store }) => {
          const res = await scenario[action](svc)
          const label = `${id} ${action} ${status}`
          assert.equal(res.ok, false, label)
          assert.equal(res.error, expected, label)
          const dump = JSON.stringify([res, svc.getStatus(), store.data.connectorStatus])
          assert.ok(!dump.includes('LEAKME'), label)
          for (const secret of Object.values(SECRETS)) assert.ok(!dump.includes(secret), `${label} leaked ${secret.slice(0, 8)}`)
        })
      }
    }
  }
})

test('every provider: malformed or wrong-shaped replies are an unexpected reply', async () => {
  for (const id of ['notion', 'hubspot', 'affinity', 'gmail']) {
    for (const action of ['send', 'test']) {
      await using(id, () => ({ status: 200, text: '<<<not json LEAKME' }), async ({ svc }) => {
        const res = await SCENARIOS[id][action](svc)
        assert.equal(res.ok, false, `${id} ${action}`)
        assert.equal(res.error, BAD_REPLY, `${id} ${action}`)
      })
    }
  }
  for (const id of ['notion', 'hubspot', 'affinity', 'gmail']) {
    await using(id, () => ({ status: 200, json: ['not', 'an', 'object'] }), async ({ svc }) => {
      assert.equal((await SCENARIOS[id].test(svc)).error, BAD_REPLY, id)
    })
  }
})

test('every provider: a 3xx reply is an error and the redirect target is never contacted', async () => {
  for (const id of Object.keys(SCENARIOS)) {
    for (const status of [301, 302, 307, 308]) {
      const target = await startServer(() => ({ status: 200, text: 'ok' }))
      try {
        await using(id, () => ({ status, headers: { Location: `${target.url}/stolen` }, text: 'moved' }), async ({ svc }) => {
          const res = await SCENARIOS[id].send(svc)
          assert.equal(res.ok, false, `${id} ${status}`)
          assert.equal(res.error, BAD_REPLY, `${id} ${status}`)
        })
        assert.equal(target.requests.length, 0, `${id} ${status} followed a redirect`)
      } finally {
        await target.close()
      }
    }
  }
})

test('every provider: a server that never answers ends in a timeout, not a hang', async () => {
  for (const id of Object.keys(SCENARIOS)) {
    const started = Date.now()
    await using(id, () => ({ hang: true }), { timeoutMs: 150 }, async ({ svc }) => {
      const res = await SCENARIOS[id].send(svc)
      assert.equal(res.ok, false, id)
      assert.equal(res.error, 'The service took too long to answer. Try again.', id)
    })
    assert.ok(Date.now() - started < 2500, `${id} took too long`)
  }
})

test('a reply that stalls halfway through its body also times out', async () => {
  await using('notion', () => ({ status: 200, json: OK_NOTION_PAGE, stall: true }), { timeoutMs: 150 }, async ({ svc }) => {
    const res = await svc.test('notion')
    assert.equal(res.ok, false)
    assert.equal(res.error, 'The service took too long to answer. Try again.')
  })
})

test('every provider: an unreachable service says so', async () => {
  for (const id of Object.keys(SCENARIOS)) {
    const server = await startServer(() => ({ status: 200, text: 'ok' }))
    const store = createMemoryStore()
    const svc = createConnectorsService({ getStore: store.get, setStore: store.set, baseUrls: { [id]: server.url }, googleGmail: id === 'gmail' ? fakeGoogle() : null, timeoutMs: 1000 })
    if (id !== 'gmail') assert.equal(svc.save(id, fieldsFor(id, server)).ok, true)
    await server.close() // nothing listens on that port any more
    const res = await SCENARIOS[id].send(svc)
    assert.equal(res.ok, false, id)
    assert.equal(res.error, 'Could not reach the service. Check your connection.', id)
  }
})
