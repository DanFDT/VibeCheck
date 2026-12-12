// Copying a post's link

import { toast } from './toast.js';

export function postLink(postId) {
    // Relative to the page we are on, so it works from the feed and the profile alike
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
