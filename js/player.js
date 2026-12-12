// Plays the song of whichever post you are looking at, and only that one

import { findPreview } from './itunes.js';

const SPOTIFY_API = 'https://open.spotify.com/embed/iframe-api/v1';
const VISIBLE_ENOUGH = 0.5;
export const MUTE_EVENT = 'vibecheck:mute';
const MUTE_KEY = 'vibecheck-muted';

let apiReady = null;
let unlocked = false;
let activeEntry = null;
let observer = null;
const entries = new Map();   // card element -> entry

// One volume for the whole feed, not one per post
let volume = 0.3;

let muted = false;
try { muted = localStorage.getItem(MUTE_KEY) === '1'; } catch (err) { /* storage blocked */  }

function volumeFor(entry) {
    return muted && !entry.ignoreMute ? 0 : volume;
}

// What the mute buttons should show: no sound until audio is unlocked
export function isSilent() {
    return muted || !unlocked;
}

export function toggleMute() {
    // The tap on the button is itself the gesture that unlocks audio
    if (!unlocked) {
        muted = false;
        unlock();
    } else {
        muted = !muted;
    }
    try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch (err) { /* ignore */  }
    for (const entry of entries.values()) {
        if (!entry.controller) continue;
        try { entry.controller.setVolume(volumeFor(entry)); } catch (err) { /* ignore */  }
    }
    // A Spotify song cannot be turned down, only stopped and restarted
    if (activeEntry && activeEntry.kind === 'spotify' && !activeEntry.ignoreMute) {
        if (muted) {
            try { activeEntry.controller.pause(); } catch (err) { /* ignore */  }
        } else {
            startEntry(activeEntry);
        }
    }
    document.dispatchEvent(new CustomEvent(MUTE_EVENT));
    return isSilent();
}

export function trackUriFrom(spotifyUrl) {
    const match = /\/track\/([A-Za-z0-9]+)/.exec(String(spotifyUrl || ''));
    return match ? `spotify:track:${match[1]}` : null;
}

// A song can be heard in one of two ways: a Spotify track, through the embed
export function canPlay(song) {
    return Boolean(song && (trackUriFrom(song.spotify) || song.preview));
}

// The preview player
function createAudioController(url, { onError } = {}) {
    const audio = new Audio();
    audio.preload = 'none';
    audio.src = url;
    const updates = [];
    // The file itself failed (gone, blocked, cut off): say so
    audio.addEventListener('error', () => {
        if (onError && audio.getAttribute('src')) onError(audio.error);
    });

    const emit = () => {
        const data = {
            isPaused: audio.paused,
            position: audio.currentTime * 1000,
            duration: (Number.isFinite(audio.duration) ? audio.duration : 30) * 1000,
        };
        for (const listener of updates) listener({ data });
    };
    for (const name of ['play', 'pause', 'timeupdate', 'ended', 'loadedmetadata']) {
        audio.addEventListener(name, emit);
    }

    return {
        addListener(name, listener) {
            if (name === 'ready') listener();
            else if (name === 'playback_update') updates.push(listener);
        },
        // Returns the browser's promise
        play() {
            return audio.play();
        },
        pause() { audio.pause(); },
        preload() {
            audio.preload = 'auto';
            audio.load();
        },
        seek(seconds) { audio.currentTime = seconds; },
        setVolume(fraction) {
            audio.volume = fraction;
            // iOS Safari ignores audio.volume (it's read-only there); muted is respected
            audio.muted = fraction === 0;
        },
        destroy() {
            audio.pause();
            audio.removeAttribute('src');
            audio.load();
        },
    };
}

function loadSpotifyApi() {
    if (apiReady) return apiReady;
    apiReady = new Promise((resolve, reject) => {
        window.onSpotifyIframeApiReady = (IFrameAPI) => resolve(IFrameAPI);
        const script = document.createElement('script');
        script.src = SPOTIFY_API;
        script.async = true;
        script.addEventListener('error', () => {
            script.remove();
            apiReady = null;
            reject(new Error('Could not load the player.'));
        });
        document.head.appendChild(script);
    });
    return apiReady;
}

function report(entry, state, detail) {
    entry.state = state;
    if (entry.onState) entry.onState(state, detail || {});
}

// Where a song's sound comes from, in order of preference
async function ensureController(entry) {
    if (entry.controller) return entry.controller;
    if (entry.building) return entry.building;

    entry.building = (async () => {
        try {
            await resolvePreview(entry);
            if (entry.controller) return entry.controller;   // warmed meanwhile
            if (entry.previewUrl) return useAudio(entry);
            if (!entry.trackUri) {
                report(entry, 'failed');
                return null;
            }

            const IFrameAPI = await loadSpotifyApi();
            await new Promise((resolve, reject) => {
                // If the embed never comes up
                const giveUp = setTimeout(() => reject(new Error('Spotify embed did not load')), 10000);
                IFrameAPI.createController(
                    entry.host,
                    { uri: entry.trackUri, width: '100%', height: 80 },
                    (controller) => {
                        clearTimeout(giveUp);
                        entry.controller = controller;
                        entry.kind = 'spotify';

                        // The controller exists before the embed inside it can accept commands
                        entry.ready = new Promise((readyResolve) => {
                            controller.addListener('ready', readyResolve);
                            // Some versions fire 'ready' before this listener attaches, so do not wait forever
                            setTimeout(readyResolve, 4000);
                        });

                        listenForUpdates(entry, controller);
                        resolve();
                    }
                );
            });
        } catch (err) {
            // Back to idle rather than failed: the button stays usable and the next press is a retry
            console.warn('[vibecheck] player unavailable:', err);
            report(entry, 'idle');
        } finally {
            entry.building = null;
        }
        return entry.controller;
    })();
    return entry.building;
}

// Look up the song's preview once; remember when Apple has none
async function resolvePreview(entry) {
    if (entry.previewUrl || entry.noPreview || !entry.song) return;
    const url = await findPreview(entry.song);
    if (url) entry.previewUrl = url;
    else if (url === null) entry.noPreview = true;
    // undefined: the lookup failed on the network
}

function useAudio(entry) {
    const controller = createAudioController(entry.previewUrl, {
        onError: (err) => previewBroke(entry, err),
    });
    entry.kind = 'audio';
    entry.ready = Promise.resolve();
    listenForUpdates(entry, controller);
    entry.controller = controller;
    try { controller.setVolume(volumeFor(entry)); } catch (err) { /* ignore */  }
    return controller;
}

// Get a card's song ready before it is needed
async function warm(entry) {
    if (entry.controller || entry.building || entry.warming) return;
    entry.warming = true;
    try {
        await resolvePreview(entry);
        if (entry.controller || entries.get(entry.el) !== entry) return;
        if (entry.previewUrl) {
            useAudio(entry).preload();
        } else if (entry.trackUri) {
            // The odd song Apple does not have: build its Spotify player now
            ensureController(entry);
        }
    } catch (err) {
        // warming is a bonus; playing will try again
    } finally {
        entry.warming = false;
    }
}

// Either player reports position and paused state
function listenForUpdates(entry, controller) {
    controller.addListener('playback_update', (event) => {
        const data = (event && event.data) || {};
        const paused = data.isPaused !== false;
        // Both report milliseconds
        entry.position = (data.position || 0) / 1000;
        entry.duration = (data.duration || 0) / 1000;
        entry.reportedAt = performance.now();
        // The safety net: only the active song may make a sound
        if (!paused && activeEntry !== entry) {
            try { controller.pause(); } catch (err) { /* ignore */  }
            return;
        }
        if (!paused) entry.started = true;
        // An <audio> preview reports itself paused at the very end
        if (paused && entry.duration && entry.position >= entry.duration - 0.5 && loopIfEnded(entry, entry.position)) return;
        report(entry, paused ? 'paused' : 'playing', {
            position: shownPosition(entry),
            duration: entry.duration,
        });
        entry.el.classList.toggle('is-playing', !paused);
        if (!paused) startTicker();
    });
}

// A smooth progress line
let ticker = null;

function shownPosition(entry) {
    let position = entry.position || 0;
    if (entry.state === 'playing' && entry.reportedAt) {
        position += (performance.now() - entry.reportedAt) / 1000;
    }
    if (entry.duration) position = Math.min(entry.duration, position);

    // A report can land a fraction behind what is already on screen
    const shown = entry.shown || 0;
    if (position < shown && shown - position < 1) position = shown;
    entry.shown = position;
    return position;
}

function tick() {
    ticker = null;
    let playing = false;
    for (const entry of entries.values()) {
        if (entry.state !== 'playing' || !entry.duration) continue;
        playing = true;
        const position = shownPosition(entry);
        // Spotify does not always say when a track ends, so watch the clock as well as the reports
        if (loopIfEnded(entry, position)) continue;
        if (entry.onState) entry.onState('playing', { position, duration: entry.duration });
    }
    if (playing) ticker = requestAnimationFrame(tick);
}

// A feed card whose song reaches the end, while you are still on it
function loopIfEnded(entry, position) {
    if (!entry.follow || activeEntry !== entry || !entry.controller) return false;
    if (position < entry.duration - 0.05) return false;
    const now = performance.now();
    if (entry.loopedAt && now - entry.loopedAt < 1500) return true;   // already on it
    entry.loopedAt = now;

    entry.position = 0;
    entry.shown = 0;
    entry.reportedAt = now;
    try {
        entry.controller.seek(0);
        const attempt = entry.controller.play();
        if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {});
    } catch (err) {
        console.warn('[vibecheck] could not loop the song:', err);
    }
    if (entry.onState) entry.onState('playing', { position: 0, duration: entry.duration });
    return true;
}

function startTicker() {
    if (!ticker) ticker = requestAnimationFrame(tick);
}

function pauseOthers(except) {
    for (const entry of entries.values()) {
        if (entry === except) continue;
        const wasOn = entry.state === 'playing' || entry.state === 'loading';
        // Pause every other song, not only the ones that say they are playing
        if (entry.controller) {
            try { entry.controller.pause(); } catch (err) { /* already gone */  }
        }
        entry.el.classList.remove('is-playing');

        // A feed card that scrolls away, or a song in a list when another is tapped
        if (entry.restart && (wasOn || entry.position)) {
            if (entry.controller) {
                try { entry.controller.seek(0); } catch (err) { /* ignore */  }
            }
            entry.position = 0;
            entry.shown = 0;
            entry.reportedAt = 0;
            report(entry, 'paused', { position: 0, duration: entry.duration || 0 });
            continue;
        }
        // A card still loading when another starts would otherwise keep its spinner
        if (wasOn) report(entry, 'paused');
    }
}

async function startEntry(entry) {
    pauseOthers(entry);
    if (!entry.controller) report(entry, 'loading');
    const controller = await ensureController(entry);
    if (!controller || activeEntry !== entry) return;

    if (entry.ready) await entry.ready;
    if (activeEntry !== entry) return;

    try { controller.setVolume(volumeFor(entry)); } catch (err) { /* older embed */  }

    // The Spotify embed has no volume, so muted means not playing it
    if (entry.kind === 'spotify' && volumeFor(entry) === 0) {
        report(entry, 'paused');
        return;
    }

    try {
        const attempt = controller.play();
        if (attempt && typeof attempt.catch === 'function') {
            attempt.catch((err) => playRefused(entry, err));
        }
        // The embed can come up paused even after play()
        setTimeout(() => {
            if (activeEntry === entry && entry.state !== 'playing' && unlocked) {
                try {
                    const again = controller.play();
                    if (again && typeof again.catch === 'function') again.catch(() => {});
                } catch (err) { /* ignore */  }
            }
        }, 900);
        // Still silent a while later means Spotify will not play this track here at all
        if (entry.kind === 'spotify') {
            setTimeout(() => {
                if (activeEntry === entry && !entry.started) fallBackToPreview(entry);
            }, SPOTIFY_GRACE_MS);
        }
    } catch (err) {
        console.warn('[vibecheck] could not start playback:', err);
    }
}

// Swap a Spotify track that will not play
const SPOTIFY_GRACE_MS = 3000;

async function fallBackToPreview(entry) {
    if (entry.kind !== 'spotify' || entry.fallingBack) return;
    entry.fallingBack = true;
    console.info('[vibecheck] Spotify will not play', entry.trackUri, '- trying a preview');

    // The preview was already looked up before Spotify was tried
    entry.noPreview = false;
    await resolvePreview(entry);
    entry.fallingBack = false;
    if (!entries.has(entry.el)) return;   // the card was removed meanwhile
    if (!entry.previewUrl) {
        report(entry, 'failed');
        return;
    }

    try { entry.controller.destroy(); } catch (err) { /* already gone */  }
    entry.controller = null;
    entry.position = 0;
    entry.shown = 0;
    if (activeEntry === entry) await startEntry(entry);
}

// The browser said no
function playRefused(entry, err) {
    if (err && err.name === 'NotAllowedError') {
        unlocked = false;
        document.body.classList.remove('audio-unlocked');
        watchForUnlock.watching = false;
        watchForUnlock();
        document.dispatchEvent(new CustomEvent(MUTE_EVENT));
        report(entry, 'paused');
        return;
    }
    if (err && err.name === 'AbortError') return;   // paused or swapped before it began
    console.warn('[vibecheck] preview would not play:', err);
    report(entry, 'paused');
}

// The preview file failed to load
async function previewBroke(entry, err) {
    console.warn('[vibecheck] preview failed to load:', entry.previewUrl, err);
    if (!entries.has(entry.el)) return;
    try { entry.controller.destroy(); } catch (e) { /* already gone */  }
    entry.controller = null;
    entry.previewUrl = null;
    entry.noPreview = true;
    if (!entry.trackUri) {
        report(entry, 'failed');
        return;
    }
    if (activeEntry === entry && unlocked) await startEntry(entry);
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

// Any tap or key unlocks audio for the session
function unlock() {
    if (unlocked) return;
    unlocked = true;
    document.body.classList.add('audio-unlocked');
    document.dispatchEvent(new CustomEvent(MUTE_EVENT));
    if (activeEntry) startEntry(activeEntry);
}

// Browsers only allow sound after a gesture they count as one: a key, a mouse press
const UNLOCK_EVENTS = ['click', 'keydown', 'touchend', 'mousedown'];

function onGesture(event) {
    if (event.type === 'keydown' && event.key === 'Escape') return;   // Escape does not count
    for (const name of UNLOCK_EVENTS) document.removeEventListener(name, onGesture, true);
    watchForUnlock.watching = false;
    unlock();
}

function watchForUnlock() {
    if (unlocked || watchForUnlock.watching) return;
    watchForUnlock.watching = true;
    for (const name of UNLOCK_EVENTS) document.addEventListener(name, onGesture, true);
}

// Which feed card should be playing
const BOTTOM_ENOUGH = 0.3;

function pickBest() {
    const viewHeight = window.innerHeight;
    const doc = document.documentElement;
    const atBottom = window.scrollY + viewHeight >= doc.scrollHeight - 4;

    let best = null;
    let bestScore = 0;
    let lowest = null;
    for (const entry of entries.values()) {
        if (!entry.follow || !(entry.ratio > 0)) continue;
        const box = entry.el.getBoundingClientRect();
        const visible = Math.min(box.bottom, viewHeight) - Math.max(box.top, 0);
        if (visible <= 0 || box.height <= 0) continue;
        const score = visible / Math.min(box.height, viewHeight);
        if (score > bestScore) {
            best = entry;
            bestScore = score;
        }
        if (!lowest || box.top > lowest.top) lowest = { entry, top: box.top, score };
    }

    if (atBottom && lowest && lowest.score >= BOTTOM_ENOUGH) {
        setActive(lowest.entry);
        return;
    }
    if (best && bestScore >= VISIBLE_ENOUGH) setActive(best);
}

// The observer only reports when a card crosses one of its thresholds
let pickQueued = false;
function schedulePick() {
    if (pickQueued) return;
    pickQueued = true;
    requestAnimationFrame(() => {
        pickQueued = false;
        if (activeEntry && !activeEntry.follow) return;
        pickBest();
    });
}

// Sees cards up to a screen and a half before they arrive, to warm them
let warmer = null;
function makeWarmer() {
    if (warmer) return warmer;
    warmer = new IntersectionObserver((records) => {
        for (const record of records) {
            if (!record.isIntersecting) continue;
            const entry = entries.get(record.target);
            if (entry) warm(entry);
        }
    }, { rootMargin: '150% 0px 150% 0px' });
    return warmer;
}

function makeObserver() {
    if (observer) return observer;
    observer = new IntersectionObserver((records) => {
        for (const record of records) {
            const entry = entries.get(record.target);
            if (entry) entry.ratio = record.intersectionRatio;
        }
        // An opened post or a compose preview keeps the floor until it is put away
        if (activeEntry && !activeEntry.follow) return;
        pickBest();
    }, { threshold: [0, 0.25, 0.5, 0.6, 0.75, 1] });
    window.addEventListener('scroll', schedulePick, { passive: true });
    window.addEventListener('resize', schedulePick, { passive: true });
    return observer;
}

// The card's own play button
export async function togglePlay(card) {
    const entry = entries.get(card);
    if (!entry) return;

    if (!unlocked) {
        unlocked = true;
        document.body.classList.add('audio-unlocked');
        document.dispatchEvent(new CustomEvent(MUTE_EVENT));
    }

    if (entry.state === 'playing') {
        if (entry.controller) entry.controller.pause();
        return;
    }
    activeEntry = entry;
    await startEntry(entry);
}

// Jump to a point in the track
export async function seekTo(card, seconds) {
    const entry = entries.get(card);
    if (!entry || !entry.controller) return;
    // Jump the shown position now, rather than waiting for the next report
    entry.position = Math.max(0, seconds);
    entry.shown = entry.position;
    entry.reportedAt = performance.now();
    try {
        entry.controller.seek(Math.max(0, seconds));
    } catch (err) {
        console.warn('[vibecheck] seek failed:', err);
    }
}

// Volume runs 0 to 1
export function setVolume(fraction) {
    volume = Math.min(1, Math.max(0, Number(fraction) || 0));
    for (const entry of entries.values()) {
        if (!entry.controller) continue;
        try { entry.controller.setVolume(volumeFor(entry)); } catch (err) { /* ignore */  }
    }
    return volume;
}

export function volumeOf() {
    return volume;
}

export function durationOf(card) {
    const entry = entries.get(card);
    return entry ? entry.duration || 0 : 0;
}

// Hand a card to the player
export function registerPost(card, host, song, onState, { follow = true, ignoreMute = false, restart = follow } = {}) {
    if (!canPlay(song) || !host) return false;
    const trackUri = trackUriFrom(song.spotify);
    const previewUrl = song.preview || null;

    entries.set(card, {
        el: card, host, trackUri, previewUrl, song, follow, ignoreMute, restart,
        controller: null, building: null,
        ratio: 0, state: 'idle', onState,
        position: 0, duration: 0,
    });
    if (follow) {
        makeObserver().observe(card);
        makeWarmer().observe(card);
        watchForUnlock();
    }
    return true;
}

export function forgetPost(card) {
    const entry = entries.get(card);
    if (!entry) return;
    if (entry.controller) {
        try { entry.controller.destroy(); } catch (err) { /* ignore */  }
    }
    if (observer) observer.unobserve(card);
    if (warmer) warmer.unobserve(card);
    entries.delete(card);
    // Putting away the post that was playing hands the sound back to the feed card on screen
    if (activeEntry === entry) {
        activeEntry = null;
        pickBest();
    }
}

export function resetPlayer() {
    // Clear the active card first
    activeEntry = null;
    for (const card of [...entries.keys()]) forgetPost(card);
}

export function isUnlocked() {
    return unlocked;
}
