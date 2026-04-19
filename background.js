/**
 * background.js — Service Worker
 *
 * Responsibilities:
 *  - Receive AD_STARTED / AD_ENDED messages from content scripts
 *  - Mute / unmute the originating tab via chrome.tabs.update
 *  - Maintain per-tab state (muted, adCount, enabled)
 *  - Respond to popup queries
 *
 * Extensibility: All platform-specific logic stays in the content/inject layer.
 * This background script is platform-agnostic.
 */

'use strict';

// ─── In-memory state (survives until service worker idles) ────────────────────
// Persistent storage (chrome.storage.local) is used for the enabled flag.
const tabState = {}; // tabId -> { muted, adCount, enabled }

function getTabState(tabId) {
  if (!tabState[tabId]) {
    tabState[tabId] = { muted: false, adCount: 0, enabled: true };
  }
  return tabState[tabId];
}

// ─── Message Handler ──────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender.tab?.id;

  // Popup messages don't have a tab; handle separately
  if (message.action === 'POPUP_GET_STATE') {
    // Popup queries for the active tab's state
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const activeTabId = tabs[0]?.id;
      if (!activeTabId) {
        sendResponse({ muted: false, adCount: 0, enabled: true, supported: false });
        return;
      }
      const state = getTabState(activeTabId);
      const url = tabs[0]?.url || '';
      const supported = url.includes('hotstar.com') || url.includes('jiocinema.com');
      sendResponse({ ...state, supported, tabId: activeTabId });
    });
    return true; // async
  }

  if (message.action === 'POPUP_SET_ENABLED') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const activeTabId = tabs[0]?.id;
      if (!activeTabId) return;
      const state = getTabState(activeTabId);
      state.enabled = message.enabled;

      // If disabling while muted, unmute immediately
      if (!message.enabled && state.muted) {
        chrome.tabs.update(activeTabId, { muted: false });
        state.muted = false;
      }

      // Persist the enabled preference
      chrome.storage.local.set({ globalEnabled: message.enabled });
      sendResponse({ success: true });
    });
    return true;
  }

  // Messages from content scripts (require a tab)
  if (!tabId) return;

  const state = getTabState(tabId);

  switch (message.action) {
    case 'AD_STARTED': {
      if (!state.enabled) break;
      if (state.muted) break; // Already muted
      chrome.tabs.update(tabId, { muted: true });
      state.muted = true;
      state.adCount++;

      // Update badge to show muted state
      chrome.action.setBadgeText({ text: '🔇', tabId });
      chrome.action.setBadgeBackgroundColor({ color: '#e53935', tabId });
      break;
    }

    case 'AD_ENDED': {
      if (!state.muted) break; // Already unmuted
      chrome.tabs.update(tabId, { muted: false });
      state.muted = false;

      // Clear badge
      chrome.action.setBadgeText({ text: '', tabId });
      break;
    }

    case 'GET_STATE': {
      sendResponse(state);
      break;
    }
  }

  return true;
});

// ─── Load persisted enabled flag on startup ───────────────────────────────────
chrome.runtime.onStartup.addListener(() => {
  chrome.storage.local.get(['globalEnabled'], (result) => {
    // Apply to any existing tabs on startup (best-effort)
    if (result.globalEnabled === false) {
      chrome.tabs.query({}, (tabs) => {
        tabs.forEach((tab) => {
          const state = getTabState(tab.id);
          state.enabled = false;
        });
      });
    }
  });
});

// ─── Cleanup on tab close ─────────────────────────────────────────────────────
chrome.tabs.onRemoved.addListener((tabId) => {
  delete tabState[tabId];
});
