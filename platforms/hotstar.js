/**
 * platforms/hotstar.js — Platform Configuration: JioHotstar / JioCinema
 *
 * This module exports a platform config object used by content.js.
 * To add a new platform (e.g., YouTube, SonyLIV), create a new file
 * in this directory with the same shape and register it in content.js.
 *
 * Config shape:
 *   name            {string}   Human-readable platform name
 *   hostMatches     {string[]} Substrings to match against window.location.hostname
 *   adSelectors     {string[]} CSS selectors that only appear during ads
 *   adTextPatterns  {RegExp[]} Patterns matched against text nodes (e.g. "Ad 1 of 2")
 *   networkThreshold {number}  # of ad network calls before triggering DOM confirmation
 */

const HotstarPlatform = {
  name: 'JioHotstar',
  hostMatches: ['hotstar.com', 'jiocinema.com'],

  /**
   * CSS selectors that appear in the DOM during ad breaks.
   * These are checked by MutationObserver as a fallback when IMA SDK
   * interception is not available.
   *
   * NOTE: Hotstar uses obfuscated class names that can change between
   * deployments. We prioritise:
   *  - data-testid attributes (more stable)
   *  - Structural/role-based selectors
   *  - Partial class name patterns (checked separately in text-scan)
   */
  adSelectors: [
    // Skip ad button patterns
    '[data-testid="skip-ad-button"]',
    '[data-testid*="skip-ad"]',
    '[data-testid*="skipAd"]',
    '[class*="skipAd"]',
    '[class*="skip-ad"]',
    '[class*="SkipAd"]',
    '[id*="skip-ad"]',

    // Ad container patterns
    '[data-testid*="ad-container"]',
    '[data-testid*="adContainer"]',
    '[class*="adContainer"]',
    '[class*="ad-container"]',
    '[id*="ad-container"]',

    // IMA SDK injects its own container
    '#google-ima-companion-ad-container',
    '.ima-ad-container',
    '[id^="google_ads_iframe"]',
  ],

  /**
   * Text patterns matched against individual DOM text nodes.
   * "Ad 1 of 2" and a duration countdown ("15s") are extremely reliable
   * ad indicators — these strings only appear during ad breaks.
   */
  adTextPatterns: [
    /^Ad\s+\d+\s+of\s+\d+$/i,   // "Ad 1 of 2"
    /^Advertisement$/i,           // "Advertisement"
    /^Ads?\b/i,                   // "Ad" at start
  ],

  /**
   * Countdown timer pattern — an element showing e.g. "15s" or "0:15"
   * that appears only when a skippable/non-skippable ad timer is running.
   */
  countdownPatterns: [
    /^\d{1,2}s$/,       // "15s", "5s"
    /^\d:\d{2}$/,       // "0:15"
  ],

  /** Number of ad network calls within a 3-second window to trigger DOM check */
  networkThreshold: 2,
};
