# Smart retrieval (2026-11-25)

Picks the resume and document passages that answer each question, instead of sending the whole text. Off by default.

## How it works

1. **Where it applies.** Interview mode: a large resume block (4000+ characters). Meeting mode: a large active document (6000+ characters). Smaller text is sent whole, exactly as before. Follow-ups look up the question they refer to.
2. **Pipeline** (`lib/retrieval/`): keyword ranking (BM25) over passages, then embeddings fused with the keyword order (reciprocal rank fusion), then an optional reranker. Passage vectors are cached; a re-index runs in the background when a retrieval setting changes.
3. **Never worse than before.** `lib/retrievalContext.cjs` replaces the block only when the embedding stage fully worked (a failed reranker is tolerated). A missing key, a model that is still downloading or loading (`degraded: 'warming'`), a timeout (700 ms budget), a rate limit, an empty result or any error keeps the whole original block. An Ask never waits for a model download.
4. **Providers** (Settings, Retrieval):
   - **On this device (AI model)**, the default. No key, nothing you write leaves the PC. The model files are downloaded once from Hugging Face (about 35 MB for the default) into `userData/models/retrieval` and run in a worker thread (`lib/retrieval/onnxWorker.mjs`, ONNX through `@huggingface/transformers`).
   - **Voyage AI** (own key) and **NVIDIA NIM** embeddings (reuses the AI Provider key). Hosted: document text is sent to the vendor.
   - **Keywords only (no model)**: BM25 ranking, nothing downloaded.

## On-device models

Settings, Retrieval lists every model with a short explanation, its size and licence, our own measured score, and Download, Use, Test and Remove buttons (Remove is not offered for the model in use). Installed models show their real size on disk. "Best for this PC" is the measured best model whose download size suits the machine's memory (under 8 GB: up to about 150 MB; under 16 GB: up to about 350 MB), preferring the recommended model when scores are within 5 points, because one question of a 30-question set is worth about 3 points.

Only models that load and run in our worker are listed (`scripts/bench-retrieval-models.cjs` is the dev tool that checks them and writes `lib/retrieval/modelBench.json`). Every listed model may be used commercially: MIT or Apache-2.0, or Google's Gemma terms for EmbeddingGemma (allowed, with usage rules; the UI says to read them). Non-commercial models (for example Jina Reranker v2 multilingual, CC-BY-NC) are deliberately left out.

### Embedding models (13)

| Model | Size | Licence | Languages | Top 6 (keywords + model) | Non-English | ms/question |
|---|---|---|---|---|---|---|
| BGE Small (fast) (default) | 35 MB | MIT | English | 96.7% | 50% | 5.1 |
| MiniLM L6 (smallest) | 24 MB | Apache-2.0 | English | 93.3% | 58.3% | 2.1 |
| Arctic XS | 24 MB | Apache-2.0 | English | 86.7% | 41.7% | 3 |
| mxbai XSmall | 25 MB | Apache-2.0 | English | 93.3% | 41.7% | 3.7 |
| Arctic Small | 35 MB | Apache-2.0 | English | 90% | 66.7% | 5.1 |
| GTE Small | 35 MB | MIT | English | 96.7% | 58.3% | 4 |
| E5 Small v2 | 35 MB | MIT | English | 96.7% | 58.3% | 4.2 |
| BGE Base | 111 MB | MIT | English | 100% | 41.7% | 12.5 |
| Arctic Medium | 111 MB | Apache-2.0 | English | 90% | 25% | 14 |
| E5 Small Multilingual | 135 MB | MIT | Multilingual | 96.7% | 100% | 4.6 |
| Nomic Embed v1.5 | 138 MB | Apache-2.0 | English | 93.3% | 33.3% | 15.2 |
| EmbeddingGemma (best quality, Google) | 219 MB | Gemma terms | Multilingual | 100% | 100% | 35.9 |
| BGE-M3 (multilingual, large) | 586 MB | MIT | Multilingual | 90% | 100% | 27.5 |

### Reranker models (9, optional)

The default order without a reranker scores 96.7% on the same set.

| Model | Size | Licence | Top 6 after re-ranking | Non-English | ms per question (12 passages) |
|---|---|---|---|---|---|
| mxbai xsmall (most accurate small) (default choice) | 96 MB | Apache-2.0 | 100% | 50% | 211.5 |
| TinyBERT L2 (tiniest) | 18 MB | Apache-2.0 | 80% | 50% | 5.9 |
| MiniLM L6 (fastest) | 24 MB | Apache-2.0 | 83.3% | 50% | 62.2 |
| MiniLM L12 | 35 MB | Apache-2.0 | 90% | 33.3% | 122.9 |
| Jina Reranker Tiny | 35 MB | Apache-2.0 | 80% | 33.3% | 49.1 |
| Jina Reranker Turbo | 40 MB | Apache-2.0 | 76.7% | 41.7% | 75.6 |
| mxbai Base | 253 MB | Apache-2.0 | 93.3% | 33.3% | 557.7 |
| BGE Reranker Base | 296 MB | MIT | 93.3% | 83.3% | 435.3 |
| BGE Reranker v2 M3 (multilingual, large) | 588 MB | Apache-2.0 | 96.7% | 100% | 1823.8 |

Google publishes no open reranker; its open model for this job is the EmbeddingGemma embedder above. Most rerankers did not beat leaving the shortlist alone on our English set, so the reranker is optional and off by default; "No reranker" is the first choice in the list. Scores are from our own small authored set (English: 30 questions; non-English: 12 questions in Hindi, Spanish, French and German over the same passages), so read them as a rough guide and a regression gate, not as published accuracy.

## Custom reranker server

Settings, Retrieval, Reranker, provider **Custom server** points VeilAssist at a rerank service you run yourself: Hugging Face Text Embeddings Inference (TEI), Infinity, a Cohere or Jina compatible proxy, or anything that exposes `POST /rerank`. Fields: server address, optional API key (stored encrypted, sent only as a bearer token to that server), optional model name, and request format (Auto, Cohere style, TEI).

- **Formats.** Cohere style (also Jina and Infinity) sends `{ model?, query, documents, top_n }` and reads `{ results: [{ index, relevance_score }] }`. TEI sends `{ query, texts }` and reads `[{ index, score }]`. Auto tries Cohere style first and, if the server answers 400, 404, 405 or 422, retries once as TEI and remembers what worked for the session. Results may come back in any order: each score is matched by its `index`, and every passage must get a score or the answer is rejected.
- **Where the passages go.** The app shows whether the address is on this computer, on your local network, or on the internet, and says plainly that passages from your resume and documents are sent to it. Plain http is allowed only for this computer (localhost, 127.0.0.0/8, ::1), private networks (10/8, 172.16/12, 192.168/16, link-local) and local names (`.local`, `.lan`, `.internal`, or a single-word host); every other address must use https. Addresses with a user name and password, a query string or a fragment are refused.
- **Safety.** Redirects are never followed, the reply is capped at 1 MB, the call has a 4 second budget (8 seconds for Test), at most 12 passages of at most 1500 characters are sent, and header values are stripped of control characters. Errors are fixed sentences: no address, reply body or key ever appears in a message, status or log.
- **Never worse than before.** The reranker only re-orders the top 12 candidates. If the server is down, slow or answers something unusable, the search keeps the embedding and keyword order, and an Ask is never held up.
- **Test.** Sends two tiny passages and checks that the right one scores higher, then reports the format that worked and the delay.

To try it with TEI, run a reranker model such as `BAAI/bge-reranker-base` with TEI (see the TEI documentation for the current container image) and enter `http://localhost:8080`. Checked against local test servers that imitate TEI and Cohere style (including results sorted by score), backed by the real mxbai model: the right passage was in the top 6 for 30 of 30 questions. It was not run against a real TEI, Infinity or LM Studio server.

## Measured on the development PC (2026-11-25)

Test set: `scripts/fixtures/retrieval-eval.json`, 34 passages (resume and document facts plus distractors) and 30 authored questions, many of them paraphrases ("Who did you supervise?" for a passage that says "led a team"). Metric: is the right passage inside the 6 passages sent to the AI.

| Pipeline | Right passage in top 6 | Time added to an Ask |
|---|---|---|
| Keywords only (BM25) | 47% | about 1 ms |
| **Default: BM25 + BGE Small, fused** | **97% (29/30)** | **about 6 ms** (query embedding 5 ms) |
| Default + mxbai reranker | 100% (30/30) | about 230 ms (12 passages) |
| Hosted NVIDIA embedding (previous default path) | not measured on this set | about 290 ms (network, measured live) |

Model load: 3.2 s for the first download plus load of the default model, 0.6 s from disk afterwards. The hosted embedding round trip (about 290 ms) was the largest retrieval cost on the old path; the keyword reranker itself takes about 1 ms. A real Ask was not timed end to end in the installed app.

Caveats: 30 authored questions is a small set, so treat the percentages as a regression gate (`scripts/test-retrieval-onnx-live.cjs` asserts at least 85% for the default stack and 90% with the reranker), not as a published accuracy figure. Numbers depend on the CPU.

## Downloads that fail halfway

transformers.js writes a model's weights file in place while it streams, so a half-finished file looks like a finished one. A model therefore counts as installed only when a completion marker (`.veilassist-complete`, written after the model downloaded and loaded) matches the weights file's exact size. If a model without a valid marker fails to load, only that model's folder is deleted and the load is retried once with a fresh worker thread; a network failure removes the partial folder. This was found by running the real Settings window against the real service, and a real-MiniLM truncation test covers it (`test-retrieval-onnx-live.cjs`).

## Packaging

The worker file is listed in `asarUnpack` and runs from `app.asar.unpacked`; it finds `@huggingface/transformers` through `app.asar` (the CommonJS build, so the worker accepts either module shape). A dev run cannot see packaging bugs, so before a release run `scripts/e2e-retrieval-packed.cjs` against an unpacked build (instructions at the top of the file). The model download needs internet once; after that retrieval works offline.

## Settings, Retrieval

Toggle, embedding provider, the on-device model list described above (or, for a hosted provider, its model and dimensions), reranker provider and its model list, Voyage key (stored encrypted, never read back), Test buttons, fallback toggle, index status and Re-index. One page-level Reset (keeps the saved key). The Privacy tab states what is sent to a hosted provider and that the on-device model is downloaded once from Hugging Face.

## Hosted providers, checked live (NVIDIA key, 2026-11-25)

`nvidia/nemotron-3.5-embed-1b` answers (2048-dim vectors, about 0.4 s per call, about 0.3 s per search). The older `nv-embedqa-e5-v5`, `llama-3.2-nv-embedqa-1b-v2`, `nv-embed-v1`, `bge-m3` and the NVIDIA rerank model are retired (HTTP 410). NIM model ids rotate: they live in `lib/retrieval/constants.cjs`.

## Not verified

- Voyage was tested only against its documented request shapes with a fake `fetch`: no Voyage key was available. Run `VOYAGE_API_KEY=... node scripts/e2e-retrieval-live.cjs` to check it.
- The on-device path ran in plain Node (live test), in an unpacked Electron build in node mode (`e2e-retrieval-packed.cjs`), and through the real Settings window against the real service with real downloads (35, 24 and 96 MB models; switch, test, remove, and searches through the embedding model plus the reranker). It has not been run inside a fully installed copy of the app.
- Retrieval quality numbers come from our small authored sets (30 English and 12 non-English questions) on one PC.
- Existing installs keep whatever providers they saved; only new installs and Reset pick up the on-device defaults.

## Tests

`test-retrieval-backend.cjs` (130, fake runner), `test-retrieval-context.cjs` (9), `test-retrieval-wiring.cjs` (10), `test-retrieval-settings-ui.cjs` (214 checks), `test-retrieval-custom-reranker.cjs` (43, real local HTTP servers), `test-retrieval-onnx-live.cjs` (5, downloads small models once; skips offline or with `VEILASSIST_SKIP_MODEL_DOWNLOAD=1`), `scripts/bench-retrieval-models.cjs` (the benchmark tool that writes `modelBench.json`; run by hand), plus `e2e-retrieval-live.cjs` (needs keys) and `e2e-retrieval-packed.cjs` (packaged build).
