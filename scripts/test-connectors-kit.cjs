// Copyright (c) 2026 VeilAssist. All rights reserved.
// Shared helpers for the connector tests: a recording local HTTP server that stands in for a remote service, an
// in-memory settings store, a sample saved session and a service factory. Contains no tests of its own.
const http = require('node:http')

/**
 * Start a local server. `handler(rec)` returns { status, json?, text?, headers?, hang?, destroy? }.
 * Every request is recorded in `requests` as { method, url, path, headers, body, json }.
 */
async function startServer(handler) {
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      let json = null
      try {
        json = body ? JSON.parse(body) : null
      } catch {
        json = null
      }
      const rec = { method: req.method, url: req.url, path: req.url.split('?')[0], headers: req.headers, body, json }
      requests.push(rec)
      let out
      try {
        out = handler(rec, requests) || { status: 404, text: 'not found' }
      } catch {
        out = { status: 500, text: 'handler failed' }
      }
      if (out.hang) return // never answer: used for timeout tests
      if (out.destroy) return req.socket.destroy()
      const payload = out.json !== undefined ? JSON.stringify(out.json) : out.text !== undefined ? String(out.text) : ''
      const headers = { ...(out.headers || {}) }
      if (out.json !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json'
      res.writeHead(out.status || 200, headers)
      if (out.stall) {
        res.write(payload.slice(0, 1)) // send headers and a byte, then go quiet
        return
      }
      res.end(payload)
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}`,
    host: `127.0.0.1:${port}`,
    port,
    requests,
    async close() {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

function createMemoryStore(initial = {}) {
  const data = { ...initial }
  return {
    data,
    get: (key) => data[key],
    set: (key, value) => {
      data[key] = value
    },
  }
}

const NOON_UTC = Date.UTC(2026, 10, 25, 12, 0, 0)

function sampleSession(extra = {}) {
  return {
    id: 'sess-1',
    startedAt: NOON_UTC,
    endedAt: NOON_UTC + 45 * 60000,
    durationMs: 45 * 60000,
    modeName: 'Sales call',
    summary: [
      '## Summary',
      '- Pricing was agreed for the pilot.',
      '',
      '## Action items',
      '- Send the contract to Priya',
      '- Book the kickoff call',
    ].join('\n'),
    summarySource: 'llm',
    transcriptLines: [
      { at: NOON_UTC, speaker: 'me', text: 'Thanks for joining.' },
      { at: NOON_UTC + 60000, speaker: 'other', text: 'Happy to be here.' },
    ],
    speakerLabels: { me: 'Asha', other: 'Ravi' },
    exchanges: [{ at: NOON_UTC, question: 'PRIVATE-QUESTION', answer: 'PRIVATE-ASSISTANT-ANSWER' }],
    ...extra,
  }
}

const HINDI_SESSION = () =>
  sampleSession({
    modeName: 'टीम बैठक',
    summary: '## सारांश\n- कीमत पर सहमति बनी।\n\n## Action items\n- प्रिया को अनुबंध भेजें',
    transcriptLines: [{ at: NOON_UTC, speaker: 'me', text: 'धन्यवाद, आज की बैठक शुरू करते हैं।' }],
  })

const SECRETS = {
  slack: 'https://hooks.slack.com/services/T01ABCDEF/B01ABCDEF/SLACKSECRETabcdefgh12345678',
  notionToken: 'ntn_NOTIONSECRETtokenvalue0123456789abcdefghij',
  notionPage: 'https://www.notion.so/Recaps-1429989fe8ac4effbc8f57f56486db54',
  notionPageId: '1429989fe8ac4effbc8f57f56486db54',
  hubspot: 'pat-na1-TESTONLY0-TEST-TEST-TEST-TESTONLY00000',
  affinity: 'AFFINITYSECRETkey0123456789',
  webhookSecret: 'WEBHOOKSIGNINGSECRET-xyz',
  google: 'ya29.GOOGLEACCESSTOKENsecret',
}

function fakeGoogle({ connected = true, email = 'me@gmail.com', token = SECRETS.google } = {}) {
  return {
    isConnected: () => connected,
    getAccessToken: async () => token,
    getEmail: () => email,
  }
}

module.exports = { startServer, createMemoryStore, sampleSession, HINDI_SESSION, SECRETS, fakeGoogle, NOON_UTC }
