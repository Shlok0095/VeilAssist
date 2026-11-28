// Copyright (c) 2026 VeilAssist. All rights reserved.
// Shared plumbing for providers: a client pinned to ONE fixed host.
// The host comes from the provider's constant, or from `ctx.baseUrl` which only the service constructor can set
// (tests point it at a local server). It is never read from the settings store or from renderer input.

const { request, ConnectorError } = require('../http.cjs')

/**
 * @param {{ fetch: typeof fetch, baseUrl?: string, timeoutMs?: number }} ctx
 * @param {string} defaultBase e.g. 'https://api.notion.com'
 */
function createClient(ctx, defaultBase) {
  let base
  try {
    base = new URL(ctx && ctx.baseUrl ? ctx.baseUrl : defaultBase)
  } catch {
    throw new ConnectorError('bad-config')
  }
  const overridden = Boolean(ctx && ctx.baseUrl)
  const allowedHosts = [base.host]
  const allowHttp = overridden && base.protocol === 'http:'
  return {
    host: base.host,
    /**
     * @param {{ method?: string, path: string, headers?: Record<string, string>, json?: unknown, body?: string }} req
     */
    send(req) {
      if (typeof req.path !== 'string' || !req.path.startsWith('/') || req.path.startsWith('//')) throw new ConnectorError('bad-config')
      const body = req.json !== undefined ? JSON.stringify(req.json) : req.body
      return request({
        fetch: ctx.fetch,
        url: `${base.origin}${req.path}`,
        method: req.method || 'GET',
        headers: req.headers,
        body,
        timeoutMs: ctx.timeoutMs,
        allowedHosts,
        allowHttp,
      })
    },
  }
}

/** A short text taken from a reply for display (control characters removed, length limited). Never an error body. */
function shortLabel(value, max = 120) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

module.exports = { createClient, shortLabel }
