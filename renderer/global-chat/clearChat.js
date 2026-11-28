// Copyright (c) 2026 VeilAssist. All rights reserved.
// Global Chat "Clear": besides emptying the window, stop an answer that is still streaming and make the main process
// forget this thread, so the next question does not resolve a follow-up against a conversation the user cleared.

function call(ipc, channel) {
  try {
    return Promise.resolve(ipc.invoke(channel)).catch(() => null)
  } catch {
    return Promise.resolve(null)
  }
}

/**
 * Both requests are sent right away and in this order (stop first, then forget), so a question typed straight after
 * Clear can never be the one that gets stopped. Never rejects.
 *
 * @param {{ invoke: (channel: string) => unknown } | null} ipc
 * @param {{ thinking: boolean }} state  true while an answer is still streaming
 * @returns {Promise<{ aborted: boolean, cleared: boolean }>}
 */
export function stopAndForgetChat(ipc, { thinking } = {}) {
  if (!ipc) return Promise.resolve({ aborted: false, cleared: false })
  const stop = thinking ? call(ipc, 'abort-ai') : Promise.resolve(null)
  const forget = call(ipc, 'global-chat:clear')
  return Promise.all([stop, forget]).then(([a, c]) => ({ aborted: a?.ok === true, cleared: c?.ok === true }))
}
