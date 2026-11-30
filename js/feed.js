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
import { renderAvatar } from './account.js';
import { registerPost, forgetPost, resetPlayer } from './player.js';
import { renderSongCard } from './song-card.js';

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
            forgetPost(card);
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
            resetPlayer();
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

    const photos = normalisePhotos(post);
    const gallery = renderGallery(photos, post.caption);

    const body = document.createElement('div');
    body.className = 'post-body';

    // --- who and when ---
    const meta = document.createElement('div');
    meta.className = 'post-meta';

    const authorName = post.profiles ? post.profiles.display_name : 'Someone';
    const avatar = renderAvatar(authorName, post.user_id);

    const who = document.createElement('span');
    who.className = 'post-author';
    who.textContent = authorName;

    const when = document.createElement('time');
    when.className = 'post-time caption';
    when.dateTime = post.created_at;
    when.textContent = timeAgo(post.created_at);
    when.title = new Date(post.created_at).toLocaleString();

    const mood = document.createElement('span');
    mood.className = `mood-chip mood-chip--${post.mood}`;
    mood.textContent = formatMood(post.mood);

    meta.append(avatar, who, when, mood);

    // --- caption ---
    if (post.caption) {
        const caption = document.createElement('p');
        caption.className = 'post-caption';
        caption.textContent = post.caption;
        body.appendChild(caption);
    }

    // --- song ---
    const song = post.song || {};
    const songBox = renderSongCard(song, post.mood, { card });
    body.appendChild(songBox);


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

    // who -> photo -> caption and song. The photo is the subject, so it
    // gets the full width of the card with nothing competing beside it.
    card.append(meta, gallery, body);

    // Hand the card to the scroll-driven player. The embed host lives
    // inside the song box, so there is no separate player element.
    if (song.spotify) {
        registerPost(card, songBox.embedHost, song.spotify, songBox.setPlayState);
    }

    return card;
}

/*
 * Instagram allows a post to be anywhere from 4:5 upright to 1.91:1 wide,
 * and crops only what falls outside that. The same bounds here: tall
 * photos stay tall instead of having their heads cut off, and nothing can
 * be so long or so wide that one post swallows the whole feed.
 */
const MIN_RATIO = 4 / 5;        // upright limit
const MAX_RATIO = 1.91;         // wide limit
const DEFAULT_RATIO = 4 / 5;

/*
 * Posts store photos as a JSON array. Entries are { url, w, h }, but older
 * rows hold a bare URL string, so accept both rather than render nothing.
 */
function normalisePhotos(post) {
    const raw = Array.isArray(post.photos) && post.photos.length > 0
        ? post.photos
        : (post.photo_url ? [post.photo_url] : []);

    return raw
        .map((entry) => (typeof entry === 'string'
            ? { url: entry, w: 0, h: 0 }
            : { url: entry.url, w: entry.w || 0, h: entry.h || 0 }))
        .filter((photo) => photo.url);
}

/*
 * The shape of the post, taken from its first photo and clamped. A
 * carousel gets one shape for all its slides, so sliding does not make the
 * page jump; the others sit inside it with bars rather than being cropped.
 */
function postRatio(photos) {
    const first = photos[0];
    if (!first || !first.w || !first.h) return DEFAULT_RATIO;
    return Math.min(MAX_RATIO, Math.max(MIN_RATIO, first.w / first.h));
}

/*
 * One photo renders as a plain image. Several render as a swipeable strip:
 * CSS scroll-snap does the swiping and the keyboard scrolling natively, so
 * the JS here only keeps the dots in step with where you are.
 */
function renderGallery(photos, caption) {
    const alt = caption ? caption : 'A posted photo';
    const ratio = postRatio(photos);

    if (photos.length <= 1) {
        const img = document.createElement('img');
        img.className = 'post-photo';
        img.src = photos[0] ? photos[0].url : '';
        img.alt = alt;
        img.loading = 'lazy';
        img.style.aspectRatio = String(ratio);
        // A single photo fills its own shape exactly, so cover crops
        // nothing unless the photo was outside the allowed range.
        img.style.objectFit = 'cover';
        if (!photos[0] || !photos[0].w) measureAndFit(img);
        return img;
    }

    const gallery = document.createElement('div');
    gallery.className = 'gallery';

    const track = document.createElement('div');
    track.className = 'gallery-track';

    track.style.aspectRatio = String(ratio);

    // Legacy posts stored bare URLs with no dimensions, so the shape has
    // to come from the first slide once it loads.
    const needsMeasuring = !photos[0] || !photos[0].w;

    photos.forEach((photo, index) => {
        const img = document.createElement('img');
        img.className = 'post-photo gallery-slide';
        img.src = photo.url;
        img.alt = `${alt} (${index + 1} of ${photos.length})`;
        img.loading = index === 0 ? 'eager' : 'lazy';
        // The first photo set the shape, so it fills it. The rest are
        // shown whole, with bars where their shape differs.
        img.style.objectFit = index === 0 ? 'cover' : 'contain';

        if (index === 0 && needsMeasuring) {
            img.addEventListener('load', () => {
                if (!img.naturalWidth || !img.naturalHeight) return;
                const measured = Math.min(
                    MAX_RATIO,
                    Math.max(MIN_RATIO, img.naturalWidth / img.naturalHeight)
                );
                track.style.aspectRatio = String(measured);
            }, { once: true });
        }
        track.appendChild(img);
    });

    const dots = document.createElement('div');
    dots.className = 'gallery-dots';
    const dotEls = photos.map((_, index) => {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'gallery-dot' + (index === 0 ? ' is-current' : '');
        dot.setAttribute('aria-label', `Go to photo ${index + 1}`);
        dot.addEventListener('click', () => {
            track.scrollTo({ left: track.clientWidth * index, behavior: 'smooth' });
        });
        dots.appendChild(dot);
        return dot;
    });

    const count = document.createElement('span');
    count.className = 'gallery-count';
    count.textContent = `1/${photos.length}`;

    // Keep the dots and the counter in step with the scroll position.
    let frame = null;
    track.addEventListener('scroll', () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = null;
            const index = Math.round(track.scrollLeft / track.clientWidth);
            dotEls.forEach((dot, i) => dot.classList.toggle('is-current', i === index));
            count.textContent = `${index + 1}/${photos.length}`;
        });
    });

    enableDragScroll(track);

    gallery.append(track, count, dots);
    return gallery;
}

/*
 * Drag to slide between photos.
 *
 * Touch screens already scroll this natively, but a mouse cannot: there is
 * no scrollbar and nothing to grab. This maps a press-and-drag onto
 * scrollLeft, which keeps the native snapping and the dot syncing rather
 * than reimplementing a carousel.
 *
 * scroll-snap is switched off during the drag, because with it on the
 * browser keeps yanking the track back to the nearest slide mid-gesture.
 */
/*
 * Fallback for posts made before dimensions were stored: measure once the
 * photo loads and resize its box then. It causes a small jump, which is
 * exactly why new posts carry their dimensions.
 */
function measureAndFit(img) {
    img.addEventListener('load', () => {
        if (!img.naturalWidth || !img.naturalHeight) return;
        const ratio = Math.min(MAX_RATIO, Math.max(MIN_RATIO, img.naturalWidth / img.naturalHeight));
        img.style.aspectRatio = String(ratio);
    }, { once: true });
}

function enableDragScroll(track) {
    let dragging = false;
    let startX = 0;
    let startLeft = 0;
    let moved = 0;

    track.addEventListener('pointerdown', (event) => {
        // Let touch keep its native behaviour; this is for mouse and pen.
        if (event.pointerType === 'touch') return;
        dragging = true;
        moved = 0;
        startX = event.clientX;
        startLeft = track.scrollLeft;
        track.style.scrollSnapType = 'none';
        track.classList.add('is-dragging');
        track.setPointerCapture(event.pointerId);
    });

    track.addEventListener('pointermove', (event) => {
        if (!dragging) return;
        const delta = event.clientX - startX;
        moved = Math.max(moved, Math.abs(delta));
        track.scrollLeft = startLeft - delta;
    });

    const end = () => {
        if (!dragging) return;
        dragging = false;
        track.classList.remove('is-dragging');

        // Snap to the nearest slide, then hand control back to CSS.
        const index = Math.round(track.scrollLeft / track.clientWidth);
        track.scrollTo({ left: index * track.clientWidth, behavior: 'smooth' });
        setTimeout(() => { track.style.scrollSnapType = ''; }, 320);
    };
    track.addEventListener('pointerup', end);
    track.addEventListener('pointercancel', end);
    track.addEventListener('pointerleave', end);

    // A drag that ends on an image should not also count as a click.
    track.addEventListener('click', (event) => {
        if (moved > 5) {
            event.preventDefault();
            event.stopPropagation();
        }
    }, true);

    // Images are draggable by default, which hijacks the gesture.
    track.addEventListener('dragstart', (event) => event.preventDefault());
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
