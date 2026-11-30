/*
 * post-menu.js
 *
 * The three dots in the corner of an open post, and the small menu they
 * open: Copy link for every post, Delete on your own.
 *
 * One menu is open at a time. It closes when an item is chosen, on a tap
 * anywhere else, and on Escape, which hands focus back to the dots. Those
 * last two are single listeners on the document, shared by every menu,
 * rather than one pair per post.
 */

import { icon } from './icons.js';

let openMenu = null;   // { wrap, button, list } of the menu that is open

function close({ focus = false } = {}) {
    if (!openMenu) return;
    const { button, list } = openMenu;
    list.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (focus) button.focus();
    openMenu = null;
}

/*
 * items: [{ label, icon, run, danger }]. Returns the element to place in
 * the post, holding the dots and the (hidden) menu.
 */
export function renderPostMenu(items) {
    const wrap = document.createElement('div');
    wrap.className = 'post-menu';

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'post-menu__button';
    button.setAttribute('aria-label', 'More');
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.title = 'More';
    button.appendChild(icon('dots', 20));

    const list = document.createElement('ul');
    list.className = 'post-menu__list';
    list.setAttribute('role', 'menu');
    list.hidden = true;

    for (const item of items) {
        const li = document.createElement('li');
        li.setAttribute('role', 'none');
        const choice = document.createElement('button');
        choice.type = 'button';
        choice.setAttribute('role', 'menuitem');
        choice.className = 'post-menu__item' + (item.danger ? ' post-menu__item--danger' : '');
        choice.append(icon(item.icon, 18), item.label);
        choice.addEventListener('click', () => {
            close();
            item.run();
        });
        li.appendChild(choice);
        list.appendChild(li);
    }

    button.addEventListener('click', () => {
        const wasOpen = openMenu && openMenu.wrap === wrap;
        close();
        if (wasOpen) return;
        list.hidden = false;
        button.setAttribute('aria-expanded', 'true');
        openMenu = { wrap, button, list };
        const first = list.querySelector('button');
        if (first) first.focus();
    });

    wrap.append(button, list);
    return wrap;
}

// A tap outside the open menu closes it.
document.addEventListener('pointerdown', (event) => {
    if (openMenu && !openMenu.wrap.contains(event.target)) close();
});

// Escape closes it, and only it: the post sheet behind should stay open.
document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !openMenu) return;
    event.preventDefault();
    event.stopPropagation();
    close({ focus: true });
}, true);
