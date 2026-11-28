# Asking AI

VeilAssist sends your question plus context (transcript, profile, optional screen screenshot) to your chosen LLM. Answers **stream** token-by-token into the overlay panel.

## Ways to ask

| Method | Description |
|--------|-------------|
| **Type and send** | Enter text in the input bar and press Enter or Send |
| **Take screenshot** | `Ctrl+H` — queues a full-screen capture only (no model call). Selective: `Ctrl+Shift+H` |
| **Process / Ask** | `Ctrl+Enter` — uses the screenshot queue if any; otherwise answers from the transcript. Does **not** grab a new frame |
| **Full screen & Ask** | `Ctrl+Shift+Enter` — capture full screen, queue, and ask |
| **Select area to queue** | `Ctrl+Shift+H` — overlay hides, you drag a region (Esc cancels), then enqueue |
| **Follow-up** | `Ctrl+4` — continues the prior answer; no new capture |
| **Action chips** | One-click presets during Listen (queue-first for screen context) |
| **Skills** | Type `/skill-name` optionally followed by a question |

Workflow for on-screen questions: `Ctrl+H` then `Ctrl+Enter`. Auto Answer stays transcript-only.

## What context is included

Each request combines pieces you control:

| Source | When included |
|--------|---------------|
| **Active mode** | The mode's built-in guidance, plus the prompt you wrote for it (Meeting, Sales, Recruiting, Lecture, General) |
| **Resume** | In Interview mode, when Intelligence routing decides the question is about you |
| **Job description** | In Interview mode, when relevant to the question |
| **Mode documents** | The document you selected for the mode, when relevant. **Settings → Retrieval** can narrow a long document to the passages that answer the question |
| **Audio transcript** | Recent speech when Listen has been active |
| **Screen screenshot** | Only frames already in the queue (`Ctrl+H` / capture-and-ask) — vision-capable providers only |
| **Long-term memory** | Past meeting summaries when Intelligence memory is on and question is backward-looking |
| **Past meeting search** | When you use the overlay search pill (Intelligence → Search past meetings) |

The assistant is instructed to prioritize **what was said** when both audio and screen exist.

**Note:** VeilAssist does **not** run continuous OCR or screen reading on a timer. Capture and ask are separate: queue a shot with `Ctrl+H`, then process with `Ctrl+Enter`.

On a screen-led ask, the model answers the last *fully visible* question on screen (a question cut off at the screen edge is skipped). If several distinct questions are fully visible, each is answered under its own "Question 1:", "Question 2:" heading.

## Follow-ups

VeilAssist answers when you ask. It does not answer by itself when it hears a question.

- **Typed or hotkey follow-ups.** A short follow-up such as "make it shorter", "other solution" or "Continue." is sent together with your previous question and answer, so the AI knows what "that" refers to. An ordinary new question never includes an earlier answer.
- **Spoken follow-ups.** If you press Ask with nothing typed, the other person spoke in the last 15 seconds, and what they said is short (24 words or fewer) and sounds like a follow-up ("and why that choice?"), your last two exchanges from the past 10 minutes are attached. A spoken line that merely looks like a follow-up, with nothing earlier to refer to, is answered normally from the transcript.
- **Nothing to follow up on.** If you type a follow-up before any answer exists, the overlay says so instead of inventing one.
- **Memory.** Earlier exchanges are kept in memory only and never written to disk. A typed or hotkey follow-up can use an answer up to 20 minutes old; a spoken one, up to 10. They are dropped when you press **Clear chat** or start or stop Listen.

## Action chips

During an active Listen session, quick-action chips appear above the input:

| Chip | What it sends |
|------|---------------|
| **Clarify** | Simpler, shorter wording of the last answer |
| **Follow up** | One concise line you can say next |
| **Shorten** | A shorter version of the last answer, ready to say out loud |
| **Code hint** | A short coding hint: approach first, then a small sketch |
| **Brainstorm** | Three one-line angles or talking points for the current topic |
| **Summarize** | Key points from the transcript so far |
| **What to answer** | Ready-to-speak reply to the latest question. With a screenshot in the queue it sends "What should I say about this?" together with the screenshot |

Click a chip to send the preset prompt through the normal Ask pipeline.

## Skills

**Settings → Profile → Skills** — create reusable instruction blocks with a slug (e.g. `interview`).

In the overlay input, type:

```
/interview what should I say about my last project?
```

VeilAssist injects the skill instructions plus your optional question. If you have no skills yet, VeilAssist adds one starter skill, **Humanize text** (`/humanize`), which you can edit or delete.

## Streaming, stop, and copy

- Answers stream live into the response panel.
- **Stop** button aborts generation mid-stream.
- **Copy last assistant reply** — `Ctrl+Shift+C`.
- **Clear chat** — `Ctrl+R` clears the overlay thread and session buffer.
- Code blocks in responses are syntax-highlighted with a copy button.

## Answer style and language

**Settings → General → Answers:**

| Setting | What it does |
|---------|--------------|
| **Answer structure** | A framework for behavioural answers, such as STAR, CAR or SOAR |
| **Response format** | Bullets, conversational, or example-driven |
| **Answer length** | Short, medium or long |
| **Language** | The language answers are written in |
| **Custom instructions** | Extra guidance added to every answer |

## Screenshot queue

`Ctrl+H` / `Ctrl+Shift+H` add screenshots to the queue. The overlay opens and shows **N screenshots attached** with thumbnails above the ask input. `Ctrl+Shift+Enter` captures the full screen and asks in one step. `Ctrl+Enter` processes the queue. With nothing typed, your message reads "What should I say about this?" and shows the screenshots that went with it. The queue clears after a successful answer.

## Vision requirements

Ask with screen requires a **vision-capable** chat provider:

- Groq (Llama 4 vision models)
- OpenAI (GPT-4o and vision models)
- Anthropic (Claude with vision)
- Google Gemini
- NVIDIA NIM (Nemotron VL models)

DeepSeek and Custom endpoints without vision support text-only asks.

## Mode suggestion banner

When **Intelligence → Auto-detect meeting type** is on, VeilAssist may suggest switching profile modes based on transcript keywords. Click **Switch** or **Dismiss** on the banner in the overlay.

## Search past meetings

When **Intelligence → Search past meetings** is enabled, a search pill appears in the overlay. Type a query to ask against saved session recaps (vector + keyword retrieval).
