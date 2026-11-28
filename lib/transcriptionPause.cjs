// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * Soft mute for Listen: while paused, PCM going to STT is replaced with silence
 * so providers stay connected without ingesting speech. Provider-agnostic.
 */

const LEVEL_INTERVAL_MS = 120

function level(chunk) {
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk || [])
  const step = 10
  let sum = 0
  let count = 0
  for (let i = 0; i + 1 < buf.length; i += 2 * step) {
    const v = buf.readInt16LE(i)
    sum += v * v
    count += 1
  }
  if (count === 0) return 0
  return Math.min(Math.sqrt(sum / count) / 1e4, 1)
}

class TranscriptionPause {
  constructor() {
    this.paused = false
    this.listeners = new Set()
  }

  isPaused() {
    return this.paused
  }

  /** @returns {boolean} whether the value changed */
  setPaused(paused) {
    const next = Boolean(paused)
    if (this.paused === next) return false
    this.paused = next
    for (const listener of this.listeners) {
      try {
        listener(next)
      } catch {
        /* ignore listener errors */
      }
    }
    return true
  }

  /** Pass-through when live; zeros of the same length while paused. */
  gate(chunk) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk || [])
    return this.paused ? Buffer.alloc(buf.length) : buf
  }

  onChange(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}

class AudioLevelMeter {
  constructor(send, now = Date.now) {
    this.send = send
    this.now = now
    this.mic = 0
    this.system = 0
    this.lastSent = 0
  }

  note(channel, value) {
    const ch = String(channel || '').toLowerCase()
    const v = Math.max(0, Math.min(1, Number(value) || 0))
    if (ch === 'sys' || ch === 'system' || ch === 'interviewer') this.system = v
    else this.mic = v
    const t = this.now()
    if (t - this.lastSent < LEVEL_INTERVAL_MS) return
    this.lastSent = t
    try {
      this.send?.({ mic: this.mic, system: this.system, atMs: t })
    } catch {
      /* ignore */
    }
  }

  reset() {
    this.mic = 0
    this.system = 0
    this.lastSent = 0
  }
}

module.exports = {
  LEVEL_INTERVAL_MS,
  level,
  TranscriptionPause,
  AudioLevelMeter,
}
