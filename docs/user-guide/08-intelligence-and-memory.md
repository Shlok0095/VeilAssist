# Intelligence and memory

**Settings → Intelligence** controls smart context, memory, and meeting-aware features.

## Smart features master switch

**Enable smart features** toggles all core intelligence flags together:

- Smart context routing
- Long-term memory
- Auto-detect meeting type

Turn off for a plain prompt + transcript on every ask.

## Core features (default on)

| Feature | What it does |
|---------|--------------|
| **Smart context routing** | Includes resume, JD, and reference files only when the question needs them — saves tokens and reduces noise |
| **Long-term memory** | Retains meeting summaries locally; recalls them on backward-looking questions (“what did we decide last week?”) |
| **Auto-detect meeting type** | Suggests profile mode switches from live transcript keywords |

## Customize (opt-in advanced)

Expand **Customize** for optional features:

| Feature | What it does |
|---------|--------------|
| **Smart follow-up drafts** | Generates a copy-ready follow-up email from session decisions — view in Settings → Calendar → Session recaps → View details |
| **Vector memory** | Not available yet (shown as "Soon"). Saved meetings are searched by keyword |
| **Search past meetings** | Search pill in overlay for saved session recaps |
| **Stronger candidate voice** | Anchors answers to structured resume/JD (first person) |
| **Answer diversity** | Slight phrasing variation across similar asks |
| **Reference file vectors** | Not available yet (shown as "Soon"). Use **Settings → Retrieval** for passage matching in your documents |

## Smart retrieval (Settings → Retrieval)

Off by default. When a resume or a meeting document is long, Smart retrieval sends the AI only the passages that answer the question instead of the whole text, which keeps answers fast and focused. If anything goes wrong, or the text is short, the whole text is sent exactly as before.

- **Models.** The default is a small AI model that runs on your PC. It is downloaded once (about 35 MB) from Hugging Face and then works offline. The **On-device models** list shows every option with a plain explanation, its size and licence, and our own measured score, with **Download**, **Use**, **Test** and **Remove**. **Best for this PC** suggests one for your computer. A model that is still downloading never slows an Ask.
- **Reranker (optional).** A reranker re-orders the best matches. It adds a short delay and, in our tests, only one small model (mxbai xsmall) improved on leaving the order alone, so **No reranker** is the default. You can also point VeilAssist at **your own rerank server** (Text Embeddings Inference, Infinity and similar); the screen tells you whether that address is on your computer, your network or the internet, because passages are sent to it.
- **Hosted options.** Voyage AI or NVIDIA with your own key send your resume and document text to that provider; the Privacy tab says so.

## Clearing memory

**Intelligence → Clear long-term memory** — wipes the long-term recall entries. It does not delete your saved session recaps; remove those under **Settings → Calendar → Session recaps**.

## External recall

**Intelligence → External recall** can query a recall URL you enter. Local meeting recall still runs on this device. Set the provider to the external service, save the URL and key, and asks send the question there with that key. Auto-start local gateway serves this PC at `http://127.0.0.1:8888` from saved meetings. VeilAssist does not send that call through a hosted access-control server. If the URL is empty or the service does not answer, the ask continues with on-device memory.

## Don't save meeting recaps

**Settings → Privacy → Don't save meeting recaps** — when on, Stop Listen does not save a session recap, so there is nothing new for Intelligence to recall.

## How memory interacts with Ask

1. During Listen, transcript accumulates in the session buffer.
2. On Stop, a recap may be saved (unless opted out).
3. On a later Ask, routing decides whether to inject resume, JD, references, LTM snippets, or search results.
4. The LLM receives a composed prompt — you do not manage this manually.
