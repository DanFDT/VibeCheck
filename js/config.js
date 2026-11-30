/*
 * config.js
 *
 * Supabase connection details.
 *
 * The publishable key is meant to be public. It identifies the project, it
 * does not grant access: every table has row level security, so what this
 * key can actually read or write is decided by the policies in
 * sql/schema.sql and by who is signed in. The secret key is the dangerous
 * one and it never comes near this file.
 *
 * To find these: Supabase dashboard -> Project Settings -> API.
 */

export const SUPABASE_URL = 'https://vdeuhwylfvvlllwmatua.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_VaeJ4felYGDEloAzXG13Sw_Vupu7Kqt';

/*
 * How long a post stays on the feed, in hours. After that it lives on in
 * its author's calendar only. The app is built around 24: the feed is the
 * mood of today.
 *
 * Set to null to keep every post on the feed. That is the setting for the
 * project showcase, so the feed is not empty on a day nobody posted.
 */
export const FEED_WINDOW_HOURS = null;

// The pages check this so they can show a clear setup message instead of
// failing with a confusing network error when the values are still blank.
export function isConfigured() {
    return (
        SUPABASE_URL.startsWith('https://') &&
        !SUPABASE_URL.includes('YOUR-PROJECT') &&
        SUPABASE_ANON_KEY.length > 20 &&
        !SUPABASE_ANON_KEY.startsWith('YOUR-')
    );
}
