/*
 * player.js
 *
 * Plays the song of whichever post you are looking at, and only that one.
 *
 * How it works
 * ------------
 * An IntersectionObserver watches every post. The one covering most of the
 * screen becomes active; when that changes, the old track pauses and the
 * new one starts.
 *
 * The Spotify iframe is created lazily, the first time a post actually
 * needs it, and it is collapsed to nothing: the controls people see belong
 * to the song card, so the embed is the audio engine rather than the
 * interface. Each card still links out to Spotify and YouTube.
 *
 * The honest part about autoplay
 * ------------------------------
 * Browsers refuse to start audio before the user has interacted with the
 * page, which no amount of code gets around. So the first play needs a
 * tap. After it, the page is unlocked for the session and scrolling swaps
 * tracks on its own.
 */

const SPOTIFY_API = 'https://open.spotify.com/embed/iframe-api/v1';
const VISIBLE_ENOUGH = 0.6;

let apiReady = null;
let unlocked = false;
let activeEntry = null;
let observer = null;
const entries = new Map();   // card element -> entry

export function trackUriFrom(spotifyUrl) {
    const match = /\/track\/([A-Za-z0-9]+)/.exec(String(spotifyUrl || ''));
    return match ? `spotify:track:${match[1]}` : null;
}

function loadSpotifyApi() {
    if (apiReady) return apiReady;
    apiReady = new Promise((resolve, reject) => {
        window.onSpotifyIframeApiReady = (IFrameAPI) => resolve(IFrameAPI);
        const script = document.createElement('script');
        script.src = SPOTIFY_API;
        script.async = true;
        script.addEventListener('error', () => reject(new Error('Could not load the player.')));
        document.head.appendChild(script);
    });
    return apiReady;
}

function report(entry, state, detail) {
    entry.state = state;
    if (entry.onState) entry.onState(state, detail || {});
}

async function ensureController(entry) {
    if (entry.controller) return entry.controller;
    if (entry.building) return entry.building;

    report(entry, 'loading');
    entry.building = (async () => {
        try {
            const IFrameAPI = await loadSpotifyApi();
            await new Promise((resolve) => {
                IFrameAPI.createController(
                    entry.host,
                    { uri: entry.trackUri, width: '100%', height: 80 },
                    (controller) => {
                        entry.controller = controller;

                        // The controller exists before the embed inside it
                        // can accept commands. Calling play() in between is
                        // silently ignored, so hold it until 'ready'.
                        entry.ready = new Promise((readyResolve) => {
                            controller.addListener('ready', readyResolve);
                            // Some versions fire 'ready' before this
                            // listener attaches, so do not wait forever.
                            setTimeout(readyResolve, 4000);
                        });

                        // Spotify reports position and paused state; mirror
                        // it so the card's button never lies about what the
                        // audio is doing.
                        controller.addListener('playback_update', (event) => {
                            const data = (event && event.data) || {};
                            const paused = data.isPaused !== false;
                            // Spotify reports milliseconds.
                            entry.position = (data.position || 0) / 1000;
                            entry.duration = (data.duration || 0) / 1000;
                            report(entry, paused ? 'paused' : 'playing', {
                                position: entry.position,
                                duration: entry.duration,
                            });
                            entry.el.classList.toggle('is-playing', !paused);
                        });
                        resolve();
                    }
                );
            });
        } catch (err) {
            console.warn('[vibecheck] player unavailable:', err);
            report(entry, 'failed');
        } finally {
            entry.building = null;
        }
        return entry.controller;
    })();
    return entry.building;
}

function pauseOthers(except) {
    for (const entry of entries.values()) {
        if (entry === except) continue;
        if (entry.controller) {
            try { entry.controller.pause(); } catch (err) { /* already gone */ }
        }
        entry.el.classList.remove('is-playing');
        if (entry.state === 'playing') report(entry, 'paused');
    }
}

async function startEntry(entry) {
    pauseOthers(entry);
    const controller = await ensureController(entry);
    if (!controller || activeEntry !== entry) return;

    if (entry.ready) await entry.ready;
    if (activeEntry !== entry) return;

    try {
        controller.play();
        // The embed can come up paused even after play(); nudge it once
        // rather than leaving a card that claims to be playing silence.
        setTimeout(() => {
            if (activeEntry === entry && entry.state !== 'playing') {
                try { controller.play(); } catch (err) { /* ignore */ }
            }
        }, 900);
    } catch (err) {
        console.warn('[vibecheck] could not start playback:', err);
    }
}

async function setActive(entry) {
    if (activeEntry === entry) return;
    activeEntry = entry;
    if (!unlocked) {
        pauseOthers(entry);
        return;
    }
    await startEntry(entry);
}

/* Any tap or key unlocks audio for the session. */
function watchForUnlock() {
    if (unlocked || watchForUnlock.watching) return;
    watchForUnlock.watching = true;
    const unlock = () => {
        if (unlocked) return;
        unlocked = true;
        document.body.classList.add('audio-unlocked');
        if (activeEntry) startEntry(activeEntry);
    };
    document.addEventListener('pointerdown', unlock, { once: true });
    document.addEventListener('keydown', unlock, { once: true });
}

function makeObserver() {
    if (observer) return observer;
    observer = new IntersectionObserver((records) => {
        for (const record of records) {
            const entry = entries.get(record.target);
            if (entry) entry.ratio = record.intersectionRatio;
        }
        let best = null;
        for (const entry of entries.values()) {
            if (!best || (entry.ratio || 0) > (best.ratio || 0)) best = entry;
        }
        if (best && (best.ratio || 0) >= VISIBLE_ENOUGH) setActive(best);
    }, { threshold: [0, 0.25, 0.5, 0.6, 0.75, 1] });
    return observer;
}

/*
 * The card's own play button. Tapping it also counts as the unlock
 * gesture, so the very first tap both unlocks audio and starts that song.
 */
export async function togglePlay(card) {
    const entry = entries.get(card);
    if (!entry) return;

    unlocked = true;
    document.body.classList.add('audio-unlocked');

    if (entry.state === 'playing') {
        if (entry.controller) entry.controller.pause();
        return;
    }
    activeEntry = entry;
    await startEntry(entry);
}

/*
 * Jump to a point in the track. Called while dragging the scrub bar, so it
 * has to tolerate being hit many times a second: if the embed is not up
 * yet there is simply nothing to seek.
 */
export async function seekTo(card, seconds) {
    const entry = entries.get(card);
    if (!entry || !entry.controller) return;
    try {
        entry.controller.seek(Math.max(0, seconds));
    } catch (err) {
        console.warn('[vibecheck] seek failed:', err);
    }
}

export function durationOf(card) {
    const entry = entries.get(card);
    return entry ? entry.duration || 0 : 0;
}

export function registerPost(card, host, spotifyUrl, onState) {
    const trackUri = trackUriFrom(spotifyUrl);
    if (!trackUri || !host) return false;

    entries.set(card, {
        el: card, host, trackUri,
        controller: null, building: null,
        ratio: 0, state: 'idle', onState,
        position: 0, duration: 0,
    });
    makeObserver().observe(card);
    watchForUnlock();
    return true;
}

export function forgetPost(card) {
    const entry = entries.get(card);
    if (!entry) return;
    if (entry.controller) {
        try { entry.controller.destroy(); } catch (err) { /* ignore */ }
    }
    if (observer) observer.unobserve(card);
    entries.delete(card);
    if (activeEntry === entry) activeEntry = null;
}

export function resetPlayer() {
    for (const card of [...entries.keys()]) forgetPost(card);
    activeEntry = null;
}

export function isUnlocked() {
    return unlocked;
}
