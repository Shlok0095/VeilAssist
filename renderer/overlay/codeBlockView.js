// Copyright (c) 2026 VeilAssist. All rights reserved.
// Pure helpers for the answer panel's code block (kept out of the component so they can be tested without a window).

const LANGUAGE_DISPLAY_NAMES = {
  javascript: 'JavaScript',
  js: 'JavaScript',
  typescript: 'TypeScript',
  ts: 'TypeScript',
  jsx: 'JSX',
  tsx: 'TSX',
  python: 'Python',
  py: 'Python',
  bash: 'Bash',
  sh: 'Bash',
  shell: 'Bash',
  zsh: 'Bash',
  json: 'JSON',
  html: 'HTML',
  xml: 'XML',
  css: 'CSS',
  scss: 'SCSS',
  sql: 'SQL',
  yaml: 'YAML',
  yml: 'YAML',
  markdown: 'Markdown',
  md: 'Markdown',
  cpp: 'C++',
  'c++': 'C++',
  c: 'C',
  csharp: 'C#',
  cs: 'C#',
  java: 'Java',
  kotlin: 'Kotlin',
  swift: 'Swift',
  go: 'Go',
  rust: 'Rust',
  rs: 'Rust',
  ruby: 'Ruby',
  rb: 'Ruby',
  php: 'PHP',
  plaintext: 'Text',
  text: 'Text',
}

/** The language label on the code chip: a proper name (Python, JavaScript, C++), never the raw fence tag. */
export function displayLanguageName(lang) {
  const key = String(lang || '').trim().toLowerCase()
  if (!key) return 'Code'
  return LANGUAGE_DISPLAY_NAMES[key] || key[0].toUpperCase() + key.slice(1)
}

/** The gutter text for a code block: "1\n2\n3", one number per line, ignoring a single trailing newline. */
export function codeLineNumbers(content) {
  const text = String(content ?? '').replace(/\n$/, '')
  const count = text === '' ? 1 : text.split('\n').length
  return Array.from({ length: count }, (_, i) => i + 1).join('\n')
}

/** Which sides of a horizontally scrolling block still hide code (drives the edge fades). */
export function codeOverflowSides(scrollLeft, clientWidth, scrollWidth, slack = 2) {
  const max = Math.max(0, scrollWidth - clientWidth)
  if (max <= slack) return { left: false, right: false }
  return { left: scrollLeft > slack, right: scrollLeft < max - slack }
}
