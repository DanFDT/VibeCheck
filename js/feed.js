/*
 * feed.js
 *
 * Renders a list of posts. Used by index.html for everyone's posts and by
 * profile.html for one user's, which is why loadPosts takes a userId.
 *
 * Paging is keyset based, not offset based: each page asks for posts older
 * than the oldest one already shown. With offset paging, a new post arriving
 * between two requests shifts everything down and you get a duplicate.
 */

import { listPosts, deletePost, getUser } from './api.js';
import { displayNameOf } from './session-ui.js';

const PAGE_SIZE = 10;

export function createFeed({ list, state, more, userId = null, emptyText }) {
    let oldest = null;
    let done = false;
    let busy = false;
    const seen = new Set();

    function setState(text) {
        if (!state) return;
        state.textContent = text || '';
        state.hidden = !text;
    }

    async function loadMore() {
        if (busy || done) return;
        busy = true;
        if (more) more.disabled = true;

        try {
            const rows = await listPosts({ limit: PAGE_SIZE, before: oldest, userId });

            if (rows.length < PAGE_SIZE) done = true;
            if (rows.length > 0) oldest = rows[rows.length - 1].created_at;

            for (const post of rows) {
                // Guard against a post arriving twice if timestamps collide.
                if (seen.has(post.id)) continue;
                seen.add(post.id);
                list.appendChild(renderPost(post, { onDelete: handleDelete }));
            }

            if (seen.size === 0) {
                setState(emptyText || 'No posts yet.');
            } else {
                setState('');
            }
            if (more) more.hidden = done;
        } catch (err) {
            console.error('[vibecheck] could not load posts:', err);
            setState('Could not load posts. ' + (err.message || ''));
            if (more) more.hidden = true;
        } finally {
            busy = false;
            if (more) more.disabled = false;
        }
    }

    async function handleDelete(post, card) {
        const ok = window.confirm('Delete this post? This cannot be undone.');
        if (!ok) return;
        try {
            await deletePost(post.id);
            seen.delete(post.id);
            card.remove();
            if (seen.size === 0) setState(emptyText || 'No posts yet.');
        } catch (err) {
            console.error('[vibecheck] delete failed:', err);
            window.alert('Could not delete that post. ' + (err.message || ''));
        }
    }

    if (more) more.addEventListener('click', loadMore);

    return {
        start() {
            setState('Loading posts...');
            return loadMore();
        },
        reset() {
            list.replaceChildren();
            seen.clear();
            oldest = null;
            done = false;
            return this.start();
        },
    };
}

export function renderPost(post, { onDelete } = {}) {
    const card = document.createElement('li');
    card.className = 'post-card';
    card.dataset.postId = post.id;

    const photo = document.createElement('img');
    photo.className = 'post-photo';
    photo.src = Array.isArray(post.photos) && post.photos[0] ? post.photos[0].url : '';
    photo.alt = post.caption ? post.caption : 'A posted photo';
    photo.loading = 'lazy';

    const body = document.createElement('div');
    body.className = 'post-body';

    // --- who and when ---
    const meta = document.createElement('div');
    meta.className = 'post-meta';

    const who = document.createElement('span');
    who.className = 'post-author';
    who.textContent = post.profiles ? post.profiles.display_name : 'Someone';

    const when = document.createElement('time');
    when.className = 'post-time caption';
    when.dateTime = post.created_at;
    when.textContent = timeAgo(post.created_at);
    when.title = new Date(post.created_at).toLocaleString();

    const mood = document.createElement('span');
    mood.className = `mood-chip mood-chip--${post.mood}`;
    mood.textContent = formatMood(post.mood);

    meta.append(who, when, mood);

    // --- caption ---
    if (post.caption) {
        const caption = document.createElement('p');
        caption.className = 'post-caption';
        caption.textContent = post.caption;
        body.appendChild(caption);
    }

    // --- song ---
    const song = post.song || {};
    const songRow = document.createElement('div');
    songRow.className = 'post-song';

    const cover = document.createElement('div');
    cover.className = `song-cover song-cover--${post.mood}`;
    if (song.cover) {
        const art = document.createElement('img');
        art.className = 'song-cover__art';
        art.src = song.cover;
        art.alt = '';
        art.loading = 'lazy';
        art.addEventListener('error', () => art.remove());
        cover.appendChild(art);
    }

    const songInfo = document.createElement('div');
    songInfo.className = 'song-info';
    const title = document.createElement('p');
    title.className = 'song-title';
    title.textContent = song.title || 'Unknown track';
    const artist = document.createElement('p');
    artist.className = 'song-artist';
    artist.textContent = song.artist || '';
    songInfo.append(title, artist);

    const links = document.createElement('div');
    links.className = 'song-links';
    for (const [label, href] of [['Spotify', song.spotify], ['YouTube', song.youtube]]) {
        if (!href) continue;
        const a = document.createElement('a');
        a.className = 'song-link song-link--text';
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = label;
        a.setAttribute('aria-label', `Open ${song.title || 'this song'} on ${label}`);
        links.appendChild(a);
    }

    songRow.append(cover, songInfo, links);

    body.prepend(meta);
    body.appendChild(songRow);

    // --- delete, only on your own posts ---
    const me = getUser();
    if (me && me.id === post.user_id && onDelete) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'post-delete';
        del.textContent = 'Delete';
        del.addEventListener('click', () => onDelete(post, card));
        body.appendChild(del);
    }

    card.append(photo, body);
    return card;
}

/*
 * Short relative time. Uses Intl.RelativeTimeFormat so it reads naturally
 * and localises itself, rather than hand-writing "3 hours ago".
 */
export function timeAgo(iso) {
    const then = new Date(iso).getTime();
    if (Number.isNaN(then)) return '';

    const seconds = Math.round((then - Date.now()) / 1000);
    const steps = [
        ['second', 60],
        ['minute', 60],
        ['hour', 24],
        ['day', 7],
        ['week', 4.35],
        ['month', 12],
        ['year', Infinity],
    ];

    let value = seconds;
    for (const [unit, size] of steps) {
        if (Math.abs(value) < size) {
            return new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
                .format(Math.round(value), unit);
        }
        value /= size;
    }
    return '';
}

export function formatMood(key) {
    const names = {
        calm: 'Calm',
        joyful: 'Joyful',
        tense: 'Tense',
        melancholy: 'Melancholy',
        dark: 'Dark',
        romantic: 'Romantic',
        nostalgic: 'Nostalgic',
    };
    return names[key] || key;
}

export { displayNameOf };
