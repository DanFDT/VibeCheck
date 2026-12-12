// The bottom sheet that opens a post from the grid

import { renderPost, withPhotoSizes } from './feed.js';
import { loadLikes } from './likes.js';
import { loadCommentCounts, showComments } from './comments.js';
import { togglePlay, forgetPost, canPlay } from './player.js';

export function createPostSheet({ dialog, onDelete }) {
    if (!dialog) return { open() {}, openPosts() {}, close() {}, reset() {} };

    const body = dialog.querySelector('[data-sheet-body]');
    const closeButton = dialog.querySelector('[data-sheet-close]');

    const pager = dialog.querySelector('[data-sheet-pager]');
    const where = dialog.querySelector('[data-sheet-where]');
    const prevButton = dialog.querySelector('[data-sheet-prev]');
    const nextButton = dialog.querySelector('[data-sheet-next]');

    // { posts, cards: Map of post id -> card, index, label }, or null when nothing is open
    let current = null;

    // Tear down what is open and every player in it
    function release() {
        if (!current) return;
        for (const card of current.cards.values()) forgetPost(card);
        body.replaceChildren();
        current = null;
        if (pager) pager.hidden = true;
    }

    function show() {
        if (dialog.open) return;
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
        followKeyboard(true);
    }

    // The phone keyboard
    const viewport = window.visualViewport;

    function fitToViewport() {
        if (!viewport || !dialog.open) return;
        // Zoomed in with two fingers: leave the sheet where it is
        if (viewport.scale > 1.01) return;
        dialog.style.top = `${viewport.offsetTop + viewport.height}px`;
        dialog.style.bottom = 'auto';
        dialog.style.translate = '0 -100%';
        dialog.style.maxHeight = `${Math.round(viewport.height * 0.94)}px`;
    }

    function followKeyboard(on) {
        if (!viewport) return;
        if (on) {
            viewport.addEventListener('resize', fitToViewport);
            viewport.addEventListener('scroll', fitToViewport);
            fitToViewport();
            return;
        }
        viewport.removeEventListener('resize', fitToViewport);
        viewport.removeEventListener('scroll', fitToViewport);
        for (const name of ['top', 'bottom', 'translate', 'maxHeight']) dialog.style[name] = '';
    }

    // Tapping into the comment box: once the keyboard is up
    body.addEventListener('focusin', (event) => {
        if (!event.target.closest('.comments__input')) return;
        setTimeout(() => body.scrollTo({ top: body.scrollHeight, behavior: 'smooth' }), 350);
    });

    function close() {
        if (!dialog.open) return;
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
    }

    function cardFor(entry, post) {
        if (entry.cards.has(post.id)) return entry.cards.get(post.id);
        const card = renderPost(post, {
            onDelete: async (target) => {
                const gone = await onDelete(target);
                if (!gone || current !== entry) return;
                forgetPost(card);
                entry.cards.delete(post.id);
                const at = entry.posts.findIndex((p) => p.id === post.id);
                entry.posts.splice(at, 1);
                entry.sized.splice(at, 1);
                if (entry.posts.length === 0) {
                    close();
                    return;
                }
                showAt(Math.min(entry.index, entry.posts.length - 1), 0);
            },
        });
        entry.cards.set(post.id, card);
        return card;
    }

    // Show the post at index, sliding in from the side it came from (direction 1 = next
    async function showAt(index, direction) {
        if (!current) return;
        const entry = current;
        const target = Math.max(0, Math.min(index, entry.posts.length - 1));
        const ticket = (entry.ticket = (entry.ticket || 0) + 1);

        // Wait for the post's real photo shape (already being measured since the day opened)
        const post = await entry.sized[target];
        if (current !== entry || ticket !== entry.ticket) return;   // moved on meanwhile

        entry.index = target;
        const card = cardFor(entry, post);

        body.replaceChildren(card);
        body.scrollTop = 0;

        // Opened from a comment notification: scroll down to the comments, once
        if (entry.showComments) {
            entry.showComments = false;
            requestAnimationFrame(() => showComments(card.querySelector('.comments')));
        }

        const many = entry.posts.length > 1;
        if (pager) pager.hidden = !many;
        if (many) {
            where.textContent = `${entry.label ? entry.label + ' \u00B7 ' : ''}${entry.index + 1} of ${entry.posts.length}`;
            prevButton.disabled = entry.index === 0;
            nextButton.disabled = entry.index === entry.posts.length - 1;
        }

        const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (direction && !calm && card.animate) {
            card.animate(
                [{ transform: `translateX(${direction * 40}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }],
                { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
            );
        }

        if (canPlay(post.song)) togglePlay(card);
    }

    function step(delta) {
        if (!current || current.posts.length < 2) return;
        const next = current.index + delta;
        if (next < 0 || next >= current.posts.length) return;
        showAt(next, delta);
    }

    // Open one or more posts
    function openPosts(posts, { label = '', showComments = false } = {}) {
        const list = (posts || []).filter(Boolean);
        if (list.length === 0) return;
        release();

        current = { posts: list, cards: new Map(), index: 0, label, showComments };
        // Measure every post of the day straight away, in the background
        current.sized = list.map((post) => withPhotoSizes(post));
        loadLikes(list.map((post) => post.id));
        loadCommentCounts(list.map((post) => post.id));

        // The dialog has to be open before the song box measures its title for the marquee
        show();
        showAt(0, 0);
        body.focus({ preventScroll: true });
    }

    function open(post, options = {}) {
        openPosts([post], options);
    }

    if (prevButton) prevButton.addEventListener('click', () => step(-1));
    if (nextButton) nextButton.addEventListener('click', () => step(1));

    dialog.addEventListener('keydown', (event) => {
        if (event.target.closest('input, textarea, [role="slider"]')) return;
        if (event.key === 'ArrowRight') { event.preventDefault(); step(1); }
        if (event.key === 'ArrowLeft') { event.preventDefault(); step(-1); }
    });

    // A sideways swipe moves between the day's posts
    let swipe = null;
    body.addEventListener('pointerdown', (event) => {
        if (event.target.closest('.gallery-track, .song-progress')) return;
        swipe = { x: event.clientX, y: event.clientY };
    });
    body.addEventListener('pointerup', (event) => {
        if (!swipe) return;
        const dx = event.clientX - swipe.x;
        const dy = event.clientY - swipe.y;
        swipe = null;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
    });
    body.addEventListener('pointercancel', () => { swipe = null; });

    function reset() {
        close();
        release();
    }

    if (closeButton) closeButton.addEventListener('click', close);

    // However it closes (the button, Escape, the backdrop)
    dialog.addEventListener('close', () => {
        followKeyboard(false);
        release();
    });

    // A click on the backdrop lands on the dialog element itself
    dialog.addEventListener('click', (event) => {
        if (event.target === dialog) close();
    });

    return { open, openPosts, close, reset };
}
