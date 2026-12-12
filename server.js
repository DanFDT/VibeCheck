// VibeCheck server (Node.js + Express)
// Serves the site, has a small API, and loads the starter data on startup.
// Posts, accounts and photos live in Supabase.

import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seed } from './seed.js';

const app = express();
const root = path.dirname(fileURLToPath(import.meta.url));
const port = process.env.PORT || 3000;

// server files that shouldn't be downloadable from the site
const hidden = /^\/(node_modules|seed|server\.js|seed\.js|package(-lock)?\.json)(\/|$)/i;
app.use((req, res, next) => (hidden.test(req.path) ? res.status(404).send('Not found') : next()));

app.get('/api/health', (req, res) => {
    res.json({ ok: true, time: new Date().toISOString() });
});

// Song search. iPhones get redirected to the Music app when they ask
// iTunes directly, so the browser asks here and the server asks Apple.
app.get('/api/songs/search', async (req, res) => {
    const term = String(req.query.term || '').trim().slice(0, 100);
    if (!term) return res.json({ resultCount: 0, results: [] });
    const limit = Math.min(Math.max(Number(req.query.limit) || 16, 1), 50);

    const url = 'https://itunes.apple.com/search?' + new URLSearchParams({
        term,
        media: 'music',
        entity: 'song',
        limit: String(limit),
        country: 'US',
    });

    try {
        const apple = await fetch(url, { headers: { 'User-Agent': 'VibeCheck song search' } });
        if (!apple.ok) return res.status(502).json({ error: `Apple said ${apple.status}` });
        res.set('Cache-Control', 'public, max-age=3600');
        res.type('json').send(await apple.text());
    } catch (err) {
        res.status(502).json({ error: 'Could not reach Apple' });
    }
});

// the pages, css, js and data
app.use(express.static(root, { extensions: ['html'], dotfiles: 'ignore' }));

app.use((req, res) => res.status(404).send('Not found'));

app.listen(port, () => {
    console.log(`VibeCheck running on http://localhost:${port}`);
    seed().catch((err) => console.error('[seed] failed:', err.message));
});
