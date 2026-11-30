/*
 * account.js
 *
 * The one control in the top right. Signed out it opens the sign in
 * dialog; signed in it shows the user's initials and opens a small menu.
 *
 * Avatar colours come from the mood palette, picked by hashing the user id.
 * Same person, same colour, every session and every device, without storing
 * anything.
 */

import { getUser, isSignedIn, getProfile, AUTH_EVENT, AVATAR_EVENT } from './api.js';
import { displayNameOf } from './session-ui.js';

const AVATAR_MOODS = ['joyful', 'melancholy', 'tense', 'romantic', 'calm', 'nostalgic', 'dark'];

export function initialsOf(name) {
    const words = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return '?';
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

export function avatarMood(seed) {
    const text = String(seed || '');
    let hash = 0;
    for (const ch of text) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
    return AVATAR_MOODS[Math.abs(hash) % AVATAR_MOODS.length];
}

/*
 * Puts a picture into an avatar circle, keeping the initials underneath
 * as the fallback: if the image fails to load, it removes itself and the
 * initials show again.
 */
export function setAvatarImage(el, url) {
    const old = el.querySelector('.avatar__img');
    if (old) old.remove();
    el.classList.toggle('has-image', Boolean(url));
    if (!url) return;

    const img = document.createElement('img');
    img.className = 'avatar__img';
    img.src = url;
    img.alt = '';
    img.decoding = 'async';
    img.addEventListener('error', () => {
        img.remove();
        el.classList.remove('has-image');
    }, { once: true });
    el.appendChild(img);
}

/* Builds the small round avatar used in post cards and headers. */
export function renderAvatar(name, seed, url = null) {
    const el = document.createElement('span');
    el.className = `avatar avatar--${avatarMood(seed)}`;
    el.dataset.avatarFor = seed || '';

    const initials = document.createElement('span');
    initials.className = 'avatar__initials';
    initials.textContent = initialsOf(name);
    el.appendChild(initials);

    setAvatarImage(el, url);
    el.setAttribute('aria-hidden', 'true');
    return el;
}

/*
 * Your own picture, for the top right button. Kept in localStorage so the
 * button does not flash initials on every page load before the profile
 * request returns.
 */
const OWN_AVATAR_KEY = 'vibecheck-own-avatar';

function cachedOwnAvatar(userId) {
    try {
        const saved = JSON.parse(localStorage.getItem(OWN_AVATAR_KEY) || 'null');
        return saved && saved.userId === userId ? saved.url : null;
    } catch (err) {
        return null;
    }
}

function cacheOwnAvatar(userId, url) {
    try {
        localStorage.setItem(OWN_AVATAR_KEY, JSON.stringify({ userId, url }));
    } catch (err) {
        // Storage blocked: the picture just loads a moment later.
    }
}

export function initAccountControl({ onOpenAuth }) {
    const button = document.querySelector('[data-account]');
    const menu = document.querySelector('[data-account-menu]');
    const mark = document.querySelector('[data-account-mark]');
    const label = document.querySelector('[data-account-label]');
    if (!button) return { refresh() {} };

    function closeMenu() {
        if (!menu) return;
        menu.hidden = true;
        button.setAttribute('aria-expanded', 'false');
    }

    function openMenu() {
        if (!menu) return;
        menu.hidden = false;
        button.setAttribute('aria-expanded', 'true');
    }

    function refresh() {
        const user = getUser();
        if (user) {
            const name = displayNameOf(user);
            button.classList.remove('avatar--button-empty');
            button.classList.add(`avatar--${avatarMood(user.id || name)}`);
            if (mark) mark.textContent = initialsOf(name);
            if (label) label.textContent = `Account menu for ${name}`;
            setAvatarImage(button, cachedOwnAvatar(user.id));
            loadOwnAvatar(user.id);
        } else {
            for (const mood of AVATAR_MOODS) button.classList.remove(`avatar--${mood}`);
            button.classList.add('avatar--button-empty');
            if (mark) {
                mark.innerHTML =
                    '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" focusable="false">' +
                    '<path d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Zm0 2c-3.9 0-7 2.2-7 5v1h14v-1c0-2.8-3.1-5-7-5Z"/></svg>';
            }
            if (label) label.textContent = 'Sign in';
            setAvatarImage(button, null);
            closeMenu();
        }
    }

    button.addEventListener('click', (event) => {
        event.stopPropagation();
        if (!isSignedIn()) {
            onOpenAuth();
            return;
        }
        if (menu && menu.hidden) openMenu();
        else closeMenu();
    });

    // Click outside and Escape both close the menu, which is what every
    // other menu on the web does.
    document.addEventListener('click', (event) => {
        if (menu && !menu.hidden && !menu.contains(event.target)) closeMenu();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') closeMenu();
    });

    async function loadOwnAvatar(userId) {
        try {
            const profile = await getProfile(userId);
            const url = profile && profile.avatar_url ? profile.avatar_url : null;
            cacheOwnAvatar(userId, url);
            const user = getUser();
            if (user && user.id === userId) setAvatarImage(button, url);
        } catch (err) {
            // Initials are a fine fallback.
        }
    }

    // A new picture from the profile page: update the button, and every
    // avatar of this person already on the page.
    window.addEventListener(AVATAR_EVENT, (event) => {
        const { userId, url } = event.detail || {};
        cacheOwnAvatar(userId, url);
        setAvatarImage(button, url);
        for (const el of document.querySelectorAll(`[data-avatar-for="${CSS.escape(userId)}"]`)) {
            setAvatarImage(el, url);
        }
    });

    window.addEventListener(AUTH_EVENT, refresh);
    refresh();
    return { refresh };
}
