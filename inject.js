/**
 * inject.js — Page World Script
 *
 * SSAI Detection Strategy (confirmed from Hotstar HLS manifest):
 *
 *   The manifest contains SCTE-35 / CUE markers:
 *     #EXT-X-CUE-OUT:20.040       → ad break starts (N seconds long)
 *     #EXT-X-CUE-OUT-CONT:...     → each segment within the ad break
 *     #EXT-X-CUE-IN               → ad break ends, content resumes
 *
 *   These manifests are fetched by a Web Worker inside the HLS player
 *   (hls.js), so our main-thread fetch hook can't see them.
 *
 *   Solution: intercept the Worker constructor, prepend a fetch monitor
 *   to every worker script, and relay manifest data back via MessageChannel.
 */

(function () {
  'use strict';

  const SOURCE_ID = 'IPL_AD_MUTER_INJECT';

  function postToContent(type, payload = {}) {
    window.postMessage({ source: SOURCE_ID, type, ...payload }, '*');
  }

  // ─── Manifest Parser ────────────────────────────────────────────────────────
  // Walk lines IN ORDER. The LAST CUE tag seen = current stream state.
  //
  // Buffer-ahead compensation:
  // HLS players buffer ~N seconds ahead. CUE markers appear in the manifest
  // when segments are DOWNLOADED, not when they're PLAYED. We read the exact
  // buffer depth from the video element and delay our signal by that amount
  // so the mute/unmute fires at actual playback time, not buffer time.

  let manifestAdActive = false;
  let pendingAdStart = null; // setTimeout handle
  let pendingAdEnd = null; // setTimeout handle

  function getBufferAheadMs() {
    try {
      const video = document.querySelector('video');
      if (!video || !video.buffered || video.buffered.length === 0) return 0;
      const bufferedEnd = video.buffered.end(video.buffered.length - 1);
      const ahead = bufferedEnd - video.currentTime;
      const ms = Math.round(Math.max(0, Math.min(ahead, 30)) * 1000); // cap at 30s
      return ms;
    } catch {
      return 0;
    }
  }

  // Extra padding added on top of buffer-ahead depth.
  // The buffer reading is taken at manifest-fetch time, but the player
  // hasn't finished decoding/rendering those frames yet — a small constant
  // offset compensates for this and prevents muting a fraction early.
  const EXTRA_PADDING_MS = 2000;

  function parseManifest(text, url) {
    const lines = text.split('\n');
    let lastCueState = null; // 'ad' | 'content' | null

    for (const raw of lines) {
      const line = raw.trim();
      // Check CONT before OUT — both start with '#EXT-X-CUE-OUT'
      if (line.startsWith('#EXT-X-CUE-OUT-CONT')) {
        lastCueState = 'ad';
      } else if (line.startsWith('#EXT-X-CUE-OUT')) {
        lastCueState = 'ad';
      } else if (line.startsWith('#EXT-X-CUE-IN')) {
        lastCueState = 'content';
      }
    }

    const stateColor = lastCueState === 'ad' ? 'color:#ef5350'
      : lastCueState === 'content' ? 'color:#66bb6a'
        : 'color:#555';
    console.log(`%c[IPL Ad Muter] Manifest: last CUE state = ${lastCueState ?? 'none'}`, stateColor);

    if (lastCueState === 'ad' && !manifestAdActive) {
      manifestAdActive = true;

      // Cancel any pending unmute (rapid CUE-OUT → CUE-IN → CUE-OUT edge case)
      if (pendingAdEnd) { clearTimeout(pendingAdEnd); pendingAdEnd = null; }

      // Already have a mute scheduled — don't double-schedule
      if (pendingAdStart) return;

      const delayMs = getBufferAheadMs() + EXTRA_PADDING_MS;
      const marker = lines.find(l => l.trim().startsWith('#EXT-X-CUE-OUT:'));
      console.log(
        `%c[IPL Ad Muter] AD detected — muting in ${(delayMs / 1000).toFixed(1)}s (buffer + ${EXTRA_PADDING_MS}ms padding)`,
        'color:#ef5350;font-weight:bold', marker?.trim() || ''
      );

      pendingAdStart = setTimeout(() => {
        pendingAdStart = null;
        console.log('%c[IPL Ad Muter] 🔇 AD BREAK STARTED (playback reached ad)', 'color:#ef5350;font-weight:bold;font-size:14px');
        postToContent('AD_STARTED', { via: 'HLS_MANIFEST' });
      }, delayMs);


    } else if (lastCueState === 'content' && manifestAdActive) {
      manifestAdActive = false;

      // Cancel any pending mute (shouldn't normally happen, safety net)
      if (pendingAdStart) { clearTimeout(pendingAdStart); pendingAdStart = null; }

      // Already have an unmute scheduled
      if (pendingAdEnd) return;

      const delayMs = getBufferAheadMs() + EXTRA_PADDING_MS;
      console.log(
        `%c[IPL Ad Muter] Content resuming — unmuting in ${(delayMs / 1000).toFixed(1)}s (buffer + ${EXTRA_PADDING_MS}ms padding)`,
        'color:#66bb6a;font-weight:bold'
      );

      pendingAdEnd = setTimeout(() => {
        pendingAdEnd = null;
        console.log('%c[IPL Ad Muter] 🔊 AD BREAK ENDED (playback reached content)', 'color:#66bb6a;font-weight:bold;font-size:14px');
        postToContent('AD_ENDED', { via: 'HLS_MANIFEST' });
      }, delayMs);
    }
    // lastCueState === null → no CUE tags in this window → no state change
  }


  // ─── Worker Constructor Intercept ───────────────────────────────────────────
  //
  // Hotstar's HLS player (hls.js) fetches .m3u8 manifests inside a Web Worker.
  // We intercept new Worker() calls and prepend fetch monitoring code so the
  // worker reports manifest contents back to us via a private MessageChannel.

  function interceptWorkerConstructor() {
    const _Worker = window.Worker;
    if (!_Worker) return;

    window.Worker = function (scriptURL, options) {
      // Module workers can't use importScripts — pass through untouched
      if (options?.type === 'module') {
        console.log('[IPL Ad Muter] Skipping module worker (cannot intercept):', scriptURL);
        return new _Worker(scriptURL, options);
      }

      // Resolve relative URLs to absolute (required for importScripts in blob workers)
      let resolvedURL;
      try {
        const raw = typeof scriptURL === 'string' ? scriptURL : (scriptURL?.href ?? String(scriptURL));
        resolvedURL = new URL(raw, window.location.href).href;
      } catch {
        resolvedURL = scriptURL;
      }

      console.log('%c[IPL Ad Muter] 🔧 Intercepting worker:', 'color:#4fc3f7', resolvedURL);

      // Code injected at the TOP of the worker, before the player's own code.
      // Uses no modern syntax (ES5) for maximum compatibility inside blob workers.
      const monitorCode = `
(function() {
  var __port = null;

  /* Receive the private MessageChannel port from the main thread */
  self.addEventListener('message', function(e) {
    if (e && e.data && e.data.__iplPortInit) {
      __port = e.data.port;
    }
  });

  /* Hook self.fetch inside this worker */
  var _origFetch = (typeof self.fetch === 'function') ? self.fetch.bind(self) : null;
  if (_origFetch) {
    self.fetch = function() {
      var args = Array.prototype.slice.call(arguments);
      var url  = '';
      try {
        url = (typeof args[0] === 'string') ? args[0]
            : (args[0] instanceof URL)      ? args[0].href
            : (args[0] && args[0].url)      ? args[0].url
            : '';
      } catch(e) {}

      return _origFetch.apply(self, args).then(function(response) {
        if (url && url.indexOf('.m3u8') !== -1 && __port) {
          try {
            response.clone().text().then(function(text) {
              /* Only relay if it contains CUE markers — skip plain manifests */
              if (text.indexOf('CUE-OUT') !== -1 || text.indexOf('CUE-IN') !== -1) {
                __port.postMessage({ __iplAdMuter: true, text: text, url: url });
              }
            });
          } catch(e) {}
        }
        return response;
      });
    };
  }

  /* Hook XHR as well (some hls.js builds use XHR in the worker) */
  if (typeof XMLHttpRequest !== 'undefined') {
    var _XOpen = XMLHttpRequest.prototype.open;
    var _XSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function(method, url) {
      this.__iplUrl = (typeof url === 'string') ? url : '';
      return _XOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function() {
      var url  = this.__iplUrl || '';
      var port = __port;
      if (url.indexOf('.m3u8') !== -1 && port) {
        this.addEventListener('load', function() {
          try {
            var text = this.responseText;
            if (text && (text.indexOf('CUE-OUT') !== -1 || text.indexOf('CUE-IN') !== -1)) {
              port.postMessage({ __iplAdMuter: true, text: text, url: url });
            }
          } catch(e) {}
        });
      }
      return _XSend.apply(this, arguments);
    };
  }
})();
importScripts('${resolvedURL.replace(/'/g, "\\'")}');
`;

      const blob = new Blob([monitorCode], { type: 'application/javascript' });
      const blobURL = URL.createObjectURL(blob);

      let worker;
      try {
        worker = new _Worker(blobURL, options);
      } catch (e) {
        console.warn('[IPL Ad Muter] Blob worker failed, using original worker:', e.message);
        URL.revokeObjectURL(blobURL);
        return new _Worker(scriptURL, options);
      }

      URL.revokeObjectURL(blobURL); // No longer needed after worker loaded

      // Create a private channel to receive manifests from the worker
      const channel = new MessageChannel();
      channel.port1.onmessage = function (e) {
        if (e.data && e.data.__iplAdMuter) {
          console.log('%c[IPL Ad Muter] 📡 Got manifest from worker', 'color:#4fc3f7', e.data.url.split('/').pop());
          parseManifest(e.data.text, e.data.url);
        }
      };

      // Send port2 to the worker (use setTimeout to ensure worker is ready for messages)
      setTimeout(function () {
        try {
          worker.postMessage({ __iplPortInit: true, port: channel.port2 }, [channel.port2]);
        } catch (e) {
          console.warn('[IPL Ad Muter] Could not send port to worker:', e.message);
        }
      }, 0);

      return worker;
    };

    // Preserve prototype chain so instanceof checks still work
    window.Worker.prototype = _Worker.prototype;
    console.log('%c[IPL Ad Muter] ✅ Worker constructor intercepted', 'color:#4fc3f7;font-weight:bold');
  }

  // ─── Main-thread manifest fetch (catches the master .m3u8 if fetched directly) ─
  function hookMainThreadFetch() {
    const _origFetch = window.fetch;
    window.fetch = async function (...args) {
      const url = typeof args[0] === 'string' ? args[0]
        : args[0] instanceof URL ? args[0].href
          : args[0]?.url || '';

      const response = await _origFetch.apply(this, args);

      if (url.includes('.m3u8')) {
        try {
          const text = await response.clone().text();
          if (text.includes('CUE-OUT') || text.includes('CUE-IN')) {
            console.log('%c[IPL Ad Muter] 📡 CUE markers in main-thread manifest', 'color:#4fc3f7', url.split('/').pop());
            parseManifest(text, url);
          }
        } catch { }
      }

      return response;
    };
  }

  // ─── Google IMA SDK (fallback for non-SSAI setups) ────────────────────────
  let imaHooked = false;

  function hookIMASDK(ima) {
    if (imaHooked || !ima?.AdsManager?.prototype?.addEventListener) return;
    const originalAEL = ima.AdsManager.prototype.addEventListener;
    ima.AdsManager.prototype.addEventListener = function (event, callback, useCapture, context) {
      const wrapped = function (...args) {
        try {
          const T = ima.AdEvent?.Type || {};
          if ([T.STARTED, T.FIRST_QUARTILE].includes(event))
            postToContent('AD_STARTED', { via: 'IMA_SDK' });
          else if ([T.COMPLETE, T.ALL_ADS_COMPLETED, T.CONTENT_RESUME_REQUESTED, T.SKIPPED].filter(Boolean).includes(event))
            postToContent('AD_ENDED', { via: 'IMA_SDK' });
        } catch { }
        return callback?.apply(this, args);
      };
      return originalAEL.call(this, event, wrapped, useCapture, context);
    };
    imaHooked = true;
    console.log('%c[IPL Ad Muter] 🔗 IMA SDK hooked (fallback)', 'color:#4fc3f7');
  }

  function watchForIMA() {
    if (window.google?.ima) { hookIMASDK(window.google.ima); return; }
    const t = setInterval(() => {
      if (window.google?.ima) { hookIMASDK(window.google.ima); clearInterval(t); }
    }, 300);
    setTimeout(() => {
      clearInterval(t);
      if (!imaHooked) console.log('%c[IPL Ad Muter] ℹ️ IMA SDK not present — SSAI/HLS mode only', 'color:#888');
    }, 15_000);
  }

  // ─── Init ──────────────────────────────────────────────────────────────────
  console.log('%c[IPL Ad Muter] inject.js — SSAI/HLS mode active', 'color:#4fc3f7;font-weight:bold');
  interceptWorkerConstructor(); // Must run before hls.js creates its worker
  hookMainThreadFetch();
  watchForIMA();

})();
