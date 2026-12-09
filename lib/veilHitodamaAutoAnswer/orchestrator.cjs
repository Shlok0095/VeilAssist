// Copyright (c) 2026 VeilAssist contributors.
// Hitodama Auto Answer — session orchestrator (clean-room). Original architecture.

'use strict';

const { createMomentClock } = require('./clock.cjs');
const { collapseSpaces, wordList, looksLikeAsk, sameAsk } = require('./text.cjs');
const { composeJudgeBrief, parseJudgeBlob } = require('./judgeBrief.cjs');
const { mergePolicy, shouldRespond } = require('./policy.cjs');

const PER_UTTERANCE = new Set([
  'openai', 'groq', 'local', 'whisper', 'local-whisper', 'google', 'deepgram', 'soniox',
]);

function acceptsLocalSpeechEndHint(provider) {
  const id = String(provider || '').toLowerCase().trim();
  if (!id) return false;
  if (PER_UTTERANCE.has(id)) return true;
  if (id.includes('whisper') || id.includes('rest')) return true;
  return false;
}

class HitodamaOrchestrator {
  constructor(host, thresholds, clock) {
    this.host = host || {};
    this.clock = clock || createMomentClock();
    this.policy = mergePolicy(thresholds);
    this._seq = 0;
    this._buffer = '';
    this._pending = null;
    this._lastDispatched = '';
    this._settleTimer = null;
    this._judgeAbort = null;
    this._awaitingFinalAfterHint = false;
    this._generationAtArm = 0;
  }

  setThresholds(t) {
    this.policy = mergePolicy(t);
  }

  onMeetingStart() {
    this._hardReset();
  }

  onModeChanged() {
    this._clearPending('mode');
    this._buffer = '';
  }

  onMeetingStop() {
    this._hardReset();
  }

  onEngineIdle() {
    this._clearPending('idle');
  }

  onProviderEndpoint() {
    this._armSettle(this.policy.settleMs);
  }

  onLocalSpeechEnd() {
    this._armSettle(this.policy.settleMs);
  }

  onLocalSpeechEndBeforeFinal() {
    this._awaitingFinalAfterHint = true;
    this._armSettle(this.policy.earlyJudgeMs);
  }

  onLocalSpeechStart() {
    if (this._awaitingFinalAfterHint) return;
    this._clearTimers();
  }

  onManualAnswerStarted() {
    this._clearPending('manual');
  }

  ingest(segment) {
    if (!segment || typeof segment !== 'object') return;
    const text = collapseSpaces(segment.text ?? segment.content ?? '');
    if (!text) return;
    const speaker = String(segment.speaker ?? segment.role ?? 'other').toLowerCase();
    if (speaker === 'user' || speaker === 'self' || speaker === 'local') return;

    const isFinal = segment.final !== false && segment.isPartial !== true;
    if (!isFinal && !this._awaitingFinalAfterHint) {
      return;
    }

    this._buffer = collapseSpaces(`${this._buffer} ${text}`).slice(-this.policy.maxBufferChars);
    if (this._awaitingFinalAfterHint && isFinal) {
      this._awaitingFinalAfterHint = false;
    }
    this._armSettle(this.policy.settleMs);
  }

  _hardReset() {
    this._clearPending('reset');
    this._buffer = '';
    this._lastDispatched = '';
    this._seq = 0;
    this._awaitingFinalAfterHint = false;
  }

  _clearTimers() {
    if (this._settleTimer) {
      clearTimeout(this._settleTimer);
      this._settleTimer = null;
    }
  }

  _clearPending(reason) {
    this._clearTimers();
    if (this._judgeAbort) {
      try { this._judgeAbort.abort(); } catch { /* ignore */ }
      this._judgeAbort = null;
    }
    this._pending = null;
    this.host.log?.(`[HitodamaAA] clearPending:${reason}`);
  }

  _armSettle(ms) {
    this._clearTimers();
    const wait = Math.max(0, Number(ms) || 0);
    this._settleTimer = setTimeout(() => {
      this._settleTimer = null;
      void this._evaluate();
    }, wait);
  }

  _hostOk() {
    try {
      if (this.host.isEnabled?.() !== true) return false;
      if (this.host.isMeetingActive?.() !== true) return false;
      if (this.host.engineAccepting?.() === false) return false;
      if (this.host.answerStreamActive?.() === true) return false;
      return true;
    } catch {
      return false;
    }
  }

  async _evaluate() {
    if (!this._hostOk()) return;
    const text = collapseSpaces(this._buffer);
    if (wordList(text).length < this.policy.minWords) return;
    if (!looksLikeAsk(text)) return;
    if (sameAsk(text, this._lastDispatched)) return;

    const generation = Number(this.host.meetingGeneration?.() || 0) || 0;
    this._generationAtArm = generation;
    this._seq += 1;
    const id = `${generation}-q${this._seq}`;

    let blob = null;
    if (typeof this.host.judgeCandidate === 'function') {
      const ac = new AbortController();
      this._judgeAbort = ac;
      try {
        const briefReq = {
          candidate: text,
          candidateText: text,
          text,
          recentTurns: safeTurns(this.host),
          modeName: this.host.modeName?.() ?? null,
          userName: this.host.userName?.() ?? null,
        };
        const raw = await this.host.judgeCandidate(briefReq, ac.signal);
        blob = parseJudgeBlob(raw);
      } catch (err) {
        this.host.log?.(`[HitodamaAA] judge error: ${err?.message || err}`);
        blob = null;
      } finally {
        if (this._judgeAbort === ac) this._judgeAbort = null;
      }
    }

    if (!this._hostOk()) return;
    if ((Number(this.host.meetingGeneration?.() || 0) || 0) !== generation) return;

    const heuristicOk = looksLikeAsk(text) && wordList(text).length >= this.policy.minWords;
    const respond = blob
      ? shouldRespond(blob, this.policy, heuristicOk)
      : heuristicOk;

    if (blob?.decision === 'hold') {
      this.host.log?.('[HitodamaAA] hold');
      return;
    }
    if (!respond) {
      if (blob?.decision === 'skip') this._buffer = '';
      return;
    }

    const score = blob ? blob.score : this.policy.heuristicFloor;
    if (!blob && score < this.policy.heuristicFloor) return;

    const question = {
      id,
      text,
      confidence: score,
      answerability: score,
      dialogueAct: blob?.act || 'ask',
      isFollowUp: /\b(and|also|then|follow(?:ing)?\s*up)\b/i.test(text),
      endpointSource: 'hitodama_settle',
      candidateGeneration: generation,
    };

    this._lastDispatched = text;
    this._buffer = '';
    this._pending = null;
    try {
      await this.host.dispatch(question, { reuseSpeculative: true });
    } catch (err) {
      this.host.log?.(`[HitodamaAA] dispatch error: ${err?.message || err}`);
    }
  }
}

function safeTurns(host) {
  try {
    const t = host.recentTurns?.();
    return Array.isArray(t) ? t : [];
  } catch {
    return [];
  }
}

function createHitodamaOrchestrator(host, thresholds, clock) {
  return new HitodamaOrchestrator(host, thresholds, clock);
}

/** Compatibility alias used by older VeilAssist wiring. */
function createSimpleAutoAnswerEngine(host, thresholds) {
  return createHitodamaOrchestrator(host, thresholds);
}

module.exports = {
  HitodamaOrchestrator,
  createHitodamaOrchestrator,
  createSimpleAutoAnswerEngine,
  acceptsLocalSpeechEndHint,
  composeJudgeBrief,
  buildJudgePrompt: composeJudgeBrief,
};
