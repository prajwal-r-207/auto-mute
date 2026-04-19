/**
 * popup.js — Extension Popup Logic
 *
 * Polls the background service worker for the current tab's state
 * and updates the UI accordingly.
 */

'use strict';

const POLL_INTERVAL_MS = 1500;

// ─── DOM refs ─────────────────────────────────────────────────────────────────
const enableToggle   = document.getElementById('enableToggle');
const statusCard     = document.getElementById('statusCard');
const statusIcon     = document.getElementById('statusIcon');
const statusLabel    = document.getElementById('statusLabel');
const statusSublabel = document.getElementById('statusSublabel');
const adCountEl      = document.getElementById('adCount');
const detectionEl    = document.getElementById('detectionMethod');
const notSupported   = document.getElementById('notSupported');
const container      = document.querySelector('.container');

// ─── State ────────────────────────────────────────────────────────────────────
let currentEnabled = true;
let lastAdCount = 0;

// ─── UI Rendering ─────────────────────────────────────────────────────────────
function renderState({ muted, adCount, enabled, supported }) {
  currentEnabled = enabled;

  // Ensure toggle reflects persisted state
  enableToggle.checked = enabled;

  // Unsupported page
  if (!supported) {
    notSupported.style.display = 'flex';
    statusCard.className = 'status-card state-disabled';
    statusIcon.textContent = '🏏';
    statusLabel.textContent = 'Not active';
    statusSublabel.textContent = 'Open Hotstar to start';
    return;
  }

  notSupported.style.display = 'none';

  if (!enabled) {
    statusCard.className = 'status-card state-disabled';
    statusIcon.textContent = '⏸';
    statusLabel.textContent = 'Disabled';
    statusSublabel.textContent = 'Toggle to re-enable';
    container.classList.add('is-disabled');
    return;
  }

  container.classList.remove('is-disabled');

  if (muted) {
    statusCard.className = 'status-card state-muted';
    statusIcon.textContent = '🔇';
    statusLabel.textContent = 'Ad Playing';
    statusSublabel.textContent = 'Tab auto-muted';
  } else {
    statusCard.className = 'status-card state-streaming';
    statusIcon.textContent = '🔊';
    statusLabel.textContent = 'Streaming';
    statusSublabel.textContent = 'Audio active';
  }

  // Update ad count with animation
  const count = adCount ?? 0;
  if (count !== lastAdCount) {
    adCountEl.style.transform = 'scale(1.3)';
    adCountEl.style.color = count > 0 ? '#ef5350' : '';
    setTimeout(() => { adCountEl.style.transform = ''; }, 200);
    lastAdCount = count;
  }
  adCountEl.textContent = count;
  adCountEl.dataset.value = count;

  // Detection method — shown as a short label
  detectionEl.textContent = muted ? (count > 0 ? 'IMA / DOM' : '—') : '—';
}

// ─── Poll background for state ────────────────────────────────────────────────
function fetchState() {
  chrome.runtime.sendMessage({ action: 'POPUP_GET_STATE' }, (response) => {
    if (chrome.runtime.lastError) {
      // Extension context invalidated or background not ready
      return;
    }
    if (response) renderState(response);
  });
}

// ─── Toggle handler ───────────────────────────────────────────────────────────
enableToggle.addEventListener('change', () => {
  const enabled = enableToggle.checked;
  chrome.runtime.sendMessage({ action: 'POPUP_SET_ENABLED', enabled }, (response) => {
    if (chrome.runtime.lastError) return;
    fetchState(); // Refresh immediately
  });
});

// ─── Init ─────────────────────────────────────────────────────────────────────
fetchState();
const poller = setInterval(fetchState, POLL_INTERVAL_MS);

// Stop polling when popup closes to avoid ghost listeners
window.addEventListener('unload', () => clearInterval(poller));
