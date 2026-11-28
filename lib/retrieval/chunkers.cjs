// Copyright (c) 2026 VeilAssist. All rights reserved.
// Turns a resume profile, structured documents, a job description and reference files into retrieval passages.
// Passage ids are structural (source:owner:kind:index[:part]) so they stay stable while the content is unchanged.
//
// Passage shape: { id, text, source: 'document'|'resume'|'jd'|'reference', title? }

const { CHUNK_MAX_CHARS, CORPUS_MAX_PASSAGES, REFERENCE_MAX_PASSAGES } = require('./constants.cjs')

function clean(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function line(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function safeKey(value, fallback) {
  const key = String(value ?? '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return key || fallback
}

// ---------- sentence-aware splitting ----------

function splitUnits(text) {
  const units = []
  const lines = text.split('\n')
  lines.forEach((ln, li) => {
    const trimmed = ln.trim()
    if (!trimmed) return
    const parts = trimmed.split(/(?<=[.!?])\s+(?=["'(\[]?[A-Z0-9•\-])/)
    parts.forEach((part, pi) => {
      const body = part.trim()
      if (!body) return
      units.push({ text: body, lead: units.length === 0 ? '' : pi === 0 && li > 0 ? '\n' : ' ' })
    })
  })
  return units
}

function hardSplit(unit, max) {
  const pieces = []
  let rest = unit.text
  let lead = unit.lead
  while (rest.length > max) {
    let cut = rest.lastIndexOf(' ', max)
    if (cut < max * 0.5) cut = max
    pieces.push({ text: rest.slice(0, cut).trim(), lead })
    rest = rest.slice(cut).trim()
    lead = ' '
  }
  if (rest) pieces.push({ text: rest, lead })
  return pieces
}

/**
 * Greedy sentence packing into chunks of at most `max` chars. Each chunk after the first starts with the last
 * `overlap` sentence(s) of the previous one (when they fit) so a fact on a boundary appears whole in one chunk.
 * @returns {string[]}
 */
function splitText(text, { max = CHUNK_MAX_CHARS, overlap = 1 } = {}) {
  const body = clean(text)
  if (!body) return []
  if (body.length <= max) return [body]
  const units = splitUnits(body).flatMap((u) => (u.text.length > max ? hardSplit(u, max) : [u]))
  const chunks = []
  let i = 0
  while (i < units.length) {
    let chunk = units[i].text
    let j = i + 1
    while (j < units.length && chunk.length + units[j].lead.length + units[j].text.length <= max) {
      chunk += units[j].lead + units[j].text
      j += 1
    }
    chunks.push(chunk)
    if (j >= units.length) break
    let next = j - overlap
    if (next <= i) next = j
    if (next < j) {
      let carried = units[next].text.length
      for (let q = next + 1; q < j; q += 1) carried += units[q].lead.length + units[q].text.length
      if (carried + units[j].lead.length + units[j].text.length > max) next = j
    }
    i = next
  }
  return chunks
}

/** splitText with a header repeated on every chunk. */
function splitWithPrefix(prefix, body, opts = {}) {
  const max = opts.max || CHUNK_MAX_CHARS
  const head = prefix ? `${prefix}\n` : ''
  const room = Math.max(200, max - head.length)
  const parts = splitText(body, { max: room, overlap: opts.overlap ?? 1 })
  if (!parts.length) return head.trim() ? [head.trim()] : []
  return parts.map((part) => `${head}${part}`)
}

function pushParts(out, { source, owner, kind, index, title, parts }) {
  parts.forEach((text, part) => {
    if (!text || !text.trim()) return
    const id = `${source}:${owner}:${kind}:${index}${parts.length > 1 ? `:${part}` : ''}`
    const passage = { id, text, source }
    if (title) passage.title = title
    out.push(passage)
  })
}

// ---------- resume ----------

function joinParts(parts) {
  return parts.filter(Boolean).join(', ')
}

function experienceDates(item) {
  if (item.dateRange) return line(item.dateRange)
  if (item.dates) return line(item.dates)
  const start = item.start_date ?? item.startDate
  const end = item.end_date ?? item.endDate
  if (start != null && String(start).trim()) {
    return `${line(start)} - ${end != null && String(end).trim() ? line(end) : 'Present'}`
  }
  return ''
}

/** One passage per experience entry / project / education entry; skills and summary are grouped lines. */
function chunkResume(resume, opts = {}) {
  if (!resume || typeof resume !== 'object') return []
  const max = opts.max || CHUNK_MAX_CHARS
  const owner = safeKey(resume.id, 'r')
  const out = []
  const add = (kind, index, title, parts) => pushParts(out, { source: 'resume', owner, kind, index, title, parts })

  const name = line(resume.name)
  const summary = clean(resume.summary || resume.professionalSummary || resume.professional_summary)
  const headline = line(resume.suggestedInterviewType)
  if (summary) {
    add('summary', 0, 'Summary', splitWithPrefix(name ? `Name: ${name}` : '', `Professional Summary: ${summary}`, { max }))
  } else if (name || headline) {
    add('summary', 0, 'Summary', [joinParts([name ? `Name: ${name}` : '', headline ? `Target role: ${headline}` : ''])])
  }

  const experience = Array.isArray(resume.experience || resume.workHistory || resume.work_history)
    ? resume.experience || resume.workHistory || resume.work_history
    : []
  experience.forEach((item, i) => {
    if (!item || typeof item !== 'object') return
    const title = line(item.title || item.role)
    const company = line(item.company)
    const dates = experienceDates(item)
    const bullets = clean(item.bullets || item.description)
    const header = joinParts([
      title ? `Role: ${title}` : '',
      company ? `Company: ${company}` : '',
      dates ? `Duration: ${dates}` : '',
    ])
    if (!header && !bullets) return
    add('exp', i, `${title || 'Role'}${company ? ` at ${company}` : ''}`, splitWithPrefix(header, bullets, { max }))
  })

  const projects = Array.isArray(resume.projects) ? resume.projects : []
  projects.forEach((item, i) => {
    if (typeof item === 'string') {
      const only = line(item)
      if (only) add('proj', i, only, [`Project: ${only}`])
      return
    }
    if (!item || typeof item !== 'object') return
    const pname = line(item.name || item.title)
    const tech = line(Array.isArray(item.tech || item.technologies) ? (item.tech || item.technologies).join(', ') : item.tech || item.technologies)
    const description = clean(item.description)
    const header = joinParts([pname ? `Project: ${pname}` : '', tech ? `Technologies: ${tech}` : ''])
    if (!header && !description) return
    add('proj', i, pname || 'Project', splitWithPrefix(header, description, { max }))
  })

  const rawSkills = resume.skills
  const skills = (Array.isArray(rawSkills) ? rawSkills : typeof rawSkills === 'string' ? rawSkills.split(/[,;\n]/) : [])
    .map((s) => line(typeof s === 'string' ? s : s && s.name))
    .filter(Boolean)
  if (skills.length) {
    const lines = []
    let current = ''
    for (const skill of skills) {
      if (current && current.length + skill.length + 2 > max - 10) {
        lines.push(current)
        current = ''
      }
      current = current ? `${current}, ${skill}` : skill
    }
    if (current) lines.push(current)
    add('skills', 0, 'Skills', lines.map((l) => `Skills: ${l}`))
  }

  const education = Array.isArray(resume.education) ? resume.education : []
  education.forEach((item, i) => {
    if (typeof item === 'string') {
      const only = line(item)
      if (only) add('edu', i, 'Education', [`Education: ${only}`])
      return
    }
    if (!item || typeof item !== 'object') return
    const degree = line(item.degree || item.name)
    const details = line(item.details || item.field || item.school)
    const text = joinParts([degree ? `Degree: ${degree}` : '', details ? `Field: ${details}` : ''])
    if (text) add('edu', i, 'Education', [`Education: ${text}`])
  })

  const extra = clean(resume.extraContext || resume.additionalContext)
  if (extra) add('extra', 0, 'Additional context', splitWithPrefix('Additional Context:', extra, { max }))

  return out
}

// ---------- structured documents (lib/modeContext.cjs shape) ----------

function chunkDocument(doc, opts = {}) {
  if (!doc || typeof doc !== 'object') return []
  const max = opts.max || CHUNK_MAX_CHARS
  const owner = safeKey(doc.id, opts.owner || 'd')
  const docTitle = line(doc.title || doc.name)
  const out = []
  const add = (kind, index, title, parts) => pushParts(out, { source: 'document', owner, kind, index, title, parts })

  const summary = clean(doc.summary)
  if (summary) add('summary', 0, docTitle || 'Summary', splitWithPrefix(docTitle ? `Document: ${docTitle}` : '', summary, { max }))

  const points = (Array.isArray(doc.keyPoints) ? doc.keyPoints : Array.isArray(doc.key_points) ? doc.key_points : [])
    .map((p) => line(p))
    .filter(Boolean)
  if (points.length) {
    const groups = []
    let current = []
    let size = 0
    for (const point of points) {
      const cost = point.length + 3
      if (current.length && size + cost > max - 14) {
        groups.push(current)
        current = []
        size = 0
      }
      current.push(point.length > max - 20 ? point.slice(0, max - 20) : point)
      size += cost
    }
    if (current.length) groups.push(current)
    groups.forEach((group, g) => {
      add('points', g, docTitle ? `${docTitle}: key points` : 'Key points', [`Key points:\n${group.map((p) => `- ${p}`).join('\n')}`])
    })
  }

  const sections = Array.isArray(doc.sections) ? doc.sections : []
  sections.forEach((section, i) => {
    if (!section || typeof section !== 'object') return
    const heading = line(section.heading || section.title)
    const body = clean(section.body || section.points)
    if (!heading && !body) return
    const title = heading ? (docTitle ? `${docTitle}: ${heading}` : heading) : docTitle || 'Section'
    add('sec', i, title, splitWithPrefix(heading ? `## ${heading}` : '', body, { max }))
  })

  return out
}

// ---------- job description ----------

function chunkJd(jd, opts = {}) {
  const max = opts.max || CHUNK_MAX_CHARS
  const text = clean(typeof jd === 'string' ? jd : jd && (jd.text || jd.jdText))
  if (!text) return []
  const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
  // A heading-sized paragraph is attached to the paragraph that follows it.
  const merged = []
  let carry = ''
  for (const p of paragraphs) {
    const next = carry ? `${carry}\n${p}` : p
    if (p.length < 100 && !/[.!?]$/.test(p) && next.length < max) {
      carry = next
      continue
    }
    merged.push(next)
    carry = ''
  }
  if (carry) merged.push(carry)
  const out = []
  let n = 0
  for (const para of merged) {
    for (const part of splitText(para, { max })) {
      out.push({ id: `jd:main:p:${n}`, text: part, source: 'jd', title: 'Job description' })
      n += 1
    }
  }
  return out
}

// ---------- reference files ----------

function referenceName(file, index) {
  if (!file || typeof file !== 'object') return `Reference ${index + 1}`
  return line(file.name || file.title || file.fileName || file.filename || file.sourceFileName) || `Reference ${index + 1}`
}

/** Accepts a string, `{ name, text|content }`, or `{ name, chunks: [string | { text }] }`. */
function chunkReference(file, index = 0, opts = {}) {
  const max = opts.max || CHUNK_MAX_CHARS
  const owner = safeKey(file && typeof file === 'object' ? file.id : '', `f${index}`)
  const title = referenceName(file, index)
  const out = []
  const parts = []
  if (typeof file === 'string') {
    parts.push(...splitText(file, { max }))
  } else if (file && typeof file === 'object') {
    if (Array.isArray(file.chunks) && file.chunks.length) {
      for (const c of file.chunks) {
        const t = typeof c === 'string' ? c : c && (c.text || c.content)
        parts.push(...splitText(t, { max }))
      }
    } else {
      const text = clean(file.text || file.content || file.body)
      for (const para of text.split(/\n\s*\n/)) parts.push(...splitText(para, { max }))
    }
  }
  parts.forEach((text, i) => {
    if (text) out.push({ id: `reference:${owner}:c:${i}`, text, source: 'reference', title })
  })
  return out
}

// ---------- whole corpus ----------

function uniqueIds(passages) {
  const seen = new Map()
  return passages.map((p) => {
    const n = seen.get(p.id) || 0
    seen.set(p.id, n + 1)
    return n ? { ...p, id: `${p.id}~${n}` } : p
  })
}

/**
 * @param {{ documents?: object[]|object, resume?: object, jd?: string, referenceFiles?: any[] }} [input]
 * @returns {{ id: string, text: string, source: string, title?: string }[]}
 */
function buildCorpus({ documents, resume, jd, referenceFiles } = {}) {
  const out = []
  const docs = Array.isArray(documents) ? documents : documents && typeof documents === 'object' ? [documents] : []
  docs.forEach((doc, i) => out.push(...chunkDocument(doc, { owner: `d${i}` })))
  out.push(...chunkResume(resume))
  out.push(...chunkJd(jd))
  const files = Array.isArray(referenceFiles) ? referenceFiles : []
  const refs = []
  files.forEach((file, i) => refs.push(...chunkReference(file, i)))
  out.push(...refs.slice(0, REFERENCE_MAX_PASSAGES))
  return uniqueIds(out.filter((p) => p && p.text && p.text.trim())).slice(0, CORPUS_MAX_PASSAGES)
}

module.exports = {
  splitText,
  splitWithPrefix,
  chunkResume,
  chunkDocument,
  chunkJd,
  chunkReference,
  buildCorpus,
}
