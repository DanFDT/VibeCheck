/*
 * itunes.js
 *
 * Apple's iTunes Search API: free, no key, open to the browser, and every
 * song comes with a 30 second preview. Used in two places:
 *
 *   - compose searches it for any song, beyond the built in list
 *   - the player asks it for a preview when a Spotify track will not play,
 *     which happens when Spotify does not offer that track in the
 *     listener's country
 */

import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const ITUNES_SEARCH = 'https://itunes.apple.com/search';

/*
 * Apple often will not answer this search from an iPhone or iPad: some of
 * its servers redirect the request to the Music app (a musics:// link),
 * which fetch cannot follow, so it fails as a network error. Which server
 * you reach decides it, so the same phone can work one minute and fail
 * the next. Three ways to ask, tried in order until one answers:
 *
 *   1. Apple directly, the normal way. Always fine on computers and
 *      Android, and often fine on an iPhone.
 *   2. The same address written with a trailing dot (itunes.apple.com.),
 *      which some of Apple's servers do not match against the redirect.
 *   3. Our own Supabase function (supabase/functions/song-search),
 *      which asks Apple from a server, where there is no redirect. It
 *      wants the site's public key, like every other Supabase request.
 *
 * Whichever answered last is tried first next time, so once a phone has
 * found what works it does not keep paying for the ones that do not.
 */
const SOURCES = [
    { url: (params) => `${ITUNES_SEARCH}?${params}` },
    { url: (params) => `https://itunes.apple.com./search?${params}` },
    {
        url: (params) => `${SUPABASE_URL}/functions/v1/song-search?${params}`,
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
    },
];

// On our own Express server (Render), its /api/songs/search route asks
// Apple from the server, which always works, so it goes first. Not on
// GitHub Pages or a plain local file server, where that route is missing.
const onOwnServer = location.protocol.startsWith('http')
    && !location.hostname.endsWith('github.io')
    && location.port !== '8000';
if (onOwnServer) SOURCES.unshift({ url: (params) => `/api/songs/search?${params}` });

let firstSource = 0;

async function askApple(term, limit, signal) {
    const params = new URLSearchParams({ term, media: 'music', entity: 'song', limit: String(limit) });
    const order = [firstSource, ...SOURCES.keys()].filter((i, at, all) => all.indexOf(i) === at);

    let lastError = null;
    for (const i of order) {
        try {
            const { url, headers } = SOURCES[i];
            const response = await fetch(url(params), { signal, headers });
            if (!response.ok) throw new Error(`Search failed (${response.status}).`);
            const data = await response.json();
            firstSource = i;
            return data;
        } catch (err) {
            if (err.name === 'AbortError') throw err;
            lastError = err;
        }
    }
    throw lastError;
}

function serviceSearch(base, song) {
    return base + encodeURIComponent(`${song.title} ${song.artist}`);
}

/*
 * One result reshaped into the song object the rest of the app uses. It
 * has no Spotify or YouTube track id, so those two links become searches
 * for the song on each service, and the preview is what plays.
 */
function songFromItunes(result) {
    const song = {
        title: result.trackName,
        artist: result.artistName,
        year: result.releaseDate ? Number(result.releaseDate.slice(0, 4)) : null,
        // Apple serves the cover at any size; ask for one that is sharp on
        // a phone instead of the 100px default.
        cover: result.artworkUrl100 ? result.artworkUrl100.replace('100x100bb', '300x300bb') : null,
        preview: result.previewUrl || null,
    };
    song.spotify = serviceSearch('https://open.spotify.com/search/', song);
    song.youtube = serviceSearch('https://www.youtube.com/results?search_query=', song);
    return song;
}

/*
 * Songs matching the query, each with a preview. Apple often lists the
 * same song twice (the single and the album version); a Set of title and
 * artist keeps the first of each.
 */
export async function searchItunes(query, { limit = 8, signal } = {}) {
    const { results = [] } = await askApple(query, limit * 2, signal);

    const seen = new Set();
    const songs = [];
    for (const result of results) {
        if (!result.previewUrl || !result.trackName) continue;
        const id = `${result.trackName}|${result.artistName}`.toLowerCase();
        if (seen.has(id)) continue;
        seen.add(id);
        songs.push(songFromItunes(result));
        if (songs.length === limit) break;
    }
    return songs;
}

// "SOMEBODY (feat. X)", "Somebody - 2019 Remaster" and "Somebody" are the
// same song for this purpose, and so are "ROSÉ" and "ROSE": accents come
// off (NFKD splits é into e plus a mark, and the mark is dropped). Letters
// and digits of any language count, so Korean titles compare too.
function simplify(text) {
    return String(text || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
        .replace(/\(.*?\)|\[.*?\]/g, '')
        .split(' - ')[0]
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

// "Terrace Martin, Robert Glasper & Kamasi Washington" -> each name.
function artistsOf(text) {
    return String(text || '')
        .split(/,|&|\bfeat\.?|\bft\.?|\bwith\b|\bx\b/i)
        .map(simplify)
        .filter(Boolean);
}

// The same artist if any one name on one side appears on the other.
function sameArtist(a, b) {
    const left = artistsOf(a);
    const right = artistsOf(b);
    return left.some((name) => right.some((other) => other.includes(name) || name.includes(other)));
}

const previewCache = new Map();   // "title|artist" -> preview url, or null

/*
 * Apple's preview of a song we know the title and artist of.
 *
 * Both have to match. A title alone is not enough: Apple does not have
 * every song, and searching for one it lacks still returns plenty of
 * other songs with the same name ("Life Is Beautiful" by four different
 * artists, none of them the right one). Playing one of those would be
 * worse than playing nothing, so with no match this returns null and the
 * player uses the post's own Spotify track instead.
 */
export async function findPreview(song) {
    const key = `${song.title}|${song.artist}`.toLowerCase();
    if (previewCache.has(key)) return previewCache.get(key);

    // Search with the plain title and only the first artist: "(feat. ...)"
    // and "A, B, C" in a search term find less, not more.
    const title = String(song.title || '').replace(/\(.*?\)|\[.*?\]/g, '').trim();
    const artist = artistsOf(song.artist)[0] || '';
    const wanted = simplify(song.title);
    let url = null;
    try {
        const results = await searchItunes(`${title} ${artist}`, { limit: 15 });
        const match = results.find((r) => simplify(r.title) === wanted && sameArtist(song.artist, r.artist));
        url = match ? match.preview : null;
    } catch (err) {
        console.warn('[vibecheck] preview lookup failed:', err);
        // undefined, not null: "could not ask", so the player tries again
        // later instead of deciding this song has no preview.
        return undefined;
    }
    previewCache.set(key, url);
    return url;
}
