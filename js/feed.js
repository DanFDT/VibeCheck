// Renders a list of posts

import { listPosts, deletePost, getUser } from './api.js';
import { displayNameOf } from './session-ui.js';
import { renderAvatar } from './account.js';
import { registerPost, forgetPost, resetPlayer, canPlay, isSilent } from './player.js';
import { renderSongCard } from './song-card.js';
import { icon } from './icons.js';
import { toast } from './toast.js';
import { renderLikeButton } from './likes.js';
import { renderComments, renderCommentCount, renderCommentPreview } from './comments.js';
import { copyPostLink } from './share.js';
import { renderFollowButton } from './follows.js';
import { renderPostMenu } from './post-menu.js';
import { profileUrl } from './posters.js';

const PAGE_SIZE = 10;

// userIds, when given, is a function returning whose posts to show (the Following tab)
export function createFeed({ list, columns, state, more, userId = null, userIds = null, emptyText, onPosts, windowHours = null }) {
    let oldest = null;

    // With windowHours set, only posts newer than that count
    let windowStart = null;
    let done = false;
    let busy = false;
    const seen = new Set();

    // Insertion order is newest first, so this doubles as the feed order
    const loaded = new Map();   // post id -> { post, el }

    const grid = Array.isArray(columns) && columns.length > 0;
    const targets = grid ? columns : [list];

    // Masonry without a library: each card goes into whichever column is currently shortest
    function shortestColumn() {
        return targets.reduce((best, col) => (col.offsetHeight < best.offsetHeight ? col : best));
    }

    function notify() {
        if (onPosts) onPosts([...loaded.values()].map((item) => item.post));
    }

    function emptyMessage() {
        const text = typeof emptyText === 'function' ? emptyText() : emptyText;
        return text || 'No posts yet.';
    }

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
            const ids = userIds ? userIds() : null;
            const rows = await listPosts({ limit: PAGE_SIZE, before: oldest, after: windowStart, userId, userIds: ids });

            if (rows.length < PAGE_SIZE) done = true;
            if (rows.length > 0) oldest = rows[rows.length - 1].created_at;

            let index = 0;
            for (const post of rows) {
                // Guard against a post arriving twice if timestamps collide
                if (seen.has(post.id)) continue;
                seen.add(post.id);

                const el = grid
                    ? renderGridCard(post)
                    : renderPost(post, { onDelete: (p) => handleDelete(p) });
                // Position within this page, for the stagger-in animation
                el.style.setProperty('--i', String(index++));
                shortestColumn().appendChild(el);
                loaded.set(post.id, { post, el });
            }
            notify();

            if (seen.size === 0) {
                setState(emptyMessage());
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

    // Resolves true when the post is gone, false if cancelled or failed
    async function handleDelete(post) {
        const ok = window.confirm('Delete this post? This cannot be undone.');
        if (!ok) return false;
        try {
            await deletePost(post.id);
            const item = loaded.get(post.id);
            if (item) {
                forgetPost(item.el);
                item.el.remove();
            }
            seen.delete(post.id);
            loaded.delete(post.id);
            if (seen.size === 0) setState(emptyMessage());
            notify();
            toast('Post deleted');
            return true;
        } catch (err) {
            console.error('[vibecheck] delete failed:', err);
            toast('Could not delete that post. ' + (err.message || ''), { type: 'error' });
            return false;
        }
    }

    if (more) more.addEventListener('click', loadMore);

    return {
        start() {
            windowStart = windowHours
                ? new Date(Date.now() - windowHours * 60 * 60 * 1000).toISOString()
                : null;
            setState('Loading posts...');
            return loadMore();
        },
        reset() {
            resetPlayer();
            for (const col of targets) col.replaceChildren();
            seen.clear();
            loaded.clear();
            oldest = null;
            done = false;
            notify();
            return this.start();
        },
        // Unhook from the shared Load more button before replacing this feed
        destroy() {
            if (more) more.removeEventListener('click', loadMore);
            done = true;
        },
        loadMore,
        deletePost: handleDelete,
        getPost(id) {
            const item = loaded.get(id);
            return item ? item.post : null;
        },
        get done() { return done; },
    };
}

// The small card in the grid
// The mute switch shows what you hear right now
export function paintSoundButton(button) {
    const silent = isSilent();
    // Only redraw on a real change
    if (button.dataset.silent === String(silent)) return;
    button.dataset.silent = String(silent);
    button.replaceChildren(icon(silent ? 'muted' : 'volume', 14));
    button.setAttribute('aria-label', silent ? 'Turn sound on' : 'Mute');
    button.setAttribute('aria-pressed', String(silent));
}

// A song line too long for its card slides along to show the rest: still for 5 seconds
const MARQUEE_WAIT = 5000;      // ms still at the start of each round
const MARQUEE_HOLD = 1200;      // ms still at the end, so it can be read
const MARQUEE_BACK = 600;       // ms to slide back to the start
const MARQUEE_SPEED = 35;       // px per second while sliding
const calmMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const marquees = new WeakMap(); // the button -> { distance, animation }

const lineSizes = 'ResizeObserver' in window
    ? new ResizeObserver((entries) => {
        for (const entry of entries) fitMarquee(entry.target);
    })
    : null;

function watchMarquee(box) {
    if (lineSizes) lineSizes.observe(box);
}

function fitMarquee(box) {
    const old = marquees.get(box);
    // A card that left the page (the feed reloaded): stop watching it
    if (!box.isConnected) {
        if (old) old.animation.cancel();
        marquees.delete(box);
        lineSizes.unobserve(box);
        return;
    }

    const line = box.firstElementChild;
    const distance = Math.ceil(line.offsetWidth - box.clientWidth);
    if (old && old.distance === distance) return;
    if (old) old.animation.cancel();
    marquees.delete(box);

    // Fits (or nearly), or motion is unwelcome: leave it still
    if (distance <= 2 || calmMotion.matches || !line.animate) return;

    const slide = (distance / MARQUEE_SPEED) * 1000;
    const total = MARQUEE_WAIT + slide + MARQUEE_HOLD + MARQUEE_BACK;
    const at = (ms) => ms / total;
    const start = 'translateX(0)';
    const end = `translateX(${-distance}px)`;
    const animation = line.animate([
        { transform: start, offset: 0 },
        { transform: start, offset: at(MARQUEE_WAIT), easing: 'ease-in-out' },
        { transform: end, offset: at(MARQUEE_WAIT + slide) },
        { transform: end, offset: at(MARQUEE_WAIT + slide + MARQUEE_HOLD), easing: 'ease-in-out' },
        { transform: start, offset: 1 },
    ], { duration: total, iterations: Infinity });
    marquees.set(box, { distance, animation });
}

// A feed card, top to bottom
export function renderGridCard(post) {
    const photos = normalisePhotos(post);
    const song = post.song || {};
    const title = song.title || 'Untitled';
    const author = post.profiles ? post.profiles.display_name : 'Someone';

    const tile = document.createElement('li');
    tile.className = `tile tile--${post.mood}`;
    tile.dataset.postId = post.id;
    tile.dataset.userId = post.user_id;
    tile.dataset.songTitle = title;

    // song, on top
    const top = document.createElement('div');
    top.className = 'tile__song';

    const note = icon('note', 14);
    note.classList.add('tile__note');

    // The song title is the card's one button: its ::after stretches over the whole card
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'tile__open';
    open.dataset.tileOpen = '';
    open.setAttribute('aria-label', `${title}, posted by ${author}. Open post`);
    // Title and artist on one line, which slides along when it is too long for the card
    const line = document.createElement('span');
    line.className = 'tile__line';
    const songTitle = document.createElement('span');
    songTitle.className = 'tile__title';
    songTitle.textContent = title;
    line.appendChild(songTitle);
    if (song.artist) {
        const artist = document.createElement('span');
        artist.className = 'tile__artist';
        artist.textContent = song.artist;
        line.append(' ', artist);
    }
    open.appendChild(line);
    top.append(note, open);
    watchMarquee(open);

    // photo
    const media = document.createElement('div');
    media.className = 'tile__media';

    const img = document.createElement('img');
    img.className = 'tile__photo';
    img.src = photos[0] ? photos[0].url : '';
    img.alt = post.caption ? post.caption : 'A posted photo';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.style.aspectRatio = String(postRatio(photos));
    if (!photos[0] || !photos[0].w) measureAndFit(img);
    media.appendChild(img);

    if (photos.length > 1) {
        const count = document.createElement('span');
        count.className = 'tile__count';
        count.textContent = `1/${photos.length}`;
        count.setAttribute('aria-label', `${photos.length} photos`);
        media.appendChild(count);
    }

    // The song plays on its own while this card fills the screen
    if (canPlay(song)) {
        const sound = document.createElement('button');
        sound.type = 'button';
        sound.className = 'tile__sound';
        sound.dataset.tileSound = '';
        paintSoundButton(sound);

        const progress = document.createElement('span');
        progress.className = 'tile__progress';
        progress.setAttribute('aria-hidden', 'true');
        progress.appendChild(document.createElement('span'));

        const embed = document.createElement('div');
        embed.className = 'song-embed';
        const slot = document.createElement('div');
        embed.appendChild(slot);

        top.appendChild(sound);
        // Along the top edge of the photo, so right under the song strip
        media.append(progress, embed);

        registerPost(tile, slot, song, (state, detail) => {
            tile.classList.toggle('is-current', state === 'playing' || state === 'loading');
            if (detail && detail.duration > 0) {
                const fraction = Math.min(1, Math.max(0, detail.position / detail.duration));
                tile.style.setProperty('--progress', String(fraction));
            }
        });
    }

    // name and caption, then mood, time and likes
    const body = document.createElement('div');
    body.className = 'tile__body';

    const words = document.createElement('p');
    words.className = 'tile__caption';
    const who = document.createElement('span');
    who.className = 'tile__who';
    who.textContent = author;
    words.appendChild(who);
    if (post.caption) words.append(' ', post.caption);

    const meta = document.createElement('span');
    meta.className = 'tile__meta';

    const dot = document.createElement('span');
    dot.className = 'tile__dot';
    dot.setAttribute('aria-hidden', 'true');

    const mood = document.createElement('span');
    mood.className = 'tile__mood';
    mood.textContent = moodName(post);

    const when = document.createElement('time');
    when.className = 'tile__time';
    when.dateTime = post.created_at;
    when.textContent = shortTimeAgo(post.created_at);
    when.title = new Date(post.created_at).toLocaleString();

    meta.append(dot, mood, when);

    // Mood and time on the left, likes on the right
    const foot = document.createElement('div');
    foot.className = 'tile__foot';
    const counts = document.createElement('div');
    counts.className = 'tile__counts';
    counts.append(renderCommentCount(post.id), renderLikeButton(post.id, { size: 16 }));
    foot.append(meta, counts);

    // The newest comments, under the caption, when there are any
    body.append(words, renderCommentPreview(post.id), foot);
    tile.append(top, media, body);
    return tile;
}

export function renderPost(post, { onDelete, onPlayState } = {}) {
    const card = document.createElement('li');
    card.className = 'post-card';
    card.dataset.postId = post.id;

    const photos = normalisePhotos(post);
    const gallery = renderGallery(photos, post.caption);

    const body = document.createElement('div');
    body.className = 'post-body';

    // who and when
    const meta = document.createElement('div');
    meta.className = 'post-meta';

    const authorName = post.profiles ? post.profiles.display_name : 'Someone';
    // The picture and the name both lead to the author's profile
    const avatar = document.createElement('a');
    avatar.className = 'avatar-link';
    avatar.href = profileUrl(post.user_id);
    avatar.tabIndex = -1;
    avatar.setAttribute('aria-hidden', 'true');
    avatar.appendChild(renderAvatar(authorName, post.user_id, post.profiles ? post.profiles.avatar_url : null));

    const who = document.createElement('a');
    who.className = 'post-author';
    who.href = profileUrl(post.user_id);
    who.textContent = authorName;

    const when = document.createElement('time');
    when.className = 'post-time caption';
    when.dateTime = post.created_at;
    when.textContent = timeAgo(post.created_at);
    when.title = new Date(post.created_at).toLocaleString();

    const mood = document.createElement('span');
    mood.className = `mood-chip mood-chip--${post.mood}`;
    mood.textContent = moodName(post);
    // A long typed mood can be cut short in the row; the full words on hover
    if (post.mood_label) mood.title = post.mood_label;

    // Name with the time under it
    const whoBox = document.createElement('div');
    whoBox.className = 'post-who';
    whoBox.append(who, when);

    meta.append(avatar, whoBox, mood);

    // Follow the author right from their post; nothing on your own
    const followButton = renderFollowButton(post.user_id);
    if (followButton) {
        followButton.classList.add('follow-button--small');
        meta.appendChild(followButton);
    }

    // like and comment, under the photo
    const comments = renderComments(post);
    const actions = document.createElement('div');
    actions.className = 'post-actions';
    actions.append(renderLikeButton(post.id, { size: 22 }), comments.button);
    body.appendChild(actions);

    // caption
    if (post.caption) {
        const caption = document.createElement('p');
        caption.className = 'post-caption';
        caption.textContent = post.caption;
        body.appendChild(caption);
    }

    // song
    const song = post.song || {};
    const songBox = renderSongCard(song, post.mood, { card });
    body.appendChild(songBox);

    // comments, there as soon as the post opens
    body.appendChild(comments.panel);


    // the three dots, at the end of the top row --- Copy link for everyone
    const menuItems = [{ label: 'Copy link', icon: 'link', run: () => copyPostLink(post) }];
    const me = getUser();
    if (me && me.id === post.user_id && onDelete) {
        menuItems.push({ label: 'Delete', icon: 'trash', danger: true, run: () => onDelete(post, card) });
    }
    meta.appendChild(renderPostMenu(menuItems));

    // who -> photo -> caption and song
    card.append(meta, gallery, body);
    // The box to write a comment, last
    card.appendChild(comments.box);

    // Hand the card to the scroll-driven player
    if (canPlay(song)) {
        const onState = onPlayState
            ? (state, detail) => { songBox.setPlayState(state, detail); onPlayState(state, detail); }
            : songBox.setPlayState;
        // An opened post has its own play button and no mute switch
        registerPost(card, songBox.embedHost, song, onState, { follow: false, ignoreMute: true });
    }

    return card;
}

// Instagram allows a post to be anywhere from 4:5 upright to 1.91:1 wide
const MIN_RATIO = 4 / 5;        // upright limit
const MAX_RATIO = 1.91;         // wide limit
const DEFAULT_RATIO = 4 / 5;

// Posts store photos as a JSON array
// Posts made before photo sizes were saved have photos with no w and h
const measured = new Map();   // photo url -> { w, h }

function measureUrl(url) {
    if (measured.has(url)) return measured.get(url);
    const job = new Promise((resolve) => {
        const probe = new Image();
        const done = (size) => { clearTimeout(timer); resolve(size); };
        const timer = setTimeout(() => done({ w: 0, h: 0 }), 4000);
        probe.onload = () => done({ w: probe.naturalWidth, h: probe.naturalHeight });
        probe.onerror = () => done({ w: 0, h: 0 });
        probe.src = url;
    });
    measured.set(url, job);
    return job;
}

export async function withPhotoSizes(post) {
    const photos = normalisePhotos(post);
    if (photos.every((photo) => photo.w)) return post;
    const sizes = await Promise.all(photos.map((photo) => (photo.w ? photo : measureUrl(photo.url))));
    return {
        ...post,
        photos: photos.map((photo, i) => ({ url: photo.url, w: sizes[i].w, h: sizes[i].h })),
    };
}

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

// The shape of the post, taken from its first photo and clamped
function postRatio(photos) {
    const first = photos[0];
    if (!first || !first.w || !first.h) return DEFAULT_RATIO;
    return Math.min(MAX_RATIO, Math.max(MIN_RATIO, first.w / first.h));
}

// One photo renders as a plain image
export function renderGallery(photos, caption) {
    const alt = caption ? caption : 'A posted photo';
    const ratio = postRatio(photos);

    if (photos.length <= 1) {
        const img = document.createElement('img');
        img.className = 'post-photo';
        img.src = photos[0] ? photos[0].url : '';
        img.alt = alt;
        img.loading = 'lazy';
        img.style.aspectRatio = String(ratio);
        // A single photo fills its own shape exactly
        img.style.objectFit = 'cover';
        if (!photos[0] || !photos[0].w) measureAndFit(img);
        return img;
    }

    const gallery = document.createElement('div');
    gallery.className = 'gallery';

    const track = document.createElement('div');
    track.className = 'gallery-track';

    track.style.aspectRatio = String(ratio);

    // Legacy posts stored bare URLs with no dimensions
    const needsMeasuring = !photos[0] || !photos[0].w;

    photos.forEach((photo, index) => {
        const img = document.createElement('img');
        img.className = 'post-photo gallery-slide';
        img.src = photo.url;
        img.alt = `${alt} (${index + 1} of ${photos.length})`;
        img.loading = index === 0 ? 'eager' : 'lazy';
        // The first photo set the shape, so it fills it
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

    // Keep the dots and the counter in step with the scroll position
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

// Drag to slide between photos
// Fallback for posts made before dimensions were stored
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
        // Let touch keep its native behaviour; this is for mouse and pen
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

        // Snap to the nearest slide, then hand control back to CSS
        const index = Math.round(track.scrollLeft / track.clientWidth);
        track.scrollTo({ left: index * track.clientWidth, behavior: 'smooth' });
        setTimeout(() => { track.style.scrollSnapType = ''; }, 320);
    };
    track.addEventListener('pointerup', end);
    track.addEventListener('pointercancel', end);
    track.addEventListener('pointerleave', end);

    // A drag that ends on an image should not also count as a click
    track.addEventListener('click', (event) => {
        if (moved > 5) {
            event.preventDefault();
            event.stopPropagation();
        }
    }, true);

    // Images are draggable by default, which hijacks the gesture
    track.addEventListener('dragstart', (event) => event.preventDefault());
}

// Short relative time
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

// The compact form the grid has room for: "now", "5m", "3h", "2d", "4w"
export function shortTimeAgo(iso) {
    const then = new Date(iso).getTime();
    if (Number.isNaN(then)) return '';

    const minutes = Math.floor(Math.max(0, Date.now() - then) / 60000);
    if (minutes < 1) return 'now';
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d`;
    if (days < 365) return `${Math.floor(days / 7)}w`;
    return `${Math.floor(days / 365)}y`;
}

// What a post calls its mood: the words its author typed, if they typed any
export function moodName(post) {
    return post.mood_label || formatMood(post.mood);
}

export function formatMood(key) {
    const names = {
        calm: 'Calm',
        joyful: 'Joyful',
        tense: 'Tense',
        melancholy: 'Sad',
        dark: 'Dark',
        romantic: 'Romantic',
        nostalgic: 'Nostalgic',
    };
    return names[key] || key;
}

export { displayNameOf };
