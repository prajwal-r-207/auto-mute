# 🏏 IPL Ad Auto-Muter

A Chrome extension that **automatically mutes your browser tab** when ads play during IPL live streams on JioHotstar / JioCinema, and **unmutes as soon as content resumes**.

No more scrambling for the mute button during ad breaks.

---

## Features

- 🔇 **Auto-mute on ad detection** — mutes the tab within ~1 second of an ad starting
- 🔊 **Auto-unmute on content resume** — restores audio as soon as the stream continues
- 🎛️ **Enable / Disable toggle** — pause the extension without uninstalling it
- 📊 **Session ad counter** — see how many ads you've been muted through
- 🔴 **Animated status indicator** — pulsing badge shows current state at a glance

---

## Supported Platforms

| Platform | Status |
|---|---|
| JioHotstar (`hotstar.com`) | ✅ Supported |
| JioCinema (`jiocinema.com`) | ✅ Supported |

> The architecture is designed to be extensible — adding a new platform (e.g. YouTube) requires adding a single config object in `content.js`.

---

## How It Works

Hotstar uses **Server-Side Ad Insertion (SSAI)** for live IPL streams, meaning ads are stitched directly into the video feed. There's no separate "ad element" to click or hide. The extension uses a **3-layer detection pipeline**:

| Priority | Method | Mechanism |
|---|---|---|
| 1 (Primary) | **IMA SDK Interception** | Hooks into Hotstar's Google IMA (`window.google.ima`) SDK to catch `AD_STARTED` / `AD_COMPLETE` events directly |
| 2 (Secondary) | **DOM MutationObserver** | Watches for ad-specific DOM elements & text patterns like `"Ad 1 of 2"` |
| 3 (Tertiary) | **Network Call Monitoring** | Detects requests to ad domains (`doubleclick.net`, `imasdk.googleapis.com`) as a corroborating signal |

All three layers work together — if IMA SDK hooking succeeds, it's used as the authoritative signal. DOM and network monitoring act as fallbacks.

---

## Installation (Developer Mode)

1. Clone or download this repository
2. Open Chrome and go to `chrome://extensions`
3. Enable **Developer mode** (top-right toggle)
4. Click **Load unpacked**
5. Select the `auto-mute` folder (the one containing `manifest.json`)
6. Navigate to Hotstar and start watching!

---

## File Structure

```
auto-mute/
├── manifest.json          # Chrome Extension Manifest V3
├── background.js          # Service worker: tab muting via chrome.tabs API
├── content.js             # Content script: detection orchestrator
├── inject.js              # Page-world script: IMA SDK interception
├── platforms/
│   └── hotstar.js         # Platform config (selectors, patterns) — reference only
├── popup/
│   ├── popup.html         # Extension popup UI
│   ├── popup.css          # Dark-mode premium styling
│   └── popup.js           # Popup state polling & toggle logic
└── icons/
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```

---

## Adding a New Platform

To extend the extension to cover another streaming platform:

1. In `content.js`, add a new entry to the `PLATFORMS` array:
```javascript
{
  name: 'SonyLIV',
  hostMatches: ['sonyliv.com'],
  adSelectors: ['[class*="ad-overlay"]', /* ... */],
  adTextPatterns: [/^Ad \d+ of \d+$/i],
  countdownPatterns: [/^\d{1,2}s$/],
  networkThreshold: 2,
}
```
2. Add the new host to `manifest.json` under `host_permissions` and `content_scripts.matches`
3. Test and refine selectors for that platform

No changes needed to `background.js`, `inject.js`, or the popup.

---

## Troubleshooting

**Ad started but tab didn't mute?**
- Open the page console (`F12`) and check for `[IPL Ad Muter]` logs
- Hotstar may have updated their IMA SDK integration — open an issue with the ad DOM structure

**Tab muted but content started and it's still muted?**
- The debounce timer (800ms) prevents rapid flipping; wait a moment
- Check if a DOM selector is incorrectly matching a non-ad element and file an issue

**Extension popup shows "Not active"?**
- You need to be on `hotstar.com` or `jiocinema.com` for the extension to activate

---

## Privacy

This extension:
- Does **not** block any network requests
- Does **not** send any data externally
- Does **not** collect analytics
- Only accesses tab audio state and page DOM on supported streaming sites