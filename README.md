# VibeCheck

A small social feed where every post is a photo, a song and a short caption.
When you post, an AI model running in your browser reads the mood of your photo
and suggests a song that matches. You can keep it or pick another.

Final project for 웹프로그래밍 (Web Programming).

- **Live site:** https://vibecheck-b0po.onrender.com (Node.js + Express on Render)
- **Backup:** https://danfdt.github.io/VibeCheck/ (static copy on GitHub Pages, same data)

The Render free plan sleeps after 15 minutes without visitors, so the first load
can take up to a minute.

## Test account

| | |
|---|---|
| Email | `test@vibecheck.test` |
| Password | `admin123` |

The account comes with 6 posts spread over the last two weeks, and it follows
everyone. (Supabase needs passwords of at least 6 characters, so the password is
`admin123` rather than `admin`.)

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
seed.js            starter data (test account, posts, follows)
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

To load the starter data, set these before starting (on Render they go under
Environment):

```
TEST_EMAIL=test@vibecheck.test
TEST_PASSWORD=admin123
```

If the test account already has posts, the seed does nothing.

## Database

`sql/schema.sql` creates the tables (`profiles`, `posts`, `likes`, `follows`,
`comments`), the storage bucket for photos, and the Row Level Security rules.
Anyone can read posts; only the author can add or delete their own. Run it in the
Supabase SQL editor; it is safe to run again.

## AI use

I planned the app and implemented most of its features myself first, then used
AI to help test the code, investigate bugs, and refine the design and behavior.
I wrote the Node.js and Express server files in week 4 and used AI to review
and improve them afterward. The final stage focused on checks and fixes,
followed by deploying the completed app to Render.
