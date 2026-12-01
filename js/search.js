/*
 * search.js
 *
 * Find people by name or @username, and follow them from the results.
 *
 * A magnifier in the top bar opens a native <dialog> with one search box.
 * Every keystroke waits 250 ms for the typing to settle, then asks
 * Supabase for matching profiles. A newer keystroke cancels the request
 * still in flight (AbortController), so a slow answer for "da" can never
 * land on top of the answer for "dan". Answers are kept in a Map, so
 * deleting a letter shows the earlier results straight away.
 *
 * The button and the dialog are built here rather than written into each
 * page, so every page that calls initSearch() gets the same search.
 */

import { searchProfiles } from './api.js';
import { renderAvatar } from './account.js';
import { profileUrl } from './posters.js';
import { renderFollowButton, loadFollowing } from './follows.js';

const WAIT_MS = 250;

function svg(path) {
    const ns = 'http://www.w3.org/2000/svg';
    const el = document.createElementNS(ns, 'svg');
    el.setAttribute('viewBox', '0 0 24 24');
    el.setAttribute('width', '20');
    el.setAttribute('height', '20');
    el.setAttribute('fill', 'none');
    el.setAttribute('stroke', 'currentColor');
    el.setAttribute('stroke-width', '1.9');
    el.setAttribute('stroke-linecap', 'round');
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('focusable', 'false');
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', path);
    el.appendChild(p);
    return el;
}

const MAGNIFIER = 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L20 20';
const CROSS = 'M6 6l12 12M18 6L6 18';

function buildDialog() {
    const dialog = document.createElement('dialog');
    dialog.className = 'search-dialog';
    dialog.setAttribute('aria-label', 'Search people');

    const bar = document.createElement('div');
    bar.className = 'search-dialog__bar';

    const field = document.createElement('label');
    field.className = 'search-field';
    const input = document.createElement('input');
    input.type = 'search';
    input.placeholder = 'Search name or @username';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('aria-label', 'Search people');
    input.enterKeyHint = 'search';
    field.append(svg(MAGNIFIER), input);

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'search-dialog__close';
    close.setAttribute('aria-label', 'Close');
    close.appendChild(svg(CROSS));
    close.addEventListener('click', () => dialog.close());

    bar.append(field, close);

    const status = document.createElement('p');
    status.className = 'search-dialog__status';
    status.setAttribute('aria-live', 'polite');

    const list = document.createElement('ul');
    list.className = 'people';

    dialog.append(bar, status, list);
    document.body.appendChild(dialog);

    // A tap on the dimmed backdrop closes it, like the post sheet.
    dialog.addEventListener('click', (event) => {
        if (event.target === dialog) dialog.close();
    });

    return { dialog, input, status, list };
}

/* One person row; the Following tab's suggestions use it too. */
export function renderPerson(person) {
    const item = document.createElement('li');

    const link = document.createElement('a');
    link.className = 'person';
    link.href = profileUrl(person.id);

    const text = document.createElement('span');
    text.className = 'person__text';
    const name = document.createElement('span');
    name.className = 'person__name';
    name.textContent = person.display_name || 'Someone';
    text.appendChild(name);
    if (person.username) {
        const handle = document.createElement('span');
        handle.className = 'person__handle';
        handle.textContent = '@' + person.username;
        text.appendChild(handle);
    }

    link.append(renderAvatar(person.display_name, person.id, person.avatar_url || null), text);
    const followButton = renderFollowButton(person.id);
    if (followButton) link.appendChild(followButton);

    item.appendChild(link);
    return item;
}

export function initSearch() {
    const actions = document.querySelector('.top-actions');
    if (!actions) return;

    const opener = document.createElement('button');
    opener.type = 'button';
    opener.className = 'top-icon';
    opener.setAttribute('aria-label', 'Search people');
    opener.title = 'Search people';
    opener.appendChild(svg(MAGNIFIER));
    actions.prepend(opener);

    let ui = null;          // built on first open
    let timer = 0;
    let controller = null;
    const cache = new Map();   // query -> results

    function show(people, query) {
        ui.list.replaceChildren(...people.map(renderPerson));
        if (!query) ui.status.textContent = 'Find people by their name or @username.';
        else if (people.length === 0) ui.status.textContent = `No one called "${query}" yet.`;
        else ui.status.textContent = '';
    }

    async function run(query) {
        if (controller) controller.abort();
        if (!query) {
            show([], '');
            return;
        }
        if (cache.has(query)) {
            show(cache.get(query), query);
            return;
        }
        controller = new AbortController();
        ui.status.textContent = 'Searching...';
        try {
            const people = await searchProfiles(query, { signal: controller.signal });
            cache.set(query, people);
            show(people, query);
        } catch (err) {
            if (err.name === 'AbortError') return;
            console.error('[vibecheck] search failed:', err);
            ui.status.textContent = 'Search is not working right now.';
        }
    }

    function open() {
        if (!ui) {
            ui = buildDialog();
            ui.input.addEventListener('input', () => {
                clearTimeout(timer);
                const query = ui.input.value.trim();
                timer = setTimeout(() => run(query), cache.has(query) || !query ? 0 : WAIT_MS);
            });
        }
        // Follow buttons need to know who you already follow.
        loadFollowing();
        show(cache.get(ui.input.value.trim()) || [], ui.input.value.trim());
        ui.dialog.showModal();
        ui.input.focus();
        ui.input.select();
    }

    opener.addEventListener('click', open);

    // "/" opens search from anywhere, unless you are already typing.
    document.addEventListener('keydown', (event) => {
        if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
        const typing = event.target.closest('input, textarea, select, [contenteditable="true"]');
        if (typing || document.querySelector('dialog[open]')) return;
        event.preventDefault();
        open();
    });
}
