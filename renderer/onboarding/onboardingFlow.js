// Copyright (c) 2026 VeilAssist. All rights reserved.
// Pure helpers for the first-run window, kept free of React and Electron so they can be tested in Node.

/** Shown when the provider or key could not be written to the app's settings. */
export const ONBOARDING_SAVE_FAILED =
  'Your key could not be saved on this device, so setup is not finished. Try again, or choose Skip and add the key later in Settings.'

/** Shown when the connection test itself could not run (not the same as the provider rejecting the key). */
export const ONBOARDING_TEST_FAILED = 'The test could not run. Check your connection and try again.'

/** The settings key that holds the API key for a provider chosen in the first-run window. */
export function onboardingKeyName(provider) {
  if (provider === 'groq') return 'groqKey'
  if (provider === 'nvidia') return 'nvidiaKey'
  return 'apiKey'
}

/** `set-store` answers true when it wrote the value; a rejection, `false` or `{ ok: false }` all mean it did not. */
async function expectSaved(pending) {
  const result = await pending
  if (result === false || (result && typeof result === 'object' && result.ok === false)) {
    throw new Error('not saved')
  }
}

/**
 * Save the chosen provider and its key. Both must be stored before setup may finish: a window that carried on with
 * no key would leave the person in the app with nothing to ask. Marking onboarding as done is best effort here
 * because the main process records it again when the window completes.
 *
 * @param {(key: string, value: unknown) => Promise<unknown>} save  writes one setting (rejects or answers false on failure)
 * @param {string} provider
 * @param {string} apiKey
 * @returns {Promise<{ ok: true } | { ok: false, error: string }>}
 */
export async function saveOnboardingChoice(save, provider, apiKey) {
  const key = String(apiKey || '').trim()
  if (!key) return { ok: false, error: 'Enter your API key first.' }
  try {
    await expectSaved(save('provider', provider))
    await expectSaved(save(onboardingKeyName(provider), key))
  } catch {
    return { ok: false, error: ONBOARDING_SAVE_FAILED }
  }
  try {
    await expectSaved(save('hasCompletedOnboarding', true))
  } catch {
    /* complete-onboarding in the main process sets it as well */
  }
  return { ok: true }
}
