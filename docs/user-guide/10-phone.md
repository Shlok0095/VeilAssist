# Phone companion and mirror

**Settings → Companion** — optional Phone Link (QR companion on your phone) and Android USB screen mirror (scrcpy).

Desktop Listen, STT, and screen capture stay unchanged unless you opt in below.

## Phone Link (QR companion)

Shows live transcript and AI answers on your phone over the same Wi‑Fi network.

### Enable

1. **Settings → Companion → Allow phone connections** — starts a small LAN server (off by default).
2. A **QR code** appears in Settings.
3. Scan with your phone browser on the **same Wi‑Fi** as your PC.
4. Server status shows port and connected phone count.

### Remote mic

**Remote mic** — phone sends voice to the PC during Listen. Desktop mic is not disabled; both can contribute.

### New QR code

If you need a new QR code and link, press **New QR code** in the Companion panel.

### Firewall

Allow VeilAssist through Windows Firewall on private networks if the phone cannot connect.

## Android USB mirror (scrcpy)

Mirror your Android device screen on the PC via USB debugging.

### Prerequisites

- **adb** (Android Debug Bridge) on PATH
- **scrcpy** on PATH
- USB debugging enabled on the phone
- Device connected by USB

Under **Android mirror**, **Required tools** says **Ready** or names the missing tool.

### Start mirror

1. Pick the device under **Android device** (or leave the default if there is only one).
2. In the **Mirror window** row press **Start**. A separate window titled “VeilAssist Phone Mirror” opens.
3. Press **Stop** when done.

Or use **Start Phone Mirror** / **Stop Phone Mirror** in the tray menu without opening Settings.

### Include in Ask

**Include in Ask** — when mirror is running, `Ctrl+Enter` can attach an adb screencap alongside the desktop screenshot so the model sees your phone screen too.

### Max width

Adjust **Max width** to limit mirror resolution for performance.

## When to use which

| Use case | Feature |
|----------|---------|
| Read answers on phone during a call | Phone Link QR |
| Use phone as extra mic | Phone Link remote mic |
| Show mobile app on desktop | USB mirror |
| Ask AI about phone screen content | USB mirror + Include in Ask |
