/**
 * content.js — Ad Detection Orchestrator
 *
 * Runs in the content script context (isolated world) on Hotstar/JioCinema pages.
 *
 * Detection pipeline (layered, most-reliable first):
 *   1. IMA SDK events (via inject.js postMessage)     — PRIMARY
 *   2. MutationObserver on ad DOM selectors           — SECONDARY
 *   3. Ad text node scanning ("Ad 1 of 2")            — SECONDARY
 *   4. Ad network call threshold + DOM confirmation   — TERTIARY
 *
 * Muting debounce: 500ms after last "ad ended" signal before unmuting,
 * to avoid rapid mute/unmute during ad transitions.
 */

'use strict';

(function () {

  // ─── Platform Registry ──────────────────────────────────────────────────────
  // To add a new platform, add an entry here.
  // Each entry mirrors the shape in platforms/hotstar.js.
  const PLATFORMS = [
    {
      name: 'JioHotstar',
      hostMatches: ['hotstar.com'],
      adSelectors: [
        '[data-testid="skip-ad-button"]',
        '[data-testid*="skip-ad"]',
        '[data-testid*="skipAd"]',
        '[class*="skipAd"]',
        '[class*="skip-ad"]',
        '[class*="SkipAd"]',
        '[id*="skip-ad"]',
        '[data-testid*="ad-container"]',
        '[data-testid*="adContainer"]',
        '[class*="adContainer"]',
        '[class*="ad-container"]',
        '[id*="ad-container"]',
        '#google-ima-companion-ad-container',
        '.ima-ad-container',
      ],
      adTextPatterns: [
        /^Ad\s+\d+\s+of\s+\d+$/i,
        /^Advertisement$/i,
        /^Ads?\b/i,
      ],
      countdownPatterns: [
        /^\d{1,2}s$/,
        /^\d:\d{2}$/,
      ],
      networkThreshold: 2,
    },
    {
      name: 'JioCinema',
      hostMatches: ['jiocinema.com'],
      adSelectors: [
        '[class*="ad"]',
        '[id*="ad-container"]',
        '[data-testid*="ad"]',
        '.ima-ad-container',
        '#google-ima-companion-ad-container',
      ],
      adTextPatterns: [
        /^Ad\s+\d+\s+of\s+\d+$/i,
        /^Advertisement$/i,
      ],
      countdownPatterns: [/^\d{1,2}s$/],
      networkThreshold: 2,
    },
  ];

  // ─── Detect Current Platform ────────────────────────────────────────────────
  const hostname = window.location.hostname;
  const platform = PLATFORMS.find((p) =>
    p.hostMatches.some((h) => hostname.includes(h))
  );

  if (!platform) return; // Not a supported platform — bail out silently

  console.log(`%c[IPL Ad Muter] ✅ Initialised on ${platform.name}`, 'color:#4fc3f7;font-weight:bold');

  // ─── State ──────────────────────────────────────────────────────────────────
  let adActive = false;           // Are we currently in an ad?
  let unmutePending = false;      // Debounce timer handle
  let networkCallCount = 0;       // Recent ad network calls
  let networkCallTimer = null;    // Window to reset networkCallCount
  let hlsAdActive = false;        // True when HLS manifest is the active detection source.
                                  // Blocks MutationObserver from unmuting during SSAI ads.

  const UNMUTE_DEBOUNCE_MS = 800; // Delay before unmuting after "ad ended" signal

  // inject.js is declared in manifest.json with world: "MAIN" and run_at: "document_start"
  // No manual injection needed — it runs automatically before any page scripts.

  // ─── Mute / Unmute Helpers ──────────────────────────────────────────────────
  function muteTab(reason) {
    if (adActive) return; // Idempotent
    adActive = true;
    if (unmutePending) {
      clearTimeout(unmutePending);
      unmutePending = null;
    }
    console.log(`%c[IPL Ad Muter] 🔇 AD STARTED — ${reason}`, 'color:#ef5350;font-weight:bold;font-size:14px');
    chrome.runtime.sendMessage({ action: 'AD_STARTED' });
  }

  function unmuteTab(reason) {
    if (!adActive) return; // Idempotent
    if (unmutePending) clearTimeout(unmutePending);

    // Debounce: wait a brief moment before unmuting to avoid
    // false positives at ad break transitions
    unmutePending = setTimeout(() => {
      // Re-confirm no ad is active via DOM scan
      if (checkDOMForActiveAd()) {
        console.log('%c[IPL Ad Muter] Unmute debounce — ad still active, holding mute', 'color:#ffa726');
        unmutePending = null;
        return;
      }
      adActive = false;
      unmutePending = null;
      console.log(`%c[IPL Ad Muter] 🔊 AD ENDED — ${reason}`, 'color:#66bb6a;font-weight:bold;font-size:14px');
      chrome.runtime.sendMessage({ action: 'AD_ENDED' });
    }, UNMUTE_DEBOUNCE_MS);
  }

  // ─── DOM Ad Detection ───────────────────────────────────────────────────────
  function checkDOMForActiveAd(verbose = false) {
    // 1. Structural selectors
    for (const selector of platform.adSelectors) {
      try {
        const el = document.querySelector(selector);
        if (el && isVisible(el)) {
          console.log(`%c[IPL Ad Muter] 🎯 DOM selector matched: "${selector}"`, 'color:#ef5350');
          return true;
        }
      } catch {
        // Malformed selector — skip
      }
    }

    // 2. Text node scanning for "Ad 1 of 2" etc.
    const matchedAdText = scanTextNodes(platform.adTextPatterns, true);
    if (matchedAdText) {
      console.log(`%c[IPL Ad Muter] 🎯 Ad text node matched: "${matchedAdText}"`, 'color:#ef5350');
      return true;
    }

    // 3. Countdown timer scan (appears alongside the ad selector)
    const matchedCountdown = scanTextNodes(platform.countdownPatterns, true);
    if (matchedCountdown) {
      console.log(`%c[IPL Ad Muter] 🎯 Countdown text matched: "${matchedCountdown}"`, 'color:#ef5350');
      return true;
    }

    if (verbose) {
      console.log('%c[IPL Ad Muter] DOM check: no ad signals found', 'color:#888');
    }
    return false;
  }

  function isVisible(el) {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && el.offsetParent !== null;
  }

  function scanTextNodes(patterns, returnMatch = false) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const text = node.textContent?.trim();
        if (!text) return NodeFilter.FILTER_REJECT;
        // Only check small text nodes (ad labels are short: "Ad 1 of 2" = 10 chars)
        if (text.length > 30) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    let node;
    while ((node = walker.nextNode())) {
      const text = node.textContent.trim();
      for (const pattern of patterns) {
        if (pattern.test(text)) return returnMatch ? text : true;
      }
    }
    return returnMatch ? null : false;
  }

  // ─── MutationObserver ───────────────────────────────────────────────────────
  // NOTE: For SSAI streams (Hotstar IPL), ads are baked into the video feed —
  // there are no ad DOM elements. The MutationObserver cannot detect SSAI ads
  // and must NOT unmute when HLS manifest detection is in control.
  // It is kept as a mute-only fallback for non-SSAI scenarios.
  let observerDebounceTimer = null;

  const mutationObserver = new MutationObserver(() => {
    // Debounce: DOM mutations can fire hundreds of times per second
    if (observerDebounceTimer) clearTimeout(observerDebounceTimer);
    observerDebounceTimer = setTimeout(() => {
      const adNow = checkDOMForActiveAd();
      if (adNow && !adActive) {
        muteTab('MutationObserver: ad element detected');
      } else if (!adNow && adActive) {
        // ⚠️ SSAI guard: if HLS manifest is in control, DOM saying "no ad"
        // is meaningless — SSAI ads have no DOM elements. Don't unmute.
        if (hlsAdActive) {
          console.log('%c[IPL Ad Muter] MutationObserver: suppressed unmute (HLS manifest in control)', 'color:#888');
          return;
        }
        unmuteTab('MutationObserver: ad elements gone');
      }
    }, 200);
  });

  function startObserver() {
    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: false,
      attributeFilter: ['class', 'style', 'hidden', 'data-testid', 'aria-label'],
    });
  }

  // ─── postMessage Listener (from inject.js) ──────────────────────────────────
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (event.data?.source !== 'IPL_AD_MUTER_INJECT') return;

    const via = event.data.via || '';

    switch (event.data.type) {
      case 'AD_STARTED':
        console.log(`%c[IPL Ad Muter] 📡 AD_STARTED via ${via}`, 'color:#ef5350;font-weight:bold');
        if (via === 'HLS_MANIFEST') hlsAdActive = true;
        muteTab(`HLS Manifest: AD_STARTED`);
        break;

      case 'AD_ENDED':
        console.log(`%c[IPL Ad Muter] 📡 AD_ENDED via ${via}`, 'color:#66bb6a;font-weight:bold');
        if (via === 'HLS_MANIFEST') hlsAdActive = false;
        unmuteTab(`HLS Manifest: AD_ENDED`);
        break;

      case 'AD_NETWORK_CALL':
        // Network signal — increment counter and confirm with DOM
        networkCallCount++;
        if (networkCallTimer) clearTimeout(networkCallTimer);
        networkCallTimer = setTimeout(() => (networkCallCount = 0), 3000);
        console.log(`%c[IPL Ad Muter] 🌐 Ad network call detected (${networkCallCount}/${platform.networkThreshold}): ${event.data.url}`, 'color:#ffa726');

        if (networkCallCount >= platform.networkThreshold && !adActive) {
          console.log('%c[IPL Ad Muter] Network threshold reached — running DOM check...', 'color:#ffa726');
          if (checkDOMForActiveAd(true)) {
            muteTab('Network threshold + DOM confirmation');
          }
        }
        break;
    }
  });

  // ─── Initialise ─────────────────────────────────────────────────────────────
  function init() {
    console.log('%c[IPL Ad Muter] 🏏 Content script active. Watching for ads...', 'color:#4fc3f7;font-weight:bold');
    console.log('[IPL Ad Muter] Platform config:', { name: platform.name, selectors: platform.adSelectors, networkThreshold: platform.networkThreshold });
    // Run initial DOM check in case we loaded mid-ad
    if (checkDOMForActiveAd(true)) {
      muteTab('Initial DOM check: ad already active');
    }
    startObserver();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
