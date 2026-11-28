// Copyright (c) 2026 VeilAssist. All rights reserved.
// UI labels for process disguise (ids match lib/processDisguise.cjs + store).

function isWindowsUi() {
  try {
    if (typeof navigator === 'undefined') return false
    return /Win/i.test(String(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || ''))
  } catch {
    return false
  }
}

/** @returns {{ id: string, label: string }[]} */
export function listProcessDisguiseOptions() {
  const win = isWindowsUi()
  return [
    { id: 'off', label: 'None (Default)' },
    { id: 'terminal', label: win ? 'Command Prompt' : 'Terminal' },
    { id: 'settings', label: 'Settings' },
    { id: 'activity', label: win ? 'Task Manager' : 'Activity Monitor' },
  ]
}

export function normalizeProcessDisguiseId(value) {
  const id = String(value || 'off').trim().toLowerCase()
  return ['off', 'terminal', 'activity', 'settings'].includes(id) ? id : 'off'
}
