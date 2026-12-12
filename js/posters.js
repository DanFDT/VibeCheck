// The column of faces beside the feed: everyone who has posted, newest first

import { initialsOf, setAvatarImage } from './account.js';
import { timeAgo } from './feed.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_POSTERS = 15;

export function profileUrl(userId) {
    return `profile.html?${new URLSearchParams({ id: userId })}`;
}

// The rail is redrawn every time the feed loads another page
export function renderPosters(list, posts) {
    if (!list) return;

    const latestByUser = new Map();
    for (const post of posts) {
        if (!latestByUser.has(post.user_id)) latestByUser.set(post.user_id, post);
    }

    const shown = new Map();
    for (const item of list.children) shown.set(item.dataset.key, item);

    const now = Date.now();
    const added = [];
    const items = [...latestByUser.values()].slice(0, MAX_POSTERS).map((post) => {
        const key = `${post.user_id}|${post.id}`;
        if (shown.has(key)) return shown.get(key);
        const item = renderPoster(post, now);
        item.dataset.key = key;
        added.push(item);
        return item;
    });

    // Usually the new faces simply go on the end: add just those
    const current = [...list.children];
    const sameStart = current.length <= items.length && current.every((item, i) => item === items[i]);
    if (sameStart) list.append(...items.slice(current.length));
    else list.replaceChildren(...items);

    const section = list.closest('[data-posters-section]') || list;
    const appearing = section.hidden && items.length > 0;
    section.hidden = items.length === 0;

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !Element.prototype.animate) return;
    if (appearing) {
        section.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250, easing: 'ease-out' });
    }
    added.forEach((item, i) => {
        item.animate(
            [{ opacity: 0, transform: 'translateY(8px) scale(0.92)' }, { opacity: 1, transform: 'none' }],
            { duration: 320, delay: i * 45, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'backwards' }
        );
    });
}

function renderPoster(post, now) {
    const name = post.profiles ? post.profiles.display_name : 'Someone';
    const fresh = now - new Date(post.created_at).getTime() < DAY_MS;

    const item = document.createElement('li');

    const link = document.createElement('a');
    link.className = 'poster' + (fresh ? ` poster--${post.mood}` : ' poster--old');
    link.href = profileUrl(post.user_id);
    // On the feed a tap filters to this person (home.js)
    link.dataset.userId = post.user_id;
    link.setAttribute('aria-label', `${name}, last posted ${timeAgo(post.created_at)}`);

    const ring = document.createElement('span');
    ring.className = 'poster__ring';
    ring.setAttribute('aria-hidden', 'true');

    const face = document.createElement('span');
    face.className = 'poster__face';
    face.dataset.avatarFor = post.user_id;
    const initials = document.createElement('span');
    initials.className = 'avatar__initials';
    initials.textContent = initialsOf(name);
    face.appendChild(initials);
    setAvatarImage(face, post.profiles ? post.profiles.avatar_url : null);
    ring.appendChild(face);

    const label = document.createElement('span');
    label.className = 'poster__name';
    label.setAttribute('aria-hidden', 'true');
    label.textContent = name;

    link.append(ring, label);
    item.appendChild(link);
    return item;
}
