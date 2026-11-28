// Copyright (c) 2026 VeilAssist. All rights reserved.
// What the Connectors screen shows for each destination, and where each saved field lives in the settings store.
// A connector sends a saved meeting recap ONLY when the user presses Send on one meeting. Nothing is automatic.

const STATUS_KEY = 'connectorStatus'

/** connector id -> { field key -> settings store key } */
const STORE_KEYS = Object.freeze({
  slack: Object.freeze({ webhookUrl: 'connectorSlackWebhookUrl' }),
  notion: Object.freeze({ token: 'connectorNotionToken', parentPage: 'connectorNotionParentPage' }),
  gmail: Object.freeze({}),
  hubspot: Object.freeze({ token: 'connectorHubspotToken' }),
  affinity: Object.freeze({ apiKey: 'connectorAffinityKey' }),
  webhook: Object.freeze({ url: 'connectorWebhookUrl', secret: 'connectorWebhookSecret' }),
})

/** Store keys that hold secrets and must be kept encrypted. (A webhook link usually carries its own secret.) */
const CONNECTOR_SECRET_KEYS = Object.freeze([
  'connectorSlackWebhookUrl',
  'connectorNotionToken',
  'connectorHubspotToken',
  'connectorAffinityKey',
  'connectorWebhookUrl',
  'connectorWebhookSecret',
])

const CONNECTOR_STORE_KEYS = Object.freeze([
  'connectorSlackWebhookUrl',
  'connectorNotionToken',
  'connectorNotionParentPage',
  'connectorHubspotToken',
  'connectorAffinityKey',
  'connectorWebhookUrl',
  'connectorWebhookSecret',
  STATUS_KEY,
])

const CONNECTOR_IDS = Object.freeze(['slack', 'notion', 'gmail', 'hubspot', 'affinity', 'webhook'])

const CATALOG = [
  {
    id: 'slack',
    name: 'Slack',
    group: 'Email and workspace',
    summary: 'Post notes to channels.',
    sends:
      'The meeting title, date, length, summary and action items are posted to the one channel your webhook points at; the transcript is included only if you tick the box.',
    setup: [
      'In Slack, open api.slack.com/apps, choose Create New App, then From scratch, and pick your workspace.',
      'Open Incoming Webhooks in the app and switch Activate Incoming Webhooks on.',
      'Choose Add New Webhook to Workspace, pick the channel that should receive recaps, and allow it.',
      'Copy the Webhook URL (it begins with https://hooks.slack.com/services/) and paste it below.',
    ],
    helpUrl: 'https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks',
    fields: [
      {
        key: 'webhookUrl',
        label: 'Webhook URL',
        kind: 'secret',
        required: true,
        placeholder: 'https://hooks.slack.com/services/T.../B.../...',
        help: 'Anyone with this link can post to that channel, so VeilAssist keeps it encrypted on this PC.',
      },
    ],
    needsRecipient: false,
    recipientOptional: false,
    recipientHelp: '',
    testDescription: 'Posts a short test message to the channel.',
  },
  {
    id: 'notion',
    name: 'Notion',
    group: 'Email and workspace',
    summary: 'Export meeting notes to Notion pages.',
    sends:
      'A new page is created under the parent page you pick, holding the title, summary and action items; the transcript is added only if you tick the box.',
    setup: [
      'Go to notion.so/profile/integrations and create a new internal integration for your workspace.',
      'Open the integration and copy its token from the Configuration tab.',
      'Open the Notion page where recaps should be saved, choose the three-dot menu, then Connections, and add your integration. Without this step Notion reports the page as not found.',
      'Copy that page link (Share, then Copy link) and paste it below together with the token.',
    ],
    helpUrl: 'https://developers.notion.com/guides/get-started/authorization',
    fields: [
      {
        key: 'token',
        label: 'Integration token',
        kind: 'secret',
        required: true,
        placeholder: 'ntn_...',
        help: 'The token from your Notion integration. It is stored encrypted on this PC.',
      },
      {
        key: 'parentPage',
        label: 'Parent page link',
        kind: 'url',
        required: true,
        placeholder: 'https://www.notion.so/My-Recaps-1429989fe8ac4effbc8f57f56486db54',
        help: 'New recap pages are created inside this page. A link or the 32-character page id both work.',
      },
    ],
    needsRecipient: false,
    recipientOptional: false,
    recipientHelp: '',
    testDescription: 'Checks that the token can open the parent page. Nothing is created.',
  },
  {
    id: 'gmail',
    name: 'Gmail',
    group: 'Email and workspace',
    summary: 'Enrich meeting briefs and send follow-up emails.',
    sends:
      'The recap (title, summary, action items, and the transcript only if you tick the box) is saved as a draft in your own Gmail. VeilAssist never sends it; you read it and press Send in Gmail yourself.',
    setup: [
      'Connect your Google account in Settings, Meetings.',
      'When Google asks, allow VeilAssist to create email drafts. This is a separate permission from calendar access.',
      'Pick a meeting, optionally type who the email is for, and choose Send to Gmail.',
      'Open the Drafts folder in Gmail to review the draft, edit it, and send it when you are happy.',
    ],
    helpUrl: 'https://developers.google.com/workspace/gmail/api/guides/drafts',
    fields: [],
    needsRecipient: false,
    recipientOptional: true,
    recipientHelp: 'Optional. Addresses go on the To line of the draft. Leave it empty to choose them in Gmail.',
    testDescription: 'Reads your Gmail address to confirm the connection. Nothing is created.',
  },
  {
    id: 'hubspot',
    name: 'HubSpot',
    group: 'CRM',
    summary: 'Add meeting notes to the contacts you met.',
    sends:
      'A note with the title, date, summary and action items (and the transcript only if you tick the box) is added to each HubSpot contact whose email you enter. VeilAssist only looks contacts up; it never creates them.',
    setup: [
      'In HubSpot, open Settings, then Integrations, then Private Apps (it may be listed under Legacy Apps) and create a private app.',
      'On its Scopes tab, add crm.objects.contacts.read and crm.objects.contacts.write.',
      'Create the app and copy its access token (it usually begins with pat-).',
      'Paste the token below. When you send a recap, enter the email of the contact it belongs to.',
    ],
    helpUrl: 'https://developers.hubspot.com/docs/apps/legacy-apps/private-apps/overview',
    fields: [
      {
        key: 'token',
        label: 'Private app token',
        kind: 'secret',
        required: true,
        placeholder: 'pat-na1-...',
        help: 'The access token of your HubSpot private app. It is stored encrypted on this PC.',
      },
    ],
    needsRecipient: true,
    recipientOptional: false,
    recipientHelp: 'The email of the HubSpot contact to attach the note to. You can enter up to 20.',
    testDescription: 'Reads one contact record to confirm the token works. Nothing is changed.',
  },
  {
    id: 'affinity',
    name: 'Affinity',
    group: 'CRM',
    summary: 'Sync meeting notes to Affinity.',
    sends:
      'A note with the title, date, summary and action items (and the transcript only if you tick the box) is added to each Affinity person whose email you enter. VeilAssist only looks people up; it never creates them.',
    setup: [
      'In Affinity, open Settings, then Manage Apps.',
      'Choose New App, pick API Key, and give the key a name such as VeilAssist.',
      'Copy the key. Affinity shows it only once, so paste it here straight away.',
      'When you send a recap, enter the email of the person it belongs to.',
    ],
    helpUrl: 'https://support.affinity.co/s/article/How-to-create-and-manage-API-keys',
    fields: [
      {
        key: 'apiKey',
        label: 'API key',
        kind: 'secret',
        required: true,
        placeholder: 'Your Affinity API key',
        help: 'It acts as you inside Affinity, so VeilAssist keeps it encrypted on this PC.',
      },
    ],
    needsRecipient: true,
    recipientOptional: false,
    recipientHelp: 'The email of the Affinity person to attach the note to. You can enter up to 20.',
    testDescription: 'Asks Affinity whose key this is. Nothing is changed.',
  },
  {
    id: 'webhook',
    name: 'Webhook',
    group: 'Automation',
    summary: 'Automatically send notes to other tools.',
    sends:
      'A JSON message with the title, times, summary and action items (and the transcript only if you tick the box) is posted to the address you enter. Whoever runs that address receives it.',
    setup: [
      'Create a webhook trigger in your automation tool (a Catch Hook in Zapier, a Custom webhook in Make, a Webhook node in n8n) or on your own server, and copy its address.',
      'For Linear, Jira or Asana: create an automation that accepts an incoming webhook, then map the JSON fields (title, summary, actionItems) onto a new issue or task.',
      'Paste the address below. It must start with https:// (http:// is accepted only for localhost).',
      'Optional: enter a signing secret. VeilAssist then signs every message so your receiver can check it really came from this app.',
      'Choose Test to send a small sample message.',
    ],
    helpUrl: 'https://help.zapier.com/hc/en-us/articles/8496288690317-Trigger-Zaps-from-webhooks',
    fields: [
      {
        key: 'url',
        label: 'Webhook URL',
        kind: 'secret',
        required: true,
        placeholder: 'https://hooks.example.com/...',
        help: 'Webhook addresses often contain a secret, so VeilAssist keeps it encrypted on this PC.',
      },
      {
        key: 'secret',
        label: 'Signing secret (optional)',
        kind: 'secret',
        required: false,
        placeholder: 'Any long random text',
        help: 'When set, each message carries an X-VeilAssist-Signature header you can verify.',
      },
    ],
    needsRecipient: false,
    recipientOptional: false,
    recipientHelp: '',
    testDescription: 'Posts a small sample message with the event name "test".',
  },
]

module.exports = {
  STATUS_KEY,
  STORE_KEYS,
  CONNECTOR_IDS,
  CONNECTOR_SECRET_KEYS,
  CONNECTOR_STORE_KEYS,
  CATALOG,
}
