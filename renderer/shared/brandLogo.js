// Copyright (c) 2026 ShadowAssist. All rights reserved.
// Single brand mark. The renderer bundles a 192 px copy of the repo-root logo.png (made by scripts/make-brand-derivatives.mjs):
// the app shows it at 18-64 px, and the 1024 px / 1.5 MB master cost every window a full decode for a tiny icon.

import logoSrc from './brand/logo-192.png'

export default logoSrc
export { logoSrc }
