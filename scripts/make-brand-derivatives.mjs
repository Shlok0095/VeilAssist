/**
 * Right-sized copies of the brand marks for the renderer windows.
 *
 * logo.png and overlaylogo.png are 1024x1024 masters (1.5 MB and 309 KB) but the app only ever shows them at 18-64 px
 * (the overlay notch mark at 34 px). Every window that imported the master had to read and decode a 4 MB bitmap for a
 * 20 px icon; the overlay does it on its first paint and Settings / Launcher / Global chat / Quit each do it on open.
 * These derivatives are what the renderer bundles instead (renderer/shared/brandLogo.js, overlayBrandLogo.js,
 * branding.jsx). The masters stay untouched: the window icon, tray, installer, .ico and landing page still use them.
 *
 *   logo-192.png          64 px (About) at 3x density
 *   overlaylogo-128.png   34 px (notch) at 3.7x density
 *
 * Runs from `npm run build` (prebuild -> sync-brand-assets.mjs) AFTER the masters are normalised, and only rewrites a
 * file when its bytes change, so a clean tree stays clean. The outputs are committed so a fresh clone builds without sharp.
 */
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import sharp from 'sharp'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'renderer', 'shared', 'brand')

const JOBS = [
  { from: 'logo.png', to: 'logo-192.png', size: 192 },
  { from: 'overlaylogo.png', to: 'overlaylogo-128.png', size: 128 },
]

fs.mkdirSync(outDir, { recursive: true })
let failed = 0
for (const job of JOBS) {
  const src = path.join(root, job.from)
  if (!fs.existsSync(src)) {
    console.warn(`[brand-derivatives] skip ${job.from} (missing)`)
    continue
  }
  try {
    const buf = await sharp(src)
      .resize(job.size, job.size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 }, kernel: 'lanczos3' })
      .png({ compressionLevel: 9, effort: 10 })
      .toBuffer()
    const dest = path.join(outDir, job.to)
    const same = fs.existsSync(dest) && fs.readFileSync(dest).equals(buf)
    if (!same) fs.writeFileSync(dest, buf)
    console.log(`[brand-derivatives] ${job.to} ${job.size}x${job.size} ${(buf.length / 1024).toFixed(1)} KB${same ? ' (unchanged)' : ''}`)
  } catch (err) {
    failed += 1
    console.error(`[brand-derivatives] ${job.to}:`, err.message || err)
  }
}
process.exit(failed ? 1 : 0)
