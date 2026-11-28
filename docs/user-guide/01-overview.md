# Overview

VeilAssist is an **undetectable AI assistant for live meetings**. It runs from the system tray, shows a floating overlay on your screen, listens when you enable it, captures your screen on demand for vision models, and streams answers in a compact panel — so you can follow meetings without switching apps.

**Important:** VeilAssist is positioned for **live work meetings**, not hiring interviews. You must disclose AI use wherever your organization or participants require it.

## What VeilAssist does

| Capability | Summary |
|------------|---------|
| **Listen** | Transcribes your microphone and system audio (remote participants) into a live transcript |
| **Ask AI** | Sends transcript + optional screen screenshot to your chosen LLM; answers stream in the overlay |
| **Profile modes** | Six built-in modes (Interview, Meeting, Sales, Recruiting, Lecture, General) that use your resume, job description and documents |
| **Intelligence** | Smart context routing, long-term memory, meeting search, and mode suggestions |
| **Calendar** | Optional Google Calendar, reminders, meeting detection, and session recaps |
| **Phone** | Optional QR companion and Android USB mirror |
| **Stealth** | Content protection, mouse passthrough, hide from taskbar — harder to capture in shares |

## Bring your own key (BYOK)

VeilAssist does **not** bundle API keys. You paste keys for your chosen providers in Settings. Traffic goes directly from your PC to the vendor. Keys are stored locally and encrypted when Windows DPAPI is available.

## The basic loop

1. Launch VeilAssist — it lives in the **system tray** (^ near the clock).
2. Open **Settings** (`Ctrl+Shift+S`) — connect a chat provider, pick a model, configure audio.
3. Optionally set up **Profile** (mode, resume, documents).
4. Press **Listen** (mic button or `Ctrl+Shift+\`) when you want speech captured.
5. **Ask** — type a question, use action chips, or press `Ctrl+H` (queue) then `Ctrl+Enter` (process). `Ctrl+Shift+H` selects an area into the queue; `Ctrl+Shift+Enter` captures full screen and asks.
6. Press **Stop** when done — a session recap may be saved locally.
7. Hide the overlay with `Escape` or `Ctrl+\`; the app keeps running in the tray until you **Quit**.

## Settings tabs (quick map)

| Tab | Purpose |
|-----|---------|
| **Profile** | Persona modes, resume, job description, skills |
| **AI Provider** | Provider, API key, model, fallback provider |
| **Retrieval** | Smart retrieval: send the AI only the passages that answer the question |
| **Intelligence** | Smart features, recall of saved meetings, clear memory |
| **Audio** | Microphone, speech recognition, speech language |
| **General** | Theme (System, Light or Dark), startup, how answers are written |
| **Overlay** | Look, reading modes, window behavior, size and position |
| **Shortcuts** | Global shortcuts |
| **Meetings** | Calendar, reminders, session recaps |
| **Connectors** | Send recaps to Slack, Notion, a Gmail draft, HubSpot, Affinity or a webhook |
| **Companion** | Phone Link and Android mirror |
| **Privacy** | Hide from screen capture, Process Disguise, export or delete local data |
| **Help** | FAQ and user guide |
| **About** | Version and product info |

**Profile** opens from the card at the bottom of the left list (it shows your active resume and mode); the other thirteen tabs are in the list above it. Use the search box at the top of the list to jump to any setting. Settings comes in two looks, **Light** and **Dark**, both with a violet accent: choose one (or **System** to follow your computer) under **General → Theme**.
