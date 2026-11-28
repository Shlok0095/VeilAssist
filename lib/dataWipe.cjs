// Copyright (c) 2026 VeilAssist. All rights reserved.
// "Delete all my data": removes the personal folders under the app's userData directory.
// Pure Node (no Electron import) so it runs in plain tests.
//
// Safety rules, because this deletes things recursively:
//  - only a name from the fixed allow-list below is ever touched, whatever the caller passes;
//  - a name must be a plain single path segment, so the target is always a DIRECT child of userData;
//  - a failure on one folder is recorded and the rest still run. Nothing here throws.

const path = require('node:path')
const nodeFs = require('node:fs')

/** Folders that can hold personal data: custom skills, logs, queued screenshots, custom brand logos. */
const PERSONAL_FOLDERS = Object.freeze(['skills', 'logs', 'screenshots', 'brand'])

/**
 * Folders that are kept on purpose: downloaded AI model files (retrieval models, the speech-model and
 * transformers caches). They are large one-time downloads and hold no personal data.
 */
const KEPT_FOLDERS = Object.freeze(['models', 'transformers-cache'])

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

function errorText(err) {
  return String((err && err.message) || err || 'unknown error').slice(0, 200)
}

/**
 * @param {{ userDataPath: string, fsImpl?: { lstatSync: Function, rmSync: Function }, folders?: string[] }} opts
 * @returns {{ removed: string[], failed: { name: string, error: string }[] }}
 */
function wipePersonalFolders(opts = {}) {
  const { userDataPath, fsImpl = nodeFs, folders = PERSONAL_FOLDERS } = opts
  const removed = []
  const failed = []

  if (typeof userDataPath !== 'string' || !userDataPath.trim() || !path.isAbsolute(userDataPath)) {
    failed.push({ name: '', error: 'userData path is not an absolute path' })
    return { removed, failed }
  }
  const root = path.resolve(userDataPath)
  const names = Array.isArray(folders) ? folders : []

  for (const raw of names) {
    const name = typeof raw === 'string' ? raw : ''
    if (!SAFE_NAME.test(name) || !PERSONAL_FOLDERS.includes(name)) {
      failed.push({ name: String(raw), error: 'not an allowed folder name' })
      continue
    }
    const target = path.join(root, name)
    // Belt and braces: after joining, the parent must be exactly userData.
    if (path.dirname(target) !== root) {
      failed.push({ name, error: 'not a direct child of userData' })
      continue
    }
    try {
      let exists = true
      try {
        fsImpl.lstatSync(target)
      } catch (e) {
        if (e && e.code === 'ENOENT') exists = false
        else throw e
      }
      if (!exists) continue
      // rmSync removes a symlink or junction itself and never follows it, so a link pointing elsewhere is safe.
      fsImpl.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
      removed.push(name)
    } catch (e) {
      failed.push({ name, error: errorText(e) })
    }
  }
  return { removed, failed }
}

module.exports = { PERSONAL_FOLDERS, KEPT_FOLDERS, wipePersonalFolders }
