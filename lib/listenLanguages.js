// Copyright (c) 2026 VeilAssist. All rights reserved.
// ESM re-export for Vite renderer.

import cjs from './listenLanguages.cjs'

export const LISTEN_LANGUAGES = cjs.LISTEN_LANGUAGES
export const normalizeListenLanguageId = cjs.normalizeListenLanguageId
export const resolveListenLanguage = cjs.resolveListenLanguage
export const listenLanguageOptions = cjs.listenLanguageOptions
export default cjs
