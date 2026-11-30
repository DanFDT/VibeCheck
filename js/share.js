/*
 * share.js
 *
 * Copying a post's link. Every post has a link of its own, the feed with
 * ?post=<id>, which opens the feed with that post already open. "Copy
 * link" in a post's menu puts that link on the clipboard and says so, the
 * same on a phone and a computer.
 */

import { toast } from './toast.js';

export function postLink(postId) {
    // Relative to the page we are on, so it works from the feed and the
    // profile alike, and on the live site's /VibeCheck/ path as well.
    const url = new URL('./', window.location.href);
    url.searchParams.set('post', postId);
    return url.toString();
}

export async function copyPostLink(post) {
    try {
        await navigator.clipboard.writeText(postLink(post.id));
        toast('Link copied');
    } catch (err) {
        console.warn('[vibecheck] could not copy the link:', err);
        toast('Could not copy the link.', { type: 'error' });
    }
}
