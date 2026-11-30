/*
 * compose.js
 *
 * The New post page, kept to three steps on one screen:
 *
 *   1. a photo: the camera on a phone, the gallery or a file picker, drag
 *      and drop, or paste
 *   2. a song: the mood model reads the photo on its own and suggests
 *      songs, or you search the whole list by title or artist
 *   3. an optional caption, then Post
 *
 * Nothing waits on a button press that has only one sensible answer, so
 * picking a photo starts the mood read straight away.
 */

import { loadModel, onModelProgress, isModelReady } from './model.js';
import { recommend, loadSongs, PAGE_SIZE } from './recommend.js';
import { initPage, onUserChange } from './page.js';
import { isSignedIn, uploadPhotos, createPost, isConfigured } from './api.js';
import { renderSongCard } from './song-card.js';
import { renderGallery } from './feed.js';
import { createCamera } from './camera.js';
import { searchItunes, findPreview } from './itunes.js';
import { setIcon } from './icons.js';
import { registerPost, forgetPost } from './player.js';
import { resizeImage } from './resize.js';
import { flashToast } from './toast.js';
import { FEED_WINDOW_HOURS } from './config.js';

// The same top bar, tab bar and sign in dialog as the feed.
initPage();

// Signing in or out here changes everything this page can do, including
// whether the ~100 MB model is worth loading, so start the page over.
onUserChange(() => window.location.reload());

// Seven moods matching the --mood-* CSS tokens, each with several prompts.
// SigLIP is trained on web alt-text, so it scores literal descriptions of
// what is visible in the frame far higher than abstract mood words. Each
// mood needs prompts for the three shapes a real upload takes: one face
// close up (a selfie), a group or scene with people in it, and a photo with
// no people at all. Missing any one of those makes the mood unreachable for
// a whole category of photo.
const MOOD_PROMPTS = {
    joyful:     ['a selfie of a smiling person', 'a photo of people smiling and laughing', 'a photo of a happy celebration', 'a bright cheerful sunny photo'],
    melancholy: ['a photo of a person looking sad', 'a photo of a sad crying person', 'a photo of a lonely person sitting alone', 'a grey rainy gloomy photo'],
    tense:      ['a photo of a person with an angry face', 'a photo of an angry shouting person', 'a photo of a fight or conflict', 'a harsh aggressive photo'],
    romantic:   ['a photo of a couple on a date', 'a romantic photo of a couple', 'a photo of a man and a woman embracing'],
    calm:       ['a photo of a quiet empty landscape', 'a photo of a peaceful forest or lake', 'a soft minimal photo of nature'],
    nostalgic:  ['a photo of an old historic building', 'a nostalgic photo of an old place', 'an old faded vintage photograph'],
    dark:       ['a dark photo taken at night', 'a photo of a city at night with lights', 'a moody dark shadowy photo'],
};

// Below this raw sigmoid score the model is not recognising any mood, it is
// just ranking noise. Without this the page always names a confident winner,
// because dividing by the sum turns any seven numbers into tidy percentages.
//
// Measured on the sample set: real matches run from 7.0e-4 (the weakest) up
// to 7.7e-1, while random noise tops out at 2.1e-4 and a page of text at
// 4.9e-5. Treat it as a guard against obvious nonsense rather than a real
// confidence measure.
const CONFIDENCE_FLOOR = 3e-4;

// One flat list goes to the model; the Map takes each prompt back to its mood.
const MOOD_LABELS = Object.values(MOOD_PROMPTS).flat();
const PROMPT_TO_MOOD = new Map(
    Object.entries(MOOD_PROMPTS).flatMap(([mood, prompts]) => prompts.map((prompt) => [prompt, mood]))
);

// Preload the model and the song list on page open, so both are usually
// ready by the time a photo has been picked. Signed out visitors cannot
// post, so they skip the ~100 MB download.
const topLoader = isSignedIn() ? createTopLoader() : null;
if (topLoader) {
    onModelProgress((event) => {
        if (!event) return;
        if (event.status === 'progress' && typeof event.progress === 'number') {
            topLoader.update(event.progress);
        } else if (event.status === 'ready' || event.status === 'done') {
            topLoader.done();
        }
    });
    loadModel().catch((err) => {
        console.warn('[vibecheck] model preload failed:', err);
        topLoader.fail();
    });
    loadSongs().catch((err) => {
        console.warn('[vibecheck] song list preload failed:', err);
    });
}

/* A thin bar along the top edge while the model downloads. No words: the
   mood line under the photo says what is happening when it matters. */
function createTopLoader() {
    const wrap = document.createElement('div');
    wrap.className = 'top-loader';
    wrap.setAttribute('aria-hidden', 'true');
    const bar = document.createElement('div');
    bar.className = 'top-loader__bar';
    wrap.appendChild(bar);
    document.body.prepend(wrap);
    let hideTimer = null;
    return {
        update(pct) {
            bar.style.width = pct + '%';
        },
        done() {
            bar.style.width = '100%';
            clearTimeout(hideTimer);
            hideTimer = setTimeout(() => wrap.classList.add('is-hidden'), 600);
        },
        fail() {
            wrap.classList.add('is-failed');
        },
    };
}

// ---- the page's elements ----

const pickForm = document.querySelector('[data-pick]');
const fileInput = document.querySelector('#photo');
const cameraInput = document.querySelector('[data-camera-input]');
const flow = document.querySelector('[data-flow]');
const flowGallery = document.querySelector('[data-flow-gallery]');
const moodLine = document.querySelector('[data-flow-mood]');
const searchInput = document.querySelector('[data-song-search]');
const songList = document.querySelector('[data-song-list]');
const songEmpty = document.querySelector('[data-song-empty]');
const songMore = document.querySelector('[data-song-more]');
const postForm = document.querySelector('[data-post-form]');
const captionInput = postForm.querySelector('textarea');
const submitButton = document.querySelector('[data-post-submit]');
const postStatus = document.querySelector('[data-post-status]');

const MAX_PHOTOS = 10;
const SEARCH_LIMIT = 8;

// ---- what is being composed ----

let photos = [];              // the picked files, in order; the mood is read from the first
let previewUrls = [];         // object URLs for those files, same order
let photoMood = null;         // the mood the model read, or null if it was unsure
let photoMoodScore = null;
let moodGuess = 'calm';      // the closest mood even when the model was unsure
let chosenSong = null;
let chosenSongMood = null;    // the mood the chosen song is filed under
let suggestions = [];         // the recommended queue for this photo
let suggestionsShown = 0;
let readToken = 0;            // bumps on every new photo, so a slow read of an old one is ignored

/* ---- step 1: the photo ---- */

// A phone (coarse pointer) gets a Camera button, and its picker is the
// gallery. A computer gets an Upload button plus drag and drop.
const isPhone = window.matchMedia('(pointer: coarse)').matches;
const cameraOption = document.querySelector('[data-camera-option]');
const pickLabel = document.querySelector('[data-pick-label]');
cameraOption.hidden = !isPhone;
pickLabel.textContent = isPhone ? 'Gallery' : 'Upload';
document.querySelector('[data-drop-hint]').hidden = isPhone;

/*
 * On a phone, open the camera right where the photo goes, so a picture can
 * be taken straight away. Below it, one tap opens the gallery: a website
 * is never allowed to open someone's photos by itself. If the camera does
 * not start (no permission, no camera), the Camera and Gallery buttons
 * above are what stays.
 */
const camera = createCamera({
    box: document.querySelector('[data-camera]'),
    video: document.querySelector('[data-camera-view]'),
    shutter: document.querySelector('[data-camera-shutter]'),
    flip: document.querySelector('[data-camera-flip]'),
    onPhoto: (file) => handleFiles([file]),
});

async function openCamera() {
    if (!isPhone || !isSignedIn()) return;
    const live = await camera.start();
    if (!live) return;
    // The viewfinder takes the camera button's place; the gallery becomes
    // a slim bar under it.
    cameraOption.hidden = true;
    pickForm.classList.add('has-camera');
    pickLabel.textContent = 'Choose from gallery';
}

openCamera();


function isImage(file) {
    return file && typeof file.type === 'string' && file.type.startsWith('image/');
}

function handleFiles(files) {
    // Drag-drop and paste listen on window, so they fire even on the signed
    // out view where there is nowhere to put a preview.
    if (!isSignedIn()) return;

    const images = (files || []).filter(isImage);
    if (images.length === 0) return;

    camera.stop();
    releasePreviews();
    photos = images.slice(0, MAX_PHOTOS);
    previewUrls = photos.map((file) => URL.createObjectURL(file));

    showPhotos();
    readMood();
}

/*
 * Every picked photo, in the same gallery the feed uses: swipe or drag
 * between them, with dots and a 1/3 counter. Measuring the photos first
 * gives the gallery the post's real shape from the start, instead of a
 * jump once the first photo loads.
 */
async function showPhotos() {
    const urls = previewUrls;
    const sizes = await Promise.all(urls.map(readImageSize));
    if (urls !== previewUrls) return;   // newer photos were picked meanwhile

    const gallery = renderGallery(urls.map((url, i) => ({ url, ...sizes[i] })), 'Your photo');
    flowGallery.replaceChildren(gallery);

    pickForm.hidden = true;
    flow.hidden = false;
    postStatus.hidden = true;
}

function releasePreviews() {
    for (const url of previewUrls) URL.revokeObjectURL(url);
    previewUrls = [];
}

function startOver() {
    readToken += 1;
    releasePreviews();
    flowGallery.replaceChildren();
    photos = [];
    photoMood = null;
    photoMoodScore = null;
    moodGuess = 'calm';
    suggestions = [];
    chooseSong(null, null);
    searchInput.value = '';
    showItems([]);
    fileInput.value = '';
    if (cameraInput) cameraInput.value = '';
    flow.hidden = true;
    pickForm.hidden = false;
    openCamera();
}

/* ---- step 2: the mood, then the songs ---- */

function setMood(text, kind = '') {
    moodLine.className = 'flow__mood' + (kind ? ` flow__mood--${kind}` : '');
    moodLine.textContent = text;
}

function showMoodChip(mood) {
    moodLine.className = 'flow__mood';
    const chip = document.createElement('span');
    chip.className = `mood-chip mood-chip--${mood}`;
    chip.textContent = formatMood(mood);
    moodLine.replaceChildren(chip);
}

async function readMood() {
    const token = ++readToken;
    photoMood = null;
    photoMoodScore = null;
    moodGuess = 'calm';
    suggestions = [];
    chooseSong(null, null);
    renderSongs();

    setMood('Reading the mood...', 'busy');
    const unsubscribe = onModelProgress((e) => {
        if (token !== readToken || isModelReady()) return;
        if (e && e.status === 'progress' && typeof e.progress === 'number') {
            setMood(`Getting ready... ${Math.round(e.progress)}%`, 'busy');
        }
    });

    try {
        const classifier = await loadModel();
        unsubscribe();
        if (token !== readToken) return;
        setMood('Reading the mood...', 'busy');

        const raw = await classifier(previewUrls[0], MOOD_LABELS);
        if (token !== readToken) return;

        // SigLIP scores every prompt on its own with a sigmoid, so the scores
        // do not add up to 1. A mood takes the score of its strongest prompt;
        // summing or averaging would punish a mood for having prompts that
        // do not apply to this particular photo.
        const best = new Map();
        for (const { label, score } of raw) {
            const mood = PROMPT_TO_MOOD.get(label);
            if (!mood) continue;
            if (!best.has(mood) || score > best.get(mood)) best.set(mood, score);
        }
        const scored = [...best]
            .map(([mood, score]) => ({ mood, score }))
            .sort((a, b) => b.score - a.score);
        console.log('[vibecheck] mood scores:', scored);
        moodGuess = scored[0].mood;

        // Recommending from scores this low would be picking songs off
        // noise. Searching still works, and the song decides the mood.
        if (scored[0].score < CONFIDENCE_FLOOR) {
            setMood('Could not read a mood. Search for a song.', 'unsure');
            return;
        }

        photoMood = scored[0].mood;
        photoMoodScore = scored[0].score;
        showMoodChip(photoMood);

        suggestions = await recommend(scored);
        if (token !== readToken) return;
        suggestionsShown = 0;
        renderSongs();
    } catch (err) {
        unsubscribe();
        if (token !== readToken) return;
        console.error('[vibecheck] mood read failed:', err);
        setMood('Could not read a mood. Search for a song.', 'unsure');
    }
}

/*
 * The song list shows one of two things: the suggestions for this photo,
 * or, while something is typed in the search box, the search results.
 */
function renderSongs() {
    const query = searchInput.value.trim();
    if (query) {
        renderSearch(query);
        return;
    }

    searchToken += 1;   // a search still in flight should not land now
    songMore.hidden = true;
    songEmpty.hidden = true;
    if (suggestions.length === 0) {
        showItems([]);
        return;
    }

    suggestionsShown = Math.max(suggestionsShown, PAGE_SIZE);
    const visible = suggestions.slice(0, suggestionsShown);
    showItems(visible.map(({ song, mood }) => songItem(song, mood)));
    songMore.hidden = suggestionsShown >= suggestions.length;

    // The top suggestion is chosen for you, so the common case is: pick a
    // photo, press Post.
    if (!chosenSong) chooseSong(visible[0].song, visible[0].mood);
    else pinChosen();
}

songMore.addEventListener('click', () => {
    suggestionsShown += PAGE_SIZE;
    renderSongs();
});

/* ---- searching every song ---- */

/*
 * Search goes to Apple's iTunes Search API (see itunes.js): any song, each
 * with a 30 second preview to listen to before choosing it.
 */
const searchCache = new Map();   // query -> songs, so retyping costs nothing
let searchAbort = null;

async function searchSongs(query) {
    const key = query.toLowerCase();
    if (searchCache.has(key)) return searchCache.get(key);

    // Only the newest search matters; cancel the one it replaces.
    if (searchAbort) searchAbort.abort();
    searchAbort = new AbortController();

    const songs = await searchItunes(query, { limit: SEARCH_LIMIT, signal: searchAbort.signal });
    searchCache.set(key, songs);
    return songs;
}

let searchToken = 0;

async function renderSearch(query) {
    const token = ++searchToken;
    songMore.hidden = true;
    try {
        const results = await searchSongs(query);
        if (token !== searchToken) return;
        // A searched song has no mood of its own, so it wears the photo's.
        const mood = photoMood || moodGuess;
        showItems(results.map((song) => songItem(song, mood)));
        songEmpty.textContent = `No songs found for "${query}".`;
        songEmpty.hidden = results.length > 0;
        pinChosen();
    } catch (err) {
        if (err.name === 'AbortError' || token !== searchToken) return;
        console.error('[vibecheck] song search failed:', err);
        showItems([]);
        pinChosen();
        songEmpty.textContent = 'Search is not working right now. Try again in a moment.';
        songEmpty.hidden = false;
    }
}

// Search as you type, but only once the typing pauses for a moment.
let searchTimer = null;
searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderSongs, 300);
});
searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && searchInput.value) {
        event.preventDefault();
        searchInput.value = '';
        renderSongs();
    }
});

/* ---- choosing a song ---- */

/*
 * Each song is built once and kept, keyed by the song object, so a song
 * that is playing keeps playing when the list around it changes: searching
 * moves the same element rather than throwing it away. Items that drop out
 * of the list are handed back to the player in showItems.
 */
const itemsBySong = new Map();

function songItem(song, mood) {
    if (itemsBySong.has(song)) return itemsBySong.get(song);

    const item = document.createElement('li');
    item.className = 'song-card';
    item.songRef = song;

    // Passing the item as the card gives the box a play button and a
    // progress line, the same as on the feed.
    const box = renderSongCard(song, mood, { card: item });
    const preview = registerPost(item, box.embedHost, song, box.setPlayState, { follow: false, ignoreMute: true });
    if (!preview) box.classList.add('song-box--no-preview');

    const pick = document.createElement('button');
    pick.type = 'button';
    pick.className = 'song-pick';
    pick.setAttribute('aria-label', `Use ${song.title} by ${song.artist}`);
    pick.addEventListener('click', () => chooseSong(song, mood));

    item.append(box, pick);
    itemsBySong.set(song, item);
    return item;
}

/* Put these items in the list, and release the players of any that left. */
function showItems(items) {
    const keep = new Set(items);
    if (chosenSong && itemsBySong.has(chosenSong)) keep.add(itemsBySong.get(chosenSong));
    for (const [song, item] of itemsBySong) {
        if (keep.has(item)) continue;
        forgetPost(item);
        itemsBySong.delete(song);
    }
    songList.replaceChildren(...items);
}

function chooseSong(song, mood) {
    chosenSong = song;
    chosenSongMood = mood;
    submitButton.disabled = !song;
    markChosen();
}

/* The chosen song stays at the top of whichever list is showing, so
   searching never hides what is already picked. */
function pinChosen() {
    const listed = [...songList.children].some((item) => item.songRef === chosenSong);
    if (chosenSong && !listed) songList.prepend(songItem(chosenSong, chosenSongMood));
    markChosen();
}

// The song object is shared between suggestions and search results, so
// identity is enough to find it in either list.
function markChosen() {
    for (const item of songList.children) {
        const isChosen = !!chosenSong && item.songRef === chosenSong;
        item.classList.toggle('is-chosen', isChosen);
        const pick = item.querySelector('.song-pick');
        pick.setAttribute('aria-pressed', String(isChosen));
        setIcon(pick, isChosen ? 'check' : 'plus', 18);
    }
}

/* ---- step 3: caption and post ---- */

postForm.addEventListener('submit', async (event) => {
    event.preventDefault();

    const fail = (text) => {
        postStatus.textContent = text;
        postStatus.hidden = false;
        postStatus.classList.add('is-error');
    };

    if (!isConfigured()) return fail('The backend is not connected yet.');
    if (!isSignedIn()) return fail('Your session ended. Sign in again to post.');
    if (photos.length === 0) return fail('Pick a photo first.');
    if (!chosenSong) return fail('Pick a song first.');

    // The post's mood describes the photo. When the model was unsure, the
    // song's mood stands in: from the built in list that is the mood it is
    // filed under, and a searched song wears the model's closest guess.
    const mood = photoMood || chosenSongMood || moodGuess;

    submitButton.disabled = true;
    postStatus.hidden = true;

    try {
        // Shrink every photo first (about 4 MB down to about 250 KB), which
        // also gives the final pixel size to store with the post.
        submitButton.textContent = 'Preparing';
        const resized = await Promise.all(photos.map((file) => resizeImage(file)));

        // A photo the browser could not decode went through unchanged and
        // unmeasured, so measure that one from its local preview instead.
        const sizes = await Promise.all(resized.map((item, i) => (item.w
            ? { w: item.w, h: item.h }
            : readImageSize(previewUrls[i]))));

        // The photo goes to storage first, then the row. In this order a
        // failed insert leaves an unused file rather than a post pointing at
        // nothing.
        const photoUrls = await uploadPhotos(resized.map((item) => item.file), (done, total) => {
            submitButton.textContent = total > 1 ? `Uploading ${done + 1} of ${total}` : 'Uploading';
        });

        // Save the song's Apple preview with the post, so the feed can
        // start it without looking it up first.
        submitButton.textContent = 'Posting';
        const preview = chosenSong.preview || await findPreview(chosenSong);
        await createPost({
            photos: photoUrls.map((url, i) => ({ url, w: sizes[i].w, h: sizes[i].h })),
            caption: captionInput.value.trim(),
            mood,
            moodScore: photoMoodScore,
            // Store the song on the post rather than only its id, so the
            // feed renders without a second lookup and a post keeps the
            // song it was made with even if songs.json changes later.
            song: {
                title: chosenSong.title,
                artist: chosenSong.artist,
                year: chosenSong.year || null,
                cover: chosenSong.cover || null,
                spotify: chosenSong.spotify || null,
                youtube: chosenSong.youtube || null,
                preview: preview || null,
            },
        });

        flashToast(FEED_WINDOW_HOURS
            ? `Posted. Your vibe is on the feed for ${FEED_WINDOW_HOURS} hours.`
            : 'Posted.');
        window.location.href = './';
    } catch (err) {
        console.error('[vibecheck] post failed:', err);
        fail(err.message || 'Could not post. Please try again.');
        submitButton.disabled = false;
        submitButton.textContent = 'Post';
    }
});

/*
 * Reads a file's pixel dimensions. The feed stores these with the post so
 * it can reserve the right shaped box before the photo arrives.
 */
function readImageSize(url) {
    return new Promise((resolve) => {
        const probe = new Image();
        probe.onload = () => resolve({ w: probe.naturalWidth, h: probe.naturalHeight });
        probe.onerror = () => resolve({ w: 0, h: 0 });
        probe.src = url;
    });
}

function formatMood(key) {
    const names = {
        calm: 'Calm',
        joyful: 'Joyful',
        tense: 'Tense',
        melancholy: 'Melancholy',
        dark: 'Dark',
        romantic: 'Romantic',
        nostalgic: 'Nostalgic',
    };
    return names[key] || key;
}

/* ---- the ways a photo can arrive ---- */

fileInput.addEventListener('change', (event) => handleFiles([...event.target.files]));
if (cameraInput) cameraInput.addEventListener('change', (event) => handleFiles([...event.target.files]));
document.querySelector('[data-flow-change]').addEventListener('click', startOver);

let dragDepth = 0;

window.addEventListener('dragenter', (event) => {
    if (!event.dataTransfer) return;
    event.preventDefault();
    dragDepth += 1;
    document.body.classList.add('is-dropping');
});

window.addEventListener('dragover', (event) => {
    event.preventDefault();
});

window.addEventListener('dragleave', (event) => {
    event.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) document.body.classList.remove('is-dropping');
});

window.addEventListener('drop', (event) => {
    event.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('is-dropping');
    handleFiles(event.dataTransfer ? [...event.dataTransfer.files] : []);
});

window.addEventListener('paste', (event) => {
    if (!event.clipboardData) return;
    // Pasting text into the search box or the caption is just typing.
    if (event.target.closest && event.target.closest('input, textarea')) return;
    const item = [...(event.clipboardData.items || [])].find((entry) => entry.type && entry.type.startsWith('image/'));
    const file = item && item.getAsFile();
    if (file) handleFiles([file]);
});
