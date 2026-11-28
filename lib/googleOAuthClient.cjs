// Copyright (c) 2026 VeilAssist. All rights reserved.
// Which Google OAuth client (id + secret) the app signs in with. Shared by Google Calendar and Gmail so both read
// the same credentials: environment override, then the build-time bundled client, then the values the user typed in
// Settings, Meetings. Pure (no Electron), so it can be tested and reused anywhere.

function loadBundledOAuthConfig() {
  try {
    const cfg = require('./oauthConfig')
    return {
      id: String(cfg?.googleCalClientId || '').trim(),
      sec: String(cfg?.googleCalClientSecret || '').trim(),
    }
  } catch {
    return { id: '', sec: '' }
  }
}

function resolveOAuthClientConfig(storeGet) {
  const bundled = loadBundledOAuthConfig()
  // Env vars (dev overrides) → bundled build-time credentials → user-entered store values
  const envId = String(process.env.VEILASSIST_GOOGLE_CAL_CLIENT_ID || process.env.VeilAssist_GOOGLE_CAL_CLIENT_ID || '').trim()
  const envSecret = String(process.env.VEILASSIST_GOOGLE_CAL_CLIENT_SECRET || process.env.VeilAssist_GOOGLE_CAL_CLIENT_SECRET || '').trim()
  const storeId = String(storeGet('googleCalendarClientId') || '').trim()
  const storeSecret = String(storeGet('googleCalendarClientSecret') || '').trim()
  const id = envId || bundled.id || storeId
  const sec = envSecret || bundled.sec || storeSecret
  const isEmbedded = !!(envId && envSecret) || !!(bundled.id && bundled.sec)
  const oauthReady = !!(id && sec)
  return { id, sec, oauthReady, usingEmbeddedOAuth: isEmbedded }
}

module.exports = { loadBundledOAuthConfig, resolveOAuthClientConfig }
