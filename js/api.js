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

export async function signUp(email, password, displayName) {
    const response = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
        method: 'POST',
        headers: { ...baseHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
            email,
            password,
            // Picked up by the handle_new_user trigger to fill in profiles.
            data: { display_name: displayName },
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

// Pull the author's display name along with each post in one request,
// rather than one extra request per post.
const POST_FIELDS = 'id,user_id,photos,caption,mood,mood_score,song,created_at,profiles!user_id(display_name)';

function postsUrl(params) {
    const query = new URLSearchParams({ select: POST_FIELDS, ...params });
    return `/rest/v1/posts?${query.toString()}`;
}

/*
 * Reading the feed does not need a session: the select policy allows
 * everyone, so a signed out visitor still sees posts.
 */
export async function listPosts({ limit = 10, before = null, userId = null } = {}) {
    const params = { order: 'created_at.desc', limit: String(limit) };
    if (before) params.created_at = `lt.${before}`;
    if (userId) params.user_id = `eq.${userId}`;

    const response = await fetch(SUPABASE_URL + postsUrl(params), {
        headers: baseHeaders(),
    });
    if (!response.ok) throw await readError(response);
    return response.json();
}

export async function getPost(id) {
    const query = new URLSearchParams({ select: POST_FIELDS, id: `eq.${id}` });
    const response = await fetch(`${SUPABASE_URL}/rest/v1/posts?${query}`, {
        headers: baseHeaders(),
    });
    if (!response.ok) throw await readError(response);
    const rows = await response.json();
    return rows[0] || null;
}

export async function createPost({ photos, caption, mood, moodScore, song }) {
    const user = getUser();
    if (!user) throw new ApiError('You need to be signed in to post.', 401, null);
    if (!Array.isArray(photos) || photos.length === 0) {
        throw new ApiError('A post needs at least one photo.', 400, null);
    }

    const response = await authedFetch('/rest/v1/posts', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Prefer: 'return=representation',
        },
        body: JSON.stringify({
            user_id: user.id,
            photos,
            caption: caption || '',
            mood,
            mood_score: typeof moodScore === 'number' ? moodScore : null,
            song,
        }),
    });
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

export async function getProfile(userId) {
    const query = new URLSearchParams({
        select: 'id,display_name,created_at',
        id: `eq.${userId}`,
    });
    const response = await fetch(`${SUPABASE_URL}/rest/v1/profiles?${query}`, {
        headers: baseHeaders(),
    });
    if (!response.ok) throw await readError(response);
    const rows = await response.json();
    return rows[0] || null;
}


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
