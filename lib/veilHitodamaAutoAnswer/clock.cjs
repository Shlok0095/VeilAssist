// Copyright (c) 2026 VeilAssist contributors.
// Hitodama Auto Answer — moment clock (clean-room). Original for VeilAssist remediation.

'use strict';

function createMomentClock(nowFn) {
  const read = typeof nowFn === 'function' ? nowFn : () => Date.now();
  return {
    now() {
      return Number(read()) || 0;
    },
  };
}

module.exports = { createMomentClock };
