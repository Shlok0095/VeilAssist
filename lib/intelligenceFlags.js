// Copyright (c) 2026 VeilAssist. All rights reserved.
// Central registry for intelligence / feature toggles.
// Tier model shared IntelligenceSettings:
//   core     — default-on quality features (master switch governs these)
//   advanced — opt-in; shown under Customize
//   dev      — reserved / diagnostics

/** @typedef {{ id: string, storeKey: string, label: string, description: string, group: string, tier: 'core'|'advanced'|'dev', defaultOn: boolean, implemented: boolean, phase?: number }} IntelligenceFlag */

/** @type {IntelligenceFlag[]} */
const INTELLIGENCE_FLAGS = [
  {
    id: 'routing',
    storeKey: 'intelligenceRoutingEnabled',
    label: 'Smart context routing',
    description: 'Include resume, JD, and reference files only when the question needs them.',
    group: 'Answer quality',
    tier: 'core',
    defaultOn: true,
    implemented: true,
  },
  {
    id: 'ltm',
    storeKey: 'longTermMemoryEnabled',
    label: 'Long-term memory',
    description: 'Retain meeting summaries locally and recall on backward-looking questions.',
    group: 'Memory',
    tier: 'core',
    defaultOn: true,
    implemented: true,
  },
  {
    id: 'modeDetect',
    storeKey: 'meetingModeAutoDetectEnabled',
    label: 'Auto-detect meeting type',
    description: 'Suggest a profile mode from live transcript keywords during Listen.',
    group: 'Meetings',
    tier: 'core',
    defaultOn: true,
    implemented: true,
  },
  {
    id: 'followUpContinuity',
    storeKey: 'followUpSourceContinuityEnabled',
    label: 'Follow-up source continuity',
    description: 'Bare follow-ups keep the same resume, documents, and meeting evidence as the prior answer.',
    group: 'Answer quality',
    tier: 'core',
    defaultOn: true,
    implemented: true,
  },
  {
    id: 'followUpDraft',
    storeKey: 'followUpDraftEnabled',
    label: 'Smart follow-up drafts',
    description: 'Generate a copy-ready follow-up email from session decisions (Meetings → session details).',
    group: 'Meetings',
    tier: 'advanced',
    defaultOn: false,
    implemented: true,
    phase: 4,
  },
  {
    id: 'vectorMemory',
    storeKey: 'vectorMemoryEnabled',
    label: 'Vector memory',
    description: 'Semantic recall over past meetings; keyword fallback always kept.',
    group: 'Memory',
    tier: 'advanced',
    defaultOn: true,
    implemented: true,
    phase: 6,
  },
  {
    id: 'globalMeetingSearch',
    storeKey: 'globalMeetingSearchEnabled',
    label: 'Search past meetings',
    description: 'Show the past-meeting search pill in the overlay.',
    group: 'Memory',
    tier: 'advanced',
    defaultOn: true,
    implemented: true,
    phase: 2,
  },
  {
    id: 'profileTreeV2',
    storeKey: 'profileTreeV2Enabled',
    label: 'Stronger candidate voice',
    description: 'Anchor answers to structured resume and JD sections in first person.',
    group: 'Answer quality',
    tier: 'advanced',
    defaultOn: true,
    implemented: true,
    phase: 1,
  },
  {
    id: 'answerDiversity',
    storeKey: 'answerDiversityEnabled',
    label: 'Answer diversity',
    description: 'Slight phrasing variation across similar asks so answers do not sound identical.',
    group: 'Answer quality',
    tier: 'advanced',
    defaultOn: false,
    implemented: true,
    phase: 3,
  },
  {
    id: 'referenceVectorIndex',
    storeKey: 'referenceVectorIndexEnabled',
    label: 'Reference file vectors',
    description: 'Embed playbook and reference chunks for semantic retrieval; keyword fallback always kept.',
    group: 'Answer quality',
    tier: 'advanced',
    defaultOn: false,
    implemented: true,
    phase: 9,
  },
]

const CORE_FLAG_KEYS = INTELLIGENCE_FLAGS.filter((f) => f.tier === 'core' && f.implemented).map((f) => f.storeKey)

const ADVANCED_GROUP_ORDER = ['Memory', 'Meetings', 'Answer quality']

function listIntelligenceFlags() {
  return INTELLIGENCE_FLAGS.slice()
}

function getFlagByStoreKey(storeKey) {
  return INTELLIGENCE_FLAGS.find((f) => f.storeKey === storeKey) || null
}

function listCoreFlags() {
  return INTELLIGENCE_FLAGS.filter((f) => f.tier === 'core' && f.implemented)
}

function listAdvancedFlags() {
  return INTELLIGENCE_FLAGS.filter((f) => f.tier === 'advanced')
}

/** True when every implemented core flag is currently on (missing key = defaultOn). */
function areCoreFlagsEnabled(get) {
  return listCoreFlags().every((flag) => {
    const v = get?.(flag.storeKey)
    if (v === undefined || v === null) return flag.defaultOn !== false
    return v !== false
  })
}

/**
 * Master switch: on → restore each core flag to its defaultOn; off → force all core flags false.
 * @returns {Record<string, boolean>}
 */
function applyMasterSwitch(enabled, set) {
  const next = {}
  for (const flag of listCoreFlags()) {
    const value = enabled ? flag.defaultOn !== false : false
    next[flag.storeKey] = value
    set?.(flag.storeKey, value)
  }
  return next
}

module.exports = {
  INTELLIGENCE_FLAGS,
  CORE_FLAG_KEYS,
  ADVANCED_GROUP_ORDER,
  listIntelligenceFlags,
  getFlagByStoreKey,
  listCoreFlags,
  listAdvancedFlags,
  areCoreFlagsEnabled,
  applyMasterSwitch,
}
