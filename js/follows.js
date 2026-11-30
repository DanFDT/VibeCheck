/*
 * follows.js
 *
 * Who you follow, and the Follow button.
 *
 * The same idea as likes.js: the state lives here once, as a Set of the
 * ids you follow, and buttons never change themselves. A tap asks the
 * store to change, the store fires one event, and every Follow button for
 * that person repaints, wherever it is on the page (a search result, a
 * profile header).
 *
 * Optimistic, like the heart: the button flips at once, then the request
 * goes out, and if it fails it flips back with a toast.
 */

import { listFollowing, follow, unfollow, getUser, isSignedIn } from './api.js';
import { toast } from './toast.js';

export const FOLLOW_EVENT = 'vibecheck:follow';

let following = new Set();
let loadedFor = null;     // whose follows are in the Set
let loading = null;
const pending = new Set();

/* Fetch the signed in person's follows once; later calls reuse them. */
export async function loadFollowing() {
    const user = getUser();
    if (!user) {
        following = new Set();
        loadedFor = null;
        return following;
    }
    if (loadedFor === user.id) return following;
    if (loading) return loading;

    loading = (async () => {
        try {
            following = new Set(await listFollowing(user.id));
            loadedFor = user.id;
        } catch (err) {
            // Until the follows SQL is run the table is missing (404).
            console.warn('[vibecheck] could not load follows:', err);
            following = new Set();
        } finally {
            loading = null;
        }
        announce(null);
        return following;
    })();
    return loading;
}

/* After sign out or a different sign in. */
export function resetFollowing() {
    following = new Set();
    loadedFor = null;
}

export function isFollowing(userId) {
    return following.has(userId);
}

/* A copy, so nobody outside can change the Set behind the store's back. */
export function followingIds() {
    return [...following];
}

function announce(userId) {
    window.dispatchEvent(new CustomEvent(FOLLOW_EVENT, { detail: { userId } }));
}

export async function toggleFollow(userId) {
    if (pending.has(userId)) return;
    const was = following.has(userId);

    if (was) following.delete(userId);
    else following.add(userId);
    pending.add(userId);
    announce(userId);

    try {
        if (was) await unfollow(userId);
        else await follow(userId);
    } catch (err) {
        console.error('[vibecheck] follow failed:', err);
        if (was) following.add(userId);
        else following.delete(userId);
        announce(userId);
        toast(was ? 'Could not unfollow. Try again.' : 'Could not follow. Try again.', { type: 'error' });
    } finally {
        pending.delete(userId);
    }
}

function paint(button) {
    const on = following.has(button.dataset.followId);
    button.textContent = on ? 'Following' : 'Follow';
    button.classList.toggle('is-following', on);
    button.setAttribute('aria-pressed', String(on));
}

/*
 * A Follow button for one person. Nothing for yourself. Signed out it
 * still shows, and the page's [data-needs-auth] handler turns the tap
 * into the sign in dialog.
 */
export function renderFollowButton(userId) {
    const me = getUser();
    if (me && me.id === userId) return null;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'follow-button';
    button.dataset.followId = userId;
    button.dataset.needsAuth = '';   // only acted on while signed out
    paint(button);

    button.addEventListener('click', (event) => {
        // The button can sit inside a link (a search result), so never
        // follow the link. Signed out, let the click carry on up to the
        // page's sign in handler.
        event.preventDefault();
        if (!isSignedIn()) return;
        event.stopPropagation();
        toggleFollow(userId);
    });
    return button;
}

window.addEventListener(FOLLOW_EVENT, (event) => {
    const { userId } = event.detail || {};
    const selector = userId ? `[data-follow-id="${CSS.escape(userId)}"]` : '[data-follow-id]';
    for (const button of document.querySelectorAll(selector)) paint(button);
});
