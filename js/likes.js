// The like button and like counts

import { listLikes, addLike, removeLike, getUser, isSignedIn, ApiError } from './api.js';
import { icon } from './icons.js';
import { toast } from './toast.js';

export const LIKES_EVENT = 'vibecheck:likes';

const state = new Map();     // post id -> { count, mine }
const pending = new Set();   // post ids with a like or unlike in flight
let available = true;

function emit(postId) {
    document.dispatchEvent(new CustomEvent(LIKES_EVENT, { detail: { postId } }));
}

// Fetch likes for any of these posts not already known
export async function loadLikes(postIds, { force = false } = {}) {
    if (!available) return;
    const wanted = [...new Set(postIds)].filter((id) => force || !state.has(id));
    if (wanted.length === 0) return;

    let rows;
    try {
        rows = await listLikes(wanted);
    } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
            console.warn('[vibecheck] the likes table is missing; run the likes SQL to turn likes on');
            available = false;
            document.dispatchEvent(new CustomEvent(LIKES_EVENT, { detail: { postId: null } }));
            return;
        }
        console.warn('[vibecheck] could not load likes:', err);
        return;
    }

    const me = getUser();
    for (const id of wanted) state.set(id, { count: 0, mine: false });
    for (const row of rows) {
        const entry = state.get(row.post_id);
        if (!entry) continue;
        entry.count += 1;
        if (me && row.user_id === me.id) entry.mine = true;
    }
    for (const id of wanted) emit(id);
}

// Forget everything, for when the person signed in changes
export function resetLikes() {
    state.clear();
}

export function likeState(postId) {
    return state.get(postId) || null;
}

export async function toggleLike(postId) {
    const entry = state.get(postId);
    if (!entry || pending.has(postId)) return;

    // Change first, ask second
    const liking = !entry.mine;
    entry.mine = liking;
    entry.count += liking ? 1 : -1;
    pending.add(postId);
    emit(postId);

    try {
        if (liking) await addLike(postId);
        else await removeLike(postId);
    } catch (err) {
        console.error('[vibecheck] like failed:', err);
        entry.mine = !liking;
        entry.count += liking ? -1 : 1;
        emit(postId);
        toast(liking ? 'Could not like that post.' : 'Could not remove your like.', { type: 'error' });
    } finally {
        pending.delete(postId);
    }
}

// the button

function paint(button) {
    const entry = state.get(button.dataset.likeFor);
    button.hidden = !available || !entry;
    if (!entry) return;

    const liked = entry.mine;
    if (button.dataset.liked !== String(liked)) {
        button.dataset.liked = String(liked);
        button.querySelector('.like__icon').replaceChildren(icon(liked ? 'heart' : 'heart-outline', button.dataset.size));
    }
    button.querySelector('.like__count').textContent = entry.count > 0 ? String(entry.count) : '';
    button.setAttribute('aria-pressed', String(liked));
    button.setAttribute('aria-label', `${liked ? 'Unlike' : 'Like'}, ${entry.count} ${entry.count === 1 ? 'like' : 'likes'}`);
}

// A heart with a count
export function renderLikeButton(postId, { size = 18 } = {}) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'like';
    button.dataset.likeFor = postId;
    button.dataset.size = String(size);
    button.dataset.needsAuth = '';

    const glyph = document.createElement('span');
    glyph.className = 'like__icon';
    glyph.setAttribute('aria-hidden', 'true');
    const count = document.createElement('span');
    count.className = 'like__count';
    count.setAttribute('aria-hidden', 'true');
    button.append(glyph, count);

    // Let the click bubble: signed out
    button.addEventListener('click', () => {
        if (!isSignedIn()) return;
        toggleLike(postId);
    });

    paint(button);
    return button;
}

// One listener repaints every button for the post that changed
document.addEventListener(LIKES_EVENT, (event) => {
    const { postId } = event.detail || {};
    const selector = postId ? `[data-like-for="${CSS.escape(postId)}"]` : '[data-like-for]';
    for (const button of document.querySelectorAll(selector)) paint(button);
});
