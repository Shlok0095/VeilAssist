# Transcript flush fixes (2026-11-25)

Everything here comes from reading and testing this repo's own code. No outside implementation was used.

## What was wrong

| # | Problem | Where | Effect |
|---|---|---|---|
| 1 | After every successful manual Ask the overlay wiped ALL of its speech | `renderer/overlay/App.jsx` (`clearRollingSpeech` after the Ask, and again on `ai-thinking` false) | Anything said while the answer streamed, typically the interviewer's next question, vanished. A failed or aborted Ask wiped it too, so a retry had nothing to answer |
| 2 | The main-process buffer deleted any final whose sentence STARTED before the Ask snapshot | `lib/sessionMemory.js` `clearTranscriptThrough` (compared capture time) | A long sentence that finalized just after the snapshot was removed unseen |
| 3 | "Recent speech" was measured from the start of a segment | `lib/sessionMemory.js` `getTranscriptIfRecent` | A 6 s question looked stale (older than 3.5 s) the moment it finalized |
| 4 | A typed Ask skipped the flush while a sentence was still interim | `renderer/overlay/App.jsx` `skipFlush` | That sentence finalized after the snapshot and was then cleared |
| 5 | A flush with nothing pending waited the full 1.5 s | `lib/sttFlushUtils.js` (Deepgram, Soniox, ElevenLabs) | Up to 1.5 s added to the start of every such Ask |

## What changed

1. **Idle flush** (`lib/sttFlushUtils.js`, `deepgramStt.js`, `sonioxStt.js`, `elevenLabsStt.js`): the wait returns after a 350 ms grace period when nothing is pending and the provider shows no activity. Anything pending, or any interim that appears, still waits for the final as before.
2. **Typed Ask flush**: not skipped while a live interim segment exists.
3. **Consume exactly what the Ask used** (`lib/transcriptConsume.cjs` `consumeSegmentsByIds`, overlay): after a successful manual Ask only the finalized lines in its snapshot are removed. When a final arrives the matching interim is converted in place and keeps its old id, so a plain "id up to N" rule would have removed a sentence the Ask never saw.
4. **Main buffer by arrival time** (`lib/sessionMemory.js`): clear and freshness checks use when a line arrived, not when its segment began.
5. **Dev timing line**: the overlay console prints `[ask-flush] channels=… skipped=… waited=…ms` for every Ask.

## Tests

`scripts/test-stt-flush-idle.cjs` (10), `scripts/test-transcript-ask-consume.cjs` (7). Four older assertions encoded the old wipe-everything behaviour and were updated: `test-transcript-flush.cjs` (2), `e2e-transcript-flush-50.cjs` (1), `test-transcript-lifecycle.cjs` (1).

## Deliberately not changed

The local silence hold (1200 ms), the speech-ended hold (1200 ms) and Deepgram's utterance end (2800 ms) were raised on purpose so a long question with a thinking pause stays in one piece. Lowering them makes the live transcript commit sooner but splits any question whose pause is longer than the new value, and the Ask then sees the last fragment as the active question. This is a product trade-off, not a bug, and needs recorded interviews to tune, so the default is unchanged. It is now a setting: **Settings, Audio, Transcript speed** ("Balanced" is the old behaviour, "Fast" uses 700 ms holds, a 22-frame VAD hangover and a 1500 ms Deepgram utterance end). `lib/sttTiming.cjs` holds both profiles; the choice applies to the next sentence (Deepgram: next connection). A synthetic-audio test shows Balanced keeps a 0.9 s pause in one segment while Fast splits it.

## Not done yet

Recovery of speech lost during a dropped connection, and a stall watchdog for a provider that goes silent. Neither was found in this repo's STT path; both would be new features.
