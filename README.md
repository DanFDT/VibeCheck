# VibeCheck

A small social feed where every post is photos, a song and a caption. When you post,
an AI model running **in your browser** reads the mood of your photo and picks a song
that matches, which you can swap for any other.

Live site: https://danfdt.github.io/VibeCheck/

Final project for 웹프로그래밍 (Web Programming). HTML / CSS / JavaScript, no frameworks.
The mood model is SigLIP running client-side through Transformers.js, so reading the
mood happens on your device. Posts, photos, likes and follows are stored in Supabase so
everyone can see them in the feed.
