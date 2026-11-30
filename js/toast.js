/*
 * toast.js
 *
 * Short messages that slide up above the tab bar and go away on their
 * own: "Post deleted", "Profile picture updated". Used instead of alert(),
 * which freezes the page until it is dismissed.
 *
 * The container is a live region (role="status"), so a screen reader reads
 * each message out without moving focus.
 *
 * flashToast() is for a message that belongs to the next page: compose
 * sends you to the feed after posting, so it leaves "Posted" in
 * sessionStorage and the feed shows it on arrival.
 */

const FLASH_KEY = 'vibecheck-flash';
const SHOW_MS = 3500;

let region = null;

function ensureRegion() {
    if (region && region.isConnected) return region;
    region = document.createElement('div');
    region.className = 'toasts';
    region.setAttribute('role', 'status');
    region.setAttribute('aria-live', 'polite');
    document.body.appendChild(region);
    return region;
}

export function toast(message, { type = 'info' } = {}) {
    const host = ensureRegion();

    const item = document.createElement('p');
    item.className = `toast toast--${type}`;
    item.textContent = message;
    host.appendChild(item);

    // Two frames so the starting state is painted before the transition.
    requestAnimationFrame(() => requestAnimationFrame(() => item.classList.add('is-shown')));

    const remove = () => {
        item.classList.remove('is-shown');
        // Remove once the fade ends, or straight away if there is none.
        let gone = false;
        const done = () => { if (!gone) { gone = true; item.remove(); } };
        item.addEventListener('transitionend', done, { once: true });
        setTimeout(done, 400);
    };

    const timer = setTimeout(remove, type === 'error' ? SHOW_MS * 1.5 : SHOW_MS);
    item.addEventListener('click', () => {
        clearTimeout(timer);
        remove();
    });
}

export function flashToast(message, options = {}) {
    try {
        sessionStorage.setItem(FLASH_KEY, JSON.stringify({ message, ...options }));
    } catch (err) {
        // Storage blocked: the message is a nicety, so drop it.
    }
}

/* Show and clear any message the previous page left. */
export function showFlash() {
    let saved = null;
    try {
        saved = JSON.parse(sessionStorage.getItem(FLASH_KEY) || 'null');
        sessionStorage.removeItem(FLASH_KEY);
    } catch (err) {
        saved = null;
    }
    if (saved && saved.message) toast(saved.message, saved);
}
