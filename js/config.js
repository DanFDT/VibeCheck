// Supabase connection details

export const SUPABASE_URL = 'https://vdeuhwylfvvlllwmatua.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_VaeJ4felYGDEloAzXG13Sw_Vupu7Kqt';

// How long a post stays on the feed, in hours
export const FEED_WINDOW_HOURS = null;

export function isConfigured() {
    return (
        SUPABASE_URL.startsWith('https://') &&
        !SUPABASE_URL.includes('YOUR-PROJECT') &&
        SUPABASE_ANON_KEY.length > 20 &&
        !SUPABASE_ANON_KEY.startsWith('YOUR-')
    );
}
