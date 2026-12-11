/*
 * page.js
 *
 * What the feed and the profile page share: the top bar, the sign in
 * dialog, the tab bar along the bottom, and the click handling for a grid
 * of post cards.
 */

import { isSignedIn, getUser, AUTH_EVENT } from './api.js';
import { initSessionUi } from './session-ui.js';
import { initAuthForms } from './auth.js';
import { initAccountControl } from './account.js';
import { initSearch } from './search.js';
import { initThemeSwitch } from './theme.js';
import { profileUrl } from './posters.js';
import { showFlash } from './toast.js';
import { toggleMute, MUTE_EVENT } from './player.js';
import { paintSoundButton } from './feed.js';
import { initNotifyBadge } from './notify.js';

export function openAuth(tab = 'signin') {
    const dialog = document.querySelector('[data-auth-dialog]');
    if (!dialog) return;
    const target = dialog.querySelector(`.auth-tab[data-tab="${tab}"]`);
    if (target) target.click();
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    const firstField = dialog.querySelector('.auth-form:not([hidden]) input');
    if (firstField) firstField.focus();
}

/* Point every "my profile" link at the signed in user's own id. */
function updateProfileLinks() {
    const user = getUser();
    for (const link of document.querySelectorAll('[data-my-profile]')) {
        link.href = user ? profileUrl(user.id) : 'profile.html';
    }
}

export function initPage() {
    initSessionUi();
    initAuthForms();
    initAccountControl({ onOpenAuth: () => openAuth('signin') });
    initSearch();
    initThemeSwitch();

    for (const trigger of document.querySelectorAll('[data-open-auth]')) {
        trigger.addEventListener('click', () => openAuth('signin'));
    }

    // Tab bar links that need an account open sign in instead when signed
    // out, rather than leading to a page that would only say "sign in".
    // One delegated listener for the whole document covers every such link.
    document.addEventListener('click', (event) => {
        const link = event.target.closest('[data-needs-auth]');
        if (!link || isSignedIn()) return;
        event.preventDefault();
        openAuth('signin');
    });

    updateProfileLinks();
    window.addEventListener(AUTH_EVENT, updateProfileLinks);

    // The dot on the bell in the tab bar.
    initNotifyBadge();

    // A message the previous page left, like "Posted" after compose.
    showFlash();
}

/*
 * AUTH_EVENT fires on every session save, and that includes the silent
 * token refresh about once an hour. Rebuilding a page on that would wipe
 * the feed and stop the music for nothing, so this only calls back when
 * the signed in person actually changes: sign in, sign out, or switch.
 */
export function onUserChange(callback) {
    let lastId = getUser() ? getUser().id : null;
    window.addEventListener(AUTH_EVENT, () => {
        const id = getUser() ? getUser().id : null;
        if (id === lastId) return;
        lastId = id;
        callback(id);
    });
}

/*
 * One click listener on the grid for every card in it, present and future
 * (event delegation). closest() works out which card and which part of it
 * was tapped.
 */
export function wireGrid(grid, { feed, sheet }) {
    if (!grid) return;
    grid.addEventListener('click', (event) => {
        const tile = event.target.closest('.tile');
        if (!tile || !grid.contains(tile)) return;
        const id = tile.dataset.postId;

        if (event.target.closest('[data-tile-sound]')) {
            toggleMute();
            return;
        }
        if (event.target.closest('[data-tile-open]')) {
            sheet.open(feed.getPost(id));
        }
    });
}

// Every mute switch on the page shows the same state, so one change
// repaints them all.
document.addEventListener(MUTE_EVENT, () => {
    for (const button of document.querySelectorAll('[data-tile-sound]')) paintSoundButton(button);
});

/*
 * Load the next page when the "Load more" button comes within a screen of
 * view, so the feed scrolls on without a tap. The button stays as the
 * fallback, and for keyboard users.
 */
export function autoLoadMore(button, feed) {
    if (!button || !('IntersectionObserver' in window)) return;

    // The observer only fires when the button crosses the edge. If a page
    // of posts is too short to push it back out of view, nothing would
    // fire again, so keep loading for as long as it stays in range.
    let inRange = false;
    let pumping = false;

    async function pump() {
        if (pumping) return;
        pumping = true;
        try {
            while (inRange && !button.hidden && !feed.done) {
                await feed.loadMore();
                // Let layout catch up so the observer sees the new height.
                await new Promise((resolve) => requestAnimationFrame(resolve));
            }
        } finally {
            pumping = false;
        }
    }

    const watcher = new IntersectionObserver((records) => {
        inRange = records[records.length - 1].isIntersecting;
        if (inRange) pump();
    }, { rootMargin: '0px 0px 600px 0px' });
    watcher.observe(button);
}
