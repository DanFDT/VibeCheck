/*
 * auth.js
 *
 * The sign in / create account forms on index.html. Handles the tab
 * switch, validation messages, and the two submits.
 *
 * Form submit rather than a click handler on the button, so the Enter key
 * works and the browser's own required/type=email checks come for free.
 */

import { signIn, signUp, isConfigured, isUsernameFree, USERNAME_PATTERN } from './api.js';

/*
 * The username field. It only ever holds what a username may contain:
 * typing is lowercased and anything else dropped as you type. Until you
 * touch it, it follows the display name ("Dan Kim" -> "dankim"). After
 * a short pause it asks whether the name is free and says so under the
 * field, so the clash shows up before the submit, not after.
 */
export function cleanUsername(text) {
    return String(text || '').toLowerCase().replace(/[^a-z0-9_]+/g, '').slice(0, 20);
}

function wireUsername(form) {
    const nameInput = form.querySelector('[name="display_name"]');
    const input = form.querySelector('[name="username"]');
    const hint = form.querySelector('[data-username-hint]');
    if (!input || !hint) return null;

    const defaultHint = hint.innerHTML;
    let touched = false;
    let timer = 0;
    let asked = '';
    const known = new Map();   // username -> free?

    function say(text, kind) {
        if (!text) {
            hint.innerHTML = defaultHint;
            hint.dataset.kind = '';
            return;
        }
        hint.textContent = text;
        hint.dataset.kind = kind;
    }

    async function check() {
        const name = input.value;
        if (!USERNAME_PATTERN.test(name)) {
            say(name ? 'At least 3 characters: letters, numbers or _.' : '', 'error');
            return false;
        }
        if (!known.has(name)) {
            asked = name;
            try {
                known.set(name, await isUsernameFree(name));
            } catch (err) {
                // Cannot tell right now; the database still refuses a clash.
                say('', '');
                return true;
            }
            if (asked !== input.value) return known.get(name);
        }
        const free = known.get(name);
        say(free ? `@${name} is available` : `@${name} is taken`, free ? 'ok' : 'error');
        return free;
    }

    function later() {
        clearTimeout(timer);
        timer = setTimeout(check, 350);
    }

    input.addEventListener('input', () => {
        touched = input.value !== '';
        const clean = cleanUsername(input.value);
        if (clean !== input.value) input.value = clean;
        later();
    });

    if (nameInput) {
        nameInput.addEventListener('input', () => {
            if (touched) return;
            input.value = cleanUsername(nameInput.value);
            later();
        });
    }

    return { check, value: () => input.value };
}

function setMessage(form, text, kind = 'error') {
    const box = form.querySelector('[data-message]');
    if (!box) return;
    box.textContent = text;
    box.hidden = !text;
    box.classList.toggle('is-error', kind === 'error');
    box.classList.toggle('is-ok', kind === 'ok');
}

function setBusy(form, busy, labelWhenBusy) {
    const button = form.querySelector('button[type="submit"]');
    if (!button) return;
    if (busy && !button.dataset.idleLabel) {
        button.dataset.idleLabel = button.textContent;
    }
    button.disabled = busy;
    button.textContent = busy ? labelWhenBusy : button.dataset.idleLabel || button.textContent;
}

/*
 * After a successful sign in or sign up: wipe the typed password, and close
 * the dialog when the form is inside one. On a page that is not a dialog
 * (nothing uses that yet) it simply does nothing.
 */
function finish(form) {
    form.reset();
    setBusy(form, false);
    setMessage(form, '');
    const dialog = form.closest('dialog');
    if (dialog && typeof dialog.close === 'function') dialog.close();
}

function switchTab(root, name) {
    for (const tab of root.querySelectorAll('.auth-tab')) {
        tab.classList.toggle('is-active', tab.dataset.tab === name);
    }
    for (const form of root.querySelectorAll('.auth-form')) {
        form.hidden = form.dataset.form !== name;
    }
}

export function initAuthForms() {
    const root = document.querySelector('.auth');
    if (!root) return;

    for (const tab of root.querySelectorAll('.auth-tab')) {
        tab.addEventListener('click', () => switchTab(root, tab.dataset.tab));
    }

    const signinForm = root.querySelector('[data-form="signin"]');
    const signupForm = root.querySelector('[data-form="signup"]');

    if (!isConfigured()) {
        for (const form of [signinForm, signupForm]) {
            if (form) {
                setMessage(form, 'The backend is not connected yet. Add the project URL and key to js/config.js.');
            }
        }
        return;
    }

    if (signinForm) {
        signinForm.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (!signinForm.reportValidity()) return;

            const data = new FormData(signinForm);
            setMessage(signinForm, '');
            setBusy(signinForm, true, 'Signing in');
            try {
                await signIn(data.get('email').trim(), data.get('password'));
                // The auth event repaints the feed and the avatar, so there
                // is nothing to reload. Just get out of the way.
                finish(signinForm);
            } catch (err) {
                console.error('[vibecheck] sign in failed:', err);
                setMessage(signinForm, friendlyError(err, 'sign in'));
                setBusy(signinForm, false);
            }
        });
    }

    if (signupForm) {
        const username = wireUsername(signupForm);

        signupForm.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (!signupForm.reportValidity()) return;

            const data = new FormData(signupForm);
            const name = data.get('display_name').trim();
            if (name.length < 2) {
                setMessage(signupForm, 'Please use a display name of at least 2 characters.');
                return;
            }

            setMessage(signupForm, '');
            if (username && !(await username.check())) {
                setMessage(signupForm, 'Pick a different username.');
                return;
            }

            setBusy(signupForm, true, 'Creating account');
            try {
                const result = await signUp(
                    data.get('email').trim(),
                    data.get('password'),
                    name,
                    username ? username.value() : ''
                );
                if (result.needsConfirmation) {
                    setMessage(
                        signupForm,
                        'Account created. Check your email for the confirmation link, then sign in.',
                        'ok'
                    );
                    setBusy(signupForm, false);
                    return;
                }
                finish(signupForm);
            } catch (err) {
                console.error('[vibecheck] sign up failed:', err);
                setMessage(signupForm, friendlyError(err, 'create the account'));
                setBusy(signupForm, false);
            }
        });
    }
}

/*
 * Supabase error text is accurate but unfriendly ("Invalid login
 * credentials"). Translate the common ones and fall back to the raw
 * message so nothing is ever swallowed.
 */
function friendlyError(err, action) {
    const raw = (err && err.message) || '';
    if (/invalid login credentials/i.test(raw)) return 'That email and password do not match.';
    if (/already registered|already been registered/i.test(raw)) return 'That email already has an account. Try signing in.';
    if (/password should be at least/i.test(raw)) return 'Password needs to be at least 6 characters.';
    if (/unable to validate email|invalid format/i.test(raw)) return 'That email address does not look right.';
    if (/email not confirmed/i.test(raw)) return 'Confirm your email first, then sign in.';
    if (/failed to fetch|networkerror/i.test(raw)) return 'Could not reach the server. Check your connection.';
    return raw || `Could not ${action}. Please try again.`;
}
