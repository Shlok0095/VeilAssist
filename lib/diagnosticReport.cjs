// Copyright (c) 2026 VeilAssist. All rights reserved.
// Opt-in local diagnostic snapshot — masks secrets; never includes API keys.

const ENCRYPTED_HINT = /key|secret|token|password|webhook|authorization/i

/**
 * @param {{
 *   getAll?: () => Record<string, unknown>,
 *   encryptedKeys?: string[],
 *   appVersion?: string,
 *   platform?: string,
 *   arch?: string,
 *   electronVersion?: string,
 *   usageStats?: object,
 *   meetingCount?: number,
 *   skillCount?: number,
 * }} input
 */
function buildDiagnosticReport(input = {}) {
  const all = typeof input.getAll === 'function' ? input.getAll() || {} : {}
  const encrypted = new Set((input.encryptedKeys || []).map(String))
  const settings = {}
  for (const [k, v] of Object.entries(all)) {
    if (encrypted.has(k) || ENCRYPTED_HINT.test(k)) {
      settings[k] = v ? '[configured]' : '[empty]'
      continue
    }
    if (typeof v === 'string' && v.length > 500) {
      settings[k] = `[string ${v.length} chars]`
      continue
    }
    settings[k] = v
  }
  return {
    exportedAt: new Date().toISOString(),
    appVersion: String(input.appVersion || ''),
    platform: String(input.platform || ''),
    arch: String(input.arch || ''),
    electronVersion: String(input.electronVersion || ''),
    meetingCount: Number(input.meetingCount) || 0,
    skillCount: Number(input.skillCount) || 0,
    usageStats: input.usageStats || null,
    settings,
  }
}

module.exports = { buildDiagnosticReport }
