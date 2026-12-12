// The song box

import { icon, setIcon } from './icons.js';
import { togglePlay, seekTo, durationOf } from './player.js';

// A line of text that scrolls only if it has to
function marqueeLine(text, className) {
    const line = document.createElement('div');
    line.className = `song-line ${className}`;

    const scroll = document.createElement('span');
    scroll.className = 'song-scroll';

    const first = document.createElement('span');
    first.className = 'song-scroll__copy';
    first.textContent = text;
    scroll.appendChild(first);

    line.appendChild(scroll);

    const measure = () => {
        line.classList.remove('is-scrolling');
        scroll.style.removeProperty('--marquee-duration');
        if (scroll.children.length > 1) scroll.replaceChildren(first);

        const overflow = first.scrollWidth - line.clientWidth;
        if (overflow <= 1 || line.clientWidth === 0) return;

        const copy = first.cloneNode(true);
        copy.setAttribute('aria-hidden', 'true');
        scroll.appendChild(copy);

        // Constant speed rather than constant duration
        const distance = first.scrollWidth + 32;
        scroll.style.setProperty('--marquee-duration', `${Math.max(6, distance / 30)}s`);
        line.classList.add('is-scrolling');
    };

    // Measure after layout, and again once webfonts land
    requestAnimationFrame(() => requestAnimationFrame(measure));
    if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(measure).catch(() => {});
    }
    line.remeasure = measure;
    return line;
}

function formatTime(seconds) {
    const total = Math.max(0, Math.round(seconds));
    const mins = Math.floor(total / 60);
    const secs = String(total % 60).padStart(2, '0');
    return `${mins}:${secs}`;
}

function serviceLink(href, name, iconName) {
    const link = document.createElement('a');
    link.className = `song-icon song-icon--${iconName}`;
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.setAttribute('aria-label', `Open on ${name}`);
    link.appendChild(icon(iconName, 16));
    return link;
}

// Builds the card
export function renderSongCard(song, mood, { card = null, tapToPlay = false } = {}) {
    const box = document.createElement('div');
    box.className = 'song-box' + (tapToPlay ? ' song-box--tap' : '');

    // cover
    const cover = document.createElement('div');
    cover.className = `song-cover song-cover--${mood}`;
    if (song.cover) {
        const art = document.createElement('img');
        art.className = 'song-cover__art';
        art.src = song.cover;
        art.alt = '';
        art.loading = 'lazy';
        art.addEventListener('error', () => art.remove());
        cover.appendChild(art);
    }
    if (tapToPlay) {
        // Three bars that bounce while the song plays (CSS animates them)
        const bars = document.createElement('span');
        bars.className = 'song-bars';
        bars.setAttribute('aria-hidden', 'true');
        bars.append(document.createElement('i'), document.createElement('i'), document.createElement('i'));
        cover.appendChild(bars);
    }

    // text
    const text = document.createElement('div');
    text.className = 'song-text';
    const titleLine = marqueeLine(song.title || 'Unknown track', 'song-title');
    const artistLine = marqueeLine(song.artist || '', 'song-artist');
    text.append(titleLine, artistLine);

    // controls
    const controls = document.createElement('div');
    controls.className = 'song-controls';

    let play = null;
    if (card && !tapToPlay) {
        play = document.createElement('button');
        play.type = 'button';
        play.className = 'song-play';
        play.setAttribute('aria-label', `Play ${song.title || 'this song'}`);
        setIcon(play, 'play', 15);
        play.addEventListener('click', (event) => {
            event.stopPropagation();
            togglePlay(card);
        });
        controls.appendChild(play);
    }

    if (song.spotify) controls.appendChild(serviceLink(song.spotify, 'Spotify', 'spotify'));
    if (song.youtube) controls.appendChild(serviceLink(song.youtube, 'YouTube', 'youtube'));

    box.append(cover, text, controls);

    if (card && tapToPlay) {
        box.tabIndex = 0;
        box.setAttribute('role', 'button');
        box.setAttribute('aria-pressed', 'false');
        box.setAttribute('aria-label', `Listen to ${song.title || 'this song'} by ${song.artist || 'unknown artist'}`);
        box.addEventListener('click', (event) => {
            // The Spotify / YouTube links and the progress line do their own thing
            if (event.target.closest('a, .song-progress')) return;
            togglePlay(card);
        });
        box.addEventListener('keydown', (event) => {
            if (event.target !== box) return;
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            togglePlay(card);
        });
    }

    // The Spotify iframe lives here
    const embed = document.createElement('div');
    embed.className = 'song-embed';
    const slot = document.createElement('div');
    embed.appendChild(slot);
    box.appendChild(embed);

    box.embedHost = slot;

    // The scrub bar
    let scrubbing = false;
    let progress = null;
    let fill = null;

    if (card) {
        progress = document.createElement('div');
        progress.className = 'song-progress';
        progress.setAttribute('role', 'slider');
        progress.setAttribute('aria-label', 'Seek');
        progress.setAttribute('aria-valuemin', '0');
        progress.setAttribute('aria-valuenow', '0');
        progress.tabIndex = 0;

        fill = document.createElement('div');
        fill.className = 'song-progress__fill';
        progress.appendChild(fill);
        box.appendChild(progress);

        const fractionFrom = (event) => {
            const rect = progress.getBoundingClientRect();
            if (rect.width === 0) return 0;
            return Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
        };
        const paint = (fraction) => {
            fill.style.width = `${(fraction * 100).toFixed(2)}%`;
        };
        const commit = (event) => {
            const duration = durationOf(card);
            const fraction = fractionFrom(event);
            paint(fraction);
            if (duration > 0) seekTo(card, fraction * duration);
        };

        progress.addEventListener('click', (event) => event.stopPropagation());
        progress.addEventListener('pointerdown', (event) => {
            event.stopPropagation();
            scrubbing = true;
            progress.setPointerCapture(event.pointerId);
            paint(fractionFrom(event));
        });
        progress.addEventListener('pointermove', (event) => {
            if (!scrubbing) return;
            paint(fractionFrom(event));
        });
        const release = (event) => {
            if (!scrubbing) return;
            scrubbing = false;
            commit(event);
        };
        progress.addEventListener('pointerup', release);
        progress.addEventListener('pointercancel', () => { scrubbing = false; });

        // Keyboard: the arrow keys nudge by five seconds
        progress.addEventListener('keydown', (event) => {
            const duration = durationOf(card);
            if (duration <= 0) return;
            const step = event.key === 'ArrowRight' ? 5 : event.key === 'ArrowLeft' ? -5 : 0;
            if (step === 0) return;
            event.preventDefault();
            seekTo(card, Math.min(duration, Math.max(0, (box.lastPosition || 0) + step)));
        });

        box.setProgress = (position, duration) => {
            box.lastPosition = position;
            if (scrubbing || !duration) return;
            paint(position / duration);
            progress.setAttribute('aria-valuemax', String(Math.round(duration)));
            progress.setAttribute('aria-valuenow', String(Math.round(position)));
            progress.setAttribute('aria-valuetext', `${formatTime(position)} of ${formatTime(duration)}`);
        };
    }
    // Called every frame while playing, to move the progress line
    let shownState = null;
    box.setPlayState = (state, detail) => {
        if (detail && box.setProgress) box.setProgress(detail.position || 0, detail.duration || 0);
        if (tapToPlay && state !== shownState) {
            shownState = state;
            box.classList.toggle('is-loading', state === 'loading');
            box.classList.toggle('is-sounding', state === 'playing');
            box.setAttribute('aria-pressed', String(state === 'playing'));
            if (state === 'failed') box.classList.add('song-box--no-preview');
            return;
        }
        if (!play || state === shownState) return;
        shownState = state;
        box.classList.toggle('is-loading', state === 'loading');
        if (state === 'playing') {
            setIcon(play, 'pause', 15);
            play.setAttribute('aria-label', `Pause ${song.title || 'this song'}`);
        } else {
            setIcon(play, 'play', 15);
            play.setAttribute('aria-label', `Play ${song.title || 'this song'}`);
        }
        if (state === 'failed') {
            play.disabled = true;
            play.setAttribute('aria-label', 'This song cannot be played here');
        }
    };
    box.remeasure = () => {
        titleLine.remeasure();
        artistLine.remeasure();
    };
    return box;
}
