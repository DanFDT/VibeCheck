/*
 * compose.js
 *
 * Handles photo selection on compose.html through four input surfaces:
 * file input change, drag and drop, clipboard paste, and keyboard activation
 * of the file picker (via the native label + input relationship).
 *
 * After a valid image is received, replaces the upload form with a preview
 * and an "Analyze this" button. Clicking Analyze loads the SigLIP model with
 * a progress bar; inference will land in the next module.
 */

import { loadModel, onModelProgress, isModelReady } from './model.js';
import { recommend, loadSongs, PAGE_SIZE } from './recommend.js';
import { initSessionUi } from './session-ui.js';
import { isSignedIn, uploadPhotos, createPost, isConfigured } from './api.js';
import { renderSongCard } from './song-card.js';

initSessionUi();

// Nothing below is worth doing for a signed out visitor: they cannot post,
// and the model is a ~100 MB download. The page shows them a sign in
// prompt instead, handled by the data-auth attributes in the HTML.
if (!isSignedIn()) {
    console.info('[vibecheck] signed out, skipping model preload');
}

// Seven moods matching the --mood-* CSS tokens, each with several prompts.
// SigLIP is trained on web alt-text, so it scores literal descriptions of
// what is visible in the frame far higher than abstract mood words. Each
// mood gets prompts for both people and scenes, because one mood has to
// cover a crying face and an empty rainy street alike.
// Each mood needs prompts for the three shapes a real upload takes: one face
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
// 4.9e-5. The gap is narrow, and a flat grey image still clears it by
// matching the "grey rainy gloomy" prompt, so treat this as a guard against
// obvious nonsense rather than a real confidence measure. Worth re-tuning
// once there are more everyday photos to test against.
const CONFIDENCE_FLOOR = 3e-4;

// One flat list goes to the model; the Map takes each prompt back to its mood.
const MOOD_LABELS = Object.values(MOOD_PROMPTS).flat();
const PROMPT_TO_MOOD = new Map(
    Object.entries(MOOD_PROMPTS).flatMap(([mood, prompts]) => prompts.map((prompt) => [prompt, mood]))
);

// Preload the model on page open so the download runs while the user is
// still reading the hero. The call is idempotent; the Analyze click later
// awaits this same promise.
const topLoader = isSignedIn() ? createTopLoader() : null;
if (topLoader) {
    onModelProgress((event) => {
        if (!event) return;
        if (event.status === 'progress' && typeof event.progress === 'number') {
            topLoader.update(`Preparing the mood model... ${Math.round(event.progress)}%`, event.progress);
        } else if (event.status === 'ready' || event.status === 'done') {
            topLoader.done();
        }
    });
    loadModel().catch((err) => {
        console.warn('[vibecheck] model preload failed:', err);
        topLoader.fail();
    });

    // The song list is small next to the model, so fetch it up front too and
    // let the analysis step find it already cached.
    loadSongs().catch((err) => {
        console.warn('[vibecheck] song list preload failed:', err);
    });
}

function createTopLoader() {
    const wrap = document.createElement('div');
    wrap.className = 'top-loader';
    wrap.innerHTML = `
        <div class="top-loader__bar"></div>
        <p class="top-loader__label caption">Preparing the mood model</p>
    `;
    document.body.prepend(wrap);
    const bar = wrap.querySelector('.top-loader__bar');
    const label = wrap.querySelector('.top-loader__label');
    let hideTimer = null;
    return {
        update(text, pct) {
            label.textContent = text;
            bar.style.width = pct + '%';
        },
        done() {
            label.textContent = 'Mood model ready';
            bar.style.width = '100%';
            clearTimeout(hideTimer);
            hideTimer = setTimeout(() => wrap.classList.add('is-hidden'), 1200);
        },
        fail() {
            label.textContent = 'Model could not load, Analyze will retry';
            wrap.classList.add('is-failed');
        }
    };
}

const fileInput = document.querySelector('#photo');
const uploadForm = document.querySelector('.upload');
const hero = document.querySelector('.hero');

let currentFile = null;        // the first photo: the one the mood is read from
let currentFiles = [];         // every photo in the post, in order
let currentPreviewUrl = null;
let extraPreviewUrls = [];
let dragDepth = 0;

// The post being composed: which mood was detected and which song the user
// settled on. Both are needed before the post form will submit.
let chosenMood = null;
let chosenMoodScore = null;
let chosenSong = null;

function isImage(file) {
    return file && typeof file.type === 'string' && file.type.startsWith('image/');
}

function clearError() {
    const existing = hero.querySelector('.upload-error');
    if (existing) existing.remove();
}

function showError(message) {
    clearError();
    const p = document.createElement('p');
    p.className = 'upload-error';
    p.textContent = message;
    hero.appendChild(p);
}

function renderPreview(file, url) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = 'Your photo';
    img.className = 'preview-image';

    const meta = document.createElement('p');
    meta.className = 'preview-meta caption';
    const totalKb = Math.round(currentFiles.reduce((sum, f) => sum + f.size, 0) / 1024);
    meta.textContent = currentFiles.length > 1
        ? `${currentFiles.length} photos, ${totalKb} KB. The mood is read from the first one.`
        : `${file.name}, ${totalKb} KB`;

    const analyze = document.createElement('button');
    analyze.type = 'button';
    analyze.className = 'upload-button';
    analyze.textContent = 'Analyze this';
    analyze.addEventListener('click', onAnalyzeClick);

    const change = document.createElement('button');
    change.type = 'button';
    change.className = 'preview-change';
    change.textContent = 'Choose a different photo';
    change.addEventListener('click', resetToUpload);

    const status = document.createElement('div');
    status.className = 'analyze-status';
    status.hidden = true;
    status.innerHTML = `
        <p class="analyze-status__label caption">Preparing model</p>
        <div class="analyze-status__track"><div class="analyze-status__bar"></div></div>
    `;

    const wrap = document.createElement('div');
    wrap.className = 'preview';
    wrap.append(img);

    if (extraPreviewUrls.length > 0) {
        const strip = document.createElement('div');
        strip.className = 'preview-strip';
        for (const url of extraPreviewUrls) {
            const thumb = document.createElement('img');
            thumb.className = 'preview-thumb';
            thumb.src = url;
            thumb.alt = '';
            strip.appendChild(thumb);
        }
        wrap.appendChild(strip);
    }

    wrap.append(meta, analyze, change, status);

    if (uploadForm) uploadForm.hidden = true;
    clearError();

    const existing = hero.querySelector('.preview');
    if (existing) existing.replaceWith(wrap);
    else hero.appendChild(wrap);
}

function resetToUpload() {
    const preview = hero.querySelector('.preview');
    if (preview) preview.remove();
    if (uploadForm) uploadForm.hidden = false;
    releasePreviews();
    currentFile = null;
    currentFiles = [];
    chosenMood = null;
    chosenMoodScore = null;
    chosenSong = null;
    fileInput.value = '';
}

const MAX_PHOTOS = 10;

function handleFiles(files) {
    // Drag-drop and paste listen on window, so they fire even on the signed
    // out view where there is nowhere to put a preview.
    if (!isSignedIn()) return;

    const images = (files || []).filter(isImage);
    if (images.length === 0) {
        if (files && files.length > 0) {
            showError('Those files are not images. Try JPG, PNG, or HEIC.');
        }
        return;
    }

    let chosen = images;
    if (chosen.length > MAX_PHOTOS) {
        chosen = chosen.slice(0, MAX_PHOTOS);
        showError(`A post can hold ${MAX_PHOTOS} photos, so the rest were left out.`);
    }

    releasePreviews();
    currentFiles = chosen;
    currentFile = chosen[0];
    currentPreviewUrl = URL.createObjectURL(chosen[0]);
    extraPreviewUrls = chosen.slice(1).map((f) => URL.createObjectURL(f));

    // New photos mean the previous mood and song no longer apply.
    chosenMood = null;
    chosenMoodScore = null;
    chosenSong = null;
    renderPreview(chosen[0], currentPreviewUrl);
}

/*
 * Reads a file's pixel dimensions. The feed stores these with the post so
 * it can reserve the right shaped box before the photo arrives, instead of
 * everything jumping down the page as images load.
 */
function readImageSize(url) {
    return new Promise((resolve) => {
        const probe = new Image();
        probe.onload = () => resolve({ w: probe.naturalWidth, h: probe.naturalHeight });
        probe.onerror = () => resolve({ w: 0, h: 0 });
        probe.src = url;
    });
}

function releasePreviews() {
    if (currentPreviewUrl) URL.revokeObjectURL(currentPreviewUrl);
    for (const url of extraPreviewUrls) URL.revokeObjectURL(url);
    currentPreviewUrl = null;
    extraPreviewUrls = [];
}

async function onAnalyzeClick(event) {
    const button = event.currentTarget;
    const preview = hero.querySelector('.preview');
    if (!preview || !currentFile) return;

    const status = preview.querySelector('.analyze-status');
    const label = status.querySelector('.analyze-status__label');
    const bar = status.querySelector('.analyze-status__bar');

    button.disabled = true;
    button.textContent = 'Loading model';
    status.hidden = false;
    clearError();

    // If the preload already finished, this returns immediately. If still
    // downloading, the shared progress handler updates both the top bar
    // and this inline status.
    if (isModelReady()) {
        label.textContent = 'Model ready';
        bar.style.width = '100%';
    }

    const unsubscribe = onModelProgress((e) => {
        if (e && e.status === 'progress' && typeof e.progress === 'number') {
            label.textContent = `Downloading ${e.file} (${Math.round(e.progress)}%)`;
            bar.style.width = Math.round(e.progress) + '%';
        } else if (e && e.status === 'ready') {
            label.textContent = 'Model ready';
            bar.style.width = '100%';
        }
    });

    try {
        await loadModel();
        unsubscribe();
        label.textContent = 'Model ready';
        bar.style.width = '100%';
        button.disabled = false;
        button.textContent = 'Run analysis';
        button.removeEventListener('click', onAnalyzeClick);
        button.addEventListener('click', onRunAnalysisClick);
    } catch (err) {
        unsubscribe();
        console.error('[vibecheck] model load failed:', err);
        showError(err.message || 'The model could not load. Try again.');
        status.hidden = true;
        button.disabled = false;
        button.textContent = 'Analyze this';
    }
}

async function onRunAnalysisClick(event) {
    const button = event.currentTarget;
    if (!currentPreviewUrl) return;

    button.disabled = true;
    button.textContent = 'Reading the photo';
    clearError();

    try {
        const classifier = await loadModel();
        const raw = await classifier(currentPreviewUrl, MOOD_LABELS);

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
        renderMoodResults(scored);
        chosenMood = scored[0].score >= CONFIDENCE_FLOOR ? scored[0].mood : null;
        chosenMoodScore = scored[0].score;

        // Recommending from scores this low would be picking songs off noise,
        // which is the whole bug this floor exists to stop.
        if (scored[0].score < CONFIDENCE_FLOOR) {
            console.warn('[vibecheck] below confidence floor, no songs:', scored[0]);
            button.disabled = false;
            button.textContent = 'Analyze again';
            return;
        }

        button.textContent = 'Finding songs';
        try {
            const queue = await recommend(scored);
            console.log('[vibecheck] queue of', queue.length, 'songs:', queue);
            renderSongs(queue);
        } catch (songErr) {
            // A missing song list should not throw away a good mood read.
            console.error('[vibecheck] song lookup failed:', songErr);
            showError('Found the mood, but the song list could not load.');
        }

        button.disabled = false;
        button.textContent = 'Analyze again';
    } catch (err) {
        console.error('[vibecheck] inference failed:', err);
        showError(err.message || 'The analysis failed. Try again.');
        button.disabled = false;
        button.textContent = 'Run analysis';
    }
}

function renderMoodResults(scored) {
    const preview = hero.querySelector('.preview');
    if (!preview) return;

    const existing = preview.querySelector('.mood-results');
    if (existing) existing.remove();

    const top = scored[0];
    const totalPct = scored.reduce((acc, s) => acc + s.score, 0) || 1;
    const confident = top.score >= CONFIDENCE_FLOOR;

    const container = document.createElement('div');
    container.className = 'mood-results';
    if (!confident) container.classList.add('mood-results--unsure');

    const headline = document.createElement('h2');
    headline.className = 'mood-top';
    headline.textContent = confident ? formatMood(top.mood) + '.' : 'Not sure.';

    if (!confident) {
        const note = document.createElement('p');
        note.className = 'mood-note';
        note.textContent = 'This photo does not look strongly like any of the seven moods. The ranking below is weak, so no songs were picked.';
        container.appendChild(headline);
        container.appendChild(note);
    }

    const list = document.createElement('ol');
    list.className = 'mood-ranked';
    for (const item of scored) {
        const li = document.createElement('li');
        const swatch = document.createElement('span');
        swatch.className = `mood-swatch mood-swatch--${item.mood}`;
        const name = document.createElement('span');
        name.className = 'mood-name';
        name.textContent = formatMood(item.mood);
        const score = document.createElement('span');
        score.className = 'mood-score caption';
        score.textContent = Math.round((item.score / totalPct) * 100) + '%';
        li.append(swatch, name, score);
        list.appendChild(li);
    }

    // The headline is already in place when the read was weak.
    if (confident) container.appendChild(headline);
    container.appendChild(list);
    preview.appendChild(container);

    // The results land below the fold on most screens, so without this the
    // page looks unchanged and the click feels like it did nothing.
    const motionOk = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    container.scrollIntoView({ behavior: motionOk ? 'smooth' : 'auto', block: 'center' });
}

function renderSongs(queue) {
    const preview = hero.querySelector('.preview');
    if (!preview) return;

    const existing = preview.querySelector('.result-songs');
    if (existing) existing.remove();
    if (queue.length === 0) return;

    const section = document.createElement('section');
    section.className = 'result-songs';

    const heading = document.createElement('h3');
    heading.className = 'songs-heading';
    heading.textContent = 'Songs that match';

    const list = document.createElement('ol');
    list.className = 'song-list';

    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'songs-more';

    // The reason line is written once per mood. Repeating the same percentage
    // on every card from the same mood reads like a glitch.
    const topMood = queue[0].mood;
    const explained = new Set();
    let shown = 0;

    function showMore() {
        const next = queue.slice(shown, shown + PAGE_SIZE);
        appendCards(list, next, topMood, explained);
        shown += next.length;

        const left = queue.length - shown;
        if (left <= 0) {
            more.hidden = true;
        } else {
            more.textContent = `Show ${Math.min(PAGE_SIZE, left)} more`;
        }
    }

    more.addEventListener('click', () => {
        const before = list.lastElementChild;
        showMore();
        // Put the first newly added card in view rather than jumping to the
        // bottom, so the page follows the click instead of outrunning it.
        const firstNew = before ? before.nextElementSibling : list.firstElementChild;
        if (firstNew) firstNew.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });

    // Mount before filling: showMore can trigger the post form, which also
    // appends to the preview, so the songs must already be in place or the
    // form lands above them.
    section.append(heading, list, more);
    preview.appendChild(section);

    showMore();
}

function appendCards(list, picks, topMood, explained) {
    picks.forEach(({ song, mood, share }) => {
        const card = document.createElement('li');
        card.className = 'song-card';

        // Same component the feed uses, minus the play button: on compose
        // the job is choosing a song, not listening to it.
        const box = renderSongCard(song, mood);
        card.appendChild(box);

        const why = document.createElement('p');
        why.className = 'song-why caption';
        const pct = Math.round(share * 100);
        if (!explained.has(mood)) {
            explained.add(mood);
            why.textContent = mood === topMood
                ? `Your photo read ${formatMood(mood)} (${pct}%).`
                : `It also picked up ${formatMood(mood)} (${pct}%).`;
        } else {
            why.textContent = `Another ${formatMood(mood).toLowerCase()} track.`;
        }
        card.appendChild(why);

        const choose = document.createElement('button');
        choose.type = 'button';
        choose.className = 'song-choose';
        choose.textContent = 'Use this';
        choose.addEventListener('click', () => selectSong(song, mood, card));
        card.appendChild(choose);

        list.appendChild(card);

        // Auto-select the first song so the common case is one click: the
        // top match is usually what people want anyway.
        if (!chosenSong) selectSong(song, mood, card);
    });
}

function selectSong(song, mood, card) {
    chosenSong = song;
    chosenMood = mood;

    // Scope to the list, not the document: on the first render the cards
    // are built before the section is attached, so a document query finds
    // nothing and the chosen card never gets marked.
    const scope = card.closest('.song-list') || document;
    for (const other of scope.querySelectorAll('.song-card')) {
        const isChosen = other === card;
        other.classList.toggle('is-chosen', isChosen);
        const button = other.querySelector('.song-choose');
        if (button) button.textContent = isChosen ? 'Chosen' : 'Use this';
    }
    renderPostForm();
}

/*
 * The caption + Post step. Appears once a song is chosen and stays put
 * while the user swaps songs, so switching song does not wipe a caption
 * they already typed.
 */
function renderPostForm() {
    const preview = hero.querySelector('.preview');
    if (!preview) return;

    let form = preview.querySelector('.post-form');
    if (form) {
        updatePostSummary(form);
        return;
    }

    form = document.createElement('form');
    form.className = 'post-form';

    const heading = document.createElement('h3');
    heading.className = 'songs-heading';
    heading.textContent = 'Add a caption';

    const label = document.createElement('label');
    label.className = 'visually-hidden';
    label.setAttribute('for', 'caption');
    label.textContent = 'Caption';

    const caption = document.createElement('textarea');
    caption.id = 'caption';
    caption.name = 'caption';
    caption.className = 'post-caption-input';
    caption.rows = 3;
    caption.maxLength = 280;
    caption.placeholder = 'Say something about this photo (optional)';

    const count = document.createElement('p');
    count.className = 'caption-count caption';
    const updateCount = () => {
        count.textContent = `${caption.value.length} / ${caption.maxLength}`;
    };
    caption.addEventListener('input', updateCount);
    updateCount();

    const summary = document.createElement('p');
    summary.className = 'post-summary caption';

    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'upload-button';
    submit.textContent = 'Post';

    const status = document.createElement('p');
    status.className = 'form-message';
    status.hidden = true;

    form.append(heading, label, caption, count, summary, submit, status);
    form.addEventListener('submit', (event) => onPostSubmit(event, { caption, submit, status }));

    preview.appendChild(form);
    updatePostSummary(form);
    form.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function updatePostSummary(form) {
    const summary = form.querySelector('.post-summary');
    if (!summary) return;
    if (chosenSong && chosenMood) {
        summary.textContent = `Posting as ${formatMood(chosenMood)}, with ${chosenSong.title} by ${chosenSong.artist}.`;
    } else {
        summary.textContent = 'Pick a song to post.';
    }
}

async function onPostSubmit(event, { caption, submit, status }) {
    event.preventDefault();

    const fail = (text) => {
        status.textContent = text;
        status.hidden = false;
        status.classList.add('is-error');
        status.classList.remove('is-ok');
    };

    if (!isConfigured()) return fail('The backend is not connected yet.');
    if (!isSignedIn()) return fail('Your session ended. Sign in again to post.');
    if (currentFiles.length === 0) return fail('Choose a photo first.');
    if (!chosenSong || !chosenMood) return fail('Pick a song first.');

    submit.disabled = true;
    status.hidden = true;

    try {
        // Two steps that can each fail: the photo goes to storage first,
        // then the row. Doing it in this order means a failed insert leaves
        // an unused file rather than a post pointing at nothing.
        // Measure from the local previews: no network, and it happens
        // while the uploads are still queued.
        const localUrls = [currentPreviewUrl, ...extraPreviewUrls];
        const sizes = await Promise.all(localUrls.map(readImageSize));

        const photoUrls = await uploadPhotos(currentFiles, (done, total) => {
            submit.textContent = total > 1
                ? `Uploading photo ${done + 1} of ${total}`
                : 'Uploading photo';
        });

        submit.textContent = 'Posting';
        await createPost({
            photos: photoUrls.map((url, i) => ({
                url,
                w: sizes[i] ? sizes[i].w : 0,
                h: sizes[i] ? sizes[i].h : 0,
            })),
            caption: caption.value.trim(),
            mood: chosenMood,
            moodScore: chosenMoodScore,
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
            },
        });

        // Straight to the feed, where the new post is the top item.
        window.location.href = './';
    } catch (err) {
        console.error('[vibecheck] post failed:', err);
        fail(err.message || 'Could not post. Please try again.');
        submit.disabled = false;
        submit.textContent = 'Post';
    }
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

fileInput.addEventListener('change', (event) => {
    handleFiles([...event.target.files]);
});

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
    const files = event.dataTransfer ? [...event.dataTransfer.files] : [];
    handleFiles(files);
});

window.addEventListener('paste', (event) => {
    if (!event.clipboardData) return;
    const items = Array.from(event.clipboardData.items || []);
    const item = items.find((entry) => entry.type && entry.type.startsWith('image/'));
    if (!item) return;
    const file = item.getAsFile();
    if (file) handleFiles([file]);
});
