# Connectors

A connector sends one saved meeting recap (summary, action items and, only if you tick a box, the transcript) from
VeilAssist to another tool. It happens **only when the user presses Send on one meeting**. Nothing is ever sent
automatically: no timers, no "after every meeting", and saving or testing a connector never sends a recap.

The backend library lives in `lib/connectors/`. It is pure Node (global `fetch`, `node:crypto`), has no new
dependencies, and never logs.

## What the six connectors do

| Connector | Group | What it does | What leaves the PC |
| --- | --- | --- | --- |
| Slack | Email and workspace | Posts the recap to one channel through an Incoming Webhook. | Title, date, length, summary, action items (transcript only if ticked), to `hooks.slack.com`. |
| Notion | Email and workspace | Creates a new page under a parent page you choose. | Same content, to `api.notion.com`. |
| Gmail | Email and workspace | Creates a **draft** in your own Gmail. It never sends. | Same content, to `gmail.googleapis.com`, saved as a draft in your mailbox. |
| HubSpot | CRM | Adds a note to each HubSpot contact whose email you enter. Contacts are never created. | Same content as the note body, to `api.hubapi.com`. |
| Affinity | CRM | Adds a note to each Affinity person whose email you enter. People are never created. | Same content as the note body, to `api.affinity.co`. |
| Webhook | Automation | Posts JSON to a URL you control (Zapier, Make, n8n, your own server). | Same content as JSON, to exactly the URL you saved. |

What is never sent, in any connector: the assistant questions and answers recorded in the session (`exchanges`),
the live transcript of other meetings, your settings, keys, or anything else stored with the session. The transcript
is added only when `includeTranscript === true` is passed for that one send.

Recipient emails are used only by the CRMs and by Gmail (as the To line). Slack, Notion and the webhook ignore them.
At most 20 addresses are used per send; addresses are validated (ASCII, no spaces, quotes, commas or line breaks) and
duplicates are dropped.

## How to create the token for each (3 to 5 steps)

These are the same steps the catalog returns to the UI as `setup`.

**Slack**
1. Open api.slack.com/apps, choose Create New App, then From scratch, and pick your workspace.
2. Open Incoming Webhooks and switch Activate Incoming Webhooks on.
3. Choose Add New Webhook to Workspace, pick the channel and allow it.
4. Copy the Webhook URL (it starts with `https://hooks.slack.com/services/`) and paste it into VeilAssist.

**Notion**
1. Go to notion.so/profile/integrations and create an internal integration.
2. Copy its token from the Configuration tab.
3. Open the page that should hold recaps, three-dot menu, Connections, add your integration. Without this Notion
   answers "not found".
4. Copy that page link and paste it with the token. (A personal access token also works as the token; it acts as you,
   so the share step is not needed. The Notion docs now describe that route in their quickstart.)

**Gmail**
1. Connect your Google account in Settings, Meetings.
2. Allow the draft permission when Google asks (see "Work left for the main process" below).
3. Pick a meeting, optionally type who it is for, choose Send to Gmail.
4. Review and send the draft yourself from the Drafts folder in Gmail.

**HubSpot**
1. Settings, Integrations, Private Apps (may be under Legacy Apps), create a private app.
2. Add the scopes `crm.objects.contacts.read` and `crm.objects.contacts.write` (see "Not verified" below).
3. Create the app and copy the access token (usually starts with `pat-`).
4. Paste it into VeilAssist. At send time enter the contact's email.

**Affinity**
1. Settings, Manage Apps.
2. New App, choose API Key, name it.
3. Copy the key (shown once).
4. At send time enter the person's email.

**Webhook**
1. Create a webhook trigger in your tool (Zapier Catch Hook, Make Custom webhook, n8n Webhook node) and copy its URL.
2. Paste it. `https://` only; `http://` is accepted only for localhost, 127.0.0.1 and [::1].
3. Optional: set a signing secret.
4. Press Test.

### Webhook message format

```
POST <your url>
Content-Type: application/json
User-Agent: VeilAssist-Connector/1
X-VeilAssist-Timestamp: <unix seconds>
X-VeilAssist-Signature: sha256=<hex>        (only when a signing secret is saved)

{ "event": "meeting.recap", "app": "VeilAssist", "version": 1, "title": "...", "startedAt": "ISO", "endedAt": "ISO",
  "durationMinutes": 45, "summaryMarkdown": "...", "actionItems": ["..."], "transcript": "..." }   // transcript only when included
```

The signature is `hex(HMAC-SHA256(secret, timestamp + "." + rawBody))`. A receiver should recompute it over the exact
raw body, compare in constant time, and reject timestamps that are too old. Test messages use
`{ "event": "test", "app": "VeilAssist", "version": 1, "sentAt": "ISO" }`. Any 2xx reply counts as delivered.

## Salesforce

Salesforce is intentionally not built. It needs a Connected App owned by the VeilAssist publisher (client id, secret,
callback review), which is a decision for the owner. Today the generic Webhook covers it: point the webhook at a
Zapier, Make or n8n flow that creates the Salesforce note or task.

## Safety rules (all covered by tests)

- Each provider talks only to its own fixed host: `hooks.slack.com`, `api.notion.com`, `api.hubapi.com`,
  `api.affinity.co`, `gmail.googleapis.com`. The webhook talks only to the exact host (and port) the user saved.
  The host is re-checked on every request, not just when saving.
- A stored Slack address that is not `https://hooks.slack.com/services/<3 parts>` is refused before any request.
  Invalid stored values for any provider are refused the same way.
- Redirects are never followed (`redirect: 'manual'`); any 3xx is an error, so a token cannot be forwarded elsewhere.
- Every request has a 15 second timeout (AbortController) that also covers reading the reply body. Replies over 1 MB
  are refused.
- Errors are fixed sentences chosen by category. Reply bodies, URLs, tokens and thrown messages are never copied into
  an error, the status object, or anywhere else. Nothing logs.
- Anything placed in a header or in MIME has control characters (CR, LF, NUL) removed; tokens containing them are
  refused. Header names are checked.
- No retries: a send is not idempotent, so a failed request is reported rather than repeated.
- A second send to the same connector while one is in flight is refused, so a double click cannot post twice.
- `baseUrls` (used by tests to point a provider at a local server) is read once when the service is created. It is never
  read from the store or from IPC input.

## API (`lib/connectors/index.cjs`)

```js
const { createConnectorsService, CONNECTOR_SECRET_KEYS, CONNECTOR_STORE_KEYS } = require('./lib/connectors/index.cjs')
const connectors = createConnectorsService({ getStore, setStore, googleGmail })
```

`createConnectorsService({ getStore, setStore?, fetchImpl = fetch, now = Date.now, baseUrls = {}, googleGmail = null, timeoutMs = 15000 })`

| Method | Returns |
| --- | --- |
| `getCatalog()` | `[{ id, name, group, summary, sends, setup[], helpUrl, fields[{ key, label, kind, required, placeholder, help }], needsRecipient, recipientOptional, recipientHelp, testDescription }]`. `recipientOptional` is `true` only for Gmail (an extra field beyond the brief). |
| `getStatus()` | `{ [id]: { configured, summary, lastTest, lastSend } }`; `summary` is a masked hint, never a secret. |
| `save(id, fields)` | `{ ok, error? }`. A field that is not mentioned keeps its saved value; an empty optional field (webhook secret) clears it. |
| `remove(id)` | `{ ok }`. Clears that connector's keys and status. |
| `test(id)` | `Promise<{ ok, latencyMs, error?, detail? }>` one harmless call. |
| `send(id, { session, recipientEmails, includeTranscript })` | `Promise<{ ok, error?, url?, detail?, partial?, matched?, unmatched? }>` |

Field keys per connector: slack `webhookUrl`; notion `token`, `parentPage`; hubspot `token`; affinity `apiKey`;
webhook `url`, `secret`; gmail none.

Settings keys: `connectorSlackWebhookUrl`, `connectorNotionToken`, `connectorNotionParentPage`,
`connectorHubspotToken`, `connectorAffinityKey`, `connectorWebhookUrl`, `connectorWebhookSecret`,
`connectorStatus` (plain JSON for last test and last send). `CONNECTOR_SECRET_KEYS` lists the six that must be stored
encrypted (a webhook URL counts: Zapier and Make URLs carry their own secret). `CONNECTOR_STORE_KEYS` lists all eight.

Also exported: `buildRecap`, `providers`, `CONNECTOR_IDS`, `converters` and each converter by name
(`markdownToSlackBlocks`, `markdownToNotionBlocks`, `markdownToHtml`, `markdownToPlainText`, `escapeSlack`,
`escapeHtml`, `notionTitle`, `chunk`).

Fixed error sentences include: "The token was rejected. Check it and try again.", "The token is missing a permission
this action needs.", "Not found. Check the page or contact.", "The service is rate limiting requests. Try again in a
minute.", "Could not reach the service. Check your connection.", "Unexpected reply from the service.", "No contact with
that email was found.", "Connect Google first (Settings, Meetings)". A few provider-specific ones (Slack webhook gone,
Notion page not shared, Google drafts not allowed, webhook rejected) are in `lib/connectors/http.cjs`.

### Wiring notes for the main process

- Register `CONNECTOR_SECRET_KEYS` as encrypted store keys. Pass `getStore` that returns them already decrypted.
- In the IPC handler, load the saved session by id from the meeting-sessions store in the main process and pass that
  object to `send`; do not trust a session object sent from the renderer. Pass only `recipientEmails` and
  `includeTranscript` from the UI.
- Never pass anything from IPC into `baseUrls`.
- The UI should always show `sends` for the connector before the Send button is active, and show `url` / `detail`
  from the result.

### Recap (`lib/connectors/recap.cjs`)

`buildRecap(session, { includeTranscript })` returns `{ title, metaLine, startedAt, endedAt, durationMinutes,
summaryMarkdown, actionItems, transcriptText, plainText, markdown }`. The title is the mode name (or "Meeting recap")
plus the local date. The summary is normalised so only `## ` headings and `- ` bullets remain (capped at 30,000
characters). The transcript (capped at 100,000 characters) uses the speaker names from `speakerLabels`. `markdown` is the
summary plus a `## Transcript` section when included.

### Converters

- Slack: section blocks with `mrkdwn`, headings as `*bold*`, bullets as the bullet character, `& < >` escaped,
  at most 3,000 characters per section and 50 blocks (a closing note replaces the overflow).
- Notion: `heading_2`, `bulleted_list_item`, `paragraph`; rich text pieces of at most 2,000 characters; the first 100
  blocks go in `POST /v1/pages`, the rest are appended 100 at a time with `PATCH /v1/blocks/{id}/children`; at most
  1,000 blocks in total. If an append fails after the page exists, the result is `ok: true, partial: true` so the user
  is not invited to create a duplicate page.
- HTML (email, HubSpot): everything escaped; only `h2`, `ul`, `li`, `p`, `strong`. Links are written as
  "label (address)", never as clickable tags; non-http(s) links keep only their label.
- Affinity uses the same HTML but writes headings as bold paragraphs, because its note HTML does not list headings.

## Automatic rules

Rules let the user say "when a recap has just been saved, send it here". They live in `lib/connectors/rules.cjs`
(`createRulesService`, also exported from `index.cjs`). The main process calls `rules.runForSession(session)` once,
right after a meeting recap is saved; nothing else triggers it.

**Privacy first.** Nothing is sent unless the user created an enabled rule. A global pause switch turns everything off
(`runForSession` then does nothing, and a run already in progress stops before its next rule, or before a retry). The
transcript is sent only when that rule has `includeTranscript: true`; assistant Q&A is never sent. Every attempt is
logged, without content, recipients or secrets.

**Rule shape** (unknown fields are dropped on save): `id` (generated when missing), `connectorId`, `enabled` (default
true), `modes` (up to 20 names, 60 characters each, compared case-insensitively and trimmed against the meeting's mode
name; empty means any mode), `minMinutes` (0 to 240, default 0; the meeting must last at least this long, exactly equal
counts), `onlyAiSummary` (default true: meetings whose summary was not written by the AI are skipped),
`includeTranscript` (default false), `recipients` (up to 20 valid emails; at least one for HubSpot and Affinity, optional
for Gmail, dropped for the others), `createdAt`. At most 10 rules, at most 3 per connector. A rule for a connector that is
not set up can be saved but never fires.

**API:** `createRulesService({ getStore, setStore, connectors, now, sleep, retryDelayMs = 5000 })` returns
`list()` -> `{ rules, paused, log }`, `save(rule)` -> `{ ok, error?, rule? }` (create, or update when the id exists),
`remove(id)`, `setPaused(bool)`, `clearLog()`, `matchSession(session)` -> `[{ rule, fire, reason }]` for every saved rule
(reasons: `paused`, `disabled`, `no-session`, `mode`, `too-short`, `not-ai-summary`, `not-configured`,
`nothing-to-send`, `already-sent`, `in-flight`, `cap`), and `runForSession(session)` -> `{ attempted, sent, failed,
skipped, failures: [{ connectorId, title, error }], results, paused? }`. Disabled rules are not evaluated and not counted
as skipped. `runForSession` never throws; one broken rule does not stop the others.

**Store keys** (exported as `AUTO_SEND_STORE_KEYS`, none holds a secret): `connectorRules`,
`connectorsAutoSendPaused`, `connectorAutoSendLog`. They are separate from `CONNECTOR_STORE_KEYS`.

**What `runForSession` does, in order:** skip everything when paused; for each enabled rule check the mode, the minimum
length, the AI-summary requirement, that the connector is set up and that the recap has content; skip a rule that already
has a successful log entry for the same meeting (this also survives a restart, because the log is stored) or that is in
flight; allow at most 5 sends per meeting (counting earlier successes); then send the rules one after another through
`connectors.send(connectorId, { session, recipientEmails: rule.recipients, includeTranscript: rule.includeTranscript })`.

**Retry policy:** one retry after `retryDelayMs` (5 seconds) when the failure code is `network`, `timeout`, `server`,
`rate-limit` or `busy`. Never for `auth`, `permission`, `not-found`, `bad-config`, `no-contact` or any other code, since
trying again cannot fix those. The retry is dropped if the user paused or switched the rule off during the wait.
`connectors.send()` and `connectors.test()` now include a `code` on failures (a `ConnectorError` code such as `network`
or `auth`); the other fields and the fixed error sentence are unchanged.

**Log:** `connectorAutoSendLog`, newest first, at most 30 entries, each
`{ at, ruleId, connectorId, sessionId, title, ok, error?, skipped? }`. One entry per rule per meeting (a retry does not add
a second one). `title` is the mode name or "Meeting" (80 characters at most). `error` is always one of the fixed
sentences, chosen from the failure code, never reply text. Entries with `skipped` are not failures; only two skips are
logged, because the user would wonder about them: `not-configured` and `cap`. Ordinary filters (wrong mode, too short)
are not logged, so they cannot push out the entries used to prevent duplicates. Recipients, summaries, transcripts and
secrets are never written to the log.

**Main-process notes:** call `runForSession` with the saved session record, not renderer input; show a notification for
each item in `failures`; register the three keys above (no encryption needed); `clearLog()` also clears the memory of what
was already sent, so the same meeting could be sent again by a later `runForSession`.

## Endpoints, checked against the official docs

| Request | Doc |
| --- | --- |
| Slack `POST https://hooks.slack.com/services/T../B../..`, body `{ text, blocks }`, success body `ok`, errors `invalid_payload`, `no_text`, `no_service`, `channel_not_found`, `invalid_token`, `action_prohibited` and others | https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks (the old api.slack.com address redirects here) |
| Notion `POST /v1/pages` (parent `page_id`, `properties.title.title[]`, up to 100 children, `Authorization: Bearer`, `Notion-Version`) | https://developers.notion.com/reference/post-page , https://developers.notion.com/docs/working-with-page-content |
| Notion `GET /v1/pages/{id}` | https://developers.notion.com/reference/retrieve-a-page |
| Notion `PATCH /v1/blocks/{id}/children` (max 100 children) | https://developers.notion.com/reference/patch-block-children |
| Notion limits: 2,000 characters per rich text piece, 100 array items, 1,000 blocks / 500 KB per request | https://developers.notion.com/reference/request-limits |
| HubSpot `POST /crm/v3/objects/contacts/search`, `POST /crm/v3/objects/notes`, `hs_timestamp` ISO or ms, `hs_note_body` up to 65,536 characters | https://developers.hubspot.com/docs/api-reference/crm-notes-v3/basic/post-crm-v3-objects-notes , https://developers.hubspot.com/docs/api-reference/crm-contacts-v3/search/post-crm-v3-objects-contacts-search |
| HubSpot association type `202` = Note to contact (HUBSPOT_DEFINED) | https://developers.hubspot.com/docs/api-reference/crm-associations-v4/guide |
| HubSpot `GET /crm/v3/objects/contacts?limit=1` | https://developers.hubspot.com/docs/api-reference/crm-contacts-v3/basic/get-crm-v3-objects-contacts |
| Affinity v1: Basic auth with empty username, `GET /auth/whoami`, `GET /persons?term=`, `POST /notes` (`person_ids`, `content`, `type` 0 text / 2 HTML) | https://api-docs.affinity.co |
| Gmail `POST /gmail/v1/users/me/drafts` with `{ message: { raw } }`, scope `gmail.compose` (or `gmail.modify`, `mail.google.com`) | https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/create , https://developers.google.com/workspace/gmail/api/guides/drafts |
| Gmail `GET /gmail/v1/users/me/profile` (allowed with `gmail.compose`) | https://developers.google.com/workspace/gmail/api/reference/rest/v1/users/getProfile |
| Notion versions | https://developers.notion.com/reference/versioning |

### Where the docs differed from the first guess

- Slack's webhook page moved from api.slack.com to docs.slack.dev.
- Notion: the page title is nested (`properties.title.title[]`), not a bare array. The current docs spec lists only
  `Notion-Version: 2026-03-11`, but the versioning page says older versions stay supported ("no current plans to stop
  supporting older API versions"), so the requested `2022-06-28` is used. It is one constant
  (`NOTION_VERSION` in `providers/notion.cjs`) if it ever needs a bump.
- Affinity notes accept plain text (type 0) or HTML (type 2). The documented HTML tags are `p`, `strong`, `em`, `u`,
  `ol`, `ul`, `li` and `span`; there is no heading tag, so type 2 with bold paragraphs is used.
- HubSpot's note-to-contact association id is `202` (contact-to-note is `201`).
- Affinity also has a newer v2 API (developer.affinity.co); the v1 endpoints above were requested and are used.

## Not verified live (no accounts available)

Everything is tested offline against local servers that imitate each service from its documentation. **No request has
been made to the real Slack, Notion, Gmail, HubSpot, Affinity or any webhook service.** Specifically unverified:

- HubSpot private app scopes for creating notes. The docs' scope section was not readable and forum posts conflict.
  The setup text asks for `crm.objects.contacts.read` and `crm.objects.contacts.write`; a 403 means the scopes need
  adjusting. The search body also sends `after` and `sorts` because the published schema lists them.
- That `hs_timestamp` in the `2021-11-12T15:48:22Z` form (what the docs show) is accepted exactly as sent.
- Notion token prefix (`ntn_` / `secret_`): the check is deliberately lenient (20+ url-safe characters, no spaces).
- Affinity: that the key works with Basic auth as documented, the exact menu path for creating a key, and the note HTML
  limits (the docs give no maximum length).
- Gmail: the real consent flow, and that a draft with an empty To line is accepted (the API documents `raw` only).
- That Notion keeps accepting `Notion-Version: 2022-06-28` for page creation.

## Work left for the main process

- **Gmail needs an incremental-consent Google flow.** The existing Google sign-in (calendar) does not have mail
  scopes. Add a flow that requests `https://www.googleapis.com/auth/gmail.compose` on top of what was already
  granted (incremental authorization, `include_granted_scopes=true`), then hand the service a `googleGmail` object:
  `{ isConnected(): boolean, getAccessToken(): Promise<string>, getEmail(): string | null }`. `isConnected()` should be
  true only when the compose scope was granted. Until then Gmail reports "Connect Google first (Settings, Meetings)".
  Google may require OAuth app verification for sensitive scopes.
- Register the secret keys for encryption, add IPC handlers around the six service methods, and build the Settings
  UI from `getCatalog()` / `getStatus()`.

## Tests

All offline and fast (about 3 seconds in total):

```
node --test scripts/test-connectors-recap.cjs       # recap, converters, validators
node --test scripts/test-connectors-providers.cjs   # each provider against a local HTTP server, every error category
node --test scripts/test-connectors-service.cjs     # catalog, save/remove, status, test/send bookkeeping
node --test scripts/test-connectors-security.cjs    # hosts, redirects, timeouts, injection, secret leaks, caps
node --test scripts/test-connectors-rules.cjs       # automatic rules, including an end-to-end run with the real service
```

`scripts/test-connectors-kit.cjs` holds the shared local-server and fixture helpers (it has no tests of its own).
