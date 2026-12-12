/*
 * comments.js
 *
 * Comments, in three places:
 *
 *   - a feed card shows the count and a preview of the newest two;
 *   - an open post shows every comment straight away, with replies
 *     threaded under the comment they answer;
 *   - the box to write one sits at the bottom of the open post the whole
 *     time, and Reply on any comment turns it into a reply.
 *
 * Threads are one level deep, the way most apps show them. Replying to a
 * reply joins the same thread and starts with "@name", so it is still
 * clear who is being answered.
 *
 * Built the same way as likes.js. What is known lives here once, in Maps
 * keyed by post id (the count, a preview, and the full list once a post
 * is opened), not in the elements. Anything that changes the store fires
 * one event, and every count, preview and list on the page for that post
 * repaints from the store. So the card in the feed and the open post
 * above it can never disagree.
 *
 * Posting and deleting are optimistic. A new comment shows at once, faded
 * until the server has it; a deleted one goes at once, with its replies.
 * If the request fails, the change is undone, your words go back in the
 * box, and a toast says so.
 *
 * Until the comments table exists (its SQL not run yet), the first
 * request comes back 404, comments switch off for the visit, and
 * everything about them hides.
 */

import { listComments, listCommentPreviews, addComment, deleteComment, getUser, ApiError, COMMENT_MAX } from './api.js';
import { renderAvatar } from './account.js';
import { displayNameOf } from './session-ui.js';
import { profileUrl } from './posters.js';
import { shortTimeAgo } from './feed.js';
import { icon } from './icons.js';
import { toast } from './toast.js';

export const COMMENTS_EVENT = 'vibecheck:comments';
const PREVIEW_SIZE = 2;

const counts = new Map();    // post id -> how many comments
const previews = new Map();  // post id -> the newest few, newest first
const lists = new Map();     // post id -> [comment], oldest first, once loaded
const loading = new Map();   // post id -> the request already on its way
let available = true;
let pendingId = 0;           // ids for comments the server has not answered yet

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
 * The count and preview for each of these posts, for any not already
 * known. One request for the lot, sorted out here.
 */
export async function loadCommentCounts(postIds, { force = false } = {}) {
    if (!available) return;
    const wanted = [...new Set(postIds)].filter((id) => force || !counts.has(id));
    if (wanted.length === 0) return;

    let rows;
    try {
        rows = await listCommentPreviews(wanted);
    } catch (err) {
        if (err instanceof ApiError && err.status === 404) switchOff();
        else console.warn('[vibecheck] could not count comments:', err);
        return;
    }
    for (const id of wanted) {
        counts.set(id, 0);
        previews.set(id, []);
    }
    // Newest first, so the first few of each post are its preview.
    for (const row of rows) {
        counts.set(row.post_id, counts.get(row.post_id) + 1);
        const preview = previews.get(row.post_id);
        if (preview.length < PREVIEW_SIZE) preview.push(row);
    }
    for (const id of wanted) emit(id);
}

/* Forget everything, for when the person signed in changes. */
export function resetComments() {
    counts.clear();
    previews.clear();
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

/* The newest few: from the full list once it is here, so a comment just
   posted in the open post shows on the card behind it too. */
function previewOf(postId) {
    const list = lists.get(postId);
    if (list) return list.filter((c) => !c.pending).slice(-PREVIEW_SIZE).reverse();
    return previews.get(postId) || [];
}

/* ---- writing and deleting ---- */

async function postComment(post, text, parentId) {
    const me = getUser();
    const list = lists.get(post.id) || [];
    lists.set(post.id, list);

    // Shown straight away, marked as waiting.
    const draft = {
        id: `pending-${++pendingId}`,
        post_id: post.id,
        user_id: me.id,
        parent_id: parentId,
        body: text,
        created_at: new Date().toISOString(),
        profiles: { display_name: displayNameOf(me) },
        pending: true,
    };
    list.push(draft);
    counts.set(post.id, (counts.get(post.id) || 0) + 1);
    emit(post.id);

    try {
        const saved = await addComment(post.id, text, parentId);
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

/* A comment goes with its replies, the same as the database does it. */
async function removeComment(post, comment) {
    const list = lists.get(post.id);
    if (!list || !list.includes(comment)) return;

    const before = list.slice();
    const kept = list.filter((c) => c.id !== comment.id && c.parent_id !== comment.id);
    list.splice(0, list.length, ...kept);
    counts.set(post.id, kept.length);
    emit(post.id);

    try {
        await deleteComment(comment.id);
    } catch (err) {
        console.error('[vibecheck] delete comment failed:', err);
        list.splice(0, list.length, ...before);
        counts.set(post.id, before.length);
        emit(post.id);
        toast('Could not delete that comment.', { type: 'error' });
    }
}

/* ---- on a feed card: the count and a preview ---- */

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

/*
 * "Mina so good", "Jun where is this", and "View all 5 comments" when
 * there are more. Plain text inside the card, so a tap on it opens the
 * post like a tap anywhere else.
 */
export function renderCommentPreview(postId) {
    const el = document.createElement('div');
    el.className = 'tile__comments';
    el.dataset.commentPreviewFor = postId;
    paintPreview(el);
    return el;
}

function paintPreview(el) {
    const postId = el.dataset.commentPreviewFor;
    const rows = previewOf(postId);
    const n = counts.get(postId) || 0;
    el.hidden = !available || rows.length === 0;
    if (el.hidden) {
        el.replaceChildren();
        return;
    }
    const lines = [];
    if (n > rows.length) {
        const more = document.createElement('p');
        more.className = 'tile__more';
        more.textContent = `View all ${n} comments`;
        lines.push(more);
    }
    // Oldest of the few first, so they read like the conversation does.
    for (const row of rows.slice().reverse()) {
        const line = document.createElement('p');
        line.className = 'tile__comment';
        const who = document.createElement('span');
        who.className = 'tile__who';
        who.textContent = (row.profiles && row.profiles.display_name) || 'Someone';
        line.append(who, ' ', row.body);
        lines.push(line);
    }
    el.replaceChildren(...lines);
}

/* ---- the open post ---- */

function nameOf(comment) {
    return (comment.profiles && comment.profiles.display_name) || 'Someone';
}

/* What goes after "@" when answering this person. */
function handleOf(comment) {
    const who = comment.profiles || {};
    return who.username || (who.display_name || 'someone').replace(/\s+/g, '');
}

function canDelete(post, comment) {
    const me = getUser();
    if (!me || comment.pending) return false;
    return comment.user_id === me.id || post.user_id === me.id;
}

function renderComment(post, comment, panel) {
    const item = document.createElement('li');
    item.className = 'comment';
    if (comment.parent_id) item.classList.add('comment--reply');
    if (comment.pending) item.classList.add('is-pending');

    const author = comment.profiles || {};
    const name = nameOf(comment);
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
    text.appendChild(who);
    // The person who posted the photo, marked, so their answers stand out.
    if (comment.user_id === post.user_id) {
        const badge = document.createElement('span');
        badge.className = 'comment__author';
        badge.textContent = 'Author';
        text.append(' ', badge);
    }
    // A space, then the words as plain text: whatever someone typed is
    // never read as HTML.
    text.append(' ', comment.body);

    const meta = document.createElement('p');
    meta.className = 'comment__meta';
    const when = document.createElement('time');
    when.dateTime = comment.created_at;
    when.title = new Date(comment.created_at).toLocaleString();
    when.textContent = comment.pending ? 'Posting...' : shortTimeAgo(comment.created_at);
    meta.appendChild(when);

    if (getUser() && !comment.pending) {
        const reply = document.createElement('button');
        reply.type = 'button';
        reply.className = 'comment__action';
        reply.textContent = 'Reply';
        reply.setAttribute('aria-label', `Reply to ${name}`);
        reply.addEventListener('click', () => startReply(panel, comment));
        meta.appendChild(reply);
    }

    if (canDelete(post, comment)) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'comment__action comment__delete';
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

/*
 * Top comments oldest first, each with its replies, oldest first. A reply
 * whose comment is not in the list is shown as a top comment rather than
 * lost.
 */
function threads(rows) {
    const ids = new Set(rows.map((c) => c.id));
    const repliesTo = new Map();
    const top = [];
    for (const comment of rows) {
        if (comment.parent_id && ids.has(comment.parent_id)) {
            if (!repliesTo.has(comment.parent_id)) repliesTo.set(comment.parent_id, []);
            repliesTo.get(comment.parent_id).push(comment);
        } else {
            top.push(comment);
        }
    }
    return top.map((comment) => [comment, repliesTo.get(comment.id) || []]);
}

function paintPanel(panel) {
    const post = panel.commentPost;
    const list = panel.querySelector('.comments__list');
    const state = panel.querySelector('.comments__state');
    const rows = lists.get(post.id);
    if (!rows) return;

    list.replaceChildren(...threads(rows).map(([comment, replies]) => {
        const item = renderComment(post, comment, panel);
        if (replies.length) {
            const inner = document.createElement('ul');
            inner.className = 'comments__replies';
            inner.append(...replies.map((reply) => renderComment(post, reply, panel)));
            item.querySelector('.comment__body').appendChild(inner);
        }
        return item;
    }));
    state.textContent = rows.length === 0 ? 'No comments yet. Say something nice.' : '';
    state.hidden = rows.length > 0;

    // The comment being answered was deleted meanwhile: back to a comment.
    if (panel.replyTo && !rows.includes(panel.replyTo)) stopReply(panel);
}

function paintButton(button) {
    const n = counts.get(button.dataset.commentFor);
    button.hidden = !available;
    button.querySelector('.comment-button__count').textContent = n ? String(n) : '';
    button.setAttribute('aria-label', n ? `${n} ${n === 1 ? 'comment' : 'comments'}. Write a comment` : 'Write a comment');
}

/*
 * Three parts, returned apart so the post can place each where it
 * belongs: the bubble for the row under the photo, the list at the end
 * of the post, and the box, which the post keeps pinned to the bottom.
 */
export function renderComments(post) {
    const panel = document.createElement('section');
    panel.className = 'comments';
    panel.dataset.commentsFor = post.id;
    panel.commentPost = post;
    panel.replyTo = null;
    panel.setAttribute('aria-label', 'Comments');

    const list = document.createElement('ul');
    list.className = 'comments__list';

    const state = document.createElement('p');
    state.className = 'comments__state';
    state.setAttribute('aria-live', 'polite');
    state.textContent = 'Loading comments...';

    panel.append(list, state);

    const box = renderWriteBox(post, panel);
    panel.box = box;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'comment-button';
    button.dataset.commentFor = post.id;
    const count = document.createElement('span');
    count.className = 'comment-button__count';
    count.setAttribute('aria-hidden', 'true');
    button.append(icon('comment', 21), count);

    // The bubble takes you to the comments and into the box.
    button.addEventListener('click', () => showComments(panel, { focus: true }));

    // Fetched now, so they are there by the time anyone scrolls down.
    if (available) {
        loadList(post.id).catch((err) => {
            state.hidden = false;
            state.textContent = available ? 'Could not load comments. ' + (err.message || '') : '';
        });
    }
    if (lists.has(post.id)) paintPanel(panel);
    panel.hidden = !available;
    box.hidden = !available;

    paintButton(button);
    return { button, panel, box };
}

/* Scroll an open post to its comments, and with focus, into the box. */
export function showComments(panel, { focus = false } = {}) {
    if (!panel) return;
    panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
    const input = panel.box && panel.box.querySelector('.comments__input');
    if (focus && input) input.focus({ preventScroll: true });
}

/* ---- replying ---- */

function startReply(panel, comment) {
    const box = panel.box;
    const input = box.querySelector('.comments__input');
    if (!input) return;
    panel.replyTo = comment;

    const bar = box.querySelector('.comments__replying');
    bar.firstChild.textContent = `Replying to ${nameOf(comment)}`;
    bar.hidden = false;
    input.placeholder = `Reply to ${nameOf(comment)}...`;
    input.setAttribute('aria-label', `Reply to ${nameOf(comment)}`);

    // Answering a reply: say whose, since the thread is shared.
    if (comment.parent_id) {
        const tag = `@${handleOf(comment)} `;
        if (!input.value.startsWith(tag)) input.value = tag + input.value.replace(/^@\S+\s/, '');
    }
    input.dispatchEvent(new Event('input'));
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
}

function stopReply(panel) {
    const box = panel.box;
    panel.replyTo = null;
    const input = box.querySelector('.comments__input');
    if (!input) return;
    box.querySelector('.comments__replying').hidden = true;
    input.placeholder = 'Add a comment...';
    input.setAttribute('aria-label', 'Add a comment');
}

/*
 * The box at the bottom. Signed out it is a button instead, carrying
 * data-needs-auth, which the page's one listener turns into the sign in
 * dialog.
 */
function renderWriteBox(post, panel) {
    const dock = document.createElement('div');
    dock.className = 'comments__dock';

    if (!getUser()) {
        const ask = document.createElement('button');
        ask.type = 'button';
        ask.className = 'comments__signin';
        ask.dataset.needsAuth = '';
        ask.textContent = 'Sign in to comment';
        dock.appendChild(ask);
        return dock;
    }

    // "Replying to Mina   Cancel", only while answering someone.
    const replying = document.createElement('p');
    replying.className = 'comments__replying';
    replying.hidden = true;
    const who = document.createElement('span');
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'comments__cancel';
    cancel.textContent = 'Cancel';
    replying.append(who, cancel);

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

    cancel.addEventListener('click', () => {
        if (panel.replyTo && panel.replyTo.parent_id) input.value = input.value.replace(/^@\S+\s/, '');
        stopReply(panel);
        input.dispatchEvent(new Event('input'));
        input.focus();
    });
    input.addEventListener('keydown', (event) => {
        // Escape leaves reply mode first; only a second one closes the post.
        if (event.key === 'Escape' && panel.replyTo) {
            event.preventDefault();
            event.stopPropagation();
            cancel.click();
        }
    });

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        const target = panel.replyTo;
        // Every reply hangs off the top comment of its thread.
        const parentId = target ? (target.parent_id || target.id) : null;
        input.value = '';
        left.textContent = '';
        send.disabled = true;
        stopReply(panel);
        const ok = await postComment(post, text, parentId);
        // Failed and nothing new typed since: give the words back.
        if (!ok && input.value === '') {
            input.value = text;
            send.disabled = false;
            if (target) startReply(panel, target);
        }
    });

    form.append(input, left, send);
    dock.append(replying, form);
    return dock;
}

// One listener repaints every count, preview, button and list for the
// post that changed, or all of them when comments switch off.
document.addEventListener(COMMENTS_EVENT, (event) => {
    const { postId } = event.detail || {};
    const only = (attr) => (postId ? `[${attr}="${CSS.escape(postId)}"]` : `[${attr}]`);
    for (const el of document.querySelectorAll(only('data-comment-count-for'))) paintCount(el);
    for (const el of document.querySelectorAll(only('data-comment-preview-for'))) paintPreview(el);
    for (const el of document.querySelectorAll(only('data-comment-for'))) paintButton(el);
    for (const panel of document.querySelectorAll(only('data-comments-for'))) {
        if (!available) {
            panel.hidden = true;
            panel.box.hidden = true;
            continue;
        }
        paintPanel(panel);
    }
});
