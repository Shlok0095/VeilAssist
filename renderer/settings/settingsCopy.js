/** Normalize single-line settings copy: no em/en dashes. Skips multi-line markdown. */
export function polishCopy(text) {
  if (text == null || text === '') return text
  const raw = String(text)
  if (raw.includes('\n')) return raw
  // A dash becomes a sentence break, so the next word starts a sentence: capitalise it ("mirror — kept" -> "mirror. Kept").
  return raw
    .replace(/\s*[—–]\s*([a-z])/g, (_, c) => `. ${c.toUpperCase()}`)
    .replace(/\s*—\s*/g, '. ')
    .replace(/\s*–\s*/g, '. ')
    .replace(/\.\s*\./g, '.')
    .trim()
}
