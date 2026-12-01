/*
 * song-card.js
 *
 * The song box. One fixed-size unit whatever the song is called:
 *
 *   [cover] [title / artist] [play] [spotify] [youtube]
 *
 * Titles in this dataset run from "Toxic" to "Like I'm Gonna Lose You
 * (feat. John Legend)" with seven credited artists. The box never changes
 * size: the text column is clipped, and anything too long for it scrolls
 * sideways on a loop instead of wrapping or stretching the card.
 */

import { icon, setIcon } from './icons.js';
import { togglePlay, seekTo, durationOf } from './player.js';

/*
 * A line of text that scrolls only if it has to.
 *
 * The measurement has to wait for layout, and for fonts, or every line
 * looks like it overflows and the whole card ends up crawling. Once a line
 * does overflow, the text is duplicated and the pair slides by exactly
 * half its width, which loops with no visible jump.
 */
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
        // Reset before measuring, or a line that already scrolls will
        // always look like it still needs to.
        line.classList.remove('is-scrolling');
        scroll.style.removeProperty('--marquee-duration');
        if (scroll.children.length > 1) scroll.replaceChildren(first);

        const overflow = first.scrollWidth - line.clientWidth;
        if (overflow <= 1 || line.clientWidth === 0) return;

        const copy = first.cloneNode(true);
        copy.setAttribute('aria-hidden', 'true');
        scroll.appendChild(copy);

        // Constant speed rather than constant duration, so a long title
        // does not whip past faster than a short one.
        const distance = first.scrollWidth + 32;
        scroll.style.setProperty('--marquee-duration', `${Math.max(6, distance / 30)}s`);
        line.classList.add('is-scrolling');
    };

    // Measure after layout, and again once webfonts land.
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

/*
 * Builds the card. `card` is the post element the player watches; pass it
 * so the play button can drive that post's track. Leave it out and the
 * card renders without a play button.
 *
 * tapToPlay (the song list on the New post page): no play button at all.
 * The whole box is the control, tap it to hear the song and tap again to
 * stop, and while it plays a few moving bars sit over the cover.
 */
export function renderSongCard(song, mood, { card = null, tapToPlay = false } = {}) {
    const box = document.createElement('div');
    box.className = 'song-box' + (tapToPlay ? ' song-box--tap' : '');

    // --- cover ---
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
        // Three bars that bounce while the song plays (CSS animates them).
        const bars = document.createElement('span');
        bars.className = 'song-bars';
        bars.setAttribute('aria-hidden', 'true');
        bars.append(document.createElement('i'), document.createElement('i'), document.createElement('i'));
        cover.appendChild(bars);
    }

    // --- text ---
    const text = document.createElement('div');
    text.className = 'song-text';
    const titleLine = marqueeLine(song.title || 'Unknown track', 'song-title');
    const artistLine = marqueeLine(song.artist || '', 'song-artist');
    text.append(titleLine, artistLine);

    // --- controls ---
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
            // The Spotify / YouTube links and the progress line do their
            // own thing.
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

    // The Spotify iframe lives here. It is the audio engine, not the
    // interface, so it is collapsed and the card's own button drives it.
    //
    // Two elements, not one: createController REPLACES the element it is
    // given, so the inner slot is sacrificial and the outer wrapper is
    // what keeps the collapsing styles after the swap.
    const embed = document.createElement('div');
    embed.className = 'song-embed';
    const slot = document.createElement('div');
    embed.appendChild(slot);
    box.appendChild(embed);

    box.embedHost = slot;

    /*
     * The scrub bar. It sits along the bottom edge of the box so the box
     * keeps its height, with a taller invisible grab area above it,
     * because a 4px target is unusable with a finger.
     *
     * While dragging, the fill follows the pointer rather than the
     * player's own updates, so it does not fight the drag.
     */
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

        // Keyboard: the arrow keys nudge by five seconds.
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
    // Called every frame while playing, to move the progress line. The
    // button only changes when the state does, so it is left alone the
    // rest of the time.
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
