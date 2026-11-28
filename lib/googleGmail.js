// Copyright (c) 2026 VeilAssist. All rights reserved.
// Google sign-in for the Gmail connector. It asks for ONE extra permission, gmail.compose (create and edit drafts),
// and keeps its own tokens, separate from Google Calendar, so connecting or disconnecting one never affects the other.
// VeilAssist only ever creates a DRAFT; the user reviews and sends it from Gmail.
//
// Uses the same Google OAuth client as Calendar (lib/googleOAuthClient.cjs). Installed-app flow with a loopback
// redirect and PKCE (RFC 7636). No Electron import: the caller passes `openExternal`, so this file runs in plain Node
// tests.

const crypto = require('node:crypto')
const http = require('node:http')
const { URL, URLSearchParams } = require('node:url')
const { resolveOAuthClientConfig } = require('./googleOAuthClient.cjs')

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo'
const SCOPE_GMAIL_COMPOSE = 'https://www.googleapis.com/auth/gmail.compose'
const SCOPE_EMAIL = 'https://www.googleapis.com/auth/userinfo.email'

const CALLBACK_PATH = '/google-gmail/callback'
const OAUTH_TIMEOUT_MS = 2 * 60 * 1000
const REFRESH_GRACE_MS = 60 * 1000
const REQUEST_TIMEOUT_MS = 15 * 1000

const KEYS = Object.freeze({
  access: 'googleGmailAccessToken',
  refresh: 'googleGmailRefreshToken',
  expiry: 'googleGmailTokenExpiry',
  email: 'googleGmailConnectedEmail',
})
/** Store keys this module owns (the two tokens must be registered as encrypted in lib/store.js). */
const GMAIL_STORE_KEYS = Object.freeze(Object.values(KEYS))
const GMAIL_SECRET_KEYS = Object.freeze([KEYS.access, KEYS.refresh])

const MESSAGES = Object.freeze({
  noClient: 'Add your Google client ID and secret in Settings, Meetings first.',
  inProgress: 'A Google sign-in is already in progress.',
  denied: 'Google sign-in was cancelled or denied.',
  blocked: 'Google blocked this account. Add it as a test user on your OAuth consent screen, or publish the app.',
  timeout: 'Google sign-in timed out. Try connecting again.',
  invalid: 'The Google sign-in reply was not valid. Try connecting again.',
  cancelled: 'Google sign-in was cancelled.',
  rejected: 'Google did not accept the sign-in. Try connecting again.',
  expired: 'Google sign-in expired. Connect Gmail again.',
  network: 'Could not reach Google. Check your connection.',
  notConnected: 'Connect Google first (Settings, Meetings).',
})

class GmailAuthError extends Error {
  constructor(code) {
    super(MESSAGES[code] || MESSAGES.rejected)
    this.name = 'GmailAuthError'
    this.code = code
  }
}

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

function pkcePair() {
  const verifier = b64url(crypto.randomBytes(48))
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest())
  return { verifier, challenge }
}

function buildAuthUrl({ clientId, redirectUri, state, challenge }) {
  const u = new URL(GOOGLE_AUTH_URL)
  u.searchParams.set('client_id', clientId)
  u.searchParams.set('redirect_uri', redirectUri)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('scope', `${SCOPE_GMAIL_COMPOSE} ${SCOPE_EMAIL}`)
  u.searchParams.set('access_type', 'offline')
  u.searchParams.set('prompt', 'consent')
  u.searchParams.set('state', state)
  u.searchParams.set('code_challenge', challenge)
  u.searchParams.set('code_challenge_method', 'S256')
  return u.toString()
}

/**
 * @param {{
 *   storeGet: (k: string) => unknown,
 *   storeSet: (k: string, v: unknown) => void,
 *   openExternal: (url: string) => Promise<unknown>,
 *   fetchImpl?: typeof fetch,
 *   now?: () => number,
 *   oauthTimeoutMs?: number,
 * }} deps
 */
function createGoogleGmail(deps) {
  const { storeGet, storeSet, openExternal } = deps
  const fetchImpl = deps.fetchImpl || globalThis.fetch
  const now = deps.now || Date.now
  const oauthTimeoutMs = deps.oauthTimeoutMs || OAUTH_TIMEOUT_MS
  let active = null

  async function timedFetch(url, init) {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), REQUEST_TIMEOUT_MS)
    try {
      return await fetchImpl(url, { ...init, signal: ctl.signal, redirect: 'error' })
    } finally {
      clearTimeout(timer)
    }
  }

  async function postForm(url, form) {
    let res
    try {
      res = await timedFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form),
      })
    } catch {
      throw new GmailAuthError('network')
    }
    let json = null
    try {
      json = await res.json()
    } catch {
      json = null
    }
    if (!res.ok) throw new GmailAuthError(json && json.error === 'invalid_grant' ? 'expired' : 'rejected')
    return json || {}
  }

  const status = () => {
    const cfg = resolveOAuthClientConfig(storeGet)
    const refresh = String(storeGet(KEYS.refresh) || '').trim()
    return {
      connected: !!(cfg.oauthReady && refresh),
      connectedEmail: String(storeGet(KEYS.email) || '').trim(),
      oauthReady: cfg.oauthReady,
      usingEmbeddedOAuth: cfg.usingEmbeddedOAuth,
    }
  }

  function clearTokens() {
    storeSet(KEYS.access, '')
    storeSet(KEYS.refresh, '')
    storeSet(KEYS.expiry, 0)
    storeSet(KEYS.email, '')
  }

  /** Opens the browser, waits for the loopback callback, returns the authorisation code. */
  function waitForCode({ clientId, challenge, state }) {
    return new Promise((resolve, reject) => {
      let settled = false
      let redirectUri = ''
      let timer = null
      const server = http.createServer((req, res) => {
        try {
          const u = new URL(req.url || '/', 'http://127.0.0.1')
          if (u.pathname !== CALLBACK_PATH) {
            res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
            res.end('Not Found')
            return
          }
          const page = (message) => {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
            res.end(`<!doctype html><meta charset="utf-8"><title>VeilAssist</title><h3>${message}</h3>`)
          }
          const err = String(u.searchParams.get('error') || '')
          if (err) {
            page('Google sign-in was cancelled. You can close this tab.')
            finish(new GmailAuthError(err === 'access_denied' ? (status().usingEmbeddedOAuth ? 'denied' : 'blocked') : 'invalid'))
            return
          }
          const code = String(u.searchParams.get('code') || '')
          if (!code || String(u.searchParams.get('state') || '') !== state) {
            res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' })
            res.end('<!doctype html><meta charset="utf-8"><h3>Invalid sign-in reply. You can close this tab.</h3>')
            finish(new GmailAuthError('invalid'))
            return
          }
          page('Gmail connected. You can close this tab.')
          finish(null, { code, redirectUri })
        } catch {
          finish(new GmailAuthError('invalid'))
        }
      })

      function finish(error, value) {
        if (settled) return
        settled = true
        clearTimeout(timer)
        active = null
        try {
          server.close()
        } catch {
          // already closed
        }
        if (error) reject(error)
        else resolve(value)
      }

      timer = setTimeout(() => finish(new GmailAuthError('timeout')), oauthTimeoutMs)
      active = { cancel: () => finish(new GmailAuthError('cancelled')) }
      server.on('error', () => finish(new GmailAuthError('invalid')))
      server.listen(0, '127.0.0.1', async () => {
        try {
          const addr = server.address()
          const port = Number(addr && typeof addr === 'object' ? addr.port : 0)
          if (!port) throw new Error('no port')
          redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`
          await openExternal(buildAuthUrl({ clientId, redirectUri, state, challenge }))
        } catch {
          finish(new GmailAuthError('invalid'))
        }
      })
    })
  }

  async function connect() {
    if (active) throw new GmailAuthError('inProgress')
    const cfg = resolveOAuthClientConfig(storeGet)
    if (!cfg.oauthReady) throw new GmailAuthError('noClient')
    const { verifier, challenge } = pkcePair()
    const state = crypto.randomBytes(16).toString('hex')
    // Reserve the slot before the first await so two quick clicks cannot start two sign-ins.
    active = { cancel: () => {} }
    let result
    try {
      result = await waitForCode({ clientId: cfg.id, challenge, state })
    } finally {
      active = null
    }
    const tok = await postForm(GOOGLE_TOKEN_URL, {
      code: result.code,
      client_id: cfg.id,
      client_secret: cfg.sec,
      redirect_uri: result.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: verifier,
    })
    const access = String(tok.access_token || '').trim()
    const refresh = String(tok.refresh_token || '').trim()
    if (!access || !refresh) throw new GmailAuthError('rejected')

    let email = ''
    try {
      const res = await timedFetch(GOOGLE_USERINFO_URL, { headers: { Authorization: `Bearer ${access}` } })
      if (res.ok) email = String((await res.json())?.email || '').trim()
    } catch {
      email = ''
    }
    storeSet(KEYS.access, access)
    storeSet(KEYS.refresh, refresh)
    storeSet(KEYS.expiry, now() + (Number(tok.expires_in) || 3600) * 1000)
    storeSet(KEYS.email, email)
    return { connected: true, connectedEmail: email }
  }

  function cancel() {
    if (!active) return { cancelled: false }
    active.cancel()
    return { cancelled: true }
  }

  async function getAccessToken() {
    const cfg = resolveOAuthClientConfig(storeGet)
    const refresh = String(storeGet(KEYS.refresh) || '').trim()
    if (!cfg.oauthReady || !refresh) throw new GmailAuthError('notConnected')
    const access = String(storeGet(KEYS.access) || '').trim()
    const expiry = Number(storeGet(KEYS.expiry) || 0)
    if (access && expiry > now() + REFRESH_GRACE_MS) return access
    let tok
    try {
      tok = await postForm(GOOGLE_TOKEN_URL, {
        client_id: cfg.id,
        client_secret: cfg.sec,
        grant_type: 'refresh_token',
        refresh_token: refresh,
      })
    } catch (err) {
      // Revoked or expired for good: forget it so the Settings screen shows "not connected" instead of failing forever.
      if (err instanceof GmailAuthError && err.code === 'expired') clearTokens()
      throw err
    }
    const next = String(tok.access_token || '').trim()
    if (!next) throw new GmailAuthError('rejected')
    storeSet(KEYS.access, next)
    storeSet(KEYS.expiry, now() + (Number(tok.expires_in) || 3600) * 1000)
    return next
  }

  /** Forget the tokens; also ask Google to revoke them (best effort, never throws). */
  async function disconnect() {
    const token = String(storeGet(KEYS.refresh) || storeGet(KEYS.access) || '').trim()
    clearTokens()
    if (token) {
      try {
        await timedFetch(GOOGLE_REVOKE_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token }),
        })
      } catch {
        // the local tokens are gone either way
      }
    }
    return { ok: true }
  }

  /** The object lib/connectors' Gmail provider expects. */
  const bridge = {
    isConnected: () => status().connected,
    getAccessToken,
    getEmail: () => String(storeGet(KEYS.email) || '').trim() || null,
  }

  return { getStatus: status, connect, cancel, disconnect, getAccessToken, bridge }
}

module.exports = {
  createGoogleGmail,
  GmailAuthError,
  GMAIL_STORE_KEYS,
  GMAIL_SECRET_KEYS,
  SCOPE_GMAIL_COMPOSE,
  buildAuthUrl,
  CALLBACK_PATH,
}
