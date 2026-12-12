/*
 * song-search: a Supabase Edge Function that passes a song search on to
 * Apple's iTunes Search API and hands back Apple's answer unchanged.
 *
 * Why it exists: Apple will not answer this search from an iPhone. A
 * request with an iPhone browser's user agent gets redirected to the
 * Music app (a musics:// link), which a web page cannot follow, so song
 * search failed on every iPhone. From here the request comes from a
 * server, which Apple answers like any other.
 *
 * On Render, the site tries its Express search endpoint first. GitHub
 * Pages starts with direct Apple requests. This function is a fallback
 * when the earlier search sources fail; successful sources are reused.
 *
 * Deployed from the Supabase dashboard (Edge Functions -> Via editor),
 * named song-search. Verify JWT is on, so the site sends its
 * publishable key with each search, the same key as every other request.
 */

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'apikey, authorization, content-type',
};

function reply(body: string, status = 200, cache = 'no-store') {
    return new Response(body, {
        status,
        headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache },
    });
}

Deno.serve(async (request) => {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (request.method !== 'GET') return reply('{"error":"GET only"}', 405);

    const params = new URL(request.url).searchParams;
    const term = (params.get('term') || '').trim().slice(0, 100);
    if (!term) return reply('{"resultCount":0,"results":[]}');
    const limit = Math.min(Math.max(Number(params.get('limit')) || 16, 1), 50);

    const apple = new URL('https://itunes.apple.com/search');
    apple.search = new URLSearchParams({
        term,
        media: 'music',
        entity: 'song',
        limit: String(limit),
        country: 'US',
    }).toString();

    try {
        const response = await fetch(apple, { headers: { 'User-Agent': 'VibeCheck song search' } });
        const body = await response.text();
        if (!response.ok) return reply(`{"error":"Apple said ${response.status}"}`, 502);
        // The same search an hour later gives the same songs, so let the
        // browser and Supabase's edge keep it that long.
        return reply(body, 200, 'public, max-age=3600');
    } catch (_err) {
        return reply('{"error":"Could not reach Apple"}', 502);
    }
});
