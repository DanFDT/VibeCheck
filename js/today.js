/*
 * today.js
 *
 * The card at the top of the feed: today's vibe.
 *
 * Every post made today is counted by mood with a Map, and the card says
 * which mood leads ("Today's vibe is calm"), how the rest split, and
 * how many posts there are. Its background is made of those same moods: a
 * glow of colour for each, as big as its share of the day, blended over a
 * fade between the two biggest. A day that is mostly calm with a little
 * joy looks green melting into amber, and it shifts as people post.
 *
 * "Today" is the calendar day in Korea (UTC+9), wherever the browser is.
 * Your streak, days in a row with at least one post, sits in the corner.
 */

import { listPosts, getUser } from './api.js';
import { formatMood } from './feed.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/* ---- days ---- */

/* "2026-11-29" for the Korean calendar day the moment falls on. */
export function dayKey(time = Date.now()) {
    const ms = typeof time === 'number' ? time : new Date(time).getTime();
    return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 10);
}

/* Midnight at the start of today, Korean time, as an ISO string. */
function startOfToday() {
    return new Date(`${dayKey()}T00:00:00+09:00`).toISOString();
}

/*
 * Days in a row with a post, counting back from today. If today has no
 * post yet the streak is still alive, so counting starts from yesterday
 * instead: a streak only breaks once a whole day goes by empty.
 */
export function countStreak(posts, now = Date.now()) {
    const days = new Set(posts.map((post) => dayKey(post.created_at)));
    const postedToday = days.has(dayKey(now));

    let streak = 0;
    let cursor = postedToday ? now : now - DAY_MS;
    while (days.has(dayKey(cursor))) {
        streak += 1;
        cursor -= DAY_MS;
    }
    return { streak, postedToday };
}

async function loadStreak(userId) {
    const since = new Date(Date.now() - 100 * DAY_MS).toISOString();
    const posts = await listPosts({ userId, after: since, limit: 100 });
    return countStreak(posts).streak;
}

/* ---- today's vibe ---- */

/* Today's posts counted by mood, biggest first: [{ mood, count, share }]. */
export function moodMix(posts) {
    const counts = new Map();
    for (const post of posts) counts.set(post.mood, (counts.get(post.mood) || 0) + 1);
    const total = posts.length || 1;
    return [...counts.entries()]
        .map(([mood, count]) => ({ mood, count, share: count / total }))
        .sort((a, b) => b.count - a.count);
}

function headline(mix) {
    if (mix.length === 0) return 'No vibe yet today. Set it.';
    const top = mix.filter((entry) => entry.count === mix[0].count);
    const names = top.map((entry) => formatMood(entry.mood).toLowerCase());
    if (names.length === 1) return `Today's vibe is ${names[0]}`;
    if (names.length === 2) return `Today's vibe is ${names[0]} and ${names[1]}`;
    return "Today's vibe is a bit of everything";
}

/*
 * The background, built from the mix. Each mood is a soft radial glow at
 * its own spot, sized by its share; under them all is a fade from the top
 * mood to the second, so there is never a flat patch of one colour. With
 * nothing posted yet it is the app's own blues.
 */
const SPOTS = ['15% 20%', '85% 25%', '75% 90%', '20% 85%', '50% 50%', '95% 60%', '5% 55%'];

function moodGradient(mix) {
    if (mix.length === 0) {
        return 'radial-gradient(circle at 20% 20%, #5B82F0 0%, transparent 55%), '
            + 'radial-gradient(circle at 85% 80%, #1B3FA8 0%, transparent 60%), '
            + 'linear-gradient(135deg, #2B59D9, #22409E)';
    }
    const color = (mood) => `var(--mood-${mood})`;
    // The glows are a touch lighter than the mood itself, so they read as
    // light rather than paint where they overlap.
    const glow = (mood) => `color-mix(in srgb, var(--mood-${mood}) 80%, #FFFFFF)`;
    const glows = mix.map((entry, i) => {
        const size = Math.round(42 + entry.share * 48);   // 42% to 90% of the card
        return `radial-gradient(circle at ${SPOTS[i % SPOTS.length]}, ${glow(entry.mood)} 0%, transparent ${size}%)`;
    });
    const first = color(mix[0].mood);
    const second = color((mix[1] || mix[0]).mood);
    // CSS paints the first background on top. Smallest moods go first, so
    // their glows sit over the big ones instead of vanishing under them.
    return [...glows.reverse(), `linear-gradient(135deg, ${first}, ${second})`].join(', ');
}

function renderMoods(list, mix) {
    list.replaceChildren(...mix.map((entry) => {
        const item = document.createElement('li');
        const dot = document.createElement('span');
        dot.className = 'vibe__dot';
        dot.style.background = `var(--mood-${entry.mood})`;
        dot.setAttribute('aria-hidden', 'true');
        item.append(dot, `${formatMood(entry.mood)} ${Math.round(entry.share * 100)}%`);
        return item;
    }));
    list.hidden = mix.length === 0;
}

/*
 * Fill the card. Safe to call again (after signing in or out, or when new
 * posts arrive): it repaints from scratch, and an answer that comes back
 * after a newer call has started is thrown away.
 */
let paintToken = 0;

export async function renderVibe(card) {
    if (!card) return;
    const token = ++paintToken;

    let posts = [];
    try {
        posts = await listPosts({ after: startOfToday(), limit: 200 });
    } catch (err) {
        console.warn('[vibecheck] could not load today\'s posts:', err);
        return;   // leave the card as it was, or hidden on first load
    }
    if (token !== paintToken) return;

    const mix = moodMix(posts);
    card.querySelector('[data-vibe-date]').textContent = new Date().toLocaleDateString(undefined, {
        weekday: 'long', month: 'long', day: 'numeric',
    });
    card.querySelector('[data-vibe-title]').textContent = headline(mix);
    renderMoods(card.querySelector('[data-vibe-moods]'), mix);
    const count = posts.length;
    card.querySelector('[data-vibe-count]').textContent = count === 0
        ? 'Be the first today'
        : `${count} ${count === 1 ? 'post' : 'posts'} today`;
    card.style.setProperty('--vibe-bg', moodGradient(mix));
    card.hidden = false;

    // The streak is a bonus: the card is complete without it.
    const pill = card.querySelector('[data-vibe-streak]');
    pill.hidden = true;
    const user = getUser();
    if (!user) return;
    try {
        const streak = await loadStreak(user.id);
        if (token !== paintToken || streak === 0) return;
        pill.textContent = `Day ${streak} streak`;
        pill.hidden = false;
    } catch (err) {
        console.warn('[vibecheck] could not load the streak:', err);
    }
}
