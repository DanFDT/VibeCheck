/*
 * notifications.js
 *
 * Entry point for notifications.html: what happened to you, newest first.
 * Someone liked your post, commented on it, replied to your comment, or
 * followed you.
 *
 * They come from three tables (see listActivity in api.js) and
 * are merged here into one list of events, sorted by time, then shaped
 * for reading:
 *
 *   - split into Today, Yesterday, This week and Earlier;
 *   - likes on the same post within one of those groups become one line,
 *     "Mina, Jun and 3 others liked your post", using a Map keyed by post;
 *   - anything newer than your last visit is marked with a dot.
 *
 * Every name and picture leads to that person's profile. Tapping a like
 * or comment line opens the post in the same sheet as the feed (with its
 * comments showing, for a comment); a follow line has a Follow back
 * button.
 */

import { isConfigured, getUser, listActivity, getPost, deletePost } from './api.js';
import { initPage, onUserChange } from './page.js';
import { applySession } from './session-ui.js';
import { renderAvatar } from './account.js';
import { profileUrl } from './posters.js';
import { shortTimeAgo } from './feed.js';
import { renderFollowButton, loadFollowing, resetFollowing } from './follows.js';
import { createPostSheet } from './sheet.js';
import { resetLikes } from './likes.js';
import { resetComments } from './comments.js';
import { seenTime, markSeen } from './notify.js';
import { toast } from './toast.js';

const list = document.querySelector('[data-notes]');
const state = document.querySelector('[data-feed-state]');
const signInPrompt = document.querySelector('[data-notes-signin]');

const DAY_MS = 24 * 60 * 60 * 1000;
const posts = new Map();   // post id -> the full post, once fetched for the sheet
let loadToken = 0;

const sheet = createPostSheet({
    dialog: document.querySelector('[data-post-sheet]'),
    onDelete: async (post) => {
        if (!window.confirm('Delete this post? This cannot be undone.')) return false;
        try {
            await deletePost(post.id);
        } catch (err) {
            toast('Could not delete that post. ' + (err.message || ''), { type: 'error' });
            return false;
        }
        toast('Post deleted');
        load();
        return true;
    },
});

function setState(text) {
    state.textContent = text || '';
    state.hidden = !text;
}

/* ---- shaping ---- */

/*
 * The rows as one list of plain events. A reply to your comment on your
 * own post comes back twice (it is a comment on your post too), so it is
 * told once, as the reply.
 */
function toEvents({ likes, comments, follows, replies = [] }) {
    const events = [];
    for (const row of likes) {
        events.push({ type: 'like', at: Date.parse(row.created_at), userId: row.user_id, who: row.profiles, postId: row.post_id, post: row.posts });
    }
    const replyIds = new Set(replies.map((row) => row.id));
    for (const row of replies) {
        events.push({ type: 'reply', at: Date.parse(row.created_at), userId: row.user_id, who: row.profiles, postId: row.post_id, post: row.posts, text: row.body });
    }
    for (const row of comments) {
        if (replyIds.has(row.id)) continue;
        events.push({ type: 'comment', at: Date.parse(row.created_at), userId: row.user_id, who: row.profiles, postId: row.post_id, post: row.posts, text: row.body });
    }
    for (const row of follows) {
        events.push({ type: 'follow', at: Date.parse(row.created_at), userId: row.follower_id, who: row.profiles });
    }
    return events.sort((a, b) => b.at - a.at);
}

/* Which heading an event goes under. */
function sectionOf(time, now) {
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    const start = today.getTime();
    if (time >= start) return 'Today';
    if (time >= start - DAY_MS) return 'Yesterday';
    if (time >= start - 6 * DAY_MS) return 'This week';
    return 'Earlier';
}

/*
 * Group into sections, and fold likes on the same post in the same
 * section into one entry holding everyone who liked it, newest first.
 * Returns [[heading, [entry]]], in order.
 */
function groupEvents(events) {
    const now = Date.now();
    const sections = new Map();   // heading -> { entries: [], likesByPost: Map }
    for (const event of events) {
        const heading = sectionOf(event.at, now);
        if (!sections.has(heading)) sections.set(heading, { entries: [], likesByPost: new Map() });
        const section = sections.get(heading);

        if (event.type === 'like') {
            const same = section.likesByPost.get(event.postId);
            if (same) {
                // Someone already in this line (liked, unliked, liked again)
                // is not counted twice.
                if (!same.people.some((p) => p.userId === event.userId)) same.people.push(event);
                continue;
            }
            const entry = { ...event, people: [event] };
            section.likesByPost.set(event.postId, entry);
            section.entries.push(entry);
            continue;
        }
        section.entries.push({ ...event, people: [event] });
    }
    return [...sections].map(([heading, section]) => [heading, section.entries]);
}

/* ---- drawing ---- */

function nameOf(event) {
    return (event.who && event.who.display_name) || 'Someone';
}

function personLink(event) {
    const link = document.createElement('a');
    link.className = 'note__who';
    link.href = profileUrl(event.userId);
    link.textContent = nameOf(event);
    return link;
}

/* "Mina", "Mina and Jun", "Mina, Jun and 3 others", as links. */
function peopleLine(people) {
    const parts = [personLink(people[0])];
    if (people.length === 2) {
        parts.push(' and ', personLink(people[1]));
    } else if (people.length > 2) {
        const others = people.length - 2;
        parts.push(', ', personLink(people[1]), ` and ${others} ${others === 1 ? 'other' : 'others'}`);
    }
    return parts;
}

function firstPhoto(post) {
    const first = post && Array.isArray(post.photos) ? post.photos[0] : null;
    if (!first) return null;
    return typeof first === 'string' ? first : first.url;
}

function renderEntry(entry, seen) {
    const item = document.createElement('li');
    item.className = 'note';
    if (entry.at > seen) item.classList.add('is-new');
    if (entry.postId) {
        item.dataset.postId = entry.postId;
        item.dataset.kind = entry.type;
    }

    // The newest person's picture, leading to their profile.
    const lead = entry.people[0];
    const face = document.createElement('a');
    face.className = 'avatar-link note__face';
    face.href = profileUrl(lead.userId);
    face.tabIndex = -1;
    face.setAttribute('aria-hidden', 'true');
    face.appendChild(renderAvatar(nameOf(lead), lead.userId, lead.who ? lead.who.avatar_url : null));

    const text = document.createElement('p');
    text.className = 'note__text';
    text.append(...peopleLine(entry.people));
    if (entry.type === 'like') text.append(' liked your post.');
    if (entry.type === 'follow') text.append(' started following you.');
    if (entry.type === 'comment' || entry.type === 'reply') {
        text.append(entry.type === 'reply' ? ' replied to your comment: ' : ' commented: ');
        const quote = document.createElement('span');
        quote.className = 'note__quote';
        quote.textContent = entry.text;
        text.appendChild(quote);
    }
    const when = document.createElement('time');
    when.className = 'note__time';
    when.dateTime = new Date(entry.at).toISOString();
    when.title = new Date(entry.at).toLocaleString();
    when.textContent = shortTimeAgo(when.dateTime);
    text.append(' ', when);

    item.append(face, text);

    if (entry.type === 'follow') {
        const button = renderFollowButton(entry.userId);
        if (button) {
            button.classList.add('follow-button--small');
            item.appendChild(button);
        }
    } else {
        // The post's photo, as the button that opens it.
        const thumb = document.createElement('button');
        thumb.type = 'button';
        thumb.className = 'note__thumb';
        thumb.setAttribute('aria-label', entry.type === 'like' ? 'Open the post' : 'Open the post and its comments');
        const url = firstPhoto(entry.post);
        if (url) {
            const img = document.createElement('img');
            img.src = url;
            img.alt = '';
            img.loading = 'lazy';
            img.decoding = 'async';
            thumb.appendChild(img);
        }
        item.appendChild(thumb);
    }
    return item;
}

function render(groups, seen) {
    const out = [];
    for (const [heading, entries] of groups) {
        const section = document.createElement('li');
        section.className = 'notes__section';
        const title = document.createElement('h2');
        title.className = 'notes__heading';
        title.textContent = heading;
        const inner = document.createElement('ul');
        inner.className = 'notes__list';
        inner.append(...entries.map((entry) => renderEntry(entry, seen)));
        section.append(title, inner);
        out.push(section);
    }
    list.replaceChildren(...out);
}

/* ---- opening a post ---- */

async function openPost(postId, { showComments = false } = {}) {
    try {
        if (!posts.has(postId)) posts.set(postId, await getPost(postId));
    } catch (err) {
        toast('Could not open that post.', { type: 'error' });
        return;
    }
    const post = posts.get(postId);
    if (!post) {
        toast('That post was deleted.');
        return;
    }
    sheet.open(post, { showComments });
}

// One listener for every line (event delegation). A tap on a name, a
// picture or the Follow button does its own thing; anywhere else on a
// like or comment line opens the post.
list.addEventListener('click', (event) => {
    if (event.target.closest('a, .follow-button')) return;
    const item = event.target.closest('.note[data-post-id]');
    if (!item) return;
    openPost(item.dataset.postId, { showComments: item.dataset.kind !== 'like' });
});

/* ---- loading ---- */

async function load() {
    const me = getUser();
    const token = ++loadToken;
    sheet.reset();

    if (!me) {
        list.replaceChildren();
        setState('');
        signInPrompt.hidden = false;
        return;
    }
    signInPrompt.hidden = true;
    if (!list.children.length) setState('Loading...');

    let activity;
    try {
        // Who you follow decides each Follow back button, so fetch both.
        [activity] = await Promise.all([listActivity(me.id), loadFollowing()]);
    } catch (err) {
        console.error('[vibecheck] could not load notifications:', err);
        if (token === loadToken) setState('Could not load notifications. ' + (err.message || ''));
        return;
    }
    if (token !== loadToken) return;   // signed out or in again meanwhile

    const events = toEvents(activity);
    if (events.length === 0) {
        list.replaceChildren();
        setState('Nothing yet. When people like your posts, comment, reply to you or follow you, it shows up here.');
        return;
    }
    setState('');

    // Mark what is new against the last visit, then count this visit as
    // having seen everything up to the newest event.
    const seen = seenTime(me.id);
    render(groupEvents(events), seen);
    markSeen(me.id, events[0].at);
}

initPage();

if (!isConfigured()) {
    setState('The backend is not connected yet. Add the project URL and key to js/config.js.');
} else {
    load();
}

// Coming back to the tab: there may be something new.
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && getUser() && !document.querySelector('dialog[open]')) load();
});

onUserChange(() => {
    applySession();
    resetLikes();
    resetComments();
    resetFollowing();
    posts.clear();
    load();
});
