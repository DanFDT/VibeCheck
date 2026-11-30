/*
 * auth.js
 *
 * The sign in / create account forms on index.html. Handles the tab
 * switch, validation messages, and the two submits.
 *
 * Form submit rather than a click handler on the button, so the Enter key
 * works and the browser's own required/type=email checks come for free.
 */

import { signIn, signUp, isConfigured } from './api.js';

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
            setBusy(signupForm, true, 'Creating account');
            try {
                const result = await signUp(data.get('email').trim(), data.get('password'), name);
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
