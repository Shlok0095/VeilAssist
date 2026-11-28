# Floating overlay

The overlay is a always-on-top floating panel above your other windows. It has two states: a **collapsed notch** (status bar) and an **expanded panel** (chat, transcript, input).

## Notch (collapsed bar)

The slim bar shows at a glance:

- App logo and status
- **Listen** button (mic) — start/stop the listening session
- **Settings** — opens the settings window
- **Quit** — fully exits VeilAssist

The notch is designed without obvious hover tooltips during screen sharing.

The notch and the width button are small windows of their own that travel with the panel (dragging the notch moves all of them). With **Hide from screen capture** on, all of them are hidden from screen sharing and screenshots, not only the panel. Hide / Show in the notch folds the panel away and leaves the notch.

## Expand and collapse

The panel **expands** automatically when you:

- Start Listen
- Send a question or use an Ask hotkey
- Receive a streaming AI response

**Collapse** manually or press **Stop Listen** to end the session view.

| Action | Default shortcut |
|--------|------------------|
| Show / hide overlay | `Ctrl+\` |
| Hide overlay | `Escape` |
| Focus overlay input (stealth typing) | `Ctrl+Shift+T` |

## Move and resize

- **Move** — drag the notch (the bar at the top) to reposition anywhere on screen. The position is remembered.
- **Resize** — drag edges and corners when expanded (within min/max limits). A width or height you drag stays (see **Keep overlay size**).
- **Wide / narrow** — once the panel has answers, a small round button sits above its top-right corner. Press it to open the overlay wider (about 19% more, never past 860 px) or narrow it back. The panel widens with a short animation; on a very narrow overlay the button hides, because it would sit on the notch. Your pick holds until the next answer starts, or for good with **Keep overlay size** on. Without a pick, the overlay opens wide by itself while a code block is on screen, and narrows when none is (unless **Keep overlay size** is on).
- **Nudge position** — `Ctrl+Arrow keys` (customizable in Settings → Keybinds).
- **Snap to corner/edge** — Settings → Overlay → Size and position → Move overlay to (Top-Right, Top-Left, Bottom-Right, Bottom-Left, Center-Right). It snaps to the screen the overlay is on.

## Show transcript (captions)

When Listen is active, **Show transcript** turns on short captions in the mode bar only — there is no separate Me/Participant transcript panel.

- Speech-to-text still runs whenever Listen is on, so the transcript is ready as context when you Ask.
- **Show transcript** only controls whether those captions are visible in the chrome.

## Reading modes

| Setting | Location | Effect |
|---------|----------|--------|
| **Teleprompter** | Overlay → Reading | Larger type, minimal chrome for reading answers aloud |
| **Focus mode** | Overlay → Reading | Hides input until you tap — less visual clutter |
| **Answer history** | Overlay → Reading | **Full thread** (default): every question and answer stays, newest at the bottom. **Latest exchange**: only the newest question and answer show; earlier ones are hidden, not deleted |
| **Pin answers to top** | Overlay → Reading | Reading mode: a new answer opens at its first line instead of following the newest text as it streams (off by default; by default the thread follows the stream until you scroll up, and **Jump to latest** brings you back) |

## How answers flow

- Every question — typed, a quick action, or a screen read — appears as a card, with its answer under it. The newest exchange is at the bottom and the view follows it while it streams.
- Scroll up to read earlier text and the view stays put; **Jump to latest** (or scrolling back to the end, or sending something) returns to the live text. An answer you did not ask for (Auto Answer) never pulls you down; a send, a quick action or a hotkey press does.
- Pressing a quick action while an answer is still streaming shows one line, "Still finishing the previous answer…", and does nothing else. Typing a new question and sending it replaces the answer that is streaming.
- Sending the same text twice within five seconds counts once. Sending an empty box only does something when a screenshot is queued.
- If nothing came back, you get a quiet note ("No answer yet…") instead of an error.
- **Hide / Show** in the notch folds the panel away and brings it back; your answers stay.
- With **Ambient AI Chat** on, no audio is captured; the panel says so and offers **Turn on mic**.

## Appearance

**Settings → Overlay → Appearance:**

| Control | What it does |
|---------|--------------|
| **Window opacity** | Subtle (30%), Default (50%), Clear (85%), or a custom slider from 30% to 100%. The percentage is the real opacity you see. |
| **Font size** | Small, medium, or large |
| **Panel size** | Overlay → Size and position — set width and height and click Apply. Height is at least 280 px (taller while Listening). This is the resting width; the width button opens it wider. |
| **Keep overlay size** | Overlay → Size and position — on by default. The overlay stays as wide and tall as it got or you set it. Turn off to shrink it back after each answer. |
## Audio consent

The first time you start Listen, a modal reminds you to disclose AI use to meeting participants when required.

## Scroll answers

When the response panel has long content:

| Action | Default shortcut |
|--------|------------------|
| Scroll answers up | `Ctrl+Shift+Up` |
| Scroll answers down | `Ctrl+Shift+Down` |
| Scroll code left (wide code blocks) | `Ctrl+Alt+Left` |
| Scroll code right (wide code blocks) | `Ctrl+Alt+Right` |
