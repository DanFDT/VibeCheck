// Song search and previews from Apple's iTunes Search API

import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const ITUNES_SEARCH = 'https://itunes.apple.com/search';

// Apple often will not answer this search from an iPhone or iPad
const SOURCES = [
    { url: (params) => `${ITUNES_SEARCH}?${params}` },
    { url: (params) => `https://itunes.apple.com./search?${params}` },
    {
        url: (params) => `${SUPABASE_URL}/functions/v1/song-search?${params}`,
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
    },
];

// On our own Express server (Render)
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

// One result reshaped into the song object the rest of the app uses
function songFromItunes(result) {
    const song = {
        title: result.trackName,
        artist: result.artistName,
        year: result.releaseDate ? Number(result.releaseDate.slice(0, 4)) : null,
        // Apple serves the cover at any size
        cover: result.artworkUrl100 ? result.artworkUrl100.replace('100x100bb', '300x300bb') : null,
        preview: result.previewUrl || null,
    };
    song.spotify = serviceSearch('https://open.spotify.com/search/', song);
    song.youtube = serviceSearch('https://www.youtube.com/results?search_query=', song);
    return song;
}

// Songs matching the query, each with a preview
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

// "SOMEBODY (feat
function simplify(text) {
    return String(text || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
        .replace(/\(.*?\)|\[.*?\]/g, '')
        .split(' - ')[0]
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

// "Terrace Martin, Robert Glasper & Kamasi Washington" -> each name
function artistsOf(text) {
    return String(text || '')
        .split(/,|&|\bfeat\.?|\bft\.?|\bwith\b|\bx\b/i)
        .map(simplify)
        .filter(Boolean);
}

// The same artist if any one name on one side appears on the other
function sameArtist(a, b) {
    const left = artistsOf(a);
    const right = artistsOf(b);
    return left.some((name) => right.some((other) => other.includes(name) || name.includes(other)));
}

const previewCache = new Map();   // "title|artist" -> preview url, or null

// Apple's preview of a song we know the title and artist of
export async function findPreview(song) {
    const key = `${song.title}|${song.artist}`.toLowerCase();
    if (previewCache.has(key)) return previewCache.get(key);

    // Search with the plain title and only the first artist: "(feat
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
        // undefined, not null: "could not ask"
        return undefined;
    }
    previewCache.set(key, url);
    return url;
}
