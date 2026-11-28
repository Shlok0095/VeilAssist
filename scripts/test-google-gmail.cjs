// Copyright (c) 2026 VeilAssist. All rights reserved.
// Gmail sign-in (lib/googleGmail.js): the full loopback + PKCE flow against a fake Google, token refresh, revoke,
// failure paths, and the guarantee that secrets never appear in an error.
//
//   node --test scripts/test-google-gmail.cjs

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const http = require('node:http')

for (const k of ['VEILASSIST_GOOGLE_CAL_CLIENT_ID', 'VeilAssist_GOOGLE_CAL_CLIENT_ID', 'VEILASSIST_GOOGLE_CAL_CLIENT_SECRET', 'VeilAssist_GOOGLE_CAL_CLIENT_SECRET']) delete process.env[k]

const { createGoogleGmail, GmailAuthError, GMAIL_STORE_KEYS, GMAIL_SECRET_KEYS, SCOPE_GMAIL_COMPOSE, CALLBACK_PATH } = require('../lib/googleGmail.js')

const CLIENT_SECRET = 'client-secret-value-xyz'

function makeStore(initial = {}) {
  const m = new Map(Object.entries({ googleCalendarClientId: 'client-id.apps.googleusercontent.com', googleCalendarClientSecret: CLIENT_SECRET, ...initial }))
  return { m, get: (k) => m.get(k), set: (k, v) => m.set(k, v) }
}

/** A fake Google: token / userinfo / revoke. Records every request. */
function makeFakeGoogle(opts = {}) {
  const calls = []
  let authChallenge = ''
  const fetchImpl = async (url, init = {}) => {
    const u = String(url)
    const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : null
    calls.push({ url: u, init, body })
    const reply = (status, json) => ({ ok: status >= 200 && status < 300, status, json: async () => json })
    if (u.includes('oauth2.googleapis.com/token')) {
      if (opts.tokenFail) return reply(400, { error: opts.tokenFail })
      if (body.grant_type === 'authorization_code') {
        const challenge = crypto.createHash('sha256').update(body.code_verifier || '').digest('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
        if (challenge !== authChallenge) return reply(400, { error: 'invalid_grant' })
        return reply(200, { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600 })
      }
      if (body.grant_type === 'refresh_token') return reply(200, { access_token: 'access-2', expires_in: 3600 })
    }
    if (u.includes('/userinfo')) return reply(200, { email: 'me@example.com' })
    if (u.includes('/revoke')) {
      if (opts.revokeThrows) throw new Error('offline')
      return reply(200, {})
    }
    return reply(404, {})
  }
  return { fetchImpl, calls, setChallenge: (c) => { authChallenge = c } }
}

/** openExternal stand-in: plays the browser, hitting the loopback callback. */
function browser(google, behaviour = {}) {
  return async (authUrl) => {
    const u = new URL(authUrl)
    google.setChallenge(u.searchParams.get('code_challenge'))
    browser.last = u
    if (behaviour.hang) return
    const redirect = u.searchParams.get('redirect_uri')
    const state = behaviour.state ?? u.searchParams.get('state')
    const q = behaviour.error ? `error=${behaviour.error}&state=${state}` : `code=auth-code&state=${state}`
    setTimeout(() => http.get(`${redirect}?${q}`, (r) => r.resume()).on('error', () => {}), 5)
  }
}

function make(store, google, behaviour, extra = {}) {
  return createGoogleGmail({ storeGet: store.get, storeSet: store.set, fetchImpl: google.fetchImpl, openExternal: browser(google, behaviour), ...extra })
}

test('store keys: four keys, the two tokens are secrets', () => {
  assert.equal(GMAIL_STORE_KEYS.length, 4)
  assert.deepEqual([...GMAIL_SECRET_KEYS].sort(), ['googleGmailAccessToken', 'googleGmailRefreshToken'])
})

test('status: needs the Google client first, then connected only with a refresh token', () => {
  const none = makeStore({ googleCalendarClientId: '', googleCalendarClientSecret: '' })
  const g = makeFakeGoogle()
  assert.deepEqual(make(none, g).getStatus(), { connected: false, connectedEmail: '', oauthReady: false, usingEmbeddedOAuth: false })
  const ready = makeStore()
  assert.equal(make(ready, g).getStatus().oauthReady, true)
  assert.equal(make(ready, g).getStatus().connected, false)
  ready.set('googleGmailRefreshToken', 'r')
  ready.set('googleGmailConnectedEmail', 'me@example.com')
  assert.deepEqual(make(ready, g).getStatus(), { connected: true, connectedEmail: 'me@example.com', oauthReady: true, usingEmbeddedOAuth: false })
})

test('connect: asks only for gmail.compose + email, uses PKCE S256, stores tokens and the email', async () => {
  const store = makeStore()
  const g = makeFakeGoogle()
  const gm = make(store, g)
  const out = await gm.connect()
  assert.deepEqual(out, { connected: true, connectedEmail: 'me@example.com' })
  const u = browser.last
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
  assert.equal(u.searchParams.get('scope'), `${SCOPE_GMAIL_COMPOSE} https://www.googleapis.com/auth/userinfo.email`)
  assert.ok(!u.searchParams.get('scope').includes('gmail.send') && !u.searchParams.get('scope').includes('mail.google.com'), 'never asks to send or read mail')
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(u.searchParams.get('access_type'), 'offline')
  assert.match(u.searchParams.get('redirect_uri'), new RegExp(`^http://127\\.0\\.0\\.1:\\d+${CALLBACK_PATH}$`))
  const exchange = g.calls.find((c) => c.body && c.body.grant_type === 'authorization_code')
  assert.equal(exchange.body.code, 'auth-code')
  assert.ok(exchange.body.code_verifier.length >= 43, 'PKCE verifier sent')
  assert.equal(store.get('googleGmailAccessToken'), 'access-1')
  assert.equal(store.get('googleGmailRefreshToken'), 'refresh-1')
  assert.ok(store.get('googleGmailTokenExpiry') > Date.now())
  assert.equal(store.get('googleGmailConnectedEmail'), 'me@example.com')
  assert.equal(gm.getStatus().connected, true)
  // Calendar tokens are never touched
  assert.equal(store.get('googleCalendarRefreshToken'), undefined)
})

test('connect: a wrong state is rejected (CSRF) and nothing is stored', async () => {
  const store = makeStore()
  const g = makeFakeGoogle()
  await assert.rejects(make(store, g, { state: 'forged' }).connect(), (e) => e instanceof GmailAuthError && e.code === 'invalid')
  assert.equal(store.get('googleGmailRefreshToken'), undefined)
  assert.equal(g.calls.filter((c) => c.url.includes('/token')).length, 0, 'no token request was made')
})

test('connect: cancelled in the browser gives a friendly message (blocked account when using a personal client)', async () => {
  const store = makeStore()
  const g = makeFakeGoogle()
  await assert.rejects(make(store, g, { error: 'access_denied' }).connect(), (e) => e.code === 'blocked' && /test user/i.test(e.message))
})

test('connect: no client credentials, a second click while signing in, cancel, and timeout', async () => {
  const g = makeFakeGoogle()
  await assert.rejects(make(makeStore({ googleCalendarClientId: '', googleCalendarClientSecret: '' }), g).connect(), (e) => e.code === 'noClient')

  const store = makeStore()
  const gm = make(store, g, { hang: true })
  const first = gm.connect()
  await new Promise((r) => setTimeout(r, 30))
  await assert.rejects(gm.connect(), (e) => e.code === 'inProgress')
  assert.deepEqual(gm.cancel(), { cancelled: true })
  await assert.rejects(first, (e) => e.code === 'cancelled')
  assert.deepEqual(gm.cancel(), { cancelled: false })

  await assert.rejects(make(store, g, { hang: true }, { oauthTimeoutMs: 60 }).connect(), (e) => e.code === 'timeout')
})

test('connect: if Google refuses the code exchange, the error is friendly and no token is stored', async () => {
  const store = makeStore()
  const g = makeFakeGoogle({ tokenFail: 'invalid_client' })
  await assert.rejects(make(store, g).connect(), (e) => e.code === 'rejected')
  assert.equal(store.get('googleGmailAccessToken'), undefined)
})

test('getAccessToken: reuses a valid token, refreshes an expired one, forgets a revoked grant', async () => {
  const g = makeFakeGoogle()
  const store = makeStore({ googleGmailRefreshToken: 'refresh-1', googleGmailAccessToken: 'still-good', googleGmailTokenExpiry: Date.now() + 10 * 60 * 1000 })
  assert.equal(await make(store, g).getAccessToken(), 'still-good')
  assert.equal(g.calls.length, 0, 'no network when the token is valid')

  store.set('googleGmailTokenExpiry', Date.now() - 1000)
  assert.equal(await make(store, g).getAccessToken(), 'access-2')
  assert.equal(store.get('googleGmailAccessToken'), 'access-2')
  assert.ok(store.get('googleGmailTokenExpiry') > Date.now())

  const revoked = makeFakeGoogle({ tokenFail: 'invalid_grant' })
  store.set('googleGmailTokenExpiry', 0)
  await assert.rejects(make(store, revoked).getAccessToken(), (e) => e.code === 'expired')
  assert.equal(store.get('googleGmailRefreshToken'), '', 'a revoked grant is forgotten, so Settings shows not connected')

  await assert.rejects(make(makeStore(), g).getAccessToken(), (e) => e.code === 'notConnected')
})

test('disconnect: clears every token locally and asks Google to revoke, even when offline', async () => {
  const store = makeStore({ googleGmailRefreshToken: 'refresh-1', googleGmailAccessToken: 'a', googleGmailTokenExpiry: 5, googleGmailConnectedEmail: 'me@example.com' })
  const g = makeFakeGoogle()
  assert.deepEqual(await make(store, g).disconnect(), { ok: true })
  for (const k of GMAIL_STORE_KEYS) assert.ok(!store.get(k), `${k} cleared`)
  const revoke = g.calls.find((c) => c.url.includes('/revoke'))
  assert.equal(revoke.body.token, 'refresh-1')

  const offline = makeFakeGoogle({ revokeThrows: true })
  store.set('googleGmailRefreshToken', 'again')
  assert.deepEqual(await make(store, offline).disconnect(), { ok: true })
  assert.ok(!store.get('googleGmailRefreshToken'))
})

test('the bridge the connectors use: isConnected, getEmail, getAccessToken', async () => {
  const store = makeStore({ googleGmailRefreshToken: 'r', googleGmailAccessToken: 'tok', googleGmailTokenExpiry: Date.now() + 3600e3, googleGmailConnectedEmail: 'me@example.com' })
  const { bridge } = make(store, makeFakeGoogle())
  assert.equal(bridge.isConnected(), true)
  assert.equal(bridge.getEmail(), 'me@example.com')
  assert.equal(await bridge.getAccessToken(), 'tok')
  const empty = make(makeStore(), makeFakeGoogle()).bridge
  assert.equal(empty.isConnected(), false)
  assert.equal(empty.getEmail(), null)
})

test('no error text, from any path, contains a token or the client secret', async () => {
  const store = makeStore({ googleGmailRefreshToken: 'refresh-SECRET', googleGmailAccessToken: 'access-SECRET', googleGmailTokenExpiry: 0 })
  const messages = []
  for (const fail of ['invalid_grant', 'invalid_client', 'server_error']) {
    try {
      await make(store, makeFakeGoogle({ tokenFail: fail })).getAccessToken()
    } catch (e) {
      messages.push(e.message)
    }
    store.set('googleGmailRefreshToken', 'refresh-SECRET')
  }
  const failing = { fetchImpl: async () => { throw new Error(`boom ${CLIENT_SECRET} refresh-SECRET`) }, setChallenge() {} }
  store.set('googleGmailTokenExpiry', 0)
  try {
    await make(store, failing).getAccessToken()
  } catch (e) {
    messages.push(e.message)
  }
  assert.equal(messages.length, 4)
  for (const m of messages) assert.doesNotMatch(m, /SECRET|secret-value|client-id/i, m)
})
