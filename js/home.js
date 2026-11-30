/*
 * home.js
 *
 * Entry point for index.html.
 *
 * The feed loads for everyone, signed in or not: the select policy on posts
 * allows anonymous reads, so a visitor can browse before deciding to join.
 * Signing in is what unlocks posting, not reading.
 *
 * Posts show as one column of cards, with everyone who posted as a rail
 * of faces down the left. Tapping one opens the
 * whole post in a bottom sheet, which also plays its song.
 *
 * The feed is today's vibe: only the last 24 hours (FEED_WINDOW_HOURS in
 * config.js). A post drops off the feed a day after it went up and lives
 * on in its author's calendar. With the window switched off, the feed
 * keeps every post, newest first.
 */

import { isConfigured, getPost, countPostsSince, getProfile } from './api.js';
import { FEED_WINDOW_HOURS } from './config.js';
import { applySession } from './session-ui.js';
import { createFeed } from './feed.js';
import { createPostSheet } from './sheet.js';
import { renderPosters, profileUrl } from './posters.js';
import { renderVibe } from './today.js';
import { initPage, wireGrid, autoLoadMore, onUserChange } from './page.js';
import { loadLikes, resetLikes } from './likes.js';
import { toast } from './toast.js';

const grid = document.querySelector('[data-feed-grid]');
const columns = [...document.querySelectorAll('[data-feed-column]')];
const state = document.querySelector('[data-feed-state]');
const more = document.querySelector('[data-feed-more]');
const posters = document.querySelector('[data-posters]');
const vibeCard = document.querySelector('[data-vibe]');
const newPill = document.querySelector('[data-new-posts]');
const filterBar = document.querySelector('[data-feed-filter]');

// Whose posts the feed shows: one person's id, or null for everyone. Kept
// in the address as ?user=<id>, so back, forward and reload all keep it.
let filterUser = new URLSearchParams(window.location.search).get('user');

let feed = null;
let sheet = null;

// The line above the feed says how long posts stay, or nothing when they
// stay for good.
const windowLine = document.querySelector('[data-feed-window]');
if (windowLine) {
    if (FEED_WINDOW_HOURS) {
        windowLine.textContent = `Today's vibes. Posts stay here for ${FEED_WINDOW_HOURS} hours, then live on in each person's calendar.`;
    } else {
        windowLine.hidden = true;
    }
}

function startFeed() {
    if (!grid || feed) return;
    feed = createFeed({
        columns,
        state,
        more,
        windowHours: FEED_WINDOW_HOURS,
        emptyText: FEED_WINDOW_HOURS
            ? `Nobody has posted in the last ${FEED_WINDOW_HOURS} hours. Be the first today.`
            : 'Nobody has posted yet. Be the first.',
        onPosts: (posts) => {
            renderPosters(posters, posts);
            if (posts[0]) newestSeen = posts[0].created_at;
            markRail();
            applyFilter();
            loadLikes(posts.map((post) => post.id));
        },
    });
    sheet = createPostSheet({
        dialog: document.querySelector('[data-post-sheet]'),
        onDelete: (post) => feed.deletePost(post),
    });
    wireGrid(grid, { feed, sheet });
    autoLoadMore(more, feed);
    feed.start();
    openLinkedPost();

    // Opened already filtered (a reload, or a ?user= link).
    if (filterUser) showFilterBar();
}

/* ---- tap a face: just their posts ---- */

/*
 * Filtering happens right here in the page, not on the server. The feed
 * already holds these posts, so hiding everyone else's cards is instant:
 * nothing is fetched again, rebuilt, or re-downloaded, and a song that is
 * playing keeps its place. If the person has older posts further down,
 * the feed's own load-more pulls them in as usual, because hiding cards
 * brings the end of the feed into view.
 */
function applyFilter() {
    if (!grid) return;
    for (const tile of grid.querySelectorAll('.tile')) {
        tile.hidden = Boolean(filterUser) && tile.dataset.userId !== filterUser;
    }
}

/* Pick out the face being filtered to, and fade the rest. */
function markRail() {
    if (!posters) return;
    posters.classList.toggle('is-filtering', Boolean(filterUser));
    for (const face of posters.querySelectorAll('.poster')) {
        const on = face.dataset.userId === filterUser;
        face.classList.toggle('is-active', on);
        face.setAttribute('aria-pressed', String(on));
    }
}

async function showFilterBar() {
    if (!filterBar) return;
    filterBar.hidden = !filterUser;
    if (!filterUser) return;

    const id = filterUser;
    filterBar.querySelector('[data-filter-profile]').href = profileUrl(id);
    const nameEl = filterBar.querySelector('[data-filter-name]');

    // The name is usually right there on the face; otherwise ask for it.
    const face = posters && posters.querySelector(`.poster[data-user-id="${CSS.escape(id)}"] .poster__name`);
    let name = face ? face.textContent : '';
    if (!name) {
        nameEl.textContent = '';
        try {
            const profile = await getProfile(id);
            name = profile ? profile.display_name : 'Someone';
        } catch (err) {
            name = 'Someone';
        }
        if (filterUser !== id) return;   // changed again meanwhile
    }
    nameEl.textContent = `${name}'s posts`;
}

function setFilter(id, { push = true } = {}) {
    filterUser = id || null;

    if (push) {
        const url = new URL(window.location.href);
        if (filterUser) url.searchParams.set('user', filterUser);
        else url.searchParams.delete('user');
        history.pushState(null, '', url);
    }

    markRail();
    showFilterBar();
    applyFilter();

    // Back to the top of the feed, at once; a smooth scroll over a list
    // that just changed height is what feels laggy.
    if (grid && grid.getBoundingClientRect().top < 0) window.scrollTo(0, 0);
}

if (posters) {
    // One listener for every face. A plain click filters; a click with a
    // modifier (new tab, new window) is left to the link, which goes to the
    // profile.
    posters.addEventListener('click', (event) => {
        const face = event.target.closest('.poster');
        if (!face || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        const id = face.dataset.userId;
        setFilter(id === filterUser ? null : id);   // the same face again: everyone
    });
}

if (filterBar) {
    filterBar.querySelector('[data-filter-clear]').addEventListener('click', () => setFilter(null));
}

// Back and forward move between filtered and unfiltered.
window.addEventListener('popstate', () => {
    const id = new URLSearchParams(window.location.search).get('user');
    if (id !== filterUser) setFilter(id, { push: false });
});

/* ---- a shared link: ?post=<id> opens that post over the feed ---- */

async function openLinkedPost() {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('post');
    if (!id) return;

    let post = null;
    try {
        post = await getPost(id);
    } catch (err) {
        console.warn('[vibecheck] could not load the shared post:', err);
    }
    if (!post) {
        toast('That post is no longer here.', { type: 'error' });
        forgetLinkedPost();
        return;
    }
    sheet.open(post);

    // Closing it leaves a plain feed address, so a reload does not reopen it.
    document.querySelector('[data-post-sheet]').addEventListener('close', forgetLinkedPost, { once: true });
}

function forgetLinkedPost() {
    const url = new URL(window.location.href);
    url.searchParams.delete('post');
    history.replaceState(null, '', url);
}

/*
 * ---- "2 new posts" ----
 *
 * About once a minute, ask how many posts are newer than the newest one
 * on screen. Only the count comes back, no posts, and only while the tab
 * is actually being looked at; coming back to the tab checks at once. If
 * there are any, a pill appears at the top. Tapping it scrolls up and
 * loads the feed fresh, rather than shoving posts in above whatever you
 * are reading.
 */
const CHECK_EVERY_MS = 60 * 1000;
let newestSeen = null;

async function checkForNewPosts() {
    if (!newPill || !newestSeen || document.visibilityState !== 'visible') return;
    try {
        const count = await countPostsSince(newestSeen);
        newPill.querySelector('[data-new-posts-text]').textContent = `${count} new ${count === 1 ? 'post' : 'posts'}`;
        newPill.hidden = count === 0;
    } catch (err) {
        // A missed check is fine; the next one will try again.
    }
}

function showNewPosts() {
    newPill.hidden = true;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' });
    if (feed) feed.reset();
    renderVibe(vibeCard);
}

if (newPill && isConfigured()) {
    newPill.addEventListener('click', showNewPosts);
    setInterval(checkForNewPosts, CHECK_EVERY_MS);
    document.addEventListener('visibilitychange', checkForNewPosts);
}

initPage();

if (!isConfigured()) {
    if (state) {
        state.textContent = 'The backend is not connected yet. Add the project URL and key to js/config.js.';
        state.hidden = false;
    }
} else {
    renderVibe(vibeCard);
    startFeed();
}

// Signing in or out changes which posts show a delete button, and swaps the
// avatar, so repaint the grid rather than leaving a stale view.
onUserChange(() => {
    applySession();
    if (sheet) sheet.reset();
    // Which hearts are filled depends on who is signed in.
    resetLikes();
    if (feed) feed.reset();
    if (isConfigured()) renderVibe(vibeCard);
});
