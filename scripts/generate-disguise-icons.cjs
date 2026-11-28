#!/usr/bin/env node
// Copyright (c) 2026 VeilAssist. All rights reserved.
// Generate process-disguise fake icons (distinct per mode). Not copied from any vendor.

const fs = require('node:fs')
const path = require('node:path')
const sharp = require('sharp')

const root = path.join(__dirname, '..', 'assets', 'fakeicon')
const SIZE = 256

const SVGS = {
  terminal: `
<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 256 256">
  <rect width="256" height="256" rx="28" fill="#0C0C0C"/>
  <rect x="28" y="36" width="200" height="184" rx="10" fill="#1E1E1E" stroke="#3F3F46" stroke-width="4"/>
  <path d="M56 88 L96 120 L56 152" fill="none" stroke="#F3F4F6" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M112 152 H188" fill="none" stroke="#F3F4F6" stroke-width="14" stroke-linecap="round"/>
</svg>`,
  settings: `
<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 256 256">
  <rect width="256" height="256" rx="28" fill="#0078D4"/>
  <circle cx="128" cy="128" r="42" fill="none" stroke="#FFFFFF" stroke-width="18"/>
  <g fill="#FFFFFF">
    <rect x="116" y="28" width="24" height="36" rx="8"/>
    <rect x="116" y="192" width="24" height="36" rx="8"/>
    <rect x="28" y="116" width="36" height="24" rx="8"/>
    <rect x="192" y="116" width="36" height="24" rx="8"/>
    <rect x="48" y="48" width="28" height="24" rx="8" transform="rotate(-45 62 60)"/>
    <rect x="180" y="180" width="28" height="24" rx="8" transform="rotate(-45 194 192)"/>
    <rect x="180" y="48" width="28" height="24" rx="8" transform="rotate(45 194 60)"/>
    <rect x="48" y="180" width="28" height="24" rx="8" transform="rotate(45 62 192)"/>
  </g>
</svg>`,
  activity: `
<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 256 256">
  <rect width="256" height="256" rx="28" fill="#1F2937"/>
  <rect x="24" y="24" width="208" height="208" rx="16" fill="#111827" stroke="#374151" stroke-width="4"/>
  <rect x="48" y="148" width="28" height="56" rx="4" fill="#22C55E"/>
  <rect x="92" y="108" width="28" height="96" rx="4" fill="#3B82F6"/>
  <rect x="136" y="72" width="28" height="132" rx="4" fill="#F59E0B"/>
  <rect x="180" y="96" width="28" height="108" rx="4" fill="#EF4444"/>
  <path d="M48 64 H208" stroke="#4B5563" stroke-width="3"/>
</svg>`,
}

async function writePlatform(platform) {
  const dir = path.join(root, platform)
  fs.mkdirSync(dir, { recursive: true })
  for (const [name, svg] of Object.entries(SVGS)) {
    const out = path.join(dir, `${name}.png`)
    await sharp(Buffer.from(svg)).png().toFile(out)
    console.log('wrote', path.relative(process.cwd(), out))
  }
}

async function main() {
  await writePlatform('win')
  await writePlatform('mac')
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
