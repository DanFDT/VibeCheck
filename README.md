# VibeCheck

A small social feed where every post is a photo, a song and a short caption.
When you post, an AI model running in your browser reads the mood of your photo
and suggests a song that matches. You can keep it or pick another.

Final project for 웹프로그래밍 (Web Programming).

- **Live site:** https://vibecheck-b0po.onrender.com (Node.js + Express on Render)
- **Backup:** https://danfdt.github.io/VibeCheck/ (static copy on GitHub Pages, same data)

The Render free plan sleeps after 15 minutes without visitors, so the first load
can take up to a minute.

## See it in action

Browse photos with music, or create a post from your own photo.

| Browse the feed | Create a post |
|---|---|
| <img src="docs/images/09-feed-scroll.gif" alt="Scrolling through photo posts with music" width="260"> | <img src="docs/images/11-new-post.gif" alt="Creating a post from a photo" width="260"> |
| Scroll to explore photos and their songs. | Upload a photo, check its mood, choose a song, and add a caption. |

| Comments and replies | Light and dark mode |
|---|---|
| <img src="docs/images/10-comment-reply.gif" alt="Opening comments and replying to a post" width="260"> | <img src="docs/images/12-light-dark.gif" alt="Switching between light and dark mode" width="260"> |
| Open a post to join the conversation. | Change the appearance from the account menu. |

## More screens

| Profile | Find people | Notifications |
|---|---|---|
| <img src="docs/images/03-profile.png" alt="Profile with a monthly photo calendar and mood summary" width="220"> | <img src="docs/images/05-search.png" alt="Searching for people by name or username" width="220"> | <img src="docs/images/04-notifications.png" alt="Notifications showing recent activity" width="220"> |
| Revisit posts by date and see your moods. | Search for people and follow them. | See likes, comments, replies, and new followers. |

## Features

- Sign up, sign in and sign out (email and password)
- Feed of everyone's posts, newest first, loading more as you scroll
- New post: up to 10 photos, the mood read by the AI model, a suggested song, a caption
- Song search for any song (Apple's iTunes Search API, with 30 second previews)
- Music that plays for the post on screen, with a scrub bar
- Likes, comments, replies and a comment preview on each card
- Follow people, Everyone / Following tabs, search by name or @username
- Profile page with a month calendar of posts, a mood summary, edit profile and avatar
- Notifications for likes, comments, replies and new followers
- Light and dark mode, works on phones

## How it is built

| Part | What it uses |
|---|---|
| Pages | HTML, CSS and plain JavaScript (ES modules), no frameworks |
| Server | Node.js + Express (`server.js`), deployed on Render |
| Database, logins, photos | Supabase (PostgreSQL, Auth, Storage), called with `fetch` |
| Mood model | SigLIP through Transformers.js, runs in the browser |
| Songs | `data/songs.json` (about 2800 songs) plus iTunes search |

The Express server:

- serves the pages, CSS, JS and data
- `GET /api/health` returns `{ ok: true }`
- `GET /api/songs/search?term=...` searches iTunes from the server (iPhones get
  redirected to the Music app when they search iTunes directly)
- runs `seed.js` on startup to load the starter data

## Project structure

```
server.js          Express server
seed.js            optional starter data
seed/              photos and posts.json for the starter data
index.html         feed
compose.html       new post
profile.html       profile and calendar
notifications.html notifications
css/               styles
js/                one module per feature (api.js talks to Supabase)
data/songs.json    song list
sql/schema.sql     database tables and security rules
```

## Running it locally

```
npm install
npm start
```

Then open http://localhost:3000.

## Database

`sql/schema.sql` creates the tables (`profiles`, `posts`, `likes`, `follows`,
`comments`), the storage bucket for photos, and the Row Level Security rules.
Anyone can read posts; only the author can add or delete their own. Run it in the
Supabase SQL editor; it is safe to run again.
