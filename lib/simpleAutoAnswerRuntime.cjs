// Copyright (c) 2026 VeilAssist. All rights reserved.
// Owns the Simple Auto Answer engine in the main process and bridges STT → judge → overlay Ask.

const { createSimpleAutoAnswerEngine, acceptsLocalSpeechEndHint } = require('./simpleAutoAnswerEngine.cjs')
const { evaluateAutoAnswerGate } = require('./autoAnswerGate.cjs')

/** Providers here that transcribe a segment only after it ends, beyond the ones Natively's list already covers. */
const PER_UTTERANCE_PROVIDERS = new Set(['google'])

/** Generation a question was scheduled in, from its id (7-q3 -> 7); null when the id carries none. */
function generationFromQuestionId(id) {
  const m = /^(\d+)-q\d+$/.exec(String(id ?? ''))
  return m ? Number(m[1]) : null
}

/**
 * @param {{
 *   isEnabled: () => boolean,
 *   isMeetingActive: () => boolean,
 *   meetingGeneration: () => number,
 *   engineAccepting: () => boolean,
 *   answerStreamActive: () => boolean,
 *   recentTurns: () => Array<{ role: string, text: string, at?: number }>,
 *   dispatchToOverlay: (question: string, meta?: object) => void,
 *   judgeCandidate?: (req: object, signal: AbortSignal) => Promise<string|null>,
 *   modeName?: () => string|null,
 *   userName?: () => string|null,
 *   log?: (line: string) => void,
 * }} deps
 */
function createSimpleAutoAnswerRuntime(deps) {
  let engine = null
  let lastDispatched = ''

  function host() {
    return {
      isEnabled: () => deps.isEnabled() === true,
      isMeetingActive: () => deps.isMeetingActive() === true,
      meetingGeneration: () => Number(deps.meetingGeneration()) || 0,
      engineAccepting: () => deps.engineAccepting() !== false,
      answerStreamActive: () => deps.answerStreamActive() === true,
      recentTurns: () => {
        try {
          return deps.recentTurns() || []
        } catch {
          return []
        }
      },
      dispatch: (question, opts = {}) => {
        // Engine passes a question object `{ id, text, ... }` (SimpleAutoAnswer.deliver).
        const q = String(
          typeof question === 'string'
            ? question
            : question?.text || question?.question || '',
        ).trim()
        if (!q) return
        // The engine stamps each question id with the meeting generation it was scheduled in (${generation}-q),
        // so a question scheduled before a meeting reset is dropped here, not answered into the new meeting.
        const generationNow = Number(deps.meetingGeneration()) || 0
        const scheduledIn = generationFromQuestionId(typeof question === 'object' ? question?.id : undefined)
        const gate = evaluateAutoAnswerGate({
          enabled: deps.isEnabled() === true,
          meetingActive: deps.isMeetingActive() === true,
          generationNow,
          generationAtSchedule: scheduledIn ?? generationNow,
          lastQuestion: q,
          lastAnsweredQuestion: lastDispatched,
          engineAccepting: deps.engineAccepting() !== false,
        })
        if (!gate.dispatch) {
          deps.log?.(`[AutoAnswer] gate blocked: ${gate.reason}`)
          return
        }
        lastDispatched = gate.question
        deps.dispatchToOverlay(gate.question, {
          reuseSpeculative: !!opts.reuseSpeculative,
          questionId: typeof question === 'object' ? question?.id : undefined,
        })
      },
      judgeCandidate: deps.judgeCandidate
        ? (req, signal) => deps.judgeCandidate(req, signal)
        : undefined,
      modeName: () => (typeof deps.modeName === 'function' ? deps.modeName() : null),
      userName: () => (typeof deps.userName === 'function' ? deps.userName() : null),
      log: (line) => deps.log?.(line),
      logContent: (label, text) => deps.log?.(`[AutoAnswer:text] ${label} “${text}”`),
    }
  }

  function ensure() {
    if (!engine) engine = createSimpleAutoAnswerEngine(host())
    return engine
  }

  return {
    onMeetingStart() {
      lastDispatched = ''
      ensure().onMeetingStart()
    },
    onMeetingStop() {
      ensure().onMeetingStop()
      lastDispatched = ''
    },
    onEngineIdle() {
      ensure().onEngineIdle()
    },
    onProviderEndpoint() {
      ensure().onProviderEndpoint()
    },
    onLocalSpeechEnd(sttProvider) {
      const eng = ensure()
      const id = String(sttProvider || '')
      // Our Google engine uploads one REST request per utterance (its final comes after the stop), unlike Natively's
      // streaming Google, so it is handled like the other per-utterance providers.
      if (acceptsLocalSpeechEndHint(id) && !PER_UTTERANCE_PROVIDERS.has(id)) eng.onLocalSpeechEnd()
      else if (id && id !== 'none') eng.onLocalSpeechEndBeforeFinal()
    },
    onLocalSpeechStart() {
      ensure().onLocalSpeechStart()
    },
    onManualAnswerStarted() {
      ensure().onManualAnswerStarted?.()
    },
    /**
     * @param {{
     *   text: string,
     *   final?: boolean,
     *   speaker?: 'interviewer'|'user',
     *   sttProvider?: string,
     *   punctuationSource?: string,
     *   confidence?: number,
     *   timestamp?: number,
     * }} segment
     */
    ingest(segment) {
      const text = String(segment?.text || '').trim()
      if (!text) return
      ensure().ingest({
        speaker: segment.speaker === 'user' ? 'user' : 'interviewer',
        text,
        timestamp: Number(segment.timestamp) || Date.now(),
        final: segment.final !== false,
        confidence: Number.isFinite(Number(segment.confidence)) ? Number(segment.confidence) : 1,
        origin: 'stt',
        sttProvider: segment.sttProvider || 'unknown',
        punctuationSource: segment.punctuationSource || 'unknown',
      })
    },
    markAnswered(question) {
      const q = String(question || '').trim()
      if (q) lastDispatched = q
    },
  }
}

/**
 * Map our detect-question verdict into the JSON string SimpleAutoAnswer's parseJudgeVerdict expects.
 */
function detectVerdictToJudgeJson(detectRes, candidateText) {
  const question = String(detectRes?.question || '').trim()
  const final = detectRes?.questionFinal === true || detectRes?.ok === true && !!question
  const okAsk = !!question && (detectRes?.questionFinal !== false)
  const payload = {
    is_ask: okAsk,
    directed_at_user: okAsk,
    complete: final || !okAsk,
    answerability: okAsk ? (final ? 0.95 : 0.55) : 0.1,
    act: okAsk ? (final ? 'general_question' : 'incomplete') : 'statement',
    question_text: question || candidateText || '',
    action: okAsk && final ? 'answer' : 'silent',
  }
  return JSON.stringify(payload)
}

module.exports = {
  generationFromQuestionId,
  createSimpleAutoAnswerRuntime,
  detectVerdictToJudgeJson,
}
