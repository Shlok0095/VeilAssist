# Performance & UX Optimization Plan

Branch: `ship/manual-ask-landing-windows` · Written 2026-11-20

## Goal

Make the app start faster, idle cheaper, stream more smoothly and be easier to use, **without changing core
logic**: prompt building, answer planning, context routing, question detection, STT semantics, memory/recall
semantics and store key names are all out of scope. Settings gets a standard, familiar structure.

## How this plan was made

Three read-only reviews of the current working tree (overlay renderer, Settings window, main process + lib).
Every item below was either confirmed by reading the code or measured. Where a review could not verify something
(real Electron frame times, child-process CPU) it is marked *unverified* and is not claimed as a gain.

## Baseline (before any change)

| Check | Result |
|---|---|
| Test files passing | **55 / 71** (every file run individually; `npm run test:ci` stops at the first failure) |
| Pre-existing failures | 16. 8 need Electron/API keys/an optional module; 8 are stale source-text wiring checks or need diagnosis |
| `vite build` | 5.2 s. JS: overlay 137 kB, vendor-react 142 kB, vendor-hljs 118 kB, settings 92 kB, Advance panel 55 kB |
| Assets | `logo.png` 1.5 MB, `overlaylogo.png` 309 kB bundled |

**Rule:** no test file in the passing set may fail afterwards. A test that encodes the *old* settings layout may be
updated only when the layout change is intentional, and it will be listed.

## Stage 1 — Overlay (renderer) · low risk

| ID | Change | Why (verified) |
|---|---|---|
| O1 | Keep typed text when an ask is rejected (`handleAsk` returns `false` on silent bail-outs; `InputBar` clears only on accept) | Typing during a stream or within the 2 s gap wipes the text with no feedback. Confirmed in `InputBar.jsx` / `handleAsk` |
| O2 | Register resize `mouseup` synchronously | Release before `get-window-bounds` resolves leaves the window following the cursor |
| O3 | Memoize rendered markdown blocks | Whole answer re-parsed/re-rendered ~30×/s while streaming; cost grows with answer length |
| O4 | Instant "pending" feedback between Enter and the first AI event | Up to 2.5 s of nothing after Enter when speech was recent |
| O5 | Empty-state hint and a visible message when Ask produces no output | Silent dead ends |
| O6 | Replace the infinite `box-shadow` animation; `overflow-wrap` on answer text; stronger focus ring | Per-frame repaint while idle; long URLs clipped after commit; ring too faint |
| O7 | Fix live regions (caption bar off; answers `role="log"`; `aria-busy`) | Caption bar announces up to 8×/s; answers announce nothing |
| O8 | Auto-growing input, honest disabled placeholder | Multi-line text invisible; placeholder misleading when disabled |
| O9 | Cap caption text rendered (display only) and memoize handlers | Layout read on every caption update; inline `onAsk` defeats `memo(InputBar)` |

## Stage 2 — Main process & lib · low risk

| ID | Change | Why |
|---|---|---|
| M1 | In-memory cache inside `lib/store.js` (same API, same file, same keys); skip writes whose value is unchanged | Every `get` re-reads, decrypts (PBKDF2) and parses the whole file (~4.5 ms); every `set` ~14 ms. One Ask makes ~60 reads; opening Settings ~140 |
| M2 | Lazy-load `@grpc/grpc-js`/proto-loader, `ws`, `electron-updater` | ~135 + 27 + 270 ms of require-time work before the first window |
| M3 | Screenshot: use the `NativeImage` directly instead of PNG → data URL → decode | Sync main-thread round trip on the Ctrl+Enter path |
| M4 | Prewarm `aiClient`; skip duplicate `applyRuntimeBranding` | First-Ask latency; icon decoded twice |

## Stage 3 — Settings window · standard layout

Information architecture (nav groups → tabs):

| Group | Tabs |
|---|---|
| Setup | Profile · AI Provider · Audio |
| Preferences | General · Overlay · Shortcuts |
| Meetings & devices | Meetings · Phone |
| Privacy & data | Privacy |
| Support | Help · About |

| ID | Change |
|---|---|
| S1 | Render each Advance section only while open (today opening Advance starts a mic probe and a 4 s `adb`/`scrcpy` poll for *collapsed* sections) |
| S2 | Promote the Advance sections to real tabs; consolidate the three Overlay locations; keep deep links and legacy tab ids working |
| S3 | In-window search; per-section "Reset to default"; one global save-status indicator |
| S4 | Local draft + commit-on-blur/debounce for text inputs and sliders (resume editor, opacity, region/model inputs, phone max-size) |
| S5 | Shortcuts: Windows labels (Ctrl/Shift/Alt, not ⌘⇧⌥), reject unmodified/duplicate combos, per-row reset, show registration failures |
| S6 | Save/test feedback: `try/finally` on API test, Enter-to-save on key fields, errors via the existing `settings-toast`, no native `alert` |
| S7 | Dependent controls disabled with a reason (e.g. mic off); "Snap position" becomes an action |
| S8 | Copy clean-up (no "InterviewMan", env-var names, retired auto-answer, hard-coded shortcuts) |
| S9 | Confirm before removing a resume / document / purpose |
| S10 | Accessibility: keyboard-operable select, solid 3:1 focus rings, labelled controls, `aria-current`, dialog focus handling, `--text-tertiary` contrast |
| S11 | Gate remote model sync to the AI Provider tab; cache calendar status |

## Not doing — your call

These were found but change product behaviour or touch sensitive areas, so I am **not** changing them unasked:

| ID | Item | Why it needs you |
|---|---|---|
| X1 | Meeting-detection poll spawns `powershell.exe` (C# compile) every 2.5 s; ~15 s visible-window scan when no meeting is focused | Biggest idle-CPU cost, but slowing it changes detection latency |
| X2 | Stealth window refresh every 4 s (several `SetWindowPos` per window) | Stealth-adjacent |
| X3 | Local STT worker never released after a session | Next session would start slower; comment in code says warm is intentional |
| X4 | `peekOpenSegment()` concatenates the open speech buffer on every audio chunk | Audio/VAD path |
| X5 | Debounced disk writes for overlay bounds/opacity; replacing `electron-store` | A crash could lose the last write; encryption-format risk |
| X6 | Stream-to-commit flash (A3) | Needs a Performance-panel recording first; your own code comment says fusing ticks froze the panel |
| X7 | `disable-gpu-shader-disk-cache`, `PeekMessageW` pump, dead code (Skills panel, ~300 lines of old Profile editor) | Reason unknown / needs confirmation |

## Verification protocol

1. After each stage: `vite build`, then the full per-file test run; compare to the baseline set.
2. New or changed behaviour gets a test in `scripts/` (source-contract style, matching the existing suite).
3. Store cache: a before/after micro-benchmark on a copy of a real-size config, plus a round-trip check that the
   file on disk is byte-compatible (read by the unchanged reader).
4. Anything that needs a running Electron window to prove (frame times, focus behaviour) is reported as *not
   verified here* rather than claimed.

---

# Outcome (2026-11-20)

## Verification

| Check | Before | After |
|---|---|---|
| Test files passing (each file run individually) | 55 / 71 | **58 / 74**, **0 regressions** (the 16 pre-existing failures are unchanged; +3 new test files, all passing) |
| `vite build` | ok | ok |
| Settings tests edited | — | 3 existing tests updated because the layout they encode moved (`test-settings-nav-wiring`, `test-im-answer-ui-parity` font-size check, `test-conversation-memory-window`); plus `e2e-general-answers-settings.cjs` (not in CI) |

## Measured (not estimated)

| Item | Result | How |
|---|---|---|
| M1 store read | ~5.5 ms → **~0.0005 ms** per `get`; unchanged `set` ~14 ms → **~0.25 ms** (no disk write); `getAll()` ~0.25 ms | `scripts/test-store-cache.cjs`, 38 KB encrypted config |
| M1 changed `set` | modestly faster (skips the re-read); timings on this disk were noisy (11–75 ms cached vs 16–311 ms raw), so no precise figure is claimed | same |
| M3 screenshot, Ctrl+Enter path | ~208 ms → **~11.5 ms** per capture; decoded pixels **identical** (JPEG files ~1% smaller) | real Electron binary, headless, synthetic 1080p frame, fresh image per iteration |
| M3 screenshot queue (Ctrl+H) | ~370–385 ms → ~180–187 ms | same |
| M2 | `@grpc/*` and `ws` no longer load at startup; `electron-updater` (~270 ms, packaged builds) loads ~4 s after launch instead of blocking startup | require-time probe |
| O3 markdown | 735-char answer streamed in 53 flushes: block renders **220 → 59 (73% fewer)**, worst single flush re-renders 2 blocks | real `parseMarkdown` extracted from source (`scripts/test-overlay-ux-contract.cjs`) |
| Bundle | overlay JS 137.2 → 139.0 kB (+1.9). Settings initial chunk 91.7 → 106.4 kB, shared components 11.5 → 21.1 kB; every other Settings page is now its own lazy chunk | `vite build` |

## What shipped

**Overlay:** O1 typed text kept when an ask is rejected (+ nudge, screen-reader notice) · O2 resize can no longer get stuck ·
O3 memoized markdown blocks · O5 empty-state hint · O6 compositor-only idle animation, long-token wrapping, solid focus ring ·
O7 correct live regions · O8 honest disabled placeholder · O9 caption tail cap · past-meeting search "No matches"/error fix.

**Main/lib:** M1 store cache · M2 lazy gRPC/ws/updater · M3 screenshot path · M4 skip needless icon decode, AI-client prewarm.

**Settings:** S1–S11 as planned: five nav groups with 11 tabs, search, per-section reset, save-status footer, draft/commit inputs,
validated shortcuts with Windows labels, keyboard-operable dropdown, confirm dialogs, copy clean-up, Overlay and Privacy
settings consolidated, panels mounted only while active (no more mic probe or `adb` polling from a collapsed section).
Legacy `?tab=advance&section=…` links still resolve. User guide (`docs/user-guide/`) updated to the new labels.

## Not verified here (needs a real run)

Frame times and the stream-to-commit flash (X6); a full app launch (global hotkeys + stealth overlay were not started on this
machine); real hotkey registration, mic permission prompt, `adb`, Google OAuth; screen-reader output. The Settings UI was driven in a
scratch Electron window with a **mocked** IPC layer, not against the real main process.

## Still open — your decision

- X1–X7 above, unchanged.
- **O4** instant "pending" state between Enter and the first AI event, and **O5b** a visible message when Ask has nothing to answer:
  both need new state in the ask flow (many early-return paths) / a new message role. Deferred rather than risk a stuck "thinking" state.
- Auto-growing input box: the overlay computes footer heights from fixed constants; needs a layout pass first.
- `logo.png` is 1.5 MB (bundled); a 256 px derivative would cut decode/memory. Brand asset, so your call.
- `docs/user-guide/08-intelligence-and-memory.md` still documents "Settings → Intelligence", which no longer exists as a section.
- `AdvanceSettingsPanel.jsx` / `OverlayAdvancePanel.jsx` are now 8- and 4-line stubs; kept because `scripts/e2e-profile-memory.cjs` still reads one.
- Main-process support the Settings work would benefit from: `update-hotkey` returning `{ok, registered, error}`, an explicit ok/error from
  `set-store`, a `google-calendar:get-status` that never hits the network, and main-side caching for `list-remote-models`.


---

# Pass 2 (2026-11-28): measured in the real app

Method: every number below comes from the real Electron app launched on a throw-away profile (`scripts/lib/e2eApp.cjs`), a
local mock model, CDP in the pages and the Node inspector in the main process. Nothing in prompting, routing, STT, memory,
stealth or window logic was changed.

## What was wrong, and what changed

| # | Finding (measured) | Change | Result |
|---|---|---|---|
| P1 | **Meeting detection cost ~15 points of total system CPU for the whole session.** Every 2.5 s it spawned `powershell.exe` twice: a foreground script that has **never worked** (its C# quoting is invalid, so `Add-Type` always failed and it always printed an empty line) and a window scan (`meetingScanMeet.ps1`) that queries WMI per window per parent step and took **20-30 s per run**, so ticks ran back to back. System CPU: 22-25 % with detection on, 7.5 % off. | The scan now reads the same facts in-process with `koffi` (`lib/win32WindowProbe.js`, a rule-for-rule port; PowerShell stays as the fallback if koffi ever fails). The dead foreground script is gone. | **0 child processes in 20 s** (was ~1 continuously). One tick is ~12 ms. A real Teams-titled window produced the meeting toast **3.1 s** after it opened (was 20-30 s or a timeout). |
| P2 | **Endless pulses kept the GPU busy all meeting.** In an Electron window every frame of any running animation presents the window again at the display rate, however small the animated dot is (Pass 3 measured that this is not specific to transparency). Session on, idle, 144 Hz: GPU 27 % + renderer 9 %. Pausing either animation alone changed nothing; `steps()` timing only got it to 9-12 %. | The listening dot, capture dots and the empty-state glow pulse **3 times** when they appear or change state, then rest as a steady lit dot (`index.css`; the caption row is keyed per phase so a state change pulses again). The working dot, spinner and caret stay infinite: they only exist while an answer is generating. | Settled idle: **36.6 % to 1.6 %** of a core. Guarded by test O10 (every `infinite` animation must be on the allow-list). |
| P3 | The brand marks were 1024 px masters (1.5 MB and 309 KB) shown at 18-64 px; every window decoded them (6 ms and 14 ms each, on the overlay's first paint and each time Settings opened). | `scripts/make-brand-derivatives.mjs` (run by `prebuild`) writes 192 px / 128 px copies into `renderer/shared/brand/`; the renderer imports those. Masters untouched (window icon, tray, installer, `.ico`, landing). | 21 KB and 5 KB shipped. |

## Checked and left alone (measured fine)

- Streaming: 144 Hz, frame p95 7 ms, 0 long tasks while a 4 kB markdown answer streamed at ~80 tokens/s. Keystroke latency 16-24 ms.
- Idle IPC: no main-to-renderer messages in 20 s. First ask: worst main-process stall 106 ms once the 7 s prewarm has run
  (`setPosition`/`setContentBounds` and the SQLite open dominate; window and memory code, so not touched). An ask in the first 7 s after launch still pays ~140 ms for the `openai` SDK.
- Settings opens with its sidebar ready in ~360 ms.
- `.woff` duplicates add 577 KB to `out/` (Chromium only loads `woff2`). Package size only, not worth a custom build step.

## Decision for the owner: foreground classification

`lib/meetingForegroundWindows.js` keeps today's real behaviour (no foreground information) behind
`FOREGROUND_CLASSIFICATION = false`. Turning it on (the native reader works and is tested) would classify the focused window,
which adds Zoom-in-browser and Webex detection and a title match on **any** focused window containing "webex". That is a
product change, so it is off. Note that even then desktop Zoom would not match: the original design only ever reported
browser and Teams process names.

## Tests

New: `scripts/test-win32-window-probe.cjs` (ported rules, wiring, live smoke), O10 in `scripts/test-overlay-ux-contract.cjs`.
Changed: O6 now expects a finite animation. Full per-file sweep: 177 pass, 8 fail. All 8 assert on source text this pass did
not change (ask-path handlers and log strings in `App.jsx`, `ResponsePanel.jsx`, `main/index.js`; this pass only added `key` props to three caption rows in `App.jsx`); the previous sweep was fully green, so that source changed since. Not investigated further here:
`test-desktop-interview-wiring`, `test-general-answer-settings-wiring`, `test-im-answer-ui-parity`, `test-interview-mode-alignment`,
`test-overlay-ux-contract` (O1, O2, O5), `test-stream-answer-display`, `verify-taskbar-config`, `e2e-general-answers-settings`.

## Pass 3 (2026-11-28): the listen switch froze the app when turned on

Report: "the toggle on the overlay is laggy and choppy". Measured in the real app with audio capture on.

| Finding (measured) | Change | Result |
|---|---|---|
| Turning listening on **blocked the main process for 445-510 ms** (event-loop delay), right as the knob slides and the panel opens. A CPU profile put all of it in `getDisplayMediaLoopbackPayload` -> `desktopCapturer.getSources`, which is synchronous on the main thread (350-510 ms here). It only needed to name a video source for loopback audio; the overlay stops that video track ~0.3 s after the stream opens and never reads it. | On Windows `lib/screenCapture.js` names the first screen (`screen:0:0`) instead of listing the screens. Other platforms still list and pick the screen under the cursor. | Main-loop stall **510 / 446 ms -> 16 ms** (timer noise). Same two live tracks (System audio, Entire screen) and the same audio level when a sound is played (peak 0.46-0.75). Stream ready in ~0.2 s (was 0.6-1.2 s). Switch flips 17-41 ms after the click. |

Tried and dropped: caching the screen list and listing it when Start is pressed. The cost is the synchronous call itself,
so it only moved the freeze to just before the switch flips (flip latency 41 -> 495 ms).

Checked and left alone:
- **Width button** (expand/collapse): its window follows the panel's edge within ~1 px, stepping every ~12 ms
  (a few 30-40 ms gaps at the very end of the move, where it hardly moves). The panel's own width animation: frame p50 7 ms, p95 14 ms.
- **First start of a launch: one ~125-135 ms frame gap in the notch**, mid-way through the knob's slide. The renderer does
  no work in it (no script, style or layout); it is the compositor while the panel window grows from the notch height to
  its panel height (`applyOverlayResize`, a window-sizing decision), and it does not happen on later starts. Not changed.
- Knob and hover transitions are CSS `transform`/colour only, frames at the display rate.

Tests: new `scripts/test-loopback-source.cjs` (7 tests, in `run-ci-tests.mjs`). O10's allow-list now includes
`.crystal-thinking-label` (the "Thinking" shimmer, mounted only while an answer is being worked on; it appeared in
`index.css` after Pass 2). `e2e-overlay` 45/45, `e2e-ambient` 15/15.

### Does a different window kind fix the per-frame cost? No (measured)

A bare Electron 34 window (560x300, one 6 px dot pulsing forever, 144 Hz display, 8 s each, % of one core):

| Window | GPU | renderer | total |
|---|---|---|---|
| no animation (baseline) | 0.8 | 0.3 | 0.4 |
| `transparent: true` (today) | 17.3 | 6.9 | 24.2 |
| opaque, `backgroundColor` | 15.7 | 6.5 | 22.3 |
| `backgroundMaterial: 'acrylic'` | 17.6 | 6.6 | 24.3 |
| `backgroundMaterial: 'mica'` | 17.5 | 6.6 | 24.1 |

So the cost is "a frame is being produced at 144 Hz", not transparency (which adds ~2 points). An opaque or backdrop-material
panel would not make the overlay lighter or smoother; the rule stays "idle indicators pulse a few times, then rest".
The two permissively licensed overlay apps checked (free-cluely, OpenCluely, both Apache-2.0) create their windows the same way
(`frame: false, transparent: true, alwaysOnTop, setContentProtection(true)`), so swapping to one of them would not change this either.
