# Mock View

Professional installable PWA for government-job MCQ mock tests:
Foundation first (Maths, Reasoning, English, General Studies, History,
Hindi), then SSC, Railway, Banking, Defence, Police, UPSC, State PSC and
Teaching categories. Vanilla HTML/CSS/JS — no framework, no SDK, fast on
weak networks. Premium navy/electric-blue design, Light/Dark/System themes,
Hindi/English/Bilingual UI and content.

## Features
- Email/password login + signup + password reset (Supabase Auth in cloud mode)
- Admin (content manager) vs normal users; attempts/history/bookmarks per user
- Foundation subjects + exam categories → sub-exams → subjects, addable in-app (admin)
- Add questions one-by-one or bulk paste import (A/B/C/D + Ans + Explanation)
- CBT-style mock test: timer, question palette, mark-for-review,
  negative-marking option, score/marks/accuracy/time-per-question review
- History with subject performance, bookmarks, wrong-question revision
- Installable PWA (manifest + PNG icons + service worker, network-first shell)

## Modes
- **Local Mode (default until cloud setup):** login and all data are stored
  on the device (IndexedDB, PBKDF2-hashed passwords). Works fully offline.
- **Cloud Mode:** fill `SUPABASE_URL` and `SUPABASE_ANON_KEY` in `config.js`
  after running `supabase/schema.sql` in a new Supabase project. Data then
  syncs across devices, protected by Row Level Security (admin-only content
  writes, per-user attempts/bookmarks, no anon access).

## Cloud setup (one time)
1. Create a new Supabase project (separate from Target Academy).
2. SQL Editor → run `supabase/schema.sql`.
3. Authentication → enable Email provider; set Site URL and Redirect URLs
   to the GitHub Pages URL of this app.
4. Project Settings → API → copy Project URL + anon public key into
   `config.js`, bump the `?v=` numbers in `index.html` and `VERSION` in
   `sw.js`, push.

## Deploy
GitHub Pages via `.github/workflows/pages.yml`. One-time: repo
**Settings → Pages → Source → GitHub Actions**, then re-run the workflow.
Icons are committed as `icons/*.png.b64` and decoded during deploy
(the push tooling used for this repo is text-only).

## Branding
App name/tagline live in `config.js` (`APP_NAME`, `TAGLINE`); also update
`name`/`short_name` in `manifest.webmanifest` and `<title>` in `index.html`.
