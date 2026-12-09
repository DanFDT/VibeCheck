/*
 * profile.js
 *
 * Entry point for profile.html: one person's posts as a month calendar.
 *
 * The feed only holds the last 24 hours. After that a post lives here, on
 * the day it was made. One post per day (it can hold several photos), so
 * each square of the month is one day's vibe: its photo, edged in its mood
 * colour. Above the calendar, the month's mood mix as a bar.
 *
 * Whose profile comes from the address, profile.html?id=<user id> or
 * profile.html?u=<username>, so a profile can be linked to. The month is in the address too
 * (&month=2026-11), so the back button steps back through the months you
 * looked at. With no id it falls back to your own profile, and if you are
 * signed out as well, it asks you to sign in.
 *
 * Tapping a day opens that post in the same bottom sheet as the feed,
 * which plays its song. Delete is in the sheet, on your own posts only;
 * Row Level Security enforces the same rule on the server.
 */

import { isConfigured, getUser, getProfile, getProfileByUsername, countPosts, countFollows, listPosts, deletePost, setAvatar } from './api.js';
import { renderFollowButton, loadFollowing, isFollowing, FOLLOW_EVENT } from './follows.js';
import { applySession, displayNameOf } from './session-ui.js';
import { renderAvatar } from './account.js';
import { resizeImage } from './resize.js';
import { formatMood, moodName } from './feed.js';
import { createPostSheet } from './sheet.js';
import { initPage, onUserChange } from './page.js';
import { toast } from './toast.js';
import { icon } from './icons.js';
import { resetLikes } from './likes.js';
import { resetComments } from './comments.js';
import { initProfileEditor } from './profile-edit.js';

const head = document.querySelector('[data-profile-head]');
const state = document.querySelector('[data-feed-state]');
const signInPrompt = document.querySelector('[data-profile-signin]');
const monthSection = document.querySelector('[data-month]');
const monthTitle = document.querySelector('[data-month-title]');
const monthCount = document.querySelector('[data-month-count]');
const moodBar = document.querySelector('[data-month-moods]');
const moodLegend = document.querySelector('[data-month-legend]');
const calendar = document.querySelector('[data-calendar]');
const prevButton = document.querySelector('[data-month-prev]');
const nextButton = document.querySelector('[data-month-next]');
const profileTab = document.querySelector('.tabbar [data-my-profile]');

const MOOD_ORDER = ['joyful', 'calm', 'romantic', 'nostalgic', 'melancholy', 'dark', 'tense'];

// Everything about the profile being shown.
const view = {
    userId: null,
    profile: null,
    isMine: false,
    year: 0,
    month: 0,            // 0 to 11, like Date
    loadToken: 0,        // ignore answers to requests that are out of date
};

// Months already fetched, keyed "2026-11", so paging back and forth does
// not ask the server again. Cleared when a post is deleted.
const monthCache = new Map();

// Posts in the month on screen, by day of the month: day -> [posts],
// newest first.
let postsByDay = new Map();

/*
 * Saving the Edit profile dialog: keep the new values, draw the header
 * again, and if the address names you by your old @username, point it at
 * the new one so a reload still finds you.
 */
const editor = initProfileEditor({
    onSaved(saved, fields) {
        view.profile = { ...view.profile, ...saved };
        renderHead(view.postCount);
        paintFollowCounts();
        if (fields.username) {
            const params = new URLSearchParams(window.location.search);
            if (params.has('u')) {
                params.set('u', fields.username);
                history.replaceState(history.state, '', `?${params}`);
            }
        }
        toast('Profile saved');
    },
});

const sheet = createPostSheet({
    dialog: document.querySelector('[data-post-sheet]'),
    onDelete: handleDelete,
});

/* ------------------------------------------------------------------ */
/* dates                                                               */
/* ------------------------------------------------------------------ */

function monthKey(year, month) {
    return `${year}-${String(month + 1).padStart(2, '0')}`;
}

/* "2026-11" -> { year: 2026, month: 10 }, or null if it is not a month. */
function parseMonth(text) {
    const match = /^(\d{4})-(\d{2})$/.exec(text || '');
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]) - 1;
    if (month < 0 || month > 11) return null;
    return { year, month };
}

/* Month arithmetic through Date, which rolls December over into January. */
function addMonths(year, month, delta) {
    const date = new Date(year, month + delta, 1);
    return { year: date.getFullYear(), month: date.getMonth() };
}

function compareMonths(a, b) {
    return (a.year - b.year) * 12 + (a.month - b.month);
}

function thisMonth() {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
}

function joinedMonth() {
    const joined = new Date(view.profile && view.profile.created_at);
    if (Number.isNaN(joined.getTime())) return null;
    return { year: joined.getFullYear(), month: joined.getMonth() };
}

/* ------------------------------------------------------------------ */
/* small helpers                                                       */
/* ------------------------------------------------------------------ */

function setState(text) {
    if (!state) return;
    state.textContent = text || '';
    state.hidden = !text;
}

function joinedText(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return 'Joined ' + date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

function statsText(count, joined) {
    const parts = [];
    if (typeof count === 'number') parts.push(`${count} ${count === 1 ? 'post' : 'posts'}`);
    if (joined) parts.push(joined);
    return parts.join(' · ');
}

function firstPhotoUrl(post) {
    const photos = Array.isArray(post.photos) ? post.photos : [];
    const first = photos[0];
    if (!first) return '';
    return typeof first === 'string' ? first : first.url || '';
}

function svgChevron(direction) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', direction === 'left' ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7');
    svg.appendChild(path);
    return svg;
}

/* ------------------------------------------------------------------ */
/* header                                                              */
/* ------------------------------------------------------------------ */

function renderHead(count) {
    view.postCount = count;
    const profile = view.profile;
    const name = profile.display_name || 'Someone';

    let avatar = renderAvatar(name, profile.id, profile.avatar_url || null);
    if (view.isMine) avatar = renderAvatarPicker(avatar);

    const text = document.createElement('div');
    text.className = 'profile-head__text';

    const title = document.createElement('h1');
    title.className = 'profile-head__name';
    title.textContent = name;

    const stats = document.createElement('p');
    stats.className = 'profile-head__stats';
    stats.dataset.profileStats = '';
    stats.dataset.joined = joinedText(profile.created_at);
    stats.textContent = statsText(count, stats.dataset.joined);

    text.append(title);
    if (profile.username) {
        const handle = document.createElement('p');
        handle.className = 'profile-head__handle';
        handle.textContent = '@' + profile.username;
        text.appendChild(handle);
    }
    if (profile.bio) {
        const bio = document.createElement('p');
        bio.className = 'profile-head__bio';
        bio.textContent = profile.bio;
        text.appendChild(bio);
    }
    text.appendChild(stats);

    // Filled in by loadFollowCounts, which runs alongside.
    const follows = document.createElement('p');
    follows.className = 'profile-head__follows';
    follows.dataset.profileFollows = '';
    text.appendChild(follows);

    if (!view.isMine) {
        const followButton = renderFollowButton(profile.id);
        if (followButton) text.appendChild(followButton);
    }

    if (view.isMine) {
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.className = 'profile-head__edit';
        edit.textContent = 'Edit profile';
        edit.addEventListener('click', () => editor.open(view.profile));

        const compose = document.createElement('a');
        compose.className = 'profile-head__new';
        compose.href = 'compose.html';
        compose.setAttribute('aria-label', 'New post');
        compose.title = 'New post';
        compose.appendChild(icon('plus', 18));

        // Edit and New post side by side, under the counts.
        const actions = document.createElement('div');
        actions.className = 'profile-head__actions';
        actions.append(edit, compose);
        text.appendChild(actions);
    }

    head.replaceChildren(avatar, text);
    head.hidden = false;
    document.title = `${name} - VibeCheck`;
}

/*
 * On your own profile the avatar is a button over a hidden file input:
 * choose a photo and it is cropped square, shrunk to 512px, uploaded,
 * and every copy of your avatar on the page updates (AVATAR_EVENT).
 */
function renderAvatarPicker(avatar) {
    const wrap = document.createElement('label');
    wrap.className = 'avatar-picker';
    wrap.title = 'Change profile picture';

    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.className = 'visually-hidden';
    input.setAttribute('aria-label', 'Change profile picture');

    const badge = document.createElement('span');
    badge.className = 'avatar-picker__badge';
    badge.setAttribute('aria-hidden', 'true');
    badge.textContent = '+';

    input.addEventListener('change', async () => {
        const file = input.files && input.files[0];
        input.value = '';
        if (!file) return;
        if (!file.type.startsWith('image/')) {
            toast('That is not an image. Try a JPG or PNG.', { type: 'error' });
            return;
        }
        wrap.classList.add('is-busy');
        try {
            const { file: small } = await resizeImage(file, { maxEdge: 512, square: true, quality: 0.85 });
            await setAvatar(small);
            toast('Profile picture updated');
        } catch (err) {
            console.error('[vibecheck] avatar upload failed:', err);
            toast(err.message || 'Could not update your picture.', { type: 'error' });
        } finally {
            wrap.classList.remove('is-busy');
        }
    });

    wrap.append(avatar, input, badge);
    return wrap;
}

/* ------------------------------------------------------------------ */
/* followers                                                           */
/* ------------------------------------------------------------------ */

let followCounts = null;   // { followers, following } for the profile on screen

function plural(n, one, many) {
    return `${n} ${n === 1 ? one : many}`;
}

function paintFollowCounts() {
    const line = head.querySelector('[data-profile-follows]');
    if (!line) return;
    line.textContent = followCounts
        ? `${plural(followCounts.followers, 'follower', 'followers')} · ${followCounts.following} following`
        : '';
}

async function loadFollowCounts(userId) {
    followCounts = null;
    try {
        const counts = await countFollows(userId);
        if (view.userId !== userId) return;   // moved on to another profile
        // Remember whether you were in that count, so a tap can move it
        // by exactly one.
        await loadFollowing();
        followCounts = { ...counts, youFollow: isFollowing(userId) };
    } catch (err) {
        // No follows table yet (SQL not run): leave the line empty.
        console.warn('[vibecheck] could not count follows:', err);
    }
    paintFollowCounts();
}

/*
 * Following or unfollowing the person on screen moves their follower
 * count at once, the same moment the button flips, instead of asking the
 * server again.
 */
window.addEventListener(FOLLOW_EVENT, (event) => {
    const { userId } = event.detail || {};
    if (!followCounts || !userId || userId !== view.userId) return;
    const now = isFollowing(userId);
    if (now === followCounts.youFollow) return;
    followCounts.followers += now ? 1 : -1;
    followCounts.youFollow = now;
    paintFollowCounts();
});

async function refreshCount() {
    const stats = head.querySelector('[data-profile-stats]');
    if (!stats) return;
    try {
        const count = await countPosts(view.userId);
        view.postCount = count;
        stats.textContent = statsText(count, stats.dataset.joined);
    } catch (err) {
        console.warn('[vibecheck] could not count posts:', err);
    }
}

/* ------------------------------------------------------------------ */
/* the month                                                           */
/* ------------------------------------------------------------------ */

async function fetchMonth(year, month) {
    const key = monthKey(year, month);
    if (monthCache.has(key)) return monthCache.get(key);

    // Local midnight on the 1st, to local midnight on the 1st of the next
    // month, sent as UTC instants. A month has at most 31 posts at one a
    // day; the limit leaves room for days posted before that rule.
    const start = new Date(year, month, 1);
    const end = new Date(year, month + 1, 1);
    const rows = await listPosts({
        userId: view.userId,
        after: start.toISOString(),
        before: end.toISOString(),
        limit: 100,
    });
    monthCache.set(key, rows);
    return rows;
}

/*
 * The mood mix: count each mood with a Map, then turn the counts into
 * bar segments and a legend, biggest first.
 */
function renderMoodSummary(rows) {
    const counts = new Map();
    for (const post of rows) counts.set(post.mood, (counts.get(post.mood) || 0) + 1);

    const ranked = [...counts.entries()].sort(
        (a, b) => b[1] - a[1] || MOOD_ORDER.indexOf(a[0]) - MOOD_ORDER.indexOf(b[0])
    );
    const total = rows.length;

    const segments = ranked.map(([mood, count]) => {
        const segment = document.createElement('span');
        segment.className = 'month__segment';
        segment.style.setProperty('--mood', `var(--mood-${mood})`);
        segment.style.flexGrow = String(count);
        return segment;
    });
    moodBar.replaceChildren(...segments);
    moodBar.hidden = total === 0;

    const items = ranked.map(([mood, count]) => {
        const item = document.createElement('li');
        item.style.setProperty('--mood', `var(--mood-${mood})`);

        const dot = document.createElement('span');
        dot.className = 'month__dot';
        dot.setAttribute('aria-hidden', 'true');

        const label = document.createElement('span');
        label.textContent = `${formatMood(mood)} ${Math.round((count / total) * 100)}%`;

        item.append(dot, label);
        return item;
    });
    moodLegend.replaceChildren(...items);
    moodLegend.hidden = total === 0;
}

function renderCalendar(year, month) {
    const today = new Date();
    const isThisMonth = today.getFullYear() === year && today.getMonth() === month;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const offset = new Date(year, month, 1).getDay();      // 0 = Sunday

    const cells = [];

    // Blank squares before the 1st, so it lands under the right weekday.
    for (let i = 0; i < offset; i += 1) {
        const blank = document.createElement('li');
        blank.className = 'day day--blank';
        blank.setAttribute('aria-hidden', 'true');
        cells.push(blank);
    }

    for (let day = 1; day <= daysInMonth; day += 1) {
        const cell = document.createElement('li');
        cell.className = 'day';
        const date = new Date(year, month, day);
        const dateText = date.toLocaleDateString(undefined, { month: 'long', day: 'numeric' });

        if (isThisMonth && day === today.getDate()) cell.classList.add('is-today');
        if (date > today) cell.classList.add('is-future');

        const number = document.createElement('span');
        number.className = 'day__number';
        number.textContent = String(day);

        const posts = postsByDay.get(day);
        if (posts) {
            // The square shows the day's latest post; a small number says
            // how many more are behind it.
            const post = posts[0];
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'day__open';
            button.dataset.day = String(day);
            button.style.setProperty('--mood', `var(--mood-${post.mood})`);
            button.setAttribute('aria-label', posts.length > 1
                ? `${dateText}, ${posts.length} posts. Open them`
                : `${dateText}, ${moodName(post)}. Open post`);

            const url = firstPhotoUrl(post);
            if (url) {
                const img = document.createElement('img');
                img.className = 'day__photo';
                img.src = url;
                img.alt = '';
                img.loading = 'lazy';
                img.decoding = 'async';
                button.appendChild(img);
            }
            number.setAttribute('aria-hidden', 'true');
            button.appendChild(number);
            if (posts.length > 1) {
                const many = document.createElement('span');
                many.className = 'day__count';
                many.setAttribute('aria-hidden', 'true');
                many.textContent = String(posts.length);
                button.appendChild(many);
            }
            cell.classList.add('day--posted');
            cell.appendChild(button);
        } else {
            number.setAttribute('aria-label', dateText);
            cell.appendChild(number);
        }
        cells.push(cell);
    }

    calendar.replaceChildren(...cells);
}

function updateMonthNav() {
    const shown = { year: view.year, month: view.month };
    const now = thisMonth();
    const joined = joinedMonth();

    const label = new Date(view.year, view.month, 1)
        .toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    monthTitle.textContent = label;

    nextButton.disabled = compareMonths(shown, now) >= 0;
    prevButton.disabled = Boolean(joined) && compareMonths(shown, joined) <= 0;
}

async function showMonth() {
    const token = ++view.loadToken;
    const { year, month } = view;

    updateMonthNav();
    monthSection.hidden = false;
    monthSection.setAttribute('aria-busy', 'true');

    let rows;
    try {
        rows = await fetchMonth(year, month);
    } catch (err) {
        if (token !== view.loadToken) return;
        console.error('[vibecheck] could not load month:', err);
        monthCount.textContent = 'Could not load this month. ' + (err.message || '');
        monthSection.removeAttribute('aria-busy');
        return;
    }
    // A newer month was asked for while this one loaded: drop this one.
    if (token !== view.loadToken) return;

    // Rows come newest first, so each day's list is newest first too.
    postsByDay = new Map();
    for (const post of rows) {
        const day = new Date(post.created_at).getDate();
        if (!postsByDay.has(day)) postsByDay.set(day, []);
        postsByDay.get(day).push(post);
    }

    const monthName = new Date(year, month, 1).toLocaleDateString(undefined, { month: 'long' });
    const total = rows.length;
    monthCount.textContent = total === 0
        ? `No posts in ${monthName}.`
        : `${total} ${total === 1 ? 'post' : 'posts'} in ${monthName}`;

    const paint = () => {
        renderMoodSummary(rows);
        renderCalendar(year, month);
    };
    // Cross-fade one month into the next where the browser supports view
    // transitions and the person has not asked for reduced motion.
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (document.startViewTransition && !calm && calendar.children.length > 0) {
        document.startViewTransition(paint);
    } else {
        paint();
    }
    monthSection.removeAttribute('aria-busy');
}

/* Move by whole months, and record it in the address for the back button. */
function goToMonth(target, { push = true } = {}) {
    view.year = target.year;
    view.month = target.month;
    if (push) {
        const params = new URLSearchParams(window.location.search);
        params.set('id', view.userId);
        params.set('month', monthKey(view.year, view.month));
        history.pushState({ month: monthKey(view.year, view.month) }, '', `?${params}`);
    }
    showMonth();
}

function step(delta) {
    const target = addMonths(view.year, view.month, delta);
    const now = thisMonth();
    const joined = joinedMonth();
    if (compareMonths(target, now) > 0) return;
    if (joined && compareMonths(target, joined) < 0) return;
    goToMonth(target);
}

/* ------------------------------------------------------------------ */
/* delete, from the sheet                                              */
/* ------------------------------------------------------------------ */

async function handleDelete(post) {
    const ok = window.confirm('Delete this post? This cannot be undone.');
    if (!ok) return false;
    try {
        await deletePost(post.id);
    } catch (err) {
        console.error('[vibecheck] delete failed:', err);
        toast('Could not delete that post. ' + (err.message || ''), { type: 'error' });
        return false;
    }
    monthCache.clear();
    refreshCount();
    showMonth();
    toast('Post deleted');
    return true;
}

/* ------------------------------------------------------------------ */
/* loading a profile                                                   */
/* ------------------------------------------------------------------ */

async function load() {
    const params = new URLSearchParams(window.location.search);
    const me = getUser();
    let userId = params.get('id') || (me ? me.id : null);

    // A link by @username: look the person up first, then carry on by id.
    const username = params.get('u');
    if (username && !params.get('id')) {
        setState('Loading profile...');
        try {
            const found = await getProfileByUsername(username);
            userId = found ? found.id : '00000000-0000-0000-0000-000000000000';
        } catch (err) {
            console.error('[vibecheck] could not find that username:', err);
            setState('Could not load this profile. ' + (err.message || ''));
            return;
        }
    }

    sheet.reset();
    monthCache.clear();
    view.userId = userId;
    view.isMine = Boolean(me && userId === me.id);

    if (profileTab) {
        if (view.isMine) profileTab.setAttribute('aria-current', 'page');
        else profileTab.removeAttribute('aria-current');
    }

    if (!userId) {
        head.hidden = true;
        monthSection.hidden = true;
        setState('');
        signInPrompt.hidden = false;
        return;
    }
    signInPrompt.hidden = true;
    setState('Loading profile...');

    let profile;
    let count = null;
    try {
        // Both at once: neither needs the other's answer.
        [profile, count] = await Promise.all([getProfile(userId), countPosts(userId)]);
    } catch (err) {
        console.error('[vibecheck] could not load profile:', err);
        setState('Could not load this profile. ' + (err.message || ''));
        return;
    }

    if (!profile) {
        if (view.isMine) {
            // Your own row can lag a moment behind sign up.
            profile = { id: userId, display_name: displayNameOf(me), created_at: me.created_at };
        } else {
            head.hidden = true;
            monthSection.hidden = true;
            setState('There is no one here. The link may be wrong, or the account was removed.');
            return;
        }
    }

    view.profile = profile;
    setState('');
    renderHead(count);
    loadFollowCounts(userId);

    // The month from the address if there is a valid one, else this month.
    const asked = parseMonth(params.get('month'));
    const start = asked && compareMonths(asked, thisMonth()) <= 0 ? asked : thisMonth();
    goToMonth(start, { push: false });
}

/* ------------------------------------------------------------------ */
/* events                                                              */
/* ------------------------------------------------------------------ */

prevButton.replaceChildren(svgChevron('left'));
nextButton.replaceChildren(svgChevron('right'));
prevButton.addEventListener('click', () => step(-1));
nextButton.addEventListener('click', () => step(1));

// One listener for every day in the calendar (event delegation).
calendar.addEventListener('click', (event) => {
    const button = event.target.closest('[data-day]');
    if (!button) return;
    const posts = postsByDay.get(Number(button.dataset.day));
    if (!posts) return;
    const date = new Date(view.year, view.month, Number(button.dataset.day));
    const label = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    sheet.openPosts(posts, { label });
});

// Arrow keys page through months, unless a dialog is open or you are
// typing somewhere.
document.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (document.querySelector('dialog[open]')) return;
    if (event.target.closest('input, textarea, select, [contenteditable]')) return;
    if (monthSection.hidden || !view.userId) return;
    step(event.key === 'ArrowLeft' ? -1 : 1);
});

// Back and forward step through the months in the address.
window.addEventListener('popstate', () => {
    const asked = parseMonth(new URLSearchParams(window.location.search).get('month'));
    if (asked && view.profile) goToMonth(asked, { push: false });
});

initPage();

if (!isConfigured()) {
    setState('The backend is not connected yet. Add the project URL and key to js/config.js.');
} else {
    load();
}

// Signing in or out changes whether this is your profile and which posts
// can be deleted, so build it again.
onUserChange(() => {
    applySession();
    // Which hearts are filled depends on who is signed in.
    resetLikes();
    resetComments();
    if (isConfigured()) load();
});
