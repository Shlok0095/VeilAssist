# VeilAssist completeness plan (2026-11-26)

Goal: every feature a meeting and interview assistant should have is present in the app, wired end to end, and tested. Nothing that works today is removed: all speech providers (Groq, OpenAI, NVIDIA, Deepgram, ElevenLabs, Azure, Google, Soniox, on-device), all AI providers (Groq, NVIDIA, OpenRouter, OpenAI, Anthropic, Google, DeepSeek, custom) and every key field stay. `scripts/test-provider-baseline.cjs` fails if one is dropped.

**NVIDIA chat + NVIDIA Parakeet STT stay.** Methods may change; these vendors are not removed.

## How this plan was made

- Measured with wiring audits, panel re-audit, capability matrix, and automated tests.
- Each phase lands with tests; do not drop providers covered by `scripts/test-provider-baseline.cjs`.

## Status snapshot

| Phase | Status |
|---|---|
| **0** Honest baseline | **Done** |
| **1** Confirmed wiring defects | **Done** (including Ask-path leftovers) |
| **2.1** Past-meeting memory/search | **Done** |
| **2.2** Skills, JD, `/` picker, DOCX | **Done** |
| **2.3** Listen languages + Stop flush | **Done** |
| **2.4** Stealth notification gap | **Done** (native toasts skipped while stealth on) |
| **2.5** Screenshots → Ask | **Done** (Ctrl+H queue feeds vision on Ask) |
| **2.6** Key-less local LLMs | **Done** (custom + localhost / LAN) |
| **3** Answer quality / modes | **Done** — 6 modes, source badges, coding/technical contract polish |
| **4** Meetings / notes | **Done** — ask-about-meeting, export, follow-up, send |
| **5** Integrations | **Done** — connectors + webhook path for Linear/Jira/Asana; diagnostic + local usage (no payments) |
| **RCI** Intelligence / Retrieval / Connectors chrome | **Done** |
| **Selective screenshot + disguise + follow-up rewrite** | **Done** |
| **7** Transcription manners (provider-agnostic) | **Done** — see section below |
| **8** Reference follow-up + coding lane | **Done** — `followUpRewrite`, `codingFollowup`, `codingShape`, `codingPromptSignals`, `referentScopeCheck`, active coding state |
| **8b** Ask latency + General parity | **Done** — queued vision resize (`visionImageEncode`), screen-led skip retrieval, fast VL fallbacks, STT stall reconnect, General UI (Protect / Ambient / Auto Answer BETA) |
| **6** Docs rewrite | **Partial** — this plan current; user-guide chapters may still lag |

## Phase 0–2.6 (done)

See earlier commits: Ask isolation, past-meeting search, Skills/JD/DOCX, listen languages, STT flush, stealth notifications, screenshot queue → Ask, key-less custom LLMs. Provider baseline stays green.

## Phase 3 (done)

- Built-in modes: Interview, Meeting, Sales, Recruiting, Lecture, General (`lib/builtinModes.cjs`, `builtinModesV2`).
- Overlay source badges on `ai-start` (`lib/answerSources.cjs`).
- Coding contract: approach + edge-case note; technical contract: mechanism → example → tradeoff.

## Phase 4 (done)

- Meeting details: ask about this meeting (`meeting-sessions:ask` + `lib/meetingAsk.cjs`).
- Follow-up draft, export, Send to… already wired.

## Phase 5 (done)

- Connectors: Slack, Notion, Gmail, HubSpot, Affinity, Webhook (Linear/Jira/Asana via webhook automation — no OAuth billing surface).
- About → local usage counters + diagnostic JSON export (secrets masked).
- Speaker labels toggle (`speakerDiarizationEnabled`) for all cloud STT (Deepgram/Soniox word-level; others gap-based on system audio).

## RCI settings chrome (done)

- **Intelligence** tab restored: Enable smart features master, core flags (routing / LTM / mode detect / follow-up continuity), Clear memory, Customize advanced. **External recall** section is visible but **not connected** (controls disabled; honesty test in `scripts/test-external-recall-honesty.cjs`).
- **Retrieval**: Find-the-right-passages master card + Embedding / Reranker / Fallback / Index stage cards.
- **Connectors**: Connections section + Send-a-recap master card (webhook path for Linear/Jira/Asana; no billing OAuth).
- Ask path: `followUpSourceContinuity` + `contextSourcesUsed` on conversation turns (`lib/followUpSourceContinuity.cjs`).

## Selective screenshot + disguise (done)

- **Selective screenshot**: Ctrl+Shift+H cropper; crops into the screenshot queue (`lib/cropperWindowHelper.cjs`, `screenshotQueue.takeSelectiveScreenshot`).
- **Process disguise**: Privacy → Process disguise (`off` / Terminal / Activity Monitor / System Settings) via `process.title` + `app.setName` (`lib/processDisguise.cjs`).
- **Follow-up rewrite**: bare follow-ups get type-aware `resolvedQuestion`; turns store `answerType` / `looksLikeCodingAnswer`.

## Phase 7 — Transcription manners (done)

Live dual-channel transcription manners, **provider-agnostic** (NVIDIA Parakeet over NIM gRPC, Deepgram, Soniox, ElevenLabs, local STT, etc.).

| Piece | File(s) | Behavior |
|---|---|---|
| Speech edge / turn-taking | `lib/speechEdge.cjs`, overlay + `main/index.js` | mic→user / sys→interviewer; joint state; `msSinceOtherEdge`; Ask uses interviewer-spoke-recently for spoken follow-ups |
| Soft-mute pause | `lib/transcriptionPause.cjs` | Pause feeds silence to STT; sockets stay up; audio levels to overlay |
| Pause Settings UI | `renderer/settings/SpeechSettingsPanel.jsx` | **Pause transcription** → IPC `transcription:set-paused` / `transcription:get-paused` |
| Speaker normalize + chunk | `lib/transcriptSpeaker.cjs`, `lib/transcriptChunker.cjs` | Me/Participant canonical labels; filler/dupe clean; overlapping chunks for meeting Ask |
| Stall watchdog | `lib/sttStallWatchdog.cjs` | PCM flowing + no transcript → reconnect (incl. Parakeet) |
| Speaker labels | `lib/sttDiarization.cjs` | Deepgram + Soniox word-level; Parakeet/others: gap-based Speaker N on system audio. Settings toggle for **all cloud** STT |
| ElevenLabs shadow probes | `lib/elevenLabsShadowProbe.cjs`, `lib/elevenLabsStt.js` | Silent socket + flowing PCM → parallel probe → reconnect primary |
| Ask flush / consume | existing `lib/sttFlushUtils.js`, `lib/transcriptConsume.cjs`, overlay | Idle flush grace; consume only Ask snapshot; mid-answer speech survives |

### Verify Phase 7

```bash
node scripts/test-speech-edge-align.cjs
node scripts/test-stt-diarize-shadow.cjs
node scripts/test-stt-flush-idle.cjs
node scripts/test-transcript-ask-consume.cjs
node scripts/test-transcript-flush.cjs
node scripts/test-transcript-lifecycle.cjs
node scripts/test-nvidia-stt-resilience.cjs
node scripts/test-provider-baseline.cjs
node scripts/test-parity-gapfill.cjs
```

Live Ask battery (Electron + saved NVIDIA key):

```bash
node node_modules/electron/cli.js scripts/e2e-live-qa-battery.cjs
# slices: --only=coding,aiml   or  --only=stealth,vision,footer
```

## Phase 6 (partial)

- This plan is current for completeness + transcription manners.
- User-guide chapters under Help may still mention retired Auto Answer wording in places.

## Natively alignment policy (target)

**Goal:** Match Natively’s **behavior and overlay UX** on the paths we ship — capture ≠ ask, selective screenshots, follow-up/coding lanes, retrieval ports, screenshot previews, keybinds — verified by automated tests + live Electron slices where keys exist.

**Explicitly out of scope (do not copy):**

- Plans & Billing, hosted access / privacy gates, share-by-link cloud, OAuth billing surfaces
- Natively’s hosted external recall server (local Hindsight + optional URL only)
- Chrome extension, mock-interview product surface, local MCP server as shipped in reference
- Corporate access-control / entitlement servers

**Partial / honest gaps (not “perfect clone”):**

- Full-overlay pixel clone — not a goal; settings use one visual system (overlay opens **Overlay** tab, same window size)
- `screenshot:set-view` — **Companion tab** sets `extra` queue; closes reset to `queue` (see `settings/App.jsx`)
- Knowledge graph / OKF DB — **behavioral ports only**; see `docs/RETRIEVAL_SCOPE.md` (do not 1:1 SQLite unless shipping pack authoring)

When in doubt: **port behavior from `nativelyevidences/` + tests**, not hosted SaaS.

## Product decisions (not gaps)

- Auto Answer: General tab BETA can stay on; legacy “always-on” auto path retired in docs in places.
- Custom modes removed on purpose.
- Not building: billing gates, share-by-link hosting, Chrome extension, local MCP server, mock interviews as a product surface.

## Guardrails

- `scripts/test-provider-baseline.cjs` — never drop NVIDIA / Parakeet / other STT/chat vendors.
- `scripts/test-parity-gapfill.cjs` — modes, badges, meeting ask, diarize, diagnostic, usage, pause UI wiring.
- Do not remove NVIDIA chat or Parakeet gRPC STT.

## Handoff notes (for another agent)

1. Transcription manners are **done** — do not re-open as a gap unless a test fails or a user reports a live Listen bug.
2. Vision/screenshot Asks are **intentionally slower** (reasoning VL models: omni / super-vl); text Asks on bolt stay ~sub-second first-token.
3. Parakeet path: `sttProvider=nvidia` + NIM key → `lib/nvidiaNimStt.js` (gRPC NVCF); manners layer sits above it.
4. Next useful work if continuing: finish Phase 6 user-guide wording; optional live Listen QA with real mic/sys audio (automated STT unit suites already green).
5. Focus on VeilAssist bugs, wiring, and UX.
6. Guide honesty: `scripts/test-user-guide-accuracy.cjs` + `scripts/test-intelligence-flags-wired.cjs` + `scripts/test-external-recall-honesty.cjs` must stay green. Vector memory / reference-file-vector toggles are `implemented: false` (Soon) until loaded code reads them. External recall UI stays disabled/unconnected.
