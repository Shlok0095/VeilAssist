#!/usr/bin/env node
// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * Live QA battery — coding → AI/ML (+ interviewer follow-ups / interrupts) → vision → footer ×3.
 * Mirrors the app Ask path (streamChat + NVIDIA pick + followUpResolver + memory) without the overlay UI.
 *
 *   node node_modules/electron/cli.js scripts/e2e-live-qa-battery.cjs
 *   NVIDIA_API_KEY=... node scripts/e2e-live-qa-battery.cjs
 *   VEILASSIST_EVAL_API_KEY=... node scripts/e2e-live-qa-battery.cjs --only=aiml
 *
 * Writes reports/live-qa-battery-<timestamp>.json
 */
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const ROOT = path.join(__dirname, '..')
const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').split('=').slice(1).join('=')
const ONLY = new Set(arg('only').split(',').filter(Boolean))
const want = (g) => !ONLY.size || ONLY.has(g)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const providers = require('../lib/providers.js')
const aiClient = require('../lib/aiClient.js')
const { resolveSystemPrompt } = require('../lib/defaultSystemPrompt.js')
const { getInterviewAnswerSuffixFromStore, getAnswerOutputRulesReminderFromStore } = require('../lib/interviewAnswerPrompt.cjs')
const { buildAiResponseLanguageBlock } = require('../lib/aiResponseLanguage.cjs')
const { formatAnsweredQuestionsBlock, clipTranscriptTail } = require('../lib/autoAnswerTranscript.cjs')
const { routeContext, formatAnswerContractBlock } = require('../lib/contextRouter.js')
const catalog = require('../lib/interviewSettingsCatalog.cjs')
const { pickNvidiaAskModel, isReasoningNvidiaModel } = require('../lib/nvidiaChatModels.cjs')
const { isMultimodalChatModel } = require('../lib/chatMultimodalModels')
const { createConversationMemoryService } = require('../lib/conversationMemoryService')
const {
  isAutoFollowUp,
  looksLikeSpokenFollowUp,
  resolveConversationFollowUp,
  resolveAutoFollowUp,
  rewriteBareFollowUp,
} = require('../lib/followUpResolver')

const CONTEXT_RULES = (() => {
  const m = fs.readFileSync(path.join(ROOT, 'main', 'index.js'), 'utf8').match(/const CONTEXT_ROUTING_RULES = `([\s\S]*?)`/)
  return m ? m[1] : ''
})()

const FOOTER_PRESETS = [
  { id: 'shorten', label: 'Shorten', prompt: 'Make your last answer shorter — keep the meaning, cut filler, ready to say out loud.' },
  { id: 'follow_up', label: 'Follow up', prompt: 'Suggest one concise follow-up line I can say next in this conversation.' },
  { id: 'code_hint', label: 'Code hint', prompt: 'Give a short coding hint for the current problem: approach first, then a small sketch — not a full dump unless I ask.' },
  { id: 'what_to_answer', label: 'What to answer', prompt: 'What should I say in response to the most recent question? Give a ready-to-speak answer.' },
]

const SESSION_ID = 'live-qa-battery'
const memory = createConversationMemoryService()

const results = []
let failed = 0
let lastAnswer = ''
let lastQuestion = ''
let answeredQuestions = []

function record(phase, name, ok, extra = {}) {
  results.push({ phase, name, ok, ...extra })
  if (!ok) failed += 1
  const speed = extra.firstMs != null ? ` first=${extra.firstMs}ms total=${extra.totalMs}ms` : ''
  const note = extra.note ? ` — ${String(extra.note).replace(/\s+/g, ' ').slice(0, 140)}` : ''
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  [${phase}] ${name}${speed}${note}`)
}

async function resolveApiKey() {
  const env = String(process.env.VEILASSIST_EVAL_API_KEY || process.env.NVIDIA_API_KEY || '').trim()
  if (env) return { key: env, source: 'env' }
  if (!process.versions.electron) return { key: '', source: 'none' }
  const { app } = require('electron')
  // Must match main/index.js BEFORE lib/store loads (Store binds userData at require time).
  app.setName('VeilAssist')
  app.setAppUserModelId('com.local.veilassist.v2')
  app.setPath('userData', path.join(app.getPath('appData'), 'VeilAssist-v2'))
  await app.whenReady()
  const { get } = require('../lib/store')
  const key = String(get('nvidiaKey') || get('apiKey') || '').trim()
  const provider = String(get('provider') || '').trim()
  return { key, source: key ? `electron-store(${provider || 'unknown'})` : 'none' }
}

function wordCountQ(value) {
  return String(value || '')
    .replace(/[?.!,]/g, '')
    .split(/\s+/)
    .filter(Boolean).length
}

function resolveFollowUpForAsk(question, { spoken = false, forceFollowUp = false } = {}) {
  const typed = resolveConversationFollowUp({ question, sessionId: SESSION_ID, memory })
  if (typed && !typed.needsClarification) {
    return {
      kind: typed.kind,
      surface: typed.currentQuestion,
      resolved: typed.resolvedQuestion || typed.currentQuestion,
      contextBlock: typed.contextBlock,
      answerType: typed.previousAnswerType || null,
    }
  }
  // Only treat as spoken/auto follow-up when explicitly interviewer-style, or a short cue.
  // Full new questions often contain "that"/"it" and must not steal prior-exchange context.
  const shortCue = wordCountQ(question) <= 12 && (isAutoFollowUp(question) || looksLikeSpokenFollowUp(question))
  if (spoken || forceFollowUp || shortCue) {
    const auto = resolveAutoFollowUp({
      question,
      sessionId: SESSION_ID,
      memory,
      detectorSaysFollowUp: spoken || forceFollowUp ? true : null,
    })
    if (auto) {
      const last = auto.turns[auto.turns.length - 1]
      const rewritten = rewriteBareFollowUp(auto.currentQuestion, last)
      return {
        kind: 'auto',
        surface: auto.currentQuestion,
        resolved: rewritten || auto.currentQuestion,
        contextBlock: auto.contextBlock,
        answerType: last?.answerType || null,
      }
    }
  }
  return null
}

function buildAsk(question, { transcript = '', prior = answeredQuestions, image = false, spoken = false, forceFollowUp = false } = {}) {
  const data = {
    transcriptDurationSeconds: 30,
    interviewCustomInstructions: '',
    answerStructure: 'star',
    responseFormat: 'bullets',
    answerLength: 'medium',
    aiResponseLanguage: '',
  }
  const store = { get: (k) => data[k] }
  const followUp = resolveFollowUpForAsk(question, { spoken, forceFollowUp })
  const routingQuery = followUp
    ? `${followUp.surface} ${followUp.resolved || ''} ${lastQuestion || ''}`.trim()
    : question
  const route = routeContext({
    userQuery: routingQuery,
    mode: 'technical-interview',
    profileAvailable: false,
    jdAvailable: false,
    hasLiveTranscript: !!transcript || spoken,
    source: spoken ? 'auto_speech' : 'manual_input',
  })
  const contract = route.answerContract
  const suffixOpts = { answerContract: contract, forceCodingContract: contract === 'coding_answer' }
  const contractBlock = contract ? formatAnswerContractBlock(contract) : ''
  const system =
    `${resolveSystemPrompt('')}${contractBlock}${CONTEXT_RULES}` +
    `${buildAiResponseLanguageBlock('')}\n\n---\n${getInterviewAnswerSuffixFromStore(store, suffixOpts)}`
  const parts = []
  const clipped = clipTranscriptTail(transcript, data.transcriptDurationSeconds)
  if (clipped) parts.push(`## AUDIO\n${clipped}`)
  if (followUp?.contextBlock) {
    parts.push(followUp.contextBlock)
  } else if (lastAnswer && /clarify|shorten|follow|hint|summar|brain|what should/i.test(question)) {
    parts.push(`## PREVIOUS_ANSWER\n${String(lastAnswer).slice(0, 2500)}`)
  }
  const askText = followUp?.resolved || question
  parts.push(`## QUESTION\n${askText}`)
  const answeredBlock = formatAnsweredQuestionsBlock(prior, data.transcriptDurationSeconds)
  if (answeredBlock) parts.push(answeredBlock)
  parts.push(getAnswerOutputRulesReminderFromStore(store, suffixOpts))
  return {
    system,
    user: parts.join('\n\n'),
    contract,
    maxTokens: catalog.maxTokensForAnswerLength(data.answerLength, { coding: contract === 'coding_answer' }),
    image,
    followUpKind: followUp?.kind || null,
    followUpSurface: followUp?.surface || null,
  }
}

async function send(built, { imageDataUrl, abortAfterMs = 0 } = {}) {
  const PROVIDER = String(process.env.VEILASSIST_EVAL_PROVIDER || 'nvidia').trim()
  const MODEL =
    String(process.env.VEILASSIST_EVAL_MODEL || '').trim() || providers.getModelForProvider(PROVIDER, () => undefined)
  const pick =
    PROVIDER === 'nvidia'
      ? pickNvidiaAskModel({ model: MODEL, hasScreenImage: !!imageDataUrl, screenOnly: !!imageDataUrl, contract: built.contract })
      : { model: MODEL, fallbacks: [] }
  const askModel = pick.model
  const content = imageDataUrl
    ? [
        { type: 'image_url', image_url: { url: imageDataUrl } },
        { type: 'text', text: built.user },
      ]
    : built.user
  const messages = [
    { role: 'system', content: built.system },
    { role: 'user', content },
  ]
  const controller = new AbortController()
  let abortTimer = null
  if (abortAfterMs > 0) abortTimer = setTimeout(() => controller.abort(), abortAfterMs)
  const t0 = Date.now()
  let text = ''
  let firstMs = 0
  let meta = { provider: PROVIDER, model: askModel }
  try {
    for await (const tok of aiClient.streamChat(
      PROVIDER,
      KEY,
      {
        messages,
        model: askModel,
        maxTokens: built.maxTokens,
        signal: controller.signal,
        userQuestion: built.user.slice(0, 200),
        fallbacks:
          PROVIDER === 'nvidia'
            ? pick.fallbacks
                .filter((id) => id !== askModel && isMultimodalChatModel('nvidia', id))
                .map((id) => ({ provider: 'nvidia', apiKey: KEY, model: id, maxTokens: built.maxTokens }))
            : [],
        firstTokenTimeoutMs: PROVIDER === 'nvidia' && isReasoningNvidiaModel(askModel) ? 20000 : 3500,
        onAttempt: (m) => {
          meta = m
        },
      },
      () => undefined,
    )) {
      if (!firstMs) firstMs = Date.now() - t0
      text += typeof tok === 'string' ? tok : tok?.text || tok?.content || ''
    }
    return {
      text,
      firstMs,
      totalMs: Date.now() - t0,
      model: meta.model,
      aborted: false,
      error: '',
    }
  } catch (e) {
    const msg = String(e?.message || e)
    const aborted = /abort/i.test(msg) || controller.signal.aborted
    return {
      text,
      firstMs,
      totalMs: Date.now() - t0,
      model: meta.model,
      aborted,
      error: aborted ? '' : msg.slice(0, 180),
    }
  } finally {
    if (abortTimer) clearTimeout(abortTimer)
  }
}

let KEY = ''

async function askOnce(phase, name, question, opts = {}) {
  const built = buildAsk(question, opts)
  const res = await send(built, opts)
  const minAnswerLen =
    opts.minAnswerLen ??
    (/\b(list|numbers?|labels?)\b/i.test(question) ? 6 : 20)
  const ok =
    !res.error &&
    (opts.expectAbort ? res.aborted || res.text.length > 0 : res.text.trim().length >= minAnswerLen)
  if (res.text.trim() && !opts.expectAbort) {
    lastAnswer = res.text.trim()
    lastQuestion = question
    answeredQuestions = [
      ...answeredQuestions,
      { question, answer: lastAnswer.slice(0, 600), at: Date.now() },
    ].slice(-8)
    memory.record({
      sessionId: SESSION_ID,
      userMessage: question,
      assistantAnswer: lastAnswer,
      mode: 'technical-interview',
      answerType: built.contract || 'general',
      looksLikeCodingAnswer: built.contract === 'coding_answer' || /```/.test(lastAnswer),
      timestamp: Date.now(),
    })
  } else if (res.text.trim() && opts.expectAbort) {
    // Partial stream before interviewer cut-in — keep lastAnswer for continuity checks, do not commit a full turn.
    lastAnswer = res.text.trim()
  }
  let qualityOk = true
  let qualityNote = ''
  if (!opts.expectAbort && opts.expectContext && lastAnswer) {
    // Soft: follow-up should not look like a brand-new encyclopedia dump ignoring the prior topic.
    const priorHint = String(opts.expectContext).toLowerCase()
    const hit = priorHint
      .split(/[^a-z0-9+]+/i)
      .filter((w) => w.length > 4)
      .slice(0, 6)
      .some((w) => lastAnswer.toLowerCase().includes(w))
    if (!hit && lastAnswer.length > 80) {
      qualityNote = 'follow-up may have lost prior-topic context'
      // Informational — do not fail the battery hard (model may paraphrase).
    }
  }
  const speedOk = opts.expectAbort || (res.firstMs > 0 && res.firstMs < 20000)
  const noteBits = [
    res.error,
    res.firstMs >= 8000 ? 'SLOW first-token (≥8s)' : res.firstMs > 0 && res.firstMs < 3500 ? 'fast first-token' : '',
    built.followUpKind ? `followUp=${built.followUpKind}` : '',
    qualityNote,
  ].filter(Boolean)
  record(phase, name, ok && speedOk && qualityOk, {
    firstMs: res.firstMs,
    totalMs: res.totalMs,
    model: res.model,
    aborted: res.aborted,
    contract: built.contract,
    followUpKind: built.followUpKind,
    preview: lastAnswer.slice(0, 220),
    note: noteBits.join(' · '),
    question,
  })
  await sleep(900)
  return res
}

function pngDataUrlFromFile(filePath) {
  const buf = fs.readFileSync(filePath)
  return `data:image/png;base64,${buf.toString('base64')}`
}

function makeTinyPng() {
  // 1x1 PNG
  const b64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  return `data:image/png;base64,${b64}`
}

async function phaseStealth() {
  console.log('\n── Stealth / selective capture ──')
  if (!process.versions.electron) {
    record('stealth', 'content-protection check needs Electron', false, { note: 're-run under electron' })
    return
  }
  const { BrowserWindow, screen } = require('electron')
  const win = new BrowserWindow({
    width: 320,
    height: 180,
    show: false,
    frame: false,
    transparent: true,
    skipTaskbar: true,
    webPreferences: { offscreen: false },
  })
  try {
    win.setContentProtection(true)
    const protectedOk = typeof win.isContentProtectionEnabled === 'function' ? win.isContentProtectionEnabled() : true
    record('stealth', 'setContentProtection(true) applied', !!protectedOk, {
      note: 'WDA_EXCLUDEFROMCAPTURE equivalent on Windows',
    })
  } catch (e) {
    record('stealth', 'setContentProtection(true) applied', false, { note: String(e?.message || e).slice(0, 120) })
  }
  // Destroy after a tick so Electron does not treat this as "all windows closed → quit" mid-battery.
  setTimeout(() => {
    try {
      if (!win.isDestroyed()) win.destroy()
    } catch {
      /* ignore */
    }
  }, 0)

  const shotDir = path.join(process.env.APPDATA || '', 'VeilAssist-v2', 'screenshots')
  const allPng = fs.existsSync(shotDir) ? fs.readdirSync(shotDir).filter((f) => f.endsWith('.png')) : []
  const selective = allPng.filter((f) => f.startsWith('selective-'))
  record('stealth', 'screenshot queue folder has captures', allPng.length > 0, {
    note: `${allPng.length} png (${selective.length} selective) in ${shotDir}`,
  })
  // Soft check: selective captures are created by Ctrl+Shift+H in-session; absence is informative, not a hard fail.
  record('stealth', 'selective captures observed (optional)', true, {
    note: selective.length
      ? `${selective.length} selective-*.png`
      : 'none yet — take one region shot in the app to populate; full-screen captures still present',
  })
  void screen
}

async function phaseCoding() {
  console.log('\n── Phase 1: Coding + follow-ups ──')
  await askOnce('coding', 'Q1 reverse linked list', 'Write a Python function that reverses a linked list in-place. Explain briefly.')
  await askOnce('coding', 'Q1 follow-up complexity', 'What is the time and space complexity of that solution?', {
    forceFollowUp: true,
    expectContext: 'linked list',
  })
  await askOnce('coding', 'Q1 interviewer: why iterative', 'why that approach instead of recursion?', {
    spoken: true,
    forceFollowUp: true,
    expectContext: 'reverse',
  })
  await askOnce('coding', 'Q2 two-sum', 'Given an array of integers and a target, return indices of two numbers that add up to target. Prefer O(n).')
  await askOnce(
    'coding',
    'Q2 interrupted while coding',
    'Write a full production-ready two-sum with input validation, tests, and a detailed walkthrough of every line.',
    { expectAbort: true, abortAfterMs: 2000 },
  )
  await askOnce('coding', 'Q2 interviewer cut-in', 'Sorry — just the edge cases for now.', {
    spoken: true,
    forceFollowUp: true,
    transcript:
      'Interviewer: Write a full production-ready two-sum…\nMe: Sure, starting with the hash map approach…\nInterviewer: Sorry — just the edge cases for now.',
    expectContext: 'two',
  })
  await askOnce('coding', 'Q2 follow-up edge cases', 'What edge cases should I mention in an interview for two-sum?')
  await askOnce('coding', 'Q3 debounce', 'Explain how to implement debounce in JavaScript in under 8 lines of reasoning, then show code.')
  await askOnce('coding', 'Q3 bare: show code', 'show code', {
    spoken: true,
    forceFollowUp: true,
    expectContext: 'debounce',
  })
}

async function phaseAiml() {
  console.log('\n── Phase 2: AI/ML + interviewer follow-ups + interrupts ──')

  // Seed topic
  await askOnce('aiml', 'Q4 overfitting', 'What is overfitting in machine learning, and how do you detect it?')

  // Normal interviewer probes (typed + spoken-style bare follow-ups)
  await askOnce('aiml', 'Q4 probe: why that', 'why that?', {
    spoken: true,
    forceFollowUp: true,
    expectContext: 'overfitting',
  })
  await askOnce('aiml', 'Q4 probe: example', 'can you give an example of that?', {
    spoken: true,
    forceFollowUp: true,
    expectContext: 'overfitting',
  })
  await askOnce('aiml', 'Q4 probe: production', 'And what would you watch for in production?', {
    spoken: true,
    forceFollowUp: true,
    expectContext: 'overfitting',
  })
  await askOnce('aiml', 'Q4 probe: regularisation', 'Name three regularisation techniques and when you would pick each.', {
    expectContext: 'overfitting',
  })

  // New topic, then interviewer cuts mid-answer and redirects
  await askOnce('aiml', 'Q5 attention', 'Explain self-attention in transformers in plain interview language.')
  await askOnce(
    'aiml',
    'Q5 interrupted mid-stream (long answer)',
    'Explain backpropagation step by step with a tiny numeric example, take your time and walk through every step carefully.',
    { expectAbort: true, abortAfterMs: 2200 },
  )
  // Interviewer from the other side cuts in with a redirect follow-up
  await askOnce(
    'aiml',
    'Q5 interviewer cut-in redirect',
    'Sorry to cut you off — how does that compare to fine-tuning an LLM?',
    {
      spoken: true,
      forceFollowUp: true,
      transcript:
        'Interviewer: Explain backpropagation step by step.\nMe: Sure, so first we compute the loss…\nInterviewer: Sorry to cut you off — how does that compare to fine-tuning an LLM?',
      expectContext: 'fine-tuning',
    },
  )
  await askOnce('aiml', 'Q5 resume after interrupt', 'Continue briefly: what is the key intuition of backprop in one sentence?', {
    spoken: true,
    forceFollowUp: true,
    expectContext: 'backprop',
  })

  // Rapid interviewer follow-ups after a solid answer
  await askOnce('aiml', 'Q6 RAG vs fine-tune', 'When should a product use RAG instead of fine-tuning an LLM? Give 3 crisp reasons.')
  await askOnce('aiml', 'Q6 interrupt: latency', 'Wait — what about latency?', {
    spoken: true,
    forceFollowUp: true,
    expectContext: 'RAG',
  })
  await askOnce(
    'aiml',
    'Q6 interrupt mid-elaboration',
    'Walk me through a full RAG pipeline end to end including chunking, embeddings, retrieval, reranking, and citation — be thorough.',
    { expectAbort: true, abortAfterMs: 1800 },
  )
  await askOnce(
    'aiml',
    'Q6 interviewer follow-up after cut',
    'Okay but practically — when would fine-tuning still win?',
    {
      spoken: true,
      forceFollowUp: true,
      transcript:
        'Interviewer: Walk me through a full RAG pipeline…\nMe: First you chunk documents…\nInterviewer: Okay but practically — when would fine-tuning still win?',
      expectContext: 'fine-tuning',
    },
  )
  await askOnce('aiml', 'Q6 bare: tell me more', 'tell me more', {
    spoken: true,
    forceFollowUp: true,
    expectContext: 'fine-tuning',
  })
  await askOnce('aiml', 'Q6 bare: go on', 'go on', {
    spoken: true,
    forceFollowUp: true,
  })
}


/** A screenshot-like PNG that contains a visible question, drawn with @napi-rs/canvas (no real screen content). */
function makeQuestionPng(lines) {
  const { createCanvas } = require('@napi-rs/canvas')
  const canvas = createCanvas(900, 360)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#16181d'
  ctx.fillRect(0, 0, 900, 360)
  ctx.fillStyle = '#e8eaf0'
  ctx.font = 'bold 40px sans-serif'
  lines.forEach((line, i) => ctx.fillText(line, 40, 90 + i * 64))
  return `data:image/png;base64,${canvas.toBuffer('image/png').toString('base64')}`
}

async function phaseVision() {
  console.log('\n── Phase 3: Screenshot / vision asks ──')
  // A synthetic image only. It used to pick the newest file in the user's own screenshot queue and upload it to the
  // provider; set VEILASSIST_EVAL_IMAGE to test with a picture of your choice.
  let image = makeQuestionPng(['Interviewer:', 'Explain the difference', 'between a mutex and a semaphore.'])
  const envImg = String(process.env.VEILASSIST_EVAL_IMAGE || '').trim()
  if (envImg && fs.existsSync(envImg)) image = pngDataUrlFromFile(envImg)

  const visionQs = [
    'What do you see on screen? Answer in one short sentence.',
    'Is there any code or UI text visible? If yes, quote the most important line.',
    'If this were an interview screen share, what should I say first?',
    'List any numbers or labels you can read.',
    'Suggest one clarifying question I should ask about this screen.',
  ]
  for (let i = 0; i < visionQs.length; i += 1) {
    await askOnce('vision', `V${i + 1} ${visionQs[i].slice(0, 40)}`, visionQs[i], { imageDataUrl: image, image: true })
  }
}

async function phaseChipScreenshot() {
  console.log('\n── Phase 6: "What to answer" with a screenshot in the queue ──')
  // The presets file is an ES module for the renderer; Electron's Node cannot import a .js ESM here, so evaluate it.
  const presetsSrc = fs.readFileSync(path.join(ROOT, 'renderer', 'overlay', 'actionChipPresets.js'), 'utf8').replace(/^export /gm, '')
  const { ACTION_CHIP_PRESETS, promptForChip } = new Function(`${presetsSrc}\nreturn { ACTION_CHIP_PRESETS, promptForChip }`)()
  const chip = ACTION_CHIP_PRESETS.find((c) => c.id === 'whatToSay')
  const image = makeQuestionPng(['Interviewer:', 'Explain the difference', 'between a mutex and a semaphore.'])
  const nothing = /(nothing|anything) to answer|no (conversation|question)|haven.t (asked|received)/i
  // Information only: the old prompt, with the same screenshot attached.
  const old = await send(buildAsk(chip.prompt, { image: true }), { imageDataUrl: image })
  console.log(`    old prompt answer: ${old.text.replace(/\s+/g, ' ').slice(0, 110)}`)
  await askOnce('chipshot', 'What to answer + queued screenshot', promptForChip(chip, true), { imageDataUrl: image, image: true })
  const answer = lastAnswer
  record('chipshot', 'the answer is about what the screenshot shows (mutex / semaphore)', /mutex|semaphore/i.test(answer), { note: answer.slice(0, 120) })
  record('chipshot', 'it does not say there is nothing to answer', !nothing.test(answer))
}

async function phaseFooter() {
  console.log('\n── Phase 5: Footer options ×3 each (on last coding/AI context) ──')
  // Seed a last answer if prior phases skipped
  if (!lastAnswer) {
    await askOnce('footer', 'seed answer', 'In one paragraph: how does a hash map solve two-sum?')
  }
  for (const chip of FOOTER_PRESETS) {
    for (let round = 1; round <= 3; round += 1) {
      const res = await askOnce('footer', `${chip.label} #${round}`, chip.prompt)
      const text = String(res.text || '')
      let quality = true
      let note = ''
      if (chip.id === 'shorten' && lastAnswer && text.length > lastAnswer.length * 1.2) {
        quality = false
        note = 'shorten produced longer text'
      }
      if (chip.id === 'brainstorm' && !(text.match(/\n|•|-|\d\./g) || []).length) {
        note = 'brainstorm may lack list structure'
      }
      if (chip.id === 'clarify' && text.length < 10) quality = false
      if (!quality) {
        failed += 1
        results[results.length - 1].ok = false
        results[results.length - 1].note = note || results[results.length - 1].note
        console.log(`  FAIL  [footer] quality ${chip.label} #${round} — ${note}`)
      }
    }
  }
}

async function main() {
  console.log('\n══ VeilAssist live QA battery ══\n')
  const resolved = await resolveApiKey()
  KEY = resolved.key
  if (process.versions.electron) {
    const { app } = require('electron')
    app.on('window-all-closed', (e) => {
      // Keep the process alive until we call app.exit after the battery finishes.
      if (e && typeof e.preventDefault === 'function') e.preventDefault()
    })
  }
  if (!KEY) {
    // A live check: without a key it is reported as skipped (exit 0), never as a failure.
    console.log('SKIPPED: a live check. Run under Electron (saved nvidiaKey) or set NVIDIA_API_KEY / VEILASSIST_EVAL_API_KEY.')
    process.exitCode = 0
    if (process.versions.electron) {
      const { app } = require('electron')
      setTimeout(() => app.exit(0), 50)
    }
    return
  }
  console.log(`Key source: ${resolved.source}`)

  try {
    if (want('stealth')) await phaseStealth()
    if (want('coding')) await phaseCoding()
    if (want('aiml')) await phaseAiml()
    if (want('vision')) await phaseVision()
    if (want('footer')) await phaseFooter()
    if (want('chipshot')) await phaseChipScreenshot()
  } catch (e) {
    console.error('Battery crashed:', e)
    failed += 1
    results.push({ phase: 'runner', name: 'uncaught', ok: false, note: String(e?.stack || e).slice(0, 400) })
  }

  const outDir = path.join(ROOT, 'reports')
  fs.mkdirSync(outDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const outFile = path.join(outDir, `live-qa-battery-${stamp}.json`)
  const slow = results.filter((r) => r.firstMs >= 8000)
  const summary = {
    at: new Date().toISOString(),
    failed,
    total: results.length,
    passed: results.length - failed,
    slowFirstTokenCount: slow.length,
    medianFirstMs: median(results.map((r) => r.firstMs).filter(Boolean)),
    medianTotalMs: median(results.map((r) => r.totalMs).filter(Boolean)),
    results,
  }
  fs.writeFileSync(outFile, JSON.stringify(summary, null, 2))
  console.log(`\n── Summary ──`)
  console.log(`  ${summary.passed}/${summary.total} passed · failed=${failed}`)
  console.log(`  median first-token=${summary.medianFirstMs}ms · median total=${summary.medianTotalMs}ms · slow(≥8s)=${slow.length}`)
  console.log(`  report: ${outFile}`)

  process.exitCode = failed ? 1 : 0
  if (process.versions.electron) {
    const { app } = require('electron')
    setTimeout(() => app.exit(process.exitCode || 0), 80)
  }
}

function median(nums) {
  const a = nums.filter((n) => Number.isFinite(n)).sort((x, y) => x - y)
  if (!a.length) return null
  const m = Math.floor(a.length / 2)
  return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2)
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
  if (process.versions.electron) {
    try {
      require('electron').app.exit(1)
    } catch {
      /* ignore */
    }
  }
})
