/*
 * comments.js
 *
 * Comments under an open post: the speech bubble next to the heart, the
 * list it opens, and the box to write one. Feed cards show the count.
 *
 * Built the same way as likes.js. What is known lives here once, in two
 * Maps keyed by post id (how many comments, and the comments themselves
 * once someone opens them), not in the elements. Anything that changes
 * the store fires one event, and every count and list on the page for
 * that post repaints from the store. So the card in the feed and the
 * open post above it can never disagree.
 *
 * Posting and deleting are optimistic. A new comment shows at once, faded
 * until the server has it; a deleted one goes at once. If the request
 * fails, the change is undone, your words go back in the box, and a toast
 * says so.
 *
 * Until the comments table exists (its SQL not run yet), the first
 * request comes back 404, comments switch off for the visit, and the
 * bubbles hide.
 */

import { listComments, listCommentPostIds, addComment, deleteComment, getUser, ApiError, COMMENT_MAX } from './api.js';
import { renderAvatar } from './account.js';
import { displayNameOf } from './session-ui.js';
import { profileUrl } from './posters.js';
import { shortTimeAgo } from './feed.js';
import { icon } from './icons.js';
import { toast } from './toast.js';

export const COMMENTS_EVENT = 'vibecheck:comments';

const counts = new Map();   // post id -> how many comments
const lists = new Map();    // post id -> [comment], oldest first, once loaded
const loading = new Map();  // post id -> the request already on its way
let available = true;
let pendingId = 0;          // ids for comments the server has not answered yet

function emit(postId) {
    document.dispatchEvent(new CustomEvent(COMMENTS_EVENT, { detail: { postId } }));
}

function switchOff() {
    if (!available) return;
    console.warn('[vibecheck] the comments table is missing; run the comments SQL to turn comments on');
    available = false;
    document.dispatchEvent(new CustomEvent(COMMENTS_EVENT, { detail: { postId: null } }));
}

/*
 * How many comments each of these posts has, for any not already known.
 * One request for the lot, counted here.
 */
export async function loadCommentCounts(postIds, { force = false } = {}) {
    if (!available) return;
    const wanted = [...new Set(postIds)].filter((id) => force || !counts.has(id));
    if (wanted.length === 0) return;

    let rows;
    try {
        rows = await listCommentPostIds(wanted);
    } catch (err) {
        if (err instanceof ApiError && err.status === 404) switchOff();
        else console.warn('[vibecheck] could not count comments:', err);
        return;
    }
    for (const id of wanted) counts.set(id, 0);
    for (const row of rows) counts.set(row.post_id, (counts.get(row.post_id) || 0) + 1);
    for (const id of wanted) emit(id);
}

/* Forget everything, for when the person signed in changes. */
export function resetComments() {
    counts.clear();
    lists.clear();
    loading.clear();
}

/* The comments on one post, fetched once and then kept. */
function loadList(postId) {
    if (lists.has(postId)) return Promise.resolve(lists.get(postId));
    if (loading.has(postId)) return loading.get(postId);

    const request = listComments(postId)
        .then((rows) => {
            lists.set(postId, rows);
            counts.set(postId, rows.length);
            emit(postId);
            return rows;
        })
        .catch((err) => {
            if (err instanceof ApiError && err.status === 404) switchOff();
            throw err;
        })
        .finally(() => loading.delete(postId));
    loading.set(postId, request);
    return request;
}

/* ---- writing and deleting ---- */

async function postComment(post, text) {
    const me = getUser();
    const list = lists.get(post.id) || [];
    lists.set(post.id, list);

    // Shown straight away, marked as waiting.
    const draft = {
        id: `pending-${++pendingId}`,
        post_id: post.id,
        user_id: me.id,
        body: text,
        created_at: new Date().toISOString(),
        profiles: { display_name: displayNameOf(me) },
        pending: true,
    };
    list.push(draft);
    counts.set(post.id, (counts.get(post.id) || 0) + 1);
    emit(post.id);

    try {
        const saved = await addComment(post.id, text);
        const at = list.indexOf(draft);
        if (at !== -1) list[at] = saved;
        emit(post.id);
        return true;
    } catch (err) {
        console.error('[vibecheck] comment failed:', err);
        const at = list.indexOf(draft);
        if (at !== -1) list.splice(at, 1);
        counts.set(post.id, Math.max(0, (counts.get(post.id) || 1) - 1));
        emit(post.id);
        toast('Could not post your comment. ' + (err.message || ''), { type: 'error' });
        return false;
    }
}

async function removeComment(post, comment) {
    const list = lists.get(post.id);
    if (!list) return;
    const at = list.indexOf(comment);
    if (at === -1) return;

    list.splice(at, 1);
    counts.set(post.id, Math.max(0, (counts.get(post.id) || 1) - 1));
    emit(post.id);

    try {
        await deleteComment(comment.id);
    } catch (err) {
        console.error('[vibecheck] delete comment failed:', err);
        list.splice(Math.min(at, list.length), 0, comment);
        counts.set(post.id, (counts.get(post.id) || 0) + 1);
        emit(post.id);
        toast('Could not delete that comment.', { type: 'error' });
    }
}

/* ---- the count on a feed card ---- */

/*
 * A bubble and a number. Not a button: on a feed card a tap anywhere
 * opens the post, which is where the comments are.
 */
export function renderCommentCount(postId) {
    const el = document.createElement('span');
    el.className = 'comment-count';
    el.dataset.commentCountFor = postId;
    el.append(icon('comment', 14), document.createElement('span'));
    paintCount(el);
    return el;
}

function paintCount(el) {
    const n = counts.get(el.dataset.commentCountFor) || 0;
    el.hidden = !available || n === 0;
    el.lastChild.textContent = String(n);
    el.setAttribute('aria-label', `${n} ${n === 1 ? 'comment' : 'comments'}`);
}

/* ---- the open post ---- */

function canDelete(post, comment) {
    const me = getUser();
    if (!me || comment.pending) return false;
    return comment.user_id === me.id || post.user_id === me.id;
}

function renderComment(post, comment) {
    const item = document.createElement('li');
    item.className = 'comment';
    if (comment.pending) item.classList.add('is-pending');

    const author = comment.profiles || {};
    const name = author.display_name || 'Someone';
    const face = renderAvatar(name, comment.user_id, author.avatar_url || null);
    face.classList.add('avatar--tiny');
    // The picture leads to their profile too; the name link is the one
    // screen readers and the Tab key get.
    const avatar = document.createElement('a');
    avatar.className = 'avatar-link';
    avatar.href = profileUrl(comment.user_id);
    avatar.tabIndex = -1;
    avatar.setAttribute('aria-hidden', 'true');
    avatar.appendChild(face);

    const text = document.createElement('p');
    text.className = 'comment__text';
    const who = document.createElement('a');
    who.className = 'comment__who';
    who.href = profileUrl(comment.user_id);
    who.textContent = name;
    // A space, then the words as plain text: whatever someone typed is
    // never read as HTML.
    text.append(who, ' ', comment.body);

    const meta = document.createElement('p');
    meta.className = 'comment__meta';
    const when = document.createElement('time');
    when.dateTime = comment.created_at;
    when.title = new Date(comment.created_at).toLocaleString();
    when.textContent = comment.pending ? 'Posting...' : shortTimeAgo(comment.created_at);
    meta.appendChild(when);

    if (canDelete(post, comment)) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'comment__delete';
        remove.textContent = 'Delete';
        remove.setAttribute('aria-label', `Delete comment by ${name}`);
        remove.addEventListener('click', () => removeComment(post, comment));
        meta.appendChild(remove);
    }

    const words = document.createElement('div');
    words.className = 'comment__body';
    words.append(text, meta);

    item.append(avatar, words);
    return item;
}

function paintPanel(panel) {
    const post = panel.commentPost;
    const list = panel.querySelector('.comments__list');
    const state = panel.querySelector('.comments__state');
    const rows = lists.get(post.id);
    if (!rows) return;

    list.replaceChildren(...rows.map((comment) => renderComment(post, comment)));
    state.textContent = rows.length === 0 ? 'No comments yet. Say something nice.' : '';
    state.hidden = rows.length > 0;
}

function paintButton(button) {
    const n = counts.get(button.dataset.commentFor);
    button.hidden = !available;
    button.querySelector('.comment-button__count').textContent = n ? String(n) : '';
    const what = n ? `${n} ${n === 1 ? 'comment' : 'comments'}` : 'Comments';
    button.setAttribute('aria-label', button.getAttribute('aria-expanded') === 'true' ? `Hide ${what.toLowerCase()}` : what);
}

/*
 * The bubble button for the row under the photo, and the panel it opens
 * at the end of the post. They are returned apart so the post can place
 * each where it belongs.
 */
let panelCount = 0;

export function renderComments(post) {
    const panelId = `comments-${++panelCount}`;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'comment-button';
    button.dataset.commentFor = post.id;
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', panelId);
    const count = document.createElement('span');
    count.className = 'comment-button__count';
    count.setAttribute('aria-hidden', 'true');
    button.append(icon('comment', 21), count);

    const panel = document.createElement('section');
    panel.className = 'comments';
    panel.id = panelId;
    panel.hidden = true;
    panel.dataset.commentsFor = post.id;
    panel.commentPost = post;
    panel.setAttribute('aria-label', 'Comments');

    const list = document.createElement('ul');
    list.className = 'comments__list';

    const state = document.createElement('p');
    state.className = 'comments__state';
    state.setAttribute('aria-live', 'polite');

    panel.append(list, state, renderWriteBox(post));

    button.addEventListener('click', async () => {
        const opening = panel.hidden;
        panel.hidden = !opening;
        button.setAttribute('aria-expanded', String(opening));
        paintButton(button);
        if (!opening) return;

        // Bring it into view inside the sheet, and on a computer put the
        // cursor in the box. Not on a phone: the keyboard would cover the
        // comments you opened to read.
        panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        const input = panel.querySelector('.comments__input');
        if (input && window.matchMedia('(pointer: fine)').matches) input.focus({ preventScroll: true });

        if (lists.has(post.id)) {
            paintPanel(panel);
            return;
        }
        state.hidden = false;
        state.textContent = 'Loading comments...';
        try {
            await loadList(post.id);   // the event that follows paints it
            panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        } catch (err) {
            state.textContent = available
                ? 'Could not load comments. ' + (err.message || '')
                : 'Comments are not switched on yet.';
        }
    });

    paintButton(button);
    return { button, panel };
}

/*
 * The box at the bottom. Signed out it is a button instead, carrying
 * data-needs-auth, which the page's one listener turns into the sign in
 * dialog.
 */
function renderWriteBox(post) {
    if (!getUser()) {
        const ask = document.createElement('button');
        ask.type = 'button';
        ask.className = 'comments__signin link-button';
        ask.dataset.needsAuth = '';
        ask.textContent = 'Sign in to comment';
        return ask;
    }

    const form = document.createElement('form');
    form.className = 'comments__form';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'comments__input';
    input.name = 'comment';
    input.placeholder = 'Add a comment...';
    input.maxLength = COMMENT_MAX;
    input.autocomplete = 'off';
    input.enterKeyHint = 'send';
    input.setAttribute('aria-label', 'Add a comment');

    // Characters left, only once it is getting close.
    const left = document.createElement('span');
    left.className = 'comments__left';
    left.setAttribute('aria-live', 'polite');

    const send = document.createElement('button');
    send.type = 'submit';
    send.className = 'comments__send';
    send.setAttribute('aria-label', 'Post comment');
    send.appendChild(icon('send', 18));
    send.disabled = true;

    input.addEventListener('input', () => {
        const remaining = COMMENT_MAX - input.value.length;
        left.textContent = remaining <= 40 ? String(remaining) : '';
        send.disabled = input.value.trim() === '';
    });

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        input.value = '';
        left.textContent = '';
        send.disabled = true;
        const ok = await postComment(post, text);
        // Failed and nothing new typed since: give the words back.
        if (!ok && input.value === '') {
            input.value = text;
            send.disabled = false;
        }
    });

    form.append(input, left, send);
    return form;
}

// One listener repaints every count, button and open list for the post
// that changed, or all of them when comments switch off.
document.addEventListener(COMMENTS_EVENT, (event) => {
    const { postId } = event.detail || {};
    const only = (attr) => (postId ? `[${attr}="${CSS.escape(postId)}"]` : `[${attr}]`);
    for (const el of document.querySelectorAll(only('data-comment-count-for'))) paintCount(el);
    for (const el of document.querySelectorAll(only('data-comment-for'))) paintButton(el);
    for (const panel of document.querySelectorAll(only('data-comments-for'))) {
        if (!available) {
            panel.hidden = true;
            continue;
        }
        paintPanel(panel);
    }
});
