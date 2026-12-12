// Signed in / signed out bits shared by every page

import { isSignedIn, signOut, getUser, AUTH_EVENT } from './api.js';

export function applySession() {
    const signedIn = isSignedIn();

    for (const el of document.querySelectorAll('[data-auth]')) {
        const wants = el.dataset.auth;
        el.hidden = wants === 'in' ? !signedIn : signedIn;
    }

    // Anywhere the page wants to print the current display name
    const user = getUser();
    const name = displayNameOf(user);
    for (const el of document.querySelectorAll('[data-user-name]')) {
        el.textContent = name;
    }
}

export function displayNameOf(user) {
    if (!user) return '';
    const meta = user.user_metadata || {};
    return meta.display_name || (user.email ? user.email.split('@')[0] : 'Someone');
}

export function initSessionUi() {
    applySession();

    for (const button of document.querySelectorAll('[data-signout]')) {
        button.addEventListener('click', async () => {
            button.disabled = true;
            try {
                await signOut();
            } finally {
                button.disabled = false;
                // Back to the feed, which will show the signed out view
                window.location.href = './';
            }
        });
    }

    window.addEventListener(AUTH_EVENT, applySession);
}
