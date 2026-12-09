/*
 * profile-edit.js
 *
 * The Edit profile dialog on your own profile: your name, your @username
 * and a short bio. (Your picture is changed by tapping it, in profile.js.)
 *
 * The form opens filled in with what you have now, and Save sends only
 * the fields you actually changed, so saving nothing costs no request.
 *
 * The username is checked as you type, the same way sign up does it:
 * lowercased, anything that is not a letter, digit or _ dropped, and after
 * a short pause one request to see whether someone else has it. Your own
 * current username counts as free. The database's unique index still has
 * the last word, in case two people take the same name at once.
 */

import { updateProfile, isUsernameFree, USERNAME_PATTERN } from './api.js';
import { cleanUsername } from './auth.js';

const BIO_MAX = 150;
const NAME_MAX = 40;

export function initProfileEditor({ onSaved }) {
    const dialog = document.querySelector('[data-edit-dialog]');
    if (!dialog) return { open() {} };

    const form = dialog.querySelector('[data-edit-form]');
    const nameInput = form.elements.display_name;
    const userInput = form.elements.username;
    const bioInput = form.elements.bio;
    const hint = form.querySelector('[data-username-hint]');
    const bioLeft = form.querySelector('[data-bio-left] small');
    const message = form.querySelector('[data-message]');
    const saveButton = form.querySelector('button[type="submit"]');
    const defaultHint = hint.innerHTML;

    let current = null;        // the profile as it was when the dialog opened
    let timer = 0;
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

    function showMessage(text, isError = false) {
        message.hidden = !text;
        message.textContent = text;
        message.classList.toggle('is-error', isError);
    }

    function paintBioLeft() {
        const left = BIO_MAX - bioInput.value.length;
        bioLeft.textContent = `${left} left`;
    }

    /* true when the name is usable: valid, and yours or nobody's. */
    async function checkUsername() {
        const name = userInput.value;
        if (!USERNAME_PATTERN.test(name)) {
            say(name ? 'At least 3 characters: letters, numbers or _.' : 'Pick a username.', 'error');
            return false;
        }
        if (current && name === current.username) {
            say('', '');
            return true;
        }
        if (!known.has(name)) {
            try {
                known.set(name, await isUsernameFree(name));
            } catch (err) {
                // Cannot tell right now; the database still refuses a clash.
                say('', '');
                return true;
            }
            // Typed on while that was being asked: the newer check speaks.
            if (name !== userInput.value) return known.get(name);
        }
        const free = known.get(name);
        say(free ? `@${name} is available` : `@${name} is taken`, free ? 'ok' : 'error');
        return free;
    }

    userInput.addEventListener('input', () => {
        const clean = cleanUsername(userInput.value);
        if (clean !== userInput.value) userInput.value = clean;
        clearTimeout(timer);
        timer = setTimeout(checkUsername, 350);
    });

    bioInput.addEventListener('input', paintBioLeft);

    /* Only what is different from now, trimmed. */
    function changes() {
        const next = {
            display_name: nameInput.value.trim().replace(/\s+/g, ' '),
            username: userInput.value,
            bio: bioInput.value.trim(),
        };
        const out = {};
        for (const [key, value] of Object.entries(next)) {
            if (value !== (current[key] || '')) out[key] = value;
        }
        return out;
    }

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        showMessage('');

        const fields = changes();
        if (Object.keys(fields).length === 0) {
            dialog.close();
            return;
        }
        if ('display_name' in fields && !fields.display_name) {
            showMessage('Your name cannot be empty.', true);
            nameInput.focus();
            return;
        }
        if (fields.display_name && fields.display_name.length > NAME_MAX) {
            showMessage(`Keep your name under ${NAME_MAX} characters.`, true);
            return;
        }
        if ('username' in fields) {
            clearTimeout(timer);
            if (!(await checkUsername())) {
                userInput.focus();
                return;
            }
        }

        saveButton.disabled = true;
        saveButton.textContent = 'Saving...';
        try {
            const saved = await updateProfile(fields);
            dialog.close();
            onSaved(saved, fields);
        } catch (err) {
            console.error('[vibecheck] could not save the profile:', err);
            showMessage(err.message || 'Could not save. Try again.', true);
        } finally {
            saveButton.disabled = false;
            saveButton.textContent = 'Save';
        }
    });

    function open(profile) {
        current = profile;
        nameInput.value = profile.display_name || '';
        userInput.value = profile.username || '';
        bioInput.value = profile.bio || '';
        say('', '');
        showMessage('');
        paintBioLeft();
        dialog.showModal();
        nameInput.focus();
    }

    return { open };
}
