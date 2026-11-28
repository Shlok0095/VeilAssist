// Copyright (c) 2026 VeilAssist. All rights reserved.
// Pure helpers for the overlay "/" skill picker (filter + keyboard selection).

/**
 * @param {Array<{ slug?: string, name?: string, description?: string }>} skills
 * @param {string} query after the leading '/'
 */
function filterSkills(skills, query) {
  const q = String(query || '')
    .trim()
    .toLowerCase()
    .replace(/^\//, '')
  const list = Array.isArray(skills) ? skills : []
  if (!q) return list.slice(0, 12)
  return list
    .filter((s) => {
      const slug = String(s?.slug || '').toLowerCase()
      const name = String(s?.name || '').toLowerCase()
      const desc = String(s?.description || '').toLowerCase()
      return slug.includes(q) || name.includes(q) || desc.includes(q)
    })
    .slice(0, 12)
}

/**
 * True when the input is in skill-picker mode: starts with `/` and has no space yet
 * (or only the skill token so far).
 * @param {string} value
 */
function isSkillPickerOpen(value) {
  const v = String(value || '')
  if (!v.startsWith('/')) return false
  const rest = v.slice(1)
  if (/\s/.test(rest)) return false
  return true
}

/**
 * Query string for filtering (without leading slash).
 * @param {string} value
 */
function skillPickerQuery(value) {
  if (!isSkillPickerOpen(value)) return ''
  return String(value || '').slice(1)
}

/**
 * Insert a chosen skill into the input value.
 * @param {string} value
 * @param {string} slug
 */
function applySkillPick(value, slug) {
  const id = String(slug || '').trim()
  if (!id) return value
  return `/${id} `
}

/**
 * Move highlight index with wrap.
 * @param {number} index
 * @param {number} delta
 * @param {number} length
 */
function moveSkillHighlight(index, delta, length) {
  if (!length) return 0
  const next = index + delta
  if (next < 0) return length - 1
  if (next >= length) return 0
  return next
}

module.exports = {
  filterSkills,
  isSkillPickerOpen,
  skillPickerQuery,
  applySkillPick,
  moveSkillHighlight,
}
