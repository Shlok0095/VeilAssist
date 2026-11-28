# Privacy and data

VeilAssist is **local-first**. Your API keys, transcripts, and recaps stay on your device unless you send them to your chosen AI vendor when you Ask.

## What is stored locally

| Data | Location / notes |
|------|------------------|
| API keys | Encrypted with Windows DPAPI when available |
| Settings and profile | App userData (`%AppData%\VeilAssist-v2`) |
| Session recaps | Local JSON/store — optional via Don't save meeting recaps |
| Meeting memory | Your saved session recaps, searched on this device |
| Reference file text | Parsed from uploads you attach |
| Screenshot queue | PNG files in userData when you press `Ctrl+H` |
| Downloaded AI model files | Large one-time downloads in userData (`models`, `transformers-cache`); no personal data, and kept when you delete your data |

## What is not stored

| Data | Behavior |
|------|----------|
| Raw audio | Processed in memory for STT — not saved to disk |
| Screen screenshots | Captured on demand for Ask — not persisted unless screenshot queue |
| Cloud uploads | Only what you send via BYOK to your provider’s API |

## Provider traffic

When you Ask or use cloud STT, data goes **directly from your PC to your vendor** (Groq, OpenAI, Anthropic, etc.). VeilAssist does not operate a backend that receives your content.

When you type or send a **follow-up** such as "make it shorter", "other solution" or "Continue.", your previous question and answer (kept in memory for up to 20 minutes of this session, never written to disk, cleared with **Clear chat** and when Listen stops) are included in that request so the model can tell what "that" refers to. An ordinary new question never includes an earlier answer.

If you turn on **Smart retrieval** (Settings → Retrieval, off by default) with a hosted provider (Voyage AI or NVIDIA), your resume and document text is sent to that provider to index and rank it, and each question is sent to it to find the matching passages. With the **On this device** option (the default) your text never leaves your PC: the small AI model that does the matching is downloaded once from Hugging Face (huggingface.co) the first time you use it, and after that it works offline. If you enter your own **custom reranker server**, passages from your resume and documents are sent to that address (the Retrieval tab shows whether it is on this computer, your local network or the internet). If the provider fails or times out, VeilAssist falls back to the full text.

**Connectors** (Settings → Connectors) send a meeting recap only when you press **Send** on a meeting, and only to the tool you pick: Slack, Notion, a Gmail draft, HubSpot, Affinity, or the address you gave the Webhook connector. The recap holds the title, date, summary and action items; the transcript is added only if you tick the box. Whoever runs that tool or address can read what you send. If you create an **automatic sending rule**, matching recaps are sent without asking each time; rules can be paused with one switch, nothing is sent when **Do not save meetings** is on, and the app keeps only a short history of automatic sends (time, connector, title and result, never recap content). Tokens are stored encrypted on your PC, and **Disconnect** removes them (for Gmail it also asks Google to revoke access).

If you choose a **Fallback provider** (Settings → AI Providers), that vendor receives the same request — the answer prompt — only when the primary provider fails before answering. It is off by default and never picked automatically.

Review each vendor’s privacy policy for retention and training use.

## Privacy settings

**Settings → Privacy:**

| Action | Description |
|--------|-------------|
| **Export my data** | Saves one JSON file with your resumes (and the parsed resume profile), prompts and saved modes, Meeting documents and prompt, General purposes, meeting recaps, the consent record and your non-secret preferences, stamped with the export time and app version. It never includes API keys, connected-account sign-ins (Google, Slack, Notion and the other connectors), pairing codes or audio, and it leaves out the addresses of your own servers |
| **Delete all my data** | Signs Gmail out with Google (best effort, so the grant is revoked on Google's side too), erases the settings store (profile, recaps, API keys and every sign-in), clears what is held in memory, removes your custom skills, logs, queued screenshots and custom logos, then restarts the app. It is irreversible. The **downloaded AI model files** (the `models` and `transformers-cache` folders: the on-device retrieval model and the speech-model cache) are kept because they are large one-time downloads that hold no personal data |

## Don't save meeting recaps

**Settings → Privacy → Don't save meeting recaps** — Stop Listen does not save a recap.

## Hide from screen capture (Invisible mode)

**Settings → Privacy → Hide from screen capture** (also **Settings → General → Detectable / Undetectable**) — enables Windows content protection so VeilAssist windows are harder to include in screen shares and recordings.

Protected surfaces include the floating overlay, Settings, Global Chat, the Launcher, the consent and onboarding windows, the **Quit VeilAssist?** confirmation dialog and the meeting-detected toast chip. You still see them locally so you can interact; a second machine or share viewer should not.

## Process Disguise

**Settings → General → Show advanced settings → Process Disguise** (also under Privacy) — changes the process title shown in Task Manager to **None (Default)**, **Command Prompt**, **Settings**, or **Task Manager**. It does not rename the app on disk. Use it together with Undetectable when you share your screen.

## Legal documents

Terms, Privacy, and License ship inside the app and on the website:

- [/legal/terms](/legal/terms)
- [/legal/privacy](/legal/privacy)

Consent is required on first launch.

## Disclosure responsibility

You are responsible for telling meeting participants when AI assistance is used, per your organization’s policy and applicable law. VeilAssist shows an audio consent reminder the first time you start Listen.
