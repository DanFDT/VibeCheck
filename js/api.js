/*
 * api.js
 *
 * Everything that talks to Supabase. Written against the REST and auth
 * endpoints with plain fetch rather than the Supabase JS client, so there
 * is no library to load and no build step.
 *
 * Three groups of calls:
 *   auth     -> /auth/v1/...      sign up, sign in, sign out, refresh
 *   data     -> /rest/v1/...      posts and profiles
 *   storage  -> /storage/v1/...   photo upload
 *
 * The session (access token, refresh token, user) is kept in localStorage
 * under one key so a reload keeps you signed in.
 */

import { SUPABASE_URL, SUPABASE_ANON_KEY, isConfigured } from './config.js';

const SESSION_KEY = 'vibecheck.session';

// Custom event so any page can react to signing in or out without the
// modules having to know about each other.
export const AUTH_EVENT = 'vibecheck:auth';

export class ApiError extends Error {
    constructor(message, status, body) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
        this.body = body;
    }
}

export { isConfigured };


/* ------------------------------------------------------------------ */
/* session                                                             */
/* ------------------------------------------------------------------ */

let session = null;
let loaded = false;

function loadSession() {
    if (loaded) return session;
    loaded = true;
    try {
        const raw = localStorage.getItem(SESSION_KEY);
        session = raw ? JSON.parse(raw) : null;
    } catch (err) {
        // Private mode, blocked storage, or corrupted JSON. Treat it as
        // signed out rather than breaking the page.
        console.warn('[vibecheck] could not read the saved session:', err);
        session = null;
    }
    return session;
}

function saveSession(next) {
    session = next;
    loaded = true;
    try {
        if (next) localStorage.setItem(SESSION_KEY, JSON.stringify(next));
        else localStorage.removeItem(SESSION_KEY);
    } catch (err) {
        console.warn('[vibecheck] could not save the session:', err);
    }
    window.dispatchEvent(new CustomEvent(AUTH_EVENT, { detail: next }));
}

export function getSession() {
    return loadSession();
}

export function getUser() {
    const s = loadSession();
    return s && s.user ? s.user : null;
}

export function isSignedIn() {
    return getUser() !== null;
}

function expiresAt(s) {
    return s && typeof s.expires_at === 'number' ? s.expires_at : 0;
}

function shapeSession(payload) {
    // The token endpoint returns expires_in (seconds). Turn it into a wall
    // clock time so a reload can tell whether the token is still good.
    const expires = Date.now() + (payload.expires_in || 3600) * 1000;
    return {
        access_token: payload.access_token,
        refresh_token: payload.refresh_token,
        expires_at: expires,
        user: payload.user || null,
    };
}


/* ------------------------------------------------------------------ */
/* low level request                                                   */
/* ------------------------------------------------------------------ */

function baseHeaders() {
    return { apikey: SUPABASE_ANON_KEY };
}

async function readError(response) {
    let body = null;
    try {
        body = await response.json();
    } catch (err) {
        body = null;
    }
    const message =
        (body && (body.error_description || body.msg || body.message || body.error)) ||
        `Request failed (${response.status})`;
    return new ApiError(message, response.status, body);
}

/*
 * Any call that needs a signed-in user goes through here. If the access
 * token has expired it is refreshed once, transparently, before the real
 * request runs.
 */
async function authedFetch(path, options = {}, retry = true) {
    const current = loadSession();
    if (!current) throw new ApiError('You need to be signed in.', 401, null);

    if (expiresAt(current) < Date.now() + 30000) {
        await refreshSession();
    }

    const live = loadSession();
    const response = await fetch(SUPABASE_URL + path, {
        ...options,
        headers: {
            ...baseHeaders(),
            Authorization: `Bearer ${live.access_token}`,
            ...(options.headers || {}),
        },
    });

    // A token can still be rejected, for example if it was revoked. Try one
    // refresh, then give up and sign out so the UI stops pretending.
    if (response.status === 401 && retry) {
        try {
            await refreshSession();
            return authedFetch(path, options, false);
        } catch (err) {
            saveSession(null);
            throw new ApiError('Your session expired. Please sign in again.', 401, null);
        }
    }
    return response;
}


/* ------------------------------------------------------------------ */
/* auth                                                                */
/* ------------------------------------------------------------------ */

export async function signUp(email, password, displayName, username = '') {
    const response = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
        method: 'POST',
        headers: { ...baseHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
            email,
            password,
            // Picked up by the handle_new_user trigger to fill in profiles.
            data: { display_name: displayName, username },
        }),
    });
    if (!response.ok) throw await readError(response);

    const payload = await response.json();

    // With email confirmation switched on, signup returns a user but no
    // token. Report that instead of looking like it silently failed.
    if (!payload.access_token) {
        return { needsConfirmation: true, user: payload.user || payload };
    }
    saveSession(shapeSession(payload));
    return { needsConfirmation: false, user: payload.user };
}

export async function signIn(email, password) {
    const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: { ...baseHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
    });
    if (!response.ok) throw await readError(response);

    const payload = await response.json();
    saveSession(shapeSession(payload));
    return payload.user;
}

export async function refreshSession() {
    const current = loadSession();
    if (!current || !current.refresh_token) {
        throw new ApiError('No session to refresh.', 401, null);
    }
    const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { ...baseHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: current.refresh_token }),
    });
    if (!response.ok) {
        saveSession(null);
        throw await readError(response);
    }
    const payload = await response.json();
    saveSession(shapeSession(payload));
    return payload;
}

export async function signOut() {
    const current = loadSession();
    if (current) {
        try {
            await fetch(`${SUPABASE_URL}/auth/v1/logout`, {
                method: 'POST',
                headers: {
                    ...baseHeaders(),
                    Authorization: `Bearer ${current.access_token}`,
                },
            });
        } catch (err) {
            // The local session still has to go even if the network call
            // fails, otherwise the UI shows you as signed in with a token
            // the server has already dropped.
            console.warn('[vibecheck] logout call failed:', err);
        }
    }
    saveSession(null);
}


/* ------------------------------------------------------------------ */
/* posts                                                               */
/* ------------------------------------------------------------------ */

/*
 * Profile pictures (avatar_url) and usernames (username, bio) are columns
 * added after the rest of the schema. Until their SQL has been run, asking
 * for them fails the whole request, so the first such failure switches
 * them off for the session and the request is sent again without them.
 * Everything still works, with initials and no @usernames.
 */
let avatarColumn = true;

function isMissingAvatarColumn(err) {
    return err instanceof ApiError && /avatar_url|username|bio/.test(err.message || '');
}

async function withAvatarFallback(run) {
    // Remember what this request asked for: several can be in flight at
    // once, and the first to fail switches the flag for all the others.
    const asked = avatarColumn;
    try {
        return await run(asked);
    } catch (err) {
        if (!asked || !isMissingAvatarColumn(err)) throw err;
        if (avatarColumn) {
            console.warn('[vibecheck] newer profile columns are missing; run the latest SQL to enable them');
            avatarColumn = false;
        }
        return run(false);
    }
}

// Pull the author's name (and picture) along with each post in one
// request, rather than one extra request per post.
function postFields(withAvatar) {
    // "!user_id" names the link to follow. Posts reach profiles two ways:
    // their author (posts.user_id), and through likes, which points at both
    // tables. Without the hint PostgREST cannot tell which one is meant and
    // refuses the whole request.
    const author = withAvatar
        ? 'profiles!user_id(display_name,avatar_url,username)'
        : 'profiles!user_id(display_name)';
    // Every column of the post (*), so a newer one such as mood_label
    // comes along once its SQL has run, and nothing breaks before.
    return `*,${author}`;
}

function postsUrl(params, withAvatar) {
    const query = new URLSearchParams({ select: postFields(withAvatar), ...params });
    return `/rest/v1/posts?${query.toString()}`;
}

/*
 * Reading the feed does not need a session: the select policy allows
 * everyone, so a signed out visitor still sees posts.
 *
 * `before` and `after` bound created_at: before is exclusive (keyset paging
 * and the end of a calendar month), after is inclusive (the start of the
 * feed's 24 hours, or of a month). A URL cannot repeat created_at=, so
 * when both are set they go into one and=(...) filter.
 */
export async function listPosts({ limit = 10, before = null, after = null, userId = null, userIds = null } = {}) {
    const params = { order: 'created_at.desc', limit: String(limit) };
    if (before && after) {
        params.and = `(created_at.gte.${after},created_at.lt.${before})`;
    } else if (before) {
        params.created_at = `lt.${before}`;
    } else if (after) {
        params.created_at = `gte.${after}`;
    }
    if (userId) params.user_id = `eq.${userId}`;
    // The Following tab: posts by any of these people.
    else if (userIds) params.user_id = `in.(${userIds.join(',')})`;

    return withAvatarFallback(async (withAvatar) => {
        const response = await fetch(SUPABASE_URL + postsUrl(params, withAvatar), {
            headers: baseHeaders(),
        });
        if (!response.ok) throw await readError(response);
        return response.json();
    });
}

export async function getPost(id) {
    return withAvatarFallback(async (withAvatar) => {
        const response = await fetch(SUPABASE_URL + postsUrl({ id: `eq.${id}` }, withAvatar), {
            headers: baseHeaders(),
        });
        if (!response.ok) throw await readError(response);
        const rows = await response.json();
        return rows[0] || null;
    });
}

export async function createPost({ photos, caption, mood, moodLabel = null, moodScore, song }) {
    const user = getUser();
    if (!user) throw new ApiError('You need to be signed in to post.', 401, null);
    if (!Array.isArray(photos) || photos.length === 0) {
        throw new ApiError('A post needs at least one photo.', 400, null);
    }

    const row = {
        user_id: user.id,
        photos,
        caption: caption || '',
        mood,
        mood_score: typeof moodScore === 'number' ? moodScore : null,
        song,
    };
    // A mood typed in by hand. Only sent when there is one, and if the
    // column is not there yet (its SQL not run), post without it rather
    // than not at all.
    if (moodLabel) row.mood_label = moodLabel;

    const insert = (body) => authedFetch('/rest/v1/posts', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Prefer: 'return=representation',
        },
        body: JSON.stringify(body),
    });

    let response = await insert(row);
    if (!response.ok && row.mood_label) {
        const err = await readError(response);
        if (!/mood_label/.test(err.message || '')) throw err;
        console.warn('[vibecheck] posts.mood_label is missing; run the latest SQL to keep typed moods');
        delete row.mood_label;
        response = await insert(row);
    }
    if (!response.ok) throw await readError(response);
    const rows = await response.json();
    return rows[0];
}

export async function deletePost(id) {
    const response = await authedFetch(`/rest/v1/posts?id=eq.${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Prefer: 'return=minimal' },
    });
    if (!response.ok) throw await readError(response);
    return true;
}

/*
 * How many posts a user has, without downloading them. A HEAD request with
 * "count=exact" makes PostgREST answer with only a header,
 * Content-Range: 0-9/42, and the total is the number after the slash.
 */
export async function countPosts(userId) {
    const query = new URLSearchParams({ select: 'id', user_id: `eq.${userId}` });
    const response = await fetch(`${SUPABASE_URL}/rest/v1/posts?${query}`, {
        method: 'HEAD',
        headers: { ...baseHeaders(), Prefer: 'count=exact' },
    });
    if (!response.ok) throw new ApiError('Could not count posts.', response.status, null);
    const range = response.headers.get('Content-Range') || '';
    const total = Number(range.split('/')[1]);
    return Number.isFinite(total) ? total : null;
}

/*
 * How many posts are newer than a moment. HEAD with count=exact asks for
 * the count only, no rows, so checking every minute costs next to nothing.
 */
export async function countPostsSince(iso, userIds = null) {
    const query = new URLSearchParams({ select: 'id', created_at: `gt.${iso}` });
    // On the Following tab, only posts by those people count as new.
    if (userIds) query.set('user_id', `in.(${userIds.join(',')})`);
    const response = await fetch(`${SUPABASE_URL}/rest/v1/posts?${query}`, {
        method: 'HEAD',
        headers: { ...baseHeaders(), Prefer: 'count=exact' },
    });
    if (!response.ok) throw new ApiError('Could not check for new posts.', response.status, null);
    const range = response.headers.get('Content-Range') || '';
    const total = Number(range.split('/')[1]);
    return Number.isFinite(total) ? total : 0;
}


/* ------------------------------------------------------------------ */
/* likes                                                               */
/* ------------------------------------------------------------------ */

/*
 * Every like on these posts, as { post_id, user_id } rows. One request
 * for a whole screen of posts; likes.js counts them.
 *
 * Throws an ApiError with status 404 while the likes table does not exist
 * yet (its SQL not run), which likes.js takes as "likes are off".
 */
export async function listLikes(postIds) {
    if (postIds.length === 0) return [];
    const query = new URLSearchParams({
        select: 'post_id,user_id',
        post_id: `in.(${postIds.join(',')})`,
        limit: '5000',
    });
    const response = await fetch(`${SUPABASE_URL}/rest/v1/likes?${query}`, { headers: baseHeaders() });
    if (!response.ok) throw await readError(response);
    return response.json();
}

export async function addLike(postId) {
    const response = await authedFetch('/rest/v1/likes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify({ post_id: postId }),
    });
    // 409 means this like is already there, which is the state we wanted.
    if (!response.ok && response.status !== 409) throw await readError(response);
    return true;
}

export async function removeLike(postId) {
    const user = getUser();
    if (!user) throw new ApiError('You need to be signed in.', 401, null);
    const query = new URLSearchParams({ post_id: `eq.${postId}`, user_id: `eq.${user.id}` });
    const response = await authedFetch(`/rest/v1/likes?${query}`, {
        method: 'DELETE',
        headers: { Prefer: 'return=minimal' },
    });
    if (!response.ok) throw await readError(response);
    return true;
}

const PROFILE_FIELDS = 'id,display_name,username,bio,created_at,avatar_url';

export async function getProfile(userId) {
    return withAvatarFallback(async (withAvatar) => {
        const query = new URLSearchParams({
            select: withAvatar ? PROFILE_FIELDS : 'id,display_name,created_at',
            id: `eq.${userId}`,
        });
        const response = await fetch(`${SUPABASE_URL}/rest/v1/profiles?${query}`, {
            headers: baseHeaders(),
        });
        if (!response.ok) throw await readError(response);
        const rows = await response.json();
        return rows[0] || null;
    });
}

/*
 * Set your own profile picture: upload it into your own storage folder
 * (the bucket policy only allows that folder), then point profiles at it.
 * Row Level Security only lets you update your own profile row.
 */
export async function setAvatar(file) {
    const user = getUser();
    if (!user) throw new ApiError('You need to be signed in.', 401, null);

    // Known to be missing already: stop before uploading a file that
    // nothing could point at.
    if (!avatarColumn) {
        throw new ApiError('Profile pictures are not switched on yet: the avatar SQL has not been run.', 400, null);
    }

    const url = await uploadPhoto(file);
    const response = await authedFetch(`/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify({ avatar_url: url }),
    });
    if (!response.ok) {
        const err = await readError(response);
        if (/avatar_url/.test(err.message || '')) {
            throw new ApiError('Profile pictures are not switched on yet: the avatar SQL has not been run.', 400, null);
        }
        throw err;
    }
    const rows = await response.json();
    if (!rows[0]) throw new ApiError('Could not save the profile picture.', 403, null);

    window.dispatchEvent(new CustomEvent(AVATAR_EVENT, { detail: { userId: user.id, url } }));
    return url;
}

/* The profile with this @username, or null. */
export async function getProfileByUsername(username) {
    const query = new URLSearchParams({ select: PROFILE_FIELDS, username: `eq.${String(username).toLowerCase()}` });
    const response = await fetch(`${SUPABASE_URL}/rest/v1/profiles?${query}`, { headers: baseHeaders() });
    if (!response.ok) throw await readError(response);
    const rows = await response.json();
    return rows[0] || null;
}

/* A username is 3 to 20 lowercase letters, digits or underscores. */
export const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

export async function isUsernameFree(username) {
    return (await getProfileByUsername(username)) === null;
}

/*
 * People whose @username or display name contains the text. PostgREST's
 * or=(...) puts both conditions in one request; ilike ignores case, and
 * * is its wildcard. Anything that is not a letter, digit, space or
 * underscore is dropped first, because commas, brackets and dots mean
 * something inside the or=(...) filter.
 */
export async function searchProfiles(text, { limit = 20, signal } = {}) {
    const clean = String(text || '').replace(/^@/, '').replace(/[^\p{L}\p{N}_ ]+/gu, '').trim();
    if (!clean) return [];
    const like = `*${clean}*`;
    const query = new URLSearchParams({
        select: 'id,display_name,username,avatar_url',
        or: `(username.ilike.${like},display_name.ilike.${like})`,
        order: 'username.asc',
        limit: String(limit),
    });
    const response = await fetch(`${SUPABASE_URL}/rest/v1/profiles?${query}`, { headers: baseHeaders(), signal });
    if (!response.ok) throw await readError(response);
    return response.json();
}

/*
 * People to follow: the newest accounts, so someone who just joined shows
 * up for everyone else straight away. The caller drops yourself and anyone
 * you already follow, which is why it asks for a few more than it shows.
 */
export async function listNewProfiles({ limit = 20 } = {}) {
    const query = new URLSearchParams({
        select: 'id,display_name,username,avatar_url',
        order: 'created_at.desc',
        limit: String(limit),
    });
    const response = await fetch(`${SUPABASE_URL}/rest/v1/profiles?${query}`, { headers: baseHeaders() });
    if (!response.ok) throw await readError(response);
    return response.json();
}

/*
 * Change your own name, @username or bio. Only the fields given are sent.
 * A username someone else has is refused by the database's unique index
 * (Postgres error 23505), which comes back here as a plain message.
 */
export async function updateProfile(fields) {
    const user = getUser();
    if (!user) throw new ApiError('You need to be signed in.', 401, null);
    const response = await authedFetch(`/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify(fields),
    });
    if (!response.ok) {
        const err = await readError(response);
        if (err.body && err.body.code === '23505') {
            throw new ApiError('That username is taken. Try another.', 409, err.body);
        }
        throw err;
    }
    const rows = await response.json();
    if (!rows[0]) throw new ApiError('Could not save your profile.', 403, null);

    // The account menu reads your name from the session, not from
    // profiles, so a new name goes there too. Not worth failing the save
    // over: the profile row is what everyone else sees.
    if (fields.display_name) {
        try {
            await setSessionName(fields.display_name);
        } catch (err) {
            console.warn('[vibecheck] could not update the name in the session:', err);
        }
    }
    return rows[0];
}

async function setSessionName(name) {
    const response = await authedFetch('/auth/v1/user', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: { display_name: name } }),
    });
    if (!response.ok) throw await readError(response);
    const user = await response.json();
    const current = loadSession();
    if (current) saveSession({ ...current, user });
}


/* ------------------------------------------------------------------ */
/* notifications                                                       */
/* ------------------------------------------------------------------ */

/*
 * There is no notifications table. Everything worth telling you about is
 * already a row somewhere: a like or a comment on one of your posts, or a
 * follow of you. So the notifications are three ordinary reads, made at
 * the same time, which notifications.js merges into one list.
 *
 * "posts!inner(...)" with "posts.user_id=eq.<you>" keeps only likes and
 * comments whose post is yours; "!inner" is what turns the embedded post
 * into a filter instead of an optional extra. Your own likes and comments
 * on your own posts are left out (user_id=neq.<you>).
 *
 * Replies to your comments are a fourth read, the same trick one step
 * over: "parent:parent_id!inner(user_id)" embeds the comment
 * being answered, and "parent.user_id=eq.<you>" keeps the ones answering
 * you, on anyone's post.
 */
const WHO = 'display_name,avatar_url,username';

async function readRows(table, params) {
    const query = new URLSearchParams(params);
    const response = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${query}`, { headers: baseHeaders() });
    if (!response.ok) throw await readError(response);
    return response.json();
}

function activityParams(userId, select, limit) {
    return {
        select,
        'posts.user_id': `eq.${userId}`,
        user_id: `neq.${userId}`,
        order: 'created_at.desc',
        limit: String(limit),
    };
}

export async function listActivity(userId, { limit = 60 } = {}) {
    const [likes, comments, follows, replies] = await Promise.all([
        readRows('likes', activityParams(userId,
            `created_at,user_id,post_id,profiles!user_id(${WHO}),posts!inner(user_id,photos)`, limit)),
        // Comments may not exist yet (their SQL not run): no comments then.
        readRows('comments', activityParams(userId,
            `id,created_at,user_id,post_id,body,parent_id,profiles!user_id(${WHO}),posts!inner(user_id,photos)`, limit))
            .catch((err) => {
                if (err.status === 404) return [];
                throw err;
            }),
        readRows('follows', {
            select: `created_at,follower_id,profiles!follower_id(id,${WHO})`,
            followee_id: `eq.${userId}`,
            order: 'created_at.desc',
            limit: String(limit),
        }),
        readRows('comments', replyParams(userId,
            `id,created_at,user_id,post_id,body,profiles!user_id(${WHO}),posts(user_id,photos),parent:parent_id!inner(user_id)`, limit))
            .catch(() => []),
    ]);
    return { likes, comments, follows, replies };
}

function replyParams(userId, select, limit) {
    return {
        select,
        'parent.user_id': `eq.${userId}`,
        user_id: `neq.${userId}`,
        order: 'created_at.desc',
        limit: String(limit),
    };
}

/*
 * Just the time of the newest thing that happened to you, for the dot on
 * the bell: the same four reads, one row each, created_at only.
 */
export async function latestActivityTime(userId) {
    const one = (table, params) => readRows(table, params).catch(() => []);
    const results = await Promise.all([
        one('likes', activityParams(userId, 'created_at,posts!inner(user_id)', 1)),
        one('comments', activityParams(userId, 'created_at,posts!inner(user_id)', 1)),
        one('follows', { select: 'created_at', followee_id: `eq.${userId}`, order: 'created_at.desc', limit: '1' }),
        one('comments', replyParams(userId, 'created_at,parent:parent_id!inner(user_id)', 1)),
    ]);
    const times = results.flat().map((row) => row.created_at);
    return times.sort().pop() || null;
}


/* ------------------------------------------------------------------ */
/* comments                                                            */
/* ------------------------------------------------------------------ */

// Each comment comes with its author's name and picture, in one request.
// parent_id is set on a reply: the id of the comment it answers.
const COMMENT_FIELDS = 'id,post_id,user_id,parent_id,body,created_at,profiles!user_id(display_name,avatar_url,username)';
export const COMMENT_MAX = 300;

/* Every comment on one post, oldest first, the way a conversation reads. */
export async function listComments(postId) {
    const query = new URLSearchParams({
        select: COMMENT_FIELDS,
        post_id: `eq.${postId}`,
        order: 'created_at.asc',
        limit: '200',
    });
    const response = await fetch(`${SUPABASE_URL}/rest/v1/comments?${query}`, { headers: baseHeaders() });
    if (!response.ok) throw await readError(response);
    return response.json();
}

/*
 * The comments on a screen of posts, newest first, in one request:
 * comments.js counts them per post and keeps the newest two of each as
 * the preview under a feed card. 404 while the comments table does not
 * exist yet.
 */
export async function listCommentPreviews(postIds) {
    if (postIds.length === 0) return [];
    const query = new URLSearchParams({
        select: 'id,post_id,body,created_at,profiles!user_id(display_name)',
        post_id: `in.(${postIds.join(',')})`,
        order: 'created_at.desc',
        limit: '5000',
    });
    const response = await fetch(`${SUPABASE_URL}/rest/v1/comments?${query}`, { headers: baseHeaders() });
    if (!response.ok) throw await readError(response);
    return response.json();
}

/*
 * Add a comment, or with parentId a reply to one; returns it with its
 * author, ready to show.
 */
export async function addComment(postId, body, parentId = null) {
    const query = new URLSearchParams({ select: COMMENT_FIELDS });
    const row = { post_id: postId, body };
    if (parentId) row.parent_id = parentId;
    const response = await authedFetch(`/rest/v1/comments?${query}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify(row),
    });
    if (!response.ok) throw await readError(response);
    const rows = await response.json();
    return rows[0];
}

/*
 * Row Level Security decides who may delete; a delete it refuses simply
 * matches no rows, so ask for the deleted row back and check one came.
 */
export async function deleteComment(id) {
    const response = await authedFetch(`/rest/v1/comments?id=eq.${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Prefer: 'return=representation' },
    });
    if (!response.ok) throw await readError(response);
    const rows = await response.json();
    if (rows.length === 0) throw new ApiError('You cannot delete that comment.', 403, null);
    return true;
}


/* ------------------------------------------------------------------ */
/* follows                                                             */
/* ------------------------------------------------------------------ */

/* The ids of everyone this person follows. */
export async function listFollowing(userId) {
    const query = new URLSearchParams({ select: 'followee_id', follower_id: `eq.${userId}`, limit: '5000' });
    const response = await fetch(`${SUPABASE_URL}/rest/v1/follows?${query}`, { headers: baseHeaders() });
    if (!response.ok) throw await readError(response);
    const rows = await response.json();
    return rows.map((row) => row.followee_id);
}

async function countRows(table, params) {
    const query = new URLSearchParams({ select: '*', ...params });
    const response = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${query}`, {
        method: 'HEAD',
        headers: { ...baseHeaders(), Prefer: 'count=exact' },
    });
    if (!response.ok) throw new ApiError(`Could not count ${table}.`, response.status, null);
    const total = Number((response.headers.get('Content-Range') || '').split('/')[1]);
    return Number.isFinite(total) ? total : 0;
}

/* Followers and following for one person, as two HEAD counts at once. */
export async function countFollows(userId) {
    const [followers, following] = await Promise.all([
        countRows('follows', { followee_id: `eq.${userId}` }),
        countRows('follows', { follower_id: `eq.${userId}` }),
    ]);
    return { followers, following };
}

export async function follow(userId) {
    const response = await authedFetch('/rest/v1/follows', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify({ followee_id: userId }),
    });
    // 409: already following, which is what we wanted.
    if (!response.ok && response.status !== 409) throw await readError(response);
    return true;
}

export async function unfollow(userId) {
    const user = getUser();
    if (!user) throw new ApiError('You need to be signed in.', 401, null);
    const query = new URLSearchParams({ follower_id: `eq.${user.id}`, followee_id: `eq.${userId}` });
    const response = await authedFetch(`/rest/v1/follows?${query}`, {
        method: 'DELETE',
        headers: { Prefer: 'return=minimal' },
    });
    if (!response.ok) throw await readError(response);
    return true;
}

/* Fired after setAvatar, so every avatar of yours on the page can update. */
export const AVATAR_EVENT = 'vibecheck:avatar';


/* ------------------------------------------------------------------ */
/* storage                                                             */
/* ------------------------------------------------------------------ */

function fileExtension(file) {
    const fromName = (file.name || '').split('.').pop();
    if (fromName && fromName.length <= 5 && /^[a-z0-9]+$/i.test(fromName)) {
        return fromName.toLowerCase();
    }
    const fromType = (file.type || '').split('/').pop();
    return fromType && /^[a-z0-9]+$/i.test(fromType) ? fromType.toLowerCase() : 'jpg';
}

/*
 * Uploads into <user id>/<timestamp>-<random>.<ext>. The leading folder is
 * what the storage policy checks, so the path is not cosmetic.
 */
/*
 * Uploads several photos and returns their public URLs in the same order
 * the user picked them. They go up one at a time rather than all at once:
 * a phone on a weak connection handles a queue better than five parallel
 * uploads, and a failure part way through is easier to report.
 */
export async function uploadPhotos(files, onProgress) {
    const urls = [];
    for (let i = 0; i < files.length; i += 1) {
        if (onProgress) onProgress(i, files.length);
        urls.push(await uploadPhoto(files[i]));
    }
    return urls;
}

export async function uploadPhoto(file) {
    const user = getUser();
    if (!user) throw new ApiError('You need to be signed in to upload.', 401, null);

    const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${fileExtension(file)}`;
    const path = `${user.id}/${name}`;

    const response = await authedFetch(`/storage/v1/object/photos/${path}`, {
        method: 'POST',
        headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'x-upsert': 'false',
        },
        body: file,
    });
    if (!response.ok) throw await readError(response);

    return `${SUPABASE_URL}/storage/v1/object/public/photos/${path}`;
}
