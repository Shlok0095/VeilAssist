// Copyright (c) 2026 ShadowAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.

import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/**
 * Vite only bundles `<script type="module" src="...">` referenced from an HTML entry —
 * a plain (non-module) `<script src="...">`, used deliberately for the synchronous
 * pre-paint theme-init scripts so they run before the deferred module script, is left
 * as a literal, unresolved path and never copied to `out/`. Copy those specific files
 * next to their built HTML on every build so the reference resolves in production too.
 */
function copyRawScripts(pages) {
  return {
    name: 'copy-raw-scripts',
    writeBundle() {
      for (const page of pages) {
        const src = path.join(__dirname, 'renderer', page, 'theme-init.js')
        const dest = path.join(__dirname, 'out', page, 'theme-init.js')
        if (fs.existsSync(src)) fs.copyFileSync(src, dest)
      }
    },
  }
}

/** Plain HTML cropper (no React bundle) — copy into out/ for packaged loads. */
function copyCropperAssets() {
  return {
    name: 'copy-cropper-assets',
    writeBundle() {
      const srcDir = path.join(__dirname, 'renderer', 'cropper')
      const destDir = path.join(__dirname, 'out', 'cropper')
      if (!fs.existsSync(srcDir)) return
      fs.mkdirSync(destDir, { recursive: true })
      for (const name of ['index.html', 'cropper.js', 'cropper.css']) {
        const src = path.join(srcDir, name)
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(destDir, name))
      }
    },
  }
}

export default defineConfig({
  plugins: [react(), copyRawScripts(['settings', 'quit-confirm']), copyCropperAssets()],
  root: path.join(__dirname, 'renderer'),
  base: './',
  server: {
    fs: {
      allow: [path.join(__dirname, 'renderer'), __dirname],
    },
  },
  build: {
    outDir: path.join(__dirname, 'out'),
    emptyOutDir: true,
    /** Match modern Chromium in Electron — smaller, faster-to-parse output than ES5 legacy. */
    target: 'es2022',
    rollupOptions: {
      input: {
        'overlay/index': path.join(__dirname, 'renderer', 'overlay', 'index.html'),
        'overlay-aux/index': path.join(__dirname, 'renderer', 'overlay-aux', 'index.html'),
        'settings/index': path.join(__dirname, 'renderer', 'settings', 'index.html'),
        'onboarding/index': path.join(__dirname, 'renderer', 'onboarding', 'index.html'),
        'consent/index': path.join(__dirname, 'renderer', 'consent', 'index.html'),
        'quit-confirm/index': path.join(__dirname, 'renderer', 'quit-confirm', 'index.html'),
        'meeting-toast/index': path.join(__dirname, 'renderer', 'meeting-toast', 'index.html'),
        'launcher/index': path.join(__dirname, 'renderer', 'launcher', 'index.html'),
        'global-chat/index': path.join(__dirname, 'renderer', 'global-chat', 'index.html'),
      },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react-dom')) return 'vendor-react'
          if (id.includes('node_modules/react/')) return 'vendor-react'
          if (id.includes('node_modules/scheduler')) return 'vendor-react'
          if (id.includes('node_modules/highlight.js')) return 'vendor-hljs'
        },
      },
    },
  },
})
