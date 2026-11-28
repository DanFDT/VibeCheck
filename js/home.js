/*
 * home.js
 *
 * Entry point for index.html. Decides which half of the page to run:
 * the auth forms when signed out, the feed when signed in.
 */

import { isSignedIn, isConfigured, AUTH_EVENT } from './api.js';
import { initSessionUi, applySession } from './session-ui.js';
import { initAuthForms } from './auth.js';
import { createFeed } from './feed.js';

const list = document.querySelector('[data-feed-list]');
const state = document.querySelector('[data-feed-state]');
const more = document.querySelector('[data-feed-more]');

let feed = null;

function startFeed() {
    if (!list || feed) return;
    feed = createFeed({
        list,
        state,
        more,
        emptyText: 'No posts yet. Be the first, hit New post.',
    });
    feed.start();
}

function run() {
    applySession();

    if (!isConfigured()) {
        if (state) {
            state.textContent = 'The backend is not connected yet. Add the project URL and key to js/config.js.';
            state.hidden = false;
        }
        return;
    }
    if (isSignedIn()) startFeed();
}

initSessionUi();
initAuthForms();
run();

// If the user signs in or out in another tab, or the session is dropped
// after a failed refresh, repaint rather than showing a stale view.
window.addEventListener(AUTH_EVENT, run);
