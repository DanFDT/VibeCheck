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

const ITUNES_SEARCH = 'https://itunes.apple.com/search';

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
    const params = new URLSearchParams({
        term: query,
        media: 'music',
        entity: 'song',
        limit: String(limit * 2),
    });
    const response = await fetch(`${ITUNES_SEARCH}?${params}`, { signal });
    if (!response.ok) throw new Error(`Search failed (${response.status}).`);
    const { results = [] } = await response.json();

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
