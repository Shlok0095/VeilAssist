# Retrieval & knowledge graph — what we port vs what we skip

Natively ships a large **Context Intelligence V3** stack: many retrieval ports, OKF profile packs, own-answers stores, knowledge-graph nodes, and SQLite schemas that evolved over years. VeilAssist targets **the same Ask behavior** on a **local, self-hosted** stack — not a byte-for-byte clone of every table and admin UI.

## What we already mirror (behavioral parity)

| Bucket | VeilAssist | Natively reference |
|--------|------------|-------------------|
| Profile / resume / JD | `retrievalService` + profile tree | `profile-retrieval-port` |
| Mode / reference docs | `contextVectorStore` + mode prompt files | `mode-retrieval-port` |
| Meeting recaps | `meetingRecall`, LTM `retain()` on save | `meeting-retrieval-port` |
| Live transcript | keyword lines from current transcript | live port |
| Screen text | keyword lines from OCR/screen context | `screen-retrieval-port` |
| External recall | Hindsight URL (optional) | external / Hindsight |
| Follow-up continuity | `followUpRewrite`, source pools flags | `followUpSourceContinuity` |

Orchestration lives in `lib/retrievalPorts.cjs` — separate buckets, merged for the prompt (not re-sorted across ports). Tests: `test-retrieval-ports.cjs`, `test-retrieval-wiring.cjs`.

## What “full knowledge graph + every DB port” means in reference

Under `nativelyevidences/sources/services/knowledge/` you will find:

- **KnowledgeManager**, **KnowledgePackStore**, **ProfilePackBuilder**
- **OwnAnswersStore**, **OkfCardEditor**, **OkfProfileRetriever**
- Graph-like links between cards, packs, and profile facets

These power Natively’s **in-app knowledge authoring**, pack export, and fine-grained OKF cards. They are **not** required for core overlay flows: Listen → Ask → follow-up → screenshot queue → answer.

## Recommended stance (product + engineering)

1. **Do not** port the full OKF/knowledge-graph SQLite schema 1:1 unless you are shipping pack editing, card libraries, or hosted sync — high cost, low payoff for overlay parity.
2. **Do** extend local ports when a **user-visible** gap appears (e.g. “search my past answers” → `OwnAnswersStore`-style bucket backed by `longTermMemory` / meeting search — already partially there).
3. **Do** keep `nativelyevidences/RETRIEVAL_AND_CONNECTORS.md` and this doc as the checklist when adding a new port: name the bucket, wire `gatherRetrievalPorts`, add a contract test.
4. **Optional later phases** (only if you need the feature):
   - **Phase A:** Local “own answers” index (embeddings over saved replies) — thin port, no graph UI.
   - **Phase B:** Profile “pack” export/import JSON (interop, not full OkfCardEditor).
   - **Phase C:** Graph editor UI — only if product scope includes knowledge authoring.

## How to decide on the next port

Ask:

- Does overlay Ask **fail** without it on a realistic interview/coding path?
- Can it be satisfied with **existing** profile + mode files + meeting recall?
- Is the reference feature **hosted/SaaS-only** (skip)?

If all three say “no / yes / yes”, **document and skip**. If the first is “yes”, add a **minimal port** in `retrievalPorts.cjs` and test it — not a full graph DB.