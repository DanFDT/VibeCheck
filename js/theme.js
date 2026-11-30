/*
 * theme.js
 *
 * Light and dark mode.
 *
 * With nothing chosen, the page follows the device (prefers-color-scheme
 * in the CSS). The moon / sun in the top bar picks one on purpose: it sets
 * data-theme="dark" or "light" on <html>, which the CSS reads, and saves
 * the choice in localStorage. A one-line script in each page's <head>
 * applies the saved choice before the first paint, so there is no white
 * flash on a dark page.
 *
 * The button always offers the opposite of what is on screen, so one tap
 * always visibly changes something, whichever way the device is set.
 */

const KEY = 'vibecheck-theme';
const MOON = 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z';
const SUN = 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4';

const deviceDark = window.matchMedia('(prefers-color-scheme: dark)');

export function currentTheme() {
    const chosen = document.documentElement.dataset.theme;
    if (chosen === 'light' || chosen === 'dark') return chosen;
    return deviceDark.matches ? 'dark' : 'light';
}

function setTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try {
        localStorage.setItem(KEY, theme);
    } catch (err) {
        // Storage blocked: it still switches, just not remembered.
    }
}

function drawIcon(button) {
    const dark = currentTheme() === 'dark';
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.9');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', dark ? SUN : MOON);
    svg.appendChild(path);
    button.replaceChildren(svg);

    const label = dark ? 'Switch to light mode' : 'Switch to dark mode';
    button.setAttribute('aria-label', label);
    button.title = label;
}

export function initThemeSwitch() {
    const actions = document.querySelector('.top-actions');
    if (!actions) return;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'top-icon';
    drawIcon(button);

    button.addEventListener('click', () => {
        setTheme(currentTheme() === 'dark' ? 'light' : 'dark');
        drawIcon(button);
    });

    // The device switching (say, at sunset) changes the page when nothing
    // was chosen; keep the icon in step.
    deviceDark.addEventListener('change', () => drawIcon(button));

    // Just before the account button, after search.
    const account = actions.querySelector('[data-account]');
    actions.insertBefore(button, account);
}
