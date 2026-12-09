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
 * Signed in, two tabs sit above the posts: Everyone, and Following (the
 * people you follow, plus you). The Following tab also lists new people
 * to follow, so an empty tab is a place to start rather than a dead end.
 *
 * The feed is today's vibe: only the last 24 hours (FEED_WINDOW_HOURS in
 * config.js). A post drops off the feed a day after it went up and lives
 * on in its author's calendar. With the window switched off, the feed
 * keeps every post, newest first.
 */

import { isConfigured, isSignedIn, getUser, getPost, countPostsSince, getProfile, listNewProfiles } from './api.js';
import { FEED_WINDOW_HOURS } from './config.js';
import { applySession } from './session-ui.js';
import { createFeed } from './feed.js';
import { createPostSheet } from './sheet.js';
import { renderPosters, profileUrl } from './posters.js';
import { renderVibe } from './today.js';
import { initPage, wireGrid, autoLoadMore, onUserChange } from './page.js';
import { loadLikes, resetLikes } from './likes.js';
import { loadCommentCounts, resetComments } from './comments.js';
import { toast } from './toast.js';
import { loadFollowing, resetFollowing, followingIds, isFollowing, FOLLOW_EVENT } from './follows.js';
import { renderPerson } from './search.js';

const grid = document.querySelector('[data-feed-grid]');
const columns = [...document.querySelectorAll('[data-feed-column]')];
const state = document.querySelector('[data-feed-state]');
const more = document.querySelector('[data-feed-more]');
const posters = document.querySelector('[data-posters]');
const vibeCard = document.querySelector('[data-vibe]');
const newPill = document.querySelector('[data-new-posts]');
const filterBar = document.querySelector('[data-feed-filter]');
const tabBar = document.querySelector('[data-feed-tabs]');
const suggestBox = document.querySelector('[data-suggest]');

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

/* ---- Everyone / Following ---- */

const TAB_KEY = 'vibecheck-feed-tab';
let tab = 'everyone';
try {
    if (localStorage.getItem(TAB_KEY) === 'following') tab = 'following';
} catch (err) {
    // No storage (private window): start on Everyone.
}

/* Signed out there is nobody you follow, so it is always Everyone. */
function currentTab() {
    return isSignedIn() ? tab : 'everyone';
}

/* Whose posts the Following tab asks for: the people you follow, and you. */
function followingFeedIds() {
    if (currentTab() !== 'following') return null;
    return [getUser().id, ...followingIds()];
}

function paintTabs() {
    if (!tabBar) return;
    for (const button of tabBar.querySelectorAll('[data-feed-tab]')) {
        const on = button.dataset.feedTab === currentTab();
        button.classList.toggle('is-active', on);
        button.setAttribute('aria-selected', String(on));
        button.tabIndex = on ? 0 : -1;
    }
}

function setTab(name) {
    if (name === tab) return;
    tab = name;
    try {
        localStorage.setItem(TAB_KEY, tab);
    } catch (err) {
        // Only a convenience; the tab still switches.
    }
    paintTabs();
    if (filterUser) setFilter(null);
    window.scrollTo(0, 0);
    if (newPill) newPill.hidden = true;
    renderSuggestions();
    if (feed) feed.reset();
}

if (tabBar) {
    tabBar.addEventListener('click', (event) => {
        const button = event.target.closest('[data-feed-tab]');
        if (button) setTab(button.dataset.feedTab);
    });
    // Arrow keys move between the two tabs, as a tablist should.
    tabBar.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const next = currentTab() === 'everyone' ? 'following' : 'everyone';
        setTab(next);
        tabBar.querySelector(`[data-feed-tab="${next}"]`).focus();
    });
}

/*
 * People to follow, on the Following tab. The newest accounts first, minus
 * you and anyone you already follow. Someone you follow from here stays
 * in the list with the button showing Following, so the list does not
 * jump under your finger. Once you follow enough people it steps aside.
 */
const SUGGEST_COUNT = 6;
const SUGGEST_UNTIL = 10;    // following this many, the list goes away
let suggestJob = 0;

async function renderSuggestions() {
    if (!suggestBox) return;
    const me = getUser();
    const job = ++suggestJob;
    if (currentTab() !== 'following' || !me || followingIds().length >= SUGGEST_UNTIL) {
        suggestBox.hidden = true;
        return;
    }

    let people = [];
    try {
        people = await listNewProfiles({ limit: 40 });
    } catch (err) {
        console.warn('[vibecheck] could not load people to follow:', err);
    }
    if (job !== suggestJob) return;   // switched tab meanwhile

    const shown = people
        .filter((person) => person.id !== me.id && !isFollowing(person.id))
        .slice(0, SUGGEST_COUNT);

    suggestBox.querySelector('[data-suggest-hint]').textContent = followingIds().length === 0
        ? 'Follow people to see their posts here. Your own posts show here too.'
        : 'New on VibeCheck.';
    suggestBox.querySelector('[data-suggest-list]').replaceChildren(...shown.map(renderPerson));
    suggestBox.hidden = shown.length === 0;
}

/*
 * Following or unfollowing someone changes what the Following tab should
 * show. Wait a moment so a few taps in a row cost one reload, and never
 * reload under an open post: do it when the post closes.
 */
let refreshTimer = null;
let refreshWaiting = false;

function refreshFollowing() {
    if (currentTab() !== 'following' || !feed) return;
    const dialog = document.querySelector('[data-post-sheet]');
    if (dialog && dialog.open) {
        if (!refreshWaiting) {
            refreshWaiting = true;
            dialog.addEventListener('close', () => {
                refreshWaiting = false;
                refreshFollowing();
            }, { once: true });
        }
        return;
    }
    feed.reset();
}

window.addEventListener(FOLLOW_EVENT, (event) => {
    // A null id is the first load of your follows, not a change.
    if (!event.detail || !event.detail.userId) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refreshFollowing, 700);
});

async function startFeed() {
    if (!grid || feed) return;
    // The Following tab needs to know who you follow before it can ask.
    if (isSignedIn()) await loadFollowing();
    paintTabs();
    renderSuggestions();
    feed = createFeed({
        columns,
        state,
        more,
        userIds: followingFeedIds,
        windowHours: FEED_WINDOW_HOURS,
        emptyText: () => {
            if (currentTab() === 'following') {
                return 'Nobody you follow has posted yet. Follow a few people, or find friends with search.';
            }
            return FEED_WINDOW_HOURS
                ? `Nobody has posted in the last ${FEED_WINDOW_HOURS} hours. Be the first today.`
                : 'Nobody has posted yet. Be the first.';
        },
        onPosts: (posts) => {
            renderPosters(posters, posts);
            if (posts[0]) newestSeen = posts[0].created_at;
            markRail();
            applyFilter();
            loadLikes(posts.map((post) => post.id));
            loadCommentCounts(posts.map((post) => post.id));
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
        const count = await countPostsSince(newestSeen, followingFeedIds());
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
onUserChange(async () => {
    applySession();
    if (sheet) sheet.reset();
    // Which hearts are filled, and who you follow, depend on who is signed in.
    resetLikes();
    resetComments();
    resetFollowing();
    if (isSignedIn()) await loadFollowing();
    paintTabs();
    renderSuggestions();
    if (feed) feed.reset();
    if (isConfigured()) renderVibe(vibeCard);
});
