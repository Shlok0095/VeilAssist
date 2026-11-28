// Copyright (c) 2026 VeilAssist. All rights reserved.

const fs = require('fs')
const path = require('path')
const { promisify } = require('util')

const readFile = promisify(fs.readFile)

const SUPPORTED_EXT = new Set(['.txt', '.md', '.pdf', '.docx'])

/**
 * Extract plain text from a .docx (Office Open XML) via mammoth.
 * @param {Buffer} buf
 * @returns {Promise<string>}
 */
async function extractDocxText(buf) {
  const mammoth = require('mammoth')
  const result = await mammoth.extractRawText({ buffer: buf })
  return String(result?.value || '').trim()
}

/**
 * @param {string} filePath
 * @returns {Promise<string>}
 */
async function parsePlaybookFile(filePath) {
  const resolved = path.resolve(String(filePath || ''))
  if (!resolved || !fs.existsSync(resolved)) {
    throw new Error('File not found')
  }
  const ext = path.extname(resolved).toLowerCase()
  if (ext === '.doc') {
    throw new Error('Old Word (.doc) files are not supported. Save as .docx or PDF, then try again.')
  }
  if (!SUPPORTED_EXT.has(ext)) {
    throw new Error(`Unsupported file type: ${ext || '(none)'}. Use PDF, DOCX, TXT, or MD.`)
  }

  if (ext === '.pdf') {
    const pdfParse = require('pdf-parse')
    const buf = await readFile(resolved)
    if (!buf.length) throw new Error('That PDF is empty.')
    if (buf.length > 10 * 1024 * 1024) throw new Error('PDF only, max 10MB. Please try a smaller PDF.')
    const data = await pdfParse(buf)
    return String(data?.text || '').trim()
  }

  if (ext === '.docx') {
    const buf = await readFile(resolved)
    if (!buf.length) throw new Error('That Word file is empty.')
    if (buf.length > 10 * 1024 * 1024) throw new Error('Word files must be under 10MB.')
    const text = await extractDocxText(buf)
    if (!text) throw new Error('Could not read text from that Word file. It may be corrupt or image-only.')
    return text
  }

  const raw = await readFile(resolved, 'utf8')
  return String(raw || '').trim()
}

module.exports = { parsePlaybookFile, extractDocxText, SUPPORTED_EXT }
