/*
 * home.js
 *
 * Entry point for index.html.
 *
 * The feed loads for everyone, signed in or not: the select policy on posts
 * allows anonymous reads, so a visitor can browse before deciding to join.
 * Signing in is what unlocks posting, not reading.
 */

import { isConfigured, AUTH_EVENT } from './api.js';
import { initSessionUi, applySession } from './session-ui.js';
import { initAuthForms } from './auth.js';
import { createFeed } from './feed.js';
import { initAccountControl } from './account.js';

const list = document.querySelector('[data-feed-list]');
const state = document.querySelector('[data-feed-state]');
const more = document.querySelector('[data-feed-more]');
const dialog = document.querySelector('[data-auth-dialog]');

let feed = null;

function openAuth(tab = 'signin') {
    if (!dialog) return;
    const target = dialog.querySelector(`.auth-tab[data-tab="${tab}"]`);
    if (target) target.click();
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    const firstField = dialog.querySelector('.auth-form:not([hidden]) input');
    if (firstField) firstField.focus();
}

function startFeed() {
    if (!list || feed) return;
    feed = createFeed({
        list,
        state,
        more,
        emptyText: 'No posts yet. Sign in and be the first.',
    });
    feed.start();
}

initSessionUi();
initAuthForms();
initAccountControl({ onOpenAuth: () => openAuth('signin') });

for (const trigger of document.querySelectorAll('[data-open-auth]')) {
    trigger.addEventListener('click', () => openAuth('signin'));
}

if (!isConfigured()) {
    if (state) {
        state.textContent = 'The backend is not connected yet. Add the project URL and key to js/config.js.';
        state.hidden = false;
    }
} else {
    startFeed();
}

// Signing in or out changes which posts show a delete button, and swaps the
// avatar, so repaint the list rather than leaving a stale view.
window.addEventListener(AUTH_EVENT, () => {
    applySession();
    if (feed) feed.reset();
});
