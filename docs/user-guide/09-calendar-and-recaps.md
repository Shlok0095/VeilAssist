# Calendar and session recaps

**Settings → Calendar** — optional Google Calendar integration, meeting reminders, foreground detection, and saved Listen session summaries.

## Google Calendar

Connect to see **upcoming accepted meetings** (the same events you accepted in Google Calendar).

### Connect

1. Open **Settings → Calendar**.
2. If not using bundled OAuth, enter your **Google Cloud desktop app** Client ID and Client Secret, then Save.
3. Click **Connect Google Calendar** and complete the browser OAuth flow.
4. Connected email appears in the panel.

### Disconnect and refresh

- **Refresh** — reload upcoming events.
- **Disconnect** — remove calendar access.

Calendar integration is **optional**. Session recaps work without it.

## Reminders

| Setting | Description |
|---------|-------------|
| **Start-time reminders** | Windows notification before or at meeting start |
| **Remind me** | How many minutes before start to notify |

Requires calendar connected and reminders enabled.

## Meeting app detection (Windows)

**Meeting app detection** — polls the foreground window and shows a toast when Zoom, Microsoft Teams, Google Meet, or Webex is detected. Helps you remember to start Listen before a call.

## Session recaps

Every time you **Stop Listen**, VeilAssist may save a recap:

| Field | Content |
|-------|---------|
| Title / mode | Active profile mode name |
| Timestamps | Start time, duration |
| Summary bullets | LLM-generated or text fallback |
| Metadata | Transcript excerpts, ask count |

### View and manage recaps

**Settings → Calendar → Session recaps:**

- Browse by date
- Expand entries for preview
- **View details** — full modal with metadata
- **Export Markdown** — save recap to a file
- Delete individual recaps

### Follow-up drafts

When **Intelligence → Smart follow-up drafts** is enabled, **View details** on a recap can generate a copy-ready follow-up message from decisions and action items.

## Send a recap to other tools (Connectors)

**Settings → Connectors** lets you send one saved recap to a tool you already use. Nothing is sent automatically: a recap leaves your PC only when you open **View details** on a meeting, choose **Send to…**, pick a connector and press **Send**.

| Connector | What it does | What you need |
|---|---|---|
| **Slack** | Posts the recap to one channel | An incoming webhook URL |
| **Notion** | Creates a page under a page you choose | An internal integration token and the page shared with it |
| **Gmail** | Saves the recap as a **draft** in your Gmail (it never sends) | Your Google client ID and secret from **Meetings**, then **Connect Google** |
| **HubSpot** | Adds a note to the contacts whose email you enter | A private app token |
| **Affinity** | Adds a note to the people whose email you enter | An API key |
| **Webhook** | Posts a JSON message to any address (Zapier, Make, n8n, your own server), optionally signed | A URL |

Each connector's card in Settings lists the steps to create its token, what exactly is sent, and a **Test** button. The recap contains the title, date, length, summary and action items. The **transcript is included only if you tick the box** when you send. Tokens are stored encrypted on your device and are never shown again after you save them.

To reach other tools, such as Salesforce, point the **Webhook** connector at a Zapier, Make or n8n flow.

### Automatic sending

If you want a recap sent every time without pressing Send, add a rule under **Settings → Connectors → Automatic sending**. There are no rules until you create one. A rule names one connector and when it applies: any meeting or only certain meeting types, only meetings of at least a number of minutes, and only AI-written summaries (on by default). For HubSpot and Affinity a rule needs the contact email(s); for Gmail they are optional.

- **The transcript is not included** unless you tick that box in the rule.
- **Pause automatic sending** is one switch that stops every rule at once.
- **Recent automatic sends** lists the last 30 attempts (time, connector, meeting title, result) with no recap content. If a send fails, you also get a short notification.
- A temporary problem (no connection, the service is busy) is retried once. Anything else, such as a rejected token, is not retried.
- Each meeting is sent at most once per rule. With **Don't save meeting recaps** on, no recap exists and nothing is sent.

## Launcher recent sessions

The **Launcher** window (tray → Launcher) shows the three most recent recaps with time and duration for quick reference.

## Privacy

Recaps are stored **only on your device** under app userData. They are not uploaded to VeilAssist servers (there are none — BYOK goes direct to your LLM vendor).

Disable saving with **Settings → Privacy → Don't save meeting recaps**.
