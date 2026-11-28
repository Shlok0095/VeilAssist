// Copyright (c) 2026 VeilAssist. All rights reserved.
// Layout rule for answers written to the coding contract (Approach / Code / Complexity).
//
// The brief panel normally lifts the first paragraph into a takeaway and pulls every code block out into its own
// "Solution" section after the prose. For an answer built from the contract's headings that is wrong: the reader would
// see "Approach", an empty "Code" heading, "Complexity", and only then the code. Such an answer is shown in the order
// it was written.

const CODING_CONTRACT_HEADING_RE = /^(?:approach|technique|code|dry run|complexity|interviewer follow-up(?: points)?)\b/i

/**
 * @param {{ type: string, content?: string }[]} nodes parsed markdown nodes
 * @returns {boolean} true when at least two of the contract's headings are present
 */
export function isStructuredCodingAnswer(nodes) {
  let hits = 0
  for (const n of Array.isArray(nodes) ? nodes : []) {
    if (n && n.type === 'h2' && CODING_CONTRACT_HEADING_RE.test(String(n.content || '').trim())) hits += 1
  }
  return hits >= 2
}
