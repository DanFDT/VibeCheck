/*
 * notify.js
 *
 * The dot on the bell in the tab bar: is there anything new since you
 * last opened Notifications?
 *
 * "Last opened" is a time kept in localStorage, per account, so it
 * survives a reload and two people sharing a browser do not clear each
 * other's dot. The check is one small request per table (the newest row's
 * time only), made when a page opens and again when you come back to the
 * tab after a while, never on a timer while the page sits in the
 * background.
 */

import { getUser, latestActivityTime, AUTH_EVENT } from './api.js';

const SEEN_KEY = 'vibecheck-notes-seen';
const RECHECK_MS = 60 * 1000;
export const SEEN_EVENT = 'vibecheck:notes-seen';

function readSeen() {
    try {
        return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') || {};
    } catch (err) {
        return {};
    }
}

/* When this person last looked, in ms, or 0 if never. */
export function seenTime(userId) {
    return Number(readSeen()[userId]) || 0;
}

/* Remember that everything up to `time` has been seen, and clear the dot. */
export function markSeen(userId, time) {
    const ms = typeof time === 'number' ? time : Date.parse(time);
    if (!userId || !ms || ms <= seenTime(userId)) return;
    const all = readSeen();
    all[userId] = ms;
    try {
        localStorage.setItem(SEEN_KEY, JSON.stringify(all));
    } catch (err) {
        // Storage blocked: the dot just comes back next visit.
    }
    window.dispatchEvent(new CustomEvent(SEEN_EVENT));
}

export function initNotifyBadge() {
    const badges = [...document.querySelectorAll('[data-notify-badge]')];
    if (badges.length === 0) return;

    let checkedAt = 0;
    let latest = 0;

    function paint() {
        const user = getUser();
        const show = Boolean(user && latest && latest > seenTime(user.id));
        for (const badge of badges) badge.hidden = !show;
    }

    async function check() {
        const user = getUser();
        checkedAt = Date.now();
        if (!user) {
            latest = 0;
            paint();
            return;
        }
        try {
            const time = await latestActivityTime(user.id);
            latest = time ? Date.parse(time) : 0;
        } catch (err) {
            console.warn('[vibecheck] could not check notifications:', err);
        }
        paint();
    }

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && Date.now() - checkedAt > RECHECK_MS) check();
    });
    window.addEventListener(AUTH_EVENT, check);
    window.addEventListener(SEEN_EVENT, paint);
    check();
}
