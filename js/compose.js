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
import { recommend, loadSongs, searchSongList, songKey, PAGE_SIZE } from './recommend.js';
import { moodFromWords, cleanMoodLabel, MOOD_LABEL_MAX } from './moods.js';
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

// Below this raw sigmoid score the model is not really recognising any mood,
// only ranking the seven by which is least wrong (food, a desk, a pet).
// The page still goes with the closest one, so there are always songs to
// pick from, but it says "closest" instead of pretending to be sure, and
// the mood can be changed with one tap.
//
// Measured on the sample set: real matches run from 7.0e-4 (the weakest) up
// to 7.7e-1, while random noise tops out at 2.1e-4 and a page of text at
// 4.9e-5.
const CONFIDENCE_FLOOR = 3e-4;

// The order the mood choices are listed in, warm to cool to dark.
const MOOD_CHOICES = ['joyful', 'romantic', 'calm', 'nostalgic', 'melancholy', 'tense', 'dark'];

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
let photoMood = null;         // the closest mood the model read, or null if it could not run
let photoMoodScore = null;
let moodGuess = 'calm';      // kept for a searched song when nothing else is known
let selectedMood = null;      // the mood the songs come from: the model's, or the one tapped
let moodPicked = false;       // true once the mood was changed by hand
let ownMood = '';            // a mood typed in, shown on the post instead of the built in name
let chosenSong = null;
let chosenSongMood = null;    // the mood the chosen song is filed under
let suggestions = [];         // the recommended queue for this photo
let suggestionsShown = 0;
let readToken = 0;            // bumps on every new photo, so a slow read of an old one is ignored
let prepared = null;          // the upload-sized copies, being made in the background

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
    prepared = null;

    // Move on to the next screen straight away, with a placeholder where
    // the photo goes, instead of a page that seems to ignore the tap.
    showPlaceholder();
    // Clear the last photo's mood and songs now, so they never show under
    // the new photo while it opens.
    readToken += 1;
    suggestions = [];
    chooseSong(null, null);
    renderSongs();
    setMood('Reading the mood...', 'busy');
    pickForm.hidden = true;
    flow.hidden = false;
    postStatus.hidden = true;

    // The photos get to paint before the mood model starts: the model's
    // work holds up the page while it runs, so starting it first is what
    // made the photo seem slow to appear.
    const picked = photos;
    showPhotos().then(() => afterPaint()).then(() => {
        if (photos === picked) readMood();
    });
}

/* Resolves after the browser has drawn the next frame. */
function afterPaint() {
    return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

function showPlaceholder() {
    const box = document.createElement('div');
    box.className = 'flow__placeholder';
    box.setAttribute('aria-label', 'Loading your photo');
    flowGallery.replaceChildren(box);
}

/*
 * The copies that will be uploaded (about 1440px, about 250 KB each).
 * Made once, in the background while a song is being picked, so pressing
 * Post does not have to wait for it. Started on first use otherwise.
 */
function preparePhotos() {
    if (!prepared) {
        const files = photos;
        prepared = Promise.all(files.map((file) => resizeImage(file)));
    }
    return prepared;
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
    prepared = null;
    photoMood = null;
    photoMoodScore = null;
    moodGuess = 'calm';
    selectedMood = null;
    moodPicked = false;
    ownMood = '';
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

/*
 * The seven moods as a row of chips, the selected one filled. The model
 * picks the first selection; a tap on any other chip swaps the songs to
 * that mood. One listener on the row handles every chip.
 */
function showMoodPicker(caption) {
    moodLine.className = 'flow__mood flow__mood--pick';

    const label = document.createElement('span');
    label.className = 'mood-pick__label';
    label.textContent = caption;

    const row = document.createElement('div');
    row.className = 'mood-pick';
    row.setAttribute('role', 'radiogroup');
    row.setAttribute('aria-label', 'Mood');
    for (const mood of MOOD_CHOICES) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `mood-pick__chip mood-chip mood-chip--${mood}`;
        chip.dataset.mood = mood;
        chip.setAttribute('role', 'radio');
        chip.setAttribute('aria-checked', String(mood === selectedMood));
        chip.textContent = formatMood(mood);
        row.appendChild(chip);
    }
    row.appendChild(renderOwnChip());
    moodLine.replaceChildren(label, row);
}

/*
 * The eighth chip: a mood of your own. Before anything is typed it reads
 * "+ Your own"; after, it shows the words, in the colour of the built in
 * mood they were matched to.
 */
function renderOwnChip() {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.dataset.own = '';
    chip.setAttribute('role', 'radio');
    chip.setAttribute('aria-checked', String(Boolean(ownMood)));
    if (ownMood) {
        chip.className = `mood-pick__chip mood-pick__chip--own mood-chip mood-chip--${selectedMood || moodGuess}`;
        chip.textContent = ownMood;
        chip.setAttribute('aria-label', `Your own mood: ${ownMood}. Tap to change it`);
    } else {
        chip.className = 'mood-pick__chip mood-pick__chip--own mood-pick__chip--add mood-chip';
        chip.textContent = '+ Your own';
    }
    return chip;
}

/* Swap the chip for a text box; Enter or tapping away keeps what was typed. */
function editOwnMood(chip) {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'mood-pick__input';
    input.maxLength = MOOD_LABEL_MAX;
    input.placeholder = 'Type a mood';
    input.value = ownMood;
    input.setAttribute('aria-label', 'Your own mood');
    input.enterKeyHint = 'done';
    input.autocomplete = 'off';
    chip.replaceWith(input);
    input.focus();

    let finished = false;
    const finish = (keep) => {
        if (finished) return;
        finished = true;
        const text = keep ? cleanMoodLabel(input.value) : ownMood;
        input.replaceWith(renderOwnChip());   // put a chip back first
        if (keep && text && text !== ownMood) setOwnMood(text);
        else if (keep && !text && ownMood) clearOwnMood();
    };
    input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); finish(true); }
        if (event.key === 'Escape') { event.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
}

/*
 * Keep the words, and find the built in mood behind them. Words the list
 * does not know ("main character") keep the mood already on screen.
 */
function setOwnMood(text) {
    ownMood = text;
    const base = moodFromWords(text, selectedMood || photoMood || moodGuess);
    pickMood(base, { own: true });
}

function clearOwnMood() {
    ownMood = '';
    pickMood(selectedMood || photoMood || moodGuess);
}

moodLine.addEventListener('click', (event) => {
    if (event.target.closest('.mood-pick__input')) return;
    const own = event.target.closest('[data-own]');
    if (own) {
        editOwnMood(own);
        return;
    }
    const chip = event.target.closest('.mood-pick__chip');
    if (!chip || (chip.dataset.mood === selectedMood && !ownMood)) return;
    pickMood(chip.dataset.mood);
});

async function pickMood(mood, { own = false } = {}) {
    const token = readToken;
    // A built in chip tapped replaces a typed mood; a typed one keeps it.
    if (!own) ownMood = '';
    const sameSongs = mood === selectedMood;
    selectedMood = mood;
    moodPicked = own || mood !== photoMood;
    for (const chip of moodLine.querySelectorAll('.mood-pick__chip[data-mood]')) {
        chip.setAttribute('aria-checked', String(!ownMood && chip.dataset.mood === mood));
    }
    const ownChip = moodLine.querySelector('[data-own]');
    if (ownChip) ownChip.replaceWith(renderOwnChip());
    const label = moodLine.querySelector('.mood-pick__label');
    if (label) label.textContent = 'Mood';

    // Same built in mood as before: the songs already fit, leave them.
    if (sameSongs && suggestions.length > 0) return;

    // New suggestions from this mood alone, and the top one chosen, unless
    // a searched song was already picked on purpose.
    const keepChoice = chosenSong && searchInput.value.trim();
    suggestions = await recommend([{ mood, score: 1 }]);
    if (token !== readToken) return;
    suggestionsShown = 0;
    if (!keepChoice) chooseSong(null, null);
    renderSongs();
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

        // The model looks at 224 x 224 pixels, so a 12 megapixel phone
        // photo is mostly wasted work. A small copy reads the same mood in
        // a fraction of the time.
        const small = await resizeImage(photos[0], { maxEdge: 448, quality: 0.9 });
        if (token !== readToken) return;
        const smallUrl = URL.createObjectURL(small.file);
        let raw;
        try {
            raw = await classifier(smallUrl, MOOD_LABELS);
        } finally {
            URL.revokeObjectURL(smallUrl);
        }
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

        // Always go with the closest mood, sure or not. When the model is
        // unsure (food, objects), say "closest" and let the chips fix it.
        photoMood = scored[0].mood;
        photoMoodScore = scored[0].score;
        selectedMood = photoMood;
        moodPicked = false;
        const sure = scored[0].score >= CONFIDENCE_FLOOR;
        showMoodPicker(sure ? 'Mood' : 'Closest mood');

        // When unsure, the runners-up are noise too, so draw from the
        // closest mood alone rather than the whole spread.
        suggestions = await recommend(sure ? scored : [{ mood: photoMood, score: 1 }]);
        if (token !== readToken) return;
        suggestionsShown = 0;
        renderSongs();

        // Now the page is idle while a song is chosen: shrink the photos
        // for upload in the meantime.
        preparePhotos();
    } catch (err) {
        unsubscribe();
        if (token !== readToken) return;
        console.error('[vibecheck] mood read failed:', err);
        // The model could not run at all: hand the choice to the person.
        showMoodPicker('Pick a mood');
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
 * Two sources, merged. The built in list is searched right here on the
 * device, so its best few matches show at once, even offline. Apple's
 * iTunes Search API (see itunes.js) then adds anything else in Apple
 * Music, each with a 30 second preview.
 */
const LOCAL_LIMIT = 3;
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

/* The list's matches first, then Apple's, without the same song twice. */
function mergeResults(local, online) {
    const seen = new Set(local.map(songKey));
    const extra = online.filter((song) => !seen.has(songKey(song)));
    return [...local, ...extra].slice(0, SEARCH_LIMIT + 4);
}

async function renderSearch(query) {
    const token = ++searchToken;
    songMore.hidden = true;
    // A searched song has no mood of its own, so it wears the photo's.
    const mood = selectedMood || moodGuess;

    function show(songs, emptyText) {
        showItems(songs.map((song) => songItem(song, mood)));
        songEmpty.textContent = emptyText;
        songEmpty.hidden = songs.length > 0;
        pinChosen();
    }

    let local = [];
    try {
        local = searchSongList(await loadSongs(), query, LOCAL_LIMIT);
    } catch (err) {
        console.warn('[vibecheck] song list search failed:', err);
    }
    if (token !== searchToken) return;
    if (local.length > 0) show(local, '');

    let online = [];
    let onlineFailed = false;
    try {
        online = await searchSongs(query);
    } catch (err) {
        if (err.name === 'AbortError' || token !== searchToken) return;
        console.warn('[vibecheck] Apple search failed:', err);
        onlineFailed = true;
    }
    if (token !== searchToken) return;

    show(mergeResults(local, online), onlineFailed
        ? `No songs in the list match "${query}". Try a different title or artist.`
        : `No songs found for "${query}".`);
}

// Search as you type, but only once the typing pauses for a moment.
let searchTimer = null;
searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderSongs, 300);
});
searchInput.addEventListener('keydown', (event) => {
    // The keyboard's Search key on a phone: search now, and put the
    // keyboard away so the results are not hidden behind it.
    if (event.key === 'Enter') {
        event.preventDefault();
        clearTimeout(searchTimer);
        renderSongs();
        searchInput.blur();
        return;
    }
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

    // Tap the song itself to hear it; tapping another one stops this one
    // and puts it back to the start (restart).
    const box = renderSongCard(song, mood, { card: item, tapToPlay: true });
    const preview = registerPost(item, box.embedHost, song, box.setPlayState, { follow: false, ignoreMute: true, restart: true });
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

    // The post's mood is the one on screen: the model's closest, or the
    // one tapped. Only if the model never ran and nothing was tapped does
    // the chosen song's mood stand in.
    const mood = selectedMood || chosenSongMood || moodGuess;

    submitButton.disabled = true;
    postStatus.hidden = true;

    try {
        // Shrink every photo first (about 4 MB down to about 250 KB), which
        // also gives the final pixel size to store with the post.
        submitButton.textContent = 'Preparing';
        const resized = await preparePhotos();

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
            moodLabel: ownMood || null,
            // The score belongs to the model's mood, not one picked by hand.
            moodScore: moodPicked ? null : photoMoodScore,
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
