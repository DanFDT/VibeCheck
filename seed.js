// Starter data: the test account, its posts, and it following everyone.
// Runs when the server starts (and with `npm run seed`). If the test
// account already has posts it does nothing, so restarts are safe.
//
// Needs TEST_EMAIL and TEST_PASSWORD in the environment (Render ->
// Environment). Without them it just skips.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './js/config.js';

const dir = path.dirname(fileURLToPath(import.meta.url));

function headers(token, extra = {}) {
    return { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token || SUPABASE_ANON_KEY}`, ...extra };
}

async function call(url, options = {}) {
    const res = await fetch(SUPABASE_URL + url, options);
    const text = await res.text();
    const body = text ? JSON.parse(text) : null;
    if (!res.ok) {
        const err = new Error((body && (body.msg || body.message || body.error_description || body.error)) || `HTTP ${res.status}`);
        err.status = res.status;
        throw err;
    }
    return body;
}

// sign in, or make the account the first time
async function getSession(email, password, account) {
    const json = { 'Content-Type': 'application/json' };
    try {
        return await call('/auth/v1/token?grant_type=password', {
            method: 'POST', headers: headers(null, json), body: JSON.stringify({ email, password }),
        });
    } catch (err) {
        if (err.status !== 400) throw err;
        console.log('[seed] no test account yet, creating it');
        const made = await call('/auth/v1/signup', {
            method: 'POST', headers: headers(null, json),
            body: JSON.stringify({ email, password, data: account }),
        });
        if (!made.access_token) throw new Error('signup needs email confirmation, turn it off in Supabase');
        return made;
    }
}

// "11 days ago at 19:40" in Korean time -> ISO string
function postTime(daysAgo, time) {
    const [h, m] = time.split(':').map(Number);
    const kst = new Date(Date.now() + 9 * 3600 * 1000);
    const day = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate() - daysAgo, h - 9, m);
    return new Date(Math.min(day, Date.now())).toISOString();
}

export async function seed() {
    const email = process.env.TEST_EMAIL;
    const password = process.env.TEST_PASSWORD;
    if (!email || !password) {
        console.log('[seed] skipped (TEST_EMAIL / TEST_PASSWORD not set)');
        return;
    }

    const data = JSON.parse(await readFile(path.join(dir, 'seed', 'posts.json'), 'utf8'));
    const session = await getSession(email, password, data.account);
    const token = session.access_token;
    const userId = session.user.id;

    const existing = await call(`/rest/v1/posts?select=id&user_id=eq.${userId}&limit=1`, { headers: headers(token) });
    if (existing.length > 0) {
        console.log('[seed] test account already has posts, nothing to do');
        return;
    }

    for (const post of data.posts) {
        const photo = await readFile(path.join(dir, 'seed', 'photos', post.photo));
        const name = `${userId}/${Date.now()}-${post.photo}`;
        await call(`/storage/v1/object/photos/${name}`, {
            method: 'POST', headers: headers(token, { 'Content-Type': 'image/jpeg' }), body: photo,
        });

        await call('/rest/v1/posts', {
            method: 'POST',
            headers: headers(token, { 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
            body: JSON.stringify({
                user_id: userId,
                photos: [{ url: `${SUPABASE_URL}/storage/v1/object/public/photos/${name}`, w: post.w, h: post.h }],
                caption: post.caption,
                mood: post.mood,
                mood_score: null,
                song: post.song,
                created_at: postTime(post.daysAgo, post.time),
            }),
        });
        console.log(`[seed] posted "${post.caption}"`);
    }

    // follow everyone else
    const people = await call(`/rest/v1/profiles?select=id&id=neq.${userId}`, { headers: headers(token) });
    if (people.length) {
        await call('/rest/v1/follows', {
            method: 'POST',
            headers: headers(token, { 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=minimal' }),
            body: JSON.stringify(people.map((p) => ({ follower_id: userId, followee_id: p.id }))),
        });
    }
    console.log(`[seed] done: ${data.posts.length} posts, following ${people.length} people`);
}

// `npm run seed` runs it on its own
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    seed().catch((err) => {
        console.error('[seed] failed:', err.message);
        process.exit(1);
    });
}
