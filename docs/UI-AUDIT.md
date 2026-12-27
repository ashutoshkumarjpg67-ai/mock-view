# Mock View — Phase 0 UI Audit

> **Scope:** audit only. No application code was changed for this document.
> **Inspected:** `app.js`, `styles.css`, `index.html`, `config.js`, `sw.js`,
> `content-history.js`, `supabase/schema.sql`, plus `manifest.webmanifest` and
> `README.md` where they affect the UI/branding.
> **Method:** static inspection of the current files (line counts and counts
> below were measured from the files as found). No live browser/screenshot QA
> was done in this phase, so visual claims are code-derived, not screenshot-verified.
> **Target direction (master prompt):** navy `#14213D` + electric blue
> `#2563EB`, light / dark / system theme, Inter + Noto Sans Devanagari,
> CBT screen is the highest priority, no fake data, Foundation first,
> no Books / Khan Sir name anywhere in the product UI.

## 0. Snapshot of what exists today

| File | Size (as found) | Role |
|---|---|---|
| `app.js` | 2,503 lines, ~218 KB | Entire app: helpers, i18n, seed/ensure logic, Supabase REST client, local auth/data, all screens as template-string renderers, CBT engine, admin, global click/input/key handlers, init |
| `styles.css` | 1,273 lines, ~84 KB | Layered design system: v2 (teal/saffron) → v3 (dark tokens) → v4 (navy/yellow) → v4.1 → v5 → v5.2 → v5.3, each layer overriding the previous |
| `index.html` | 31 lines | Splash, `#app`, `#modalRoot`, `#toastRoot`, pre-paint theme script, `?v=14` asset versions |
| `config.js` | 15 lines, `VERSION: "5.4.4"` | Branding, admin email, empty Supabase URL/anon key ⇒ **Local Mode is the current live mode** |
| `sw.js` | 35 lines, `VERSION = "v14"` | Network-first shell (navigate + html/js/css), cache-first icons/manifest, offline fallback to cached `index.html` |
| `content-history.js` | 2 lines, ~960 KB | `window.HISTORY_SEED` v1: **853 published questions, 31 published chapter tests**, 43 topic tags, all questions have Hindi text + explanation, all difficulty = `medium` |
| `supabase/schema.sql` | 671 lines | 10 tables, RLS, grants, 5 RPCs (`list_questions`, `start_attempt`, `save_answer`, `check_answer`, `submit_attempt`) — **not yet connected** (config empty) |
| `manifest.webmanifest` | 1 line | PWA manifest, theme/background `#072a63`, portrait, standalone |

Note: the brief said `app.js` 2,491 lines / config v5.4.3; the files as found
at audit start were 2,503 lines / v5.4.4 (`styles.css` 1,273 lines, SW `v14`).
The audit uses that snapshot. **Concurrent-change warning:** while this audit
was being written, another worker modified the app (observed afterwards:
`app.js` 2,523 lines, `styles.css` 1,850 lines, config v5.5.0, SW `v15`).
Line references and counts below describe the pre-change snapshot; re-verify
against the new files before acting on Phase 1+.

### Architecture in one paragraph

Vanilla JS, no framework, no router, no build step. A single global `view`
object (`{name, id?, attempt?}`) drives `render()` (`app.js:994`), which
replaces `#app.innerHTML` wholesale with `shell(screenHTML(), nav)` — except
the CBT screen, which renders bare via `renderTest()` with no shell/nav.
All interaction is one delegated `document` click handler keyed on
`data-act` attributes (~55 distinct actions), plus delegated `input`/`change`
handlers (search, backup import), a CBT keyboard handler, and inline
`onclick` wiring inside modals/auth. State lives in module globals:
`me`, `content` (publications/sections/topics/questions/tests), `mine`
(attempts/bookmarks), `adminData` (reports/audit/allAttempts), `test`,
`resumeSnap`, and filter/tab variables. There is **no URL routing**: no hash
routes, no `history.pushState` for screens (only `replaceState` to strip auth
tokens), so refresh always lands on Home (or Auth), deep-linking and the
browser Back button do not work per-screen, and `beforeunload` is the only
guard during a test.

---

## 1. Existing screens

### 1.1 Route/view inventory (`render()`, `app.js:994–1013`)

| View name | Renderer | Nav highlight | What it shows |
|---|---|---|---|
| *(auth)* | `renderAuth()` :890 | — (no shell) | Sign in / sign up / reset modes; hero panel with 3 selling points; Local vs Cloud note |
| `home` | `homeHTML()` :1107 | Home | Resume card (if any), one featured hero (real featured/next test or recommended topic or honest "coming soon"), **Foundation card**, search, preparation stat grid, recommended tests (max 3), exam categories grid, subject tiles, recent attempts (max 3) |
| `exams` | `examsHTML()` :1214 | Exams | Page head, search, Foundation card, 8 category cards |
| `practice` | `practiceHTML()` :1222 | Practice | Mistakes/bookmarks practice cards, published tests with type filter chips, subject tiles, exam-wise chips |
| `category` | `categoryHTML(id)` :1200 | Exams/Practice (context) | Category hero + sub-exam cards (admin: Add Exam) |
| `section` | `sectionHTML(id)` :1245 | context | Section/Foundation hero, Start Custom Mock, configured tests/PYQs list, subject/topic grid (admin: add/edit/delete, add test) |
| `topic` | `topicHTML(id)` :1296 | context | Topic hero, Start Mock, question list (paged 50, searchable; admin: add/bulk-import/edit/delete/publish, correct option + explanation visible to admin only) |
| `history` | `historyHTML()` :1371 | Analysis | Week strip (IST), stat grid, SVG score-trend (last ≤10), subject performance weakest-first, exam filter chips, past attempts |
| `bookmarks` | `bookmarksHTML()` :1398 | Practice | Practice-bookmarked CTA + saved question cards |
| `mistakes` | `mistakesHTML()` :1408 | Practice | Mistake Notebook: latest-outcome-wrong questions, revise-all CTA, correct/picked highlighting + explanations |
| `settings` | `settingsHTML()` :1436 | Profile | Profile head + stats, menu (admin panel, attempts, bookmarks, mistakes, language, dark-mode switch, install, help, about, logout), account/mode card, admin backup export/import, install card, version footer |
| `admin` | `adminHTML()` :1810 | Admin (sidebar/topbar only) | 5 tabs: Overview, Workflow, Tests, Reports, Audit Log (see §1.4) |
| `attempt` | `attemptHTML(id)` :1555 | Analysis | Back link + full result screen for a past attempt |
| `result` | `resultHTML(a)` :1504 | Analysis | Verdict hero, score/accuracy/mistakes tiles, correct/wrong/skipped/time stats, avg sec/question + marking chips, subject-wise bars, detailed solutions with All/Wrong/Correct/Skipped/Bookmarked filters |
| `test` | `renderTest()` :1681 | — (no shell) | CBT screen (see §1.3) |

Fallbacks are defensive: unknown category/section/topic/attempt ids fall back
to Exams/Home/History instead of erroring — good, but silent (no "not found"
message), which can confuse after data changes.

### 1.2 Shell / chrome (`shell()`, `app.js:970`)

- **Mobile/tablet (<1024px):** sticky topbar (logo, app name, tagline or
  "Local Mode • N tests ready", admin icon w/ open-report dot, install icon,
  analysis icon, avatar) **plus** a floating pill bottom nav with 5 items
  (Home, Exams, Practice, Analysis, Profile). Admin is *not* in the bottom
  nav — reachable only via topbar gear or Profile menu.
- **Desktop (≥1024px):** fixed 256px navy sidebar (brand, nav + Admin with
  open-report count, user footer with logout); topbar and bottom nav hidden.
- Splash screen in `index.html` (logo, Hindi taglines, spinner, wave) hides
  after 850ms (60ms with reduced motion) or on tap; then a skeleton
  (`sk-hero/sk-line/sk-card`) shows until data loads.
- Toasts (`#toastRoot`, `aria-live="polite"`), one modal root (bottom sheet
  on mobile, centred dialog ≥640px), confirm boxes built on the same modal.

### 1.3 CBT / test flow (the priority surface)

1. **Setup modal** (`startSetup()` :1562) styled as an "ADMIT CARD": exam,
   test, type, available questions, marking scheme; mode select
   (Exam = CBT timer + result after submit / Practice = check each question
   instantly); question count, minutes, marks/question, negative marking
   presets (0 / 0.25 / 0.33 / 0.5 / 1). For configured tests in Exam mode the
   config is locked (inputs disabled); switching to Practice unlocks it.
2. **Test screen** (`renderTest()` :1681): sticky testbar (section — type,
   topic • answered count • mode, language pill `हिं/EN/Bi`, countdown timer
   pill turning red+pulsing ≤60s, Exit, Flag), answered progress bar,
   question card (Q n/N chip, +marks/−neg chip, topic-tag chip, bookmark,
   report), bilingual question + options A–D, Practice-mode Check Answer +
   explanation reveal, Mark-for-Review checkbox row, Prev / Clear / Next (or
   Submit on last), an additional full-width Submit Test button on every
   non-last question, then **below the fold**: question palette + 6-state
   legend.
3. **Palette states:** answered, not-answered (visited), not-visited,
   marked, answered+marked (purple + green dot), current (outline).
4. **Submit:** confirmation modal with attempted/skipped/marked counts;
   auto-submit at time-up; server scoring in Cloud mode, local `scoreTest()`
   otherwise. Result screen as above; wrong answers feed the Mistake
   Notebook automatically.
5. **Resume:** Exit saves progress (`pausedLeft`) and Home shows a resume
   card; in-progress snapshot also persists in IndexedDB (and cloud attempt
   row) so a reload/crash can resume if not expired.
6. **Keyboard:** 1–4 / A–D to answer, ←/→ to navigate (ignored while a modal
   is open or focus is in a form field).

### 1.4 Admin workflows (admin = configured email only)

- **Overview:** published/in-workflow/published-tests/open-reports cards,
  real-data platform analytics (attempts, weighted accuracy, category/exam/
  subject/Foundation counts), workflow breakdown pills that jump to the
  Workflow tab filtered, Create Test / Manage Foundation & Exams CTAs.
- **Workflow:** status filter chips (All/Draft/In Review/Approved/Published
  with counts), bulk Approve-All-In-Review and Publish-All-Approved,
  per-question cards (first 100) with next-step transition, Publish Now,
  Return to Draft, Unpublish, Edit, Delete.
- **Tests:** configured test cards (status, type, PYQ year, featured),
  Edit/Delete, Publish/Move-to-Draft, Preview (starts the test).
- **Reports:** student question reports, Edit Question, Mark Resolved /
  Dismiss.
- **Audit Log:** recent admin actions.
- **In-context admin:** Add Exam/Category/Subject, Add/Edit/Delete Question
  (bilingual fields in a `<details>`), Bulk Import (paste format with
  `Q_HI:`, `A_HI)..D_HI)`, `Ans:`, `Explanation:`, `Exp_HI:`, `Tag:`,
  `Source:`, `Difficulty:`, `Status:`; duplicate detection, error/warning
  preview), Create/Edit Mock Test/PYQ modal, content backup export/import
  (JSON) in Profile.
- Students see only `published` questions/tests; admin sees all statuses.

### 1.5 Auth & session

- **Local Mode (current):** email/password accounts in IndexedDB `users`,
  PBKDF2-SHA256 (150k iterations, per-user salt) via WebCrypto; session in
  `localStorage["local-session"]` with 30-day expiry; no email verification,
  no password reset (reset mode explains this honestly). Admin is whoever
  signs up/in with `ADMIN_EMAIL` on that device.
- **Cloud Mode (dormant):** Supabase Auth REST (`/auth/v1/signup|token|recover|logout|user`),
  session JSON in `localStorage["sb-session"]`, refresh-token flow on 401,
  email-confirmation and recovery-link handling from the URL hash
  (`sb-recovery` flag → set-new-password modal), server-side admin check by
  JWT email in RLS/RPC.
- Auth screen preserves typed name/email across mode switches
  (`authDraft`), clears the password field, uses `readonly`-until-focus on
  the password input to fight autofill, Enter submits, inline validation
  (name ≥2, email regex, password ≥6), spinner state on submit.
- Sign-out clears session + test state and returns to Auth with email prefilled.

### 1.6 Data layer the UI depends on

- **IndexedDB** (`govt-mock-test` DB, `kv` store): `users`, `content`,
  `mine:<email>` (attempts+bookmarks), `reports`, `audit_logs`,
  `inprogress:<email>`.
- **localStorage:** `local-session`, `sb-session`, `sb-recovery`,
  `mv-theme`, `mv-lang`.
- **Seed/ensure (Local Mode):** `ensureCategories()` builds Foundation
  (Maths, Reasoning, English, General Studies, History, Hindi) + 8
  categories (SSC, Railway, Banking, Defence, Police, UPSC, State PSC,
  Teaching) with 31 sub-exams — structure only, no invented questions;
  `ensureHistorySeed()` injects the 853 History questions + 31 chapter tests
  version-gated; `dedupeSections()` merges duplicate/legacy sections moving
  topics/questions/tests, never dropping them.
- **Supabase REST/RPC (Cloud Mode):** table reads for
  publications/sections/topics/mock_tests/attempts/bookmarks (+ admin:
  questions/question_reports/audit_logs); students get questions only via
  `list_questions()` (no answer/explanation); `start_attempt` (server
  deadline, clock-skew correction), `save_answer` (autosave), `check_answer`
  (practice reveal), `submit_attempt` (server scoring). Writes via
  upsert/patch/delete with RLS (admin-only content writes, own-row
  attempts/bookmarks/reports, no anon access).
- **Stats are derived, not stored blindly:** accuracy is question-weighted,
  counts re-derived from review rows, subject performance canonicalised by
  chapter, mistakes = latest outcome per question, streak/week use IST day
  keys. This is the "no fake data" backbone and must survive any redesign.

---

## 2. Design problems

### 2.1 The CSS is four design systems stacked, not one

`styles.css` grew by appending override layers instead of editing:

| Layer | Lines | Identity |
|---|---|---|
| v2 base | 1–556 | Ink-teal `#0a6b57` + saffron `#f59e0b` on warm paper `#f6f4ee` |
| v3 critique pass | 557–740 | Same palette + first dark-theme tokens, hierarchy fixes |
| v4 reference pass | 741–1137 | Navy `#072a63` + yellow `#ffc400`, redefines the same variables |
| v4.1 / v5 / v5.2 / v5.3 | 1138–1273 | Workflow/admin/trend, Foundation card, zero-content compaction |

Consequences, measured from the file:

- **Three `:root` blocks and two full dark-token blocks**, plus dozens of
  per-component `html[data-theme="dark"] …` overrides in *every* layer
  (e.g. `.btn-primary` dark is defined at :596, :728 and :769 — only the
  last wins; the earlier two are dead but still shipped and confusing).
- **563 hardcoded hex colours, 195 distinct**, plus 123 `rgba()` literals,
  against 519 `var(--…)` uses. Token discipline exists but is routinely
  bypassed, especially in dark-mode overrides and category/subject accents.
- **Misnamed semantics:** `--teal` now holds blue `#1450b4`, `--accent` holds
  yellow; `--cat/--exam/--sel/--soft/--track` overlap in meaning. Renaming
  during the redesign is necessary but must be done as one sweep.
- **Duplicate selectors:** `.bottomnav-in` ×4, `.palette button.mark` ×4,
  and ×3 each for `.btn-primary`, `.auth-card`, `.bottomnav button(.on)`,
  `.hero p`, `.ex-*` category classes, `.wday.today`, `.sec-head`,
  `.progress i`, `.opt .k`, `.timer`, `.palette button`, `.score-ring`,
  `.admit`, … The effective style of these components can only be known by
  reading the whole file top-to-bottom.
- **11 `!important`** (mostly reduced-motion and a few one-off fixes like
  `.foundation-meta` colour, `.chk-row` display).
- **Dead CSS:** classes with no markup anywhere in `app.js`/`index.html`
  include `.hello-card/.hello-main/.hello-bell`, `.book-shelf/.book-card`,
  `.pub-head/.pub-ic`, `.score-ring`, `.stat-card/.stats-row`,
  `.quick-row/.quick-ic`, `.banner*` (JS `startBanner()` still runs and
  no-ops), `.greet`, `.streak` (markup gone, `streakDays()` still computed),
  `.theme-toggle` variants. Roughly 90 of 312 defined class names are never
  literally used (some are dynamic state classes, but the list above is
  verifiably dead). The old Books/publication UI survives *only* as dead CSS
  and the `publications` data plumbing — see §2.6.
- **151 inline `style="…"` attributes in `app.js`** (margins, flex, widths)
  that no theme/token change can reach; spacing rhythm is therefore split
  between CSS and templates.
- Two progress-bar animations (`barGrow`, `barGrow2`), 13 keyframe sets,
  `@property --p` ring animation with no fallback discussion — motion is
  plentiful but not systematised (durations/easings vary per component).

### 2.2 Palette vs master prompt

- Current brand navy is `#072a63` (19 uses; also manifest/theme-color/splash)
  and accent is **yellow `#ffc400`** (buttons, foundation border, nav
  indicator, timer/flag accents). The master prompt wants navy `#14213D` +
  electric `#2563EB`. `#2563EB` appears only ~5 times today (e.g. `.rs-time`
  icon). So this is a genuine rebrand, not a tweak: every gradient
  (`#1a63d8→#0b3d91`, foundation card, sidebar, auth hero, section hero),
  the yellow CTA system (`.btn-accent` is the primary action on most
  screens), and PWA chrome colours must move together, or the app will look
  half-migrated — exactly the failure mode the layered CSS already exhibits.
- Category/subject identity colours are a muted rainbow (purple/teal/pink/
  orange/green per category, partially reined in at v4.1) that fights a
  two-colour navy/electric system; in dark mode several are redefined three
  times with different values.
- Palette status colours (answered blue, not-answered red tint, marked
  purple `#6d28d9`, answered+marked purple+green dot) are hardcoded per
  theme; purple appears 16+ times and belongs to no token family.

### 2.3 Typography

- No webfont is loaded. Stack is `system-ui, -apple-system, "Segoe UI",
  Roboto, "Noto Sans", "Noto Sans Devanagari", sans-serif`; question text
  flips the order to put Noto Sans Devanagari first. The master prompt's
  **Inter + Noto Sans Devanagari** therefore needs: font loading strategy
  (self-hosted subsets vs Google Fonts — must respect weak-network/offline
  PWA behaviour and the service-worker cache list), `font-display` choice,
  and a check that Devanagari conjuncts/line-height (currently 1.65 on
  `.qtext`) still breathe with Inter metrics for Latin.
- Type scale is ad-hoc: ~26 font-size declarations below `.8rem`, bottom-nav
  labels shrink to `.64rem` (10px) under 560px, chips `.74–.78rem`, topbar
  subtitle `.74rem`. Weights lean on 800/850/900 (variable-font weights that
  system fonts synthesise inconsistently).
- `letter-spacing:-.024em` on headings + `-.006em` on body is tuned for the
  current stack and will need re-tuning for Inter; Devanagari should not get
  negative tracking.

### 2.4 Theme: light/dark exists, "system" does not

- First visit follows `prefers-color-scheme`; after that the choice is
  pinned in `localStorage["mv-theme"]` and only a binary Dark Mode switch in
  Profile (plus `theme-toggle` action) can change it. There is **no
  Light / Dark / System tri-state**, no listener for OS theme changes, and
  `applyTheme()` hardcodes theme-color metas (`#061631`/`#072a63`) in JS
  while `index.html`/manifest carry their own `#072a63` — three places to
  update for the new navy.
- Dark mode is not token-only: because of §2.1, dozens of components carry
  bespoke dark overrides, so any palette change must be verified component
  by component in both themes (palette, timer, chips, workflow statuses,
  category cards, modal, toast, switch, foundation card…).

### 2.5 Layout & component-level problems

- **Home is long and repetitive:** hero + Foundation card + search + 4 stat
  cards + recommended list + 8 category cards + subject tiles + recent
  attempts. Foundation-first is honoured, but search sits *below* the
  Foundation card while Exams puts it on top — inconsistent. Zero-content
  compaction (`.home-zero`) exists, yet a new user still scrolls past
  mostly-empty stat cards (0 / 0% / 0) before reaching categories.
- **Duplicate navigation affordances:** topbar analysis icon = bottom-nav
  Analysis; avatar = Profile; admin reachable from three places with two
  different badges (dot vs count). On desktop the sidebar user footer and
  Profile screen duplicate identity/stats.
- **Cards everywhere, one elevation language:** exam/category/subject/
  practice/topic/stat/prep cards are near-identical white rounded rects;
  hierarchy comes mostly from section heads. List items (tests, attempts)
  mix `<button>` and `<div>`+inner-button patterns, so hover/focus/press
  behaviour differs between visually identical rows.
- **CBT screen layout is phone-first stacked:** palette is below the
  question, so on a 100-question test the student scrolls past options +
  actions + a second Submit button to reach it; on desktop the test column
  stays 760px with no side palette/instruction rail, wasting the width a
  real CBT (and the master prompt) expects. Testbar title/subtitle truncate
  with ellipsis — long Hindi chapter titles disappear exactly where context
  matters. Two Submit buttons (sticky actions + full-width) invite
  accidental taps; Exit and Flag are small pills whose text labels vanish
  under 430px, leaving icon-only controls.
- **Result screen** repeats the same numbers three times (tiles, stat grid,
  chips) and subject bars use 5 rotating rainbow gradients (`bar-c0…c4`)
  unrelated to performance meaning.
- **Admin is card-stacked, not table-like:** workflow shows up to 100 full
  question cards (no search/filter by topic, no pagination/virtualisation);
  overview analytics are a definition list. On desktop this is a long
  single column inside a 1120px wrap.
- **Modals do heavy lifting** (setup, question editor, bulk import, test
  editor, language, help, about, confirm, report, name prompts) with one
  580px sheet style for all — bulk import and question editing are cramped;
  no modal titles hierarchy beyond `<h3>`, no close (×) button (backdrop tap
  or Cancel only).
- **Empty states** are honest (good — no fake data) but visually uneven:
  illustrated `.empty`, slim `.slim-empty`, plain muted paragraphs, and
  "Tests coming soon" chips are used interchangeably for the same situation.
- **Icons** are a coherent inline-SVG stroke set (~35 paths, one weight) —
  a strength — but a few emoji/symbols still appear in strings (✓, ⋮) and
  category icons repeat (shield for both Defence and Police).

### 2.6 Branding / content-rule residue

- No "Books" or "Khan Sir" text is rendered in the current UI (verified by
  search across `app.js`/`index.html`/`config.js`), and Foundation is first
  on Home and Exams. **But** the residue remains around the UI:
  `README.md` still describes "book/publication-wise section (Khan Sir
  Publication first)", `manifest.webmanifest` description says "book-wise
  practice", `content.publications` + `publication_id` plumbing and
  `pubName()` remain in `app.js`, `publications` table + `sections.kind`
  check `('category','job','book')` remain in `schema.sql`, and dead
  book/pub CSS remains (§2.1). The redesign phase must scrub these so the
  rule holds in code and docs, not just on screen — carefully, since backup
  import/export and cloud tables reference `publications`.
- Tagline/branding is split: `config.js` TAGLINE, i18n `tagline` string,
  hardcoded "by Target Academy" in sidebar, splash Hindi lines in
  `index.html`, manifest name/description. One source of truth needed.
- `prettyName()` hardcodes the admin's display name fallback and derives
  names from email prefixes — fine locally, but a redesign of Profile should
  use the stored account name consistently.

### 2.7 Functionality gaps the UI exposes (not pure styling)

- **Cloud schema cannot represent the current UI:** `sections.kind` allows
  only `category|job|book` — no `foundation`; section/topic/question/test
  ids in Local Mode are strings (`foundation`, `cat-ssc`, `hist-01-0001`)
  while cloud tables use `uuid` PKs; `ensureCategories()`/`ensureHistorySeed()`
  run only in Local Mode, so a fresh cloud project would show an empty app
  with no Foundation and none of the 853 questions. Any UI phase that
  assumes cloud must first reconcile this (schema + seed migration), or the
  redesign will be verified only against Local Mode.
- Attempt history is capped by fetch limits (500 attempts, 1000 sections/
  tests, 5000 topics/bookmarks, 20000 admin questions) with no UI indication.
- Search is client-side substring over loaded content (home/exams/topic);
  no debounce/cancel needed at this scale, but results replace body content
  without a clear "clear search" affordance.
- No per-question sectioning inside a test (single flat list), no
  instructions screen separate from the setup modal, no review-before-submit
  summary beyond counts — master-prompt CBT items to add, not regressions.

---

## 3. Components to redesign

Priority order (CBT first, per master prompt). "Redesign" = new visual
system + layout; behaviour contracts in §5 must not change.

1. **CBT test screen** — testbar (title, timer, language, flag, exit),
   question card, options (selected/right/wrong/checked states), palette +
   legend (side rail on ≥1024px, collapsible/drawer or sticky strip on
   mobile), action bar (Prev/Clear/Mark/Next/Submit — one Submit),
   progress indicator. Large question text and ≥48px targets preserved.
2. **Test setup / instructions** — replace admit-card modal with a proper
   instructions + config screen/modal: marking scheme, duration, question
   count, mode choice, language choice, locked-config explanation.
3. **Design tokens & theme** — single token file section: navy `#14213D`,
   electric `#2563EB`, neutrals, semantic success/warning/danger, palette
   status colours, radii, shadows, spacing, type scale (Inter + Noto Sans
   Devanagari); Light/Dark/System tri-state with OS-change listener;
   theme-color/manifest/splash colours from the same values.
4. **Shell** — topbar, bottom nav, sidebar: one nav model, consistent
   badges, admin entry, avatar/profile entry; decide tablet behaviour
   (currently bottom nav until 1024px).
5. **Auth** — hero + card, mode switch, validation/error/success states,
   Local-vs-Cloud explanation; keep draft preservation and autofill guard.
6. **Home** — greeting/goal hero, resume card, Foundation card (keep first,
   keep honest counts), search placement, stat cards (hide/merge when zero),
   recommended list, category grid, subject tiles, recent attempts.
7. **Exams / Category / Section / Topic** — category cards, exam cards,
   section hero, test/PYQ list rows, topic cards, question cards
   (student vs admin variants), search + empty states.
8. **Practice hub** — mistakes/bookmarks cards, test-type filter chips,
   subject tiles, exam chips.
9. **Result + Attempt review** — verdict hero, score summary (de-duplicate
   the three stat presentations), subject bars (meaningful colour),
   solution cards + filters, bookmark/report actions.
10. **Analysis (History)** — week strip, stat grid, trend chart (SVG),
    subject-performance bars, exam filter, attempt rows.
11. **Bookmarks & Mistake Notebook** — question cards, revise CTAs, empty states.
12. **Profile/Settings** — profile head, menu rows, language picker, theme
    tri-state control, install/help/about, backup (admin), logout.
13. **Admin** — tab bar, overview stat/analytics cards, workflow list
    (search/filter/pagination), test cards, reports, audit log, and the
    editor modals (question, bulk import with preview, mock-test config,
    name prompts).
14. **Primitives** — buttons (primary/accent/ghost/danger/small/large),
    chips (incl. workflow status, filter, category), fields/selects/
    textarea/checkbox/switch, modal/sheet, toast, confirm, skeleton,
    empty-state illustration, avatar, icon set, progress bars/rings,
    language pill, timer pill.

---

## 4. Responsive & accessibility issues

### 4.1 Responsive

- Breakpoints in use: 380 / 430 / 480 / 560 / 600 / 640 / 700 / 900 /
  1024px (29 media queries), mixing min- and max-width conventions from
  different layers; several components change at different widths than their
  neighbours (e.g. category grid 4-col at 700px while wrap is still 760px,
  prep grid 4-col at 700–1023px, auth splits at 900px, shell switches at
  1024px). A single breakpoint scale should replace this.
- Content column is 760px on phones *and* tablets, then jumps to
  sidebar+1120px at 1024px; the CBT column never widens (§2.5). Long
  admin/workflow lists and topic question lists are single-column until
  700px (topic grid) / never (question cards).
- Small-screen squeezing is handled by shrinking text (bottom nav `.64rem`,
  chips `.74rem`) and hiding labels (flag/exit text <430px, exam chevron
  <430px) rather than reflowing — legibility and tap clarity suffer on
  exactly the low-end phones students use.
- `white-space:nowrap` + ellipsis on topbar subtitle, sidebar email,
  testbar title/subtitle, exam-card meta/chips, greet heading: Hindi text
  (longer, taller) truncates first. `.exam-card .meta{flex-wrap:nowrap}`
  risks horizontal overflow with two chips + ring on narrow cards.
- Fixed/floating chrome stacking: sticky topbar (z40) + floating bottom nav
  (z40) + sticky test actions (z5) + modal (z60) + toast (z80) + splash
  (z200); `.wrap` bottom padding `140px + safe-area` compensates for the
  bottom nav — any nav height change must update it or content hides.
  Safe-area insets are handled (6 uses) — keep.
- Modal is a bottom sheet <640px (`max-height:92dvh`, internal scroll) —
  with the on-screen keyboard open, long forms (question editor, bulk
  import) need verification; no `visualViewport` handling exists.
- Palette grid `auto-fill minmax(50px,1fr)`, 10 columns ≥700px: fine for
  25–100 questions, very long for 200; no grouping by section.
- Splash/auth hero use large decorative rings/gradients that can crowd
  short landscape phones; `orientation: portrait` in the manifest is the
  only guard.

### 4.2 Accessibility

Strengths to keep: real `<button>`s for almost all actions (~132 in
templates, 1 `div[data-act]`), `:focus-visible` outline, reduced-motion
media query + JS checks, `aria-live` toast root, switch role with
`aria-checked`, mark-for-review `aria-pressed`, alt text (mostly empty/
decorative, appropriate for logo), 48px primary buttons, 50px palette
buttons, large option rows, tabular numbers.

Gaps to fix in the redesign:

- **Modals are not dialogs:** no `role="dialog"`/`aria-modal`, no labelled-by,
  no focus trap, no initial focus, no Esc-to-close, focus not restored on
  close. Backdrop is a clickable div.
- **Forms:** `<label>`s are not associated (`for`/`id`) in auth or modals;
  search inputs have placeholder only, no label/`aria-label`; error messages
  are not `aria-live`/`aria-describedby` linked; required fields unmarked.
- **CBT semantics:** options are buttons without radio-group semantics or
  `aria-pressed`/checked state; palette buttons announce only the number
  (no answered/marked/current state in the accessible name); timer has no
  polite low-time announcement (and must not announce every second);
  progress bar has no `role="progressbar"` values.
- **Icon-only buttons** rely on `title` (bookmark, report, install, admin,
  analysis, logout, flag/exit when labels hide) — `title` is not a reliable
  accessible name; use `aria-label`.
- **Touch targets:** icon buttons 42px, `.btn.sm` 40px min-height,
  language pill 36px, filter/tab chips ~34–38px, auth switch/forgot text
  buttons ~20px, back link padding 8px — below the 44–48px guideline.
- **Contrast risks (code-derived, to verify with a checker):** `--faint
  #8b9bb4` on white (notes, placeholders, bookmark icon), bottom-nav
  inactive `#7c8dab` on white and `.64rem` size, yellow `#ffc400` surfaces
  with white-adjacent text, chip text on soft tints, dark-mode muted
  `#a9bcdc` on `#0c2347` cards, gradient hero text (`#c3d8fa` on blue).
  The new navy/electric palette must be contrast-checked in both themes,
  including palette-status and workflow-status chips.
- **Language:** `<html lang="en">` is static while UI/content switch among
  Hindi/English/Bilingual; Hindi strings carry no `lang="hi"` — screen
  readers will mispronounce. Set document lang from the app language and
  tag question/secondary text.
- **Headings:** page titles are `<h2>` (no `<h1>` outside auth/splash),
  card titles `<h3>`; order is mostly sane but the shell has no landmark
  labels (`nav` elements unlabelled, two navs on mobile: topbar actions +
  bottom nav; sidebar nav on desktop).
- **Motion:** view-enter stagger, ripple, hero glow, pulse timer, sheet/toast
  animations — reduced-motion disables CSS animation globally (good), but
  the banner auto-scroll and smooth scrolling need the same respect
  everywhere (banner checks, `scroll-behavior` is disabled — verify toast/
  modal transitions too).
- **Zoom/text scaling:** layout uses rem mostly (good) but fixed-height
  palette/timer/icon elements and nowrap truncations will clip at 200% zoom;
  viewport meta does not block zoom (good).

---

## 5. Functionality dependencies — must-preserve list

A redesign may restyle/rearrange, but these behaviours/contracts must keep
working identically (or be explicitly re-approved if changed):

**Content & honesty rules**
1. Foundation first on Home and Exams; Foundation subjects Maths, Reasoning,
   English, General Studies, History, Hindi.
2. No Books / Khan Sir name or section in UI (and scrub residue per §2.6).
3. No fake data: every count/stat/recommendation derives from real content
   and real attempts; empty states say "coming soon"/"no tests yet"
   honestly; "Start Now" only when a real test sits behind it; recommended
   = real published tests/topics, weakest attempted first.
4. Categories SSC, Railway, Banking, Defence, Police, UPSC, State PSC,
   Teaching with their sub-exams are structure-only until verified content
   exists; students see only published questions/tests.
5. The 853-question / 31-test History seed (version-gated injection,
   bilingual text, explanations, topic tags, sources) must load unchanged;
   seed upgrades must not duplicate or drop questions/tests.
6. `dedupeSections()` merge behaviour: duplicates/legacy sections merge by
   moving topics/questions/tests — never delete content or attempts.

**Auth & modes**
7. Local Mode works fully offline with existing IndexedDB data
   (`users/content/mine:<email>/reports/audit_logs/inprogress:<email>`) —
   no migration that orphans a student's attempts/bookmarks.
8. Cloud Mode contract: Supabase Auth + RLS + RPCs; answer key never sent
   to students before submit (`list_questions` without answer/explanation;
   `check_answer`/`submit_attempt` server-side); admin decided server-side
   by JWT email, never client-set; no anon access.
9. Session restore on load (local 30-day, cloud refresh), email-confirmation
   and password-recovery hash handling, sign-out clearing test state.
10. Admin identity = `config.js` `ADMIN_EMAIL`; admin-only UI (panel,
    editors, workflow, reports, audit, backup) hidden from students.

**CBT engine (highest priority)**
11. Exam vs Practice mode semantics; Practice check locks the answer
    (`checked`) and reveals explanation; Exam reveals nothing until submit.
12. Configured-test locking: Exam mode uses the test's duration/marks/
    negative/question set exactly; custom tests allow count/minutes/marks/
    negative presets; per-test config, no hardcoded exam patterns.
13. Timer: countdown from `endsAt`, red/pulse ≤60s, auto-submit at zero;
    cloud uses server deadline with clock-skew correction.
14. Palette 5 statuses + current; mark-for-review; clear answer; prev/next/
    jump; answered count + progress; per-question time banking (`times`).
15. Autosave/resume: every answer/nav/mark persists (IndexedDB snapshot +
    cloud `save_answer`, serialised via `persistChain`); Exit → resume card
    with remaining time; expired snapshots discarded; `beforeunload` guard.
16. Submit confirmation with attempted/skipped/marked; double-submit guard
    (`submitting`); scoring = correct×marksPerQ − wrong×negMark, accuracy =
    correct/attempted, score% = correct/total; review rows carry picked/
    answer/explanation/time/topic_tag/questionId.
17. Language: app language (Bilingual/Hindi/English) + per-attempt override
    via language pill that never overwrites the app preference; bilingual
    question/option/explanation display rules in `qDisplay()`.
18. Keyboard answering/navigation; bookmark and report from inside the test.

**Student workflows**
19. Bookmarks (toggle anywhere, practice-bookmarked test), Mistake Notebook
    (latest-outcome logic, revise-all, auto-clear on correct revision),
    History/Analysis (IST week strip, weighted accuracy, questions solved,
    best score, trend, subject performance weakest-first, exam filter),
    Result filters (All/Wrong/Correct/Skipped/Bookmarked), search
    (home/exams/topic), subject-tile exam picker, install prompt handling,
    offline/online toasts.
20. Profile: language picker, theme choice, help/about content, version
    display, logout.

**Admin workflows**
21. Question workflow draft→review→approved→published (+ Publish Now,
    Return to Draft, Unpublish), bulk approve/publish, status counts.
22. Question add/edit (bilingual fields, difficulty, status, tag, source),
    bulk import parser incl. duplicate/error/warning reporting, delete with
    confirmation.
23. Mock test/PYQ create/edit (section/topic scope, type, PYQ year,
    duration, marks, negative, question limit/ids, instructions, featured,
    draft/published), preview, delete.
24. Add Exam/Category/Subject, delete section/topic (with confirmations),
    reports resolve/dismiss + edit-question shortcut, audit logging of
    admin actions, content backup export/import (JSON round-trip incl.
    cloud re-upload order).
25. Overview analytics from real attempts (local: aggregated across device
    users; cloud: admin-visible attempts).

**Platform**
26. PWA: manifest, icons, service worker network-first shell + offline
    fallback, `?v=` cache-busting discipline (bump on every deploy —
    currently `v14` in `index.html`/`sw.js`), splash, skeleton loading.
27. Pure helpers are unit-testable via `module.exports` (`parseImport`,
    `scoreTest`, `computeMistakes`, `qDisplay`, stats…) — keep them pure
    and exported if `app.js` is restructured.
28. Escaping: all user/content strings go through `esc()` in templates —
    any new component must keep this (XSS surface is every template).

---

## 6. Files to modify (in later phases — none modified in Phase 0)

| File | Expected change | Notes / risk |
|---|---|---|
| `styles.css` | **Rewrite as one token-based system** (or replace layer-by-layer with verification each step): navy `#14213D`/electric `#2563EB` tokens, Inter+Noto, light/dark/system, single breakpoint scale, delete dead CSS | Highest-risk file; do not append a v6 layer — that repeats the §2.1 failure. Keep class names stable where possible to avoid touching every template at once, or rename in lockstep with `app.js` |
| `app.js` | Template/class updates per component, theme tri-state + OS listener, dialog/focus management, aria labels/states, `lang` handling, remove dead code (`startBanner`, `streakDays` if unused, `pubName`/publications plumbing if scrubbed), reduce inline styles | 2,503 lines, every screen; change screen-by-screen with the §5 checklist. Preserve `data-act` names or update the delegated handler in the same commit |
| `index.html` | Font loading (Inter + Noto Sans Devanagari subsets, preload/`font-display`), theme-color, pre-paint theme script for tri-state (avoid FOUC), splash restyle, `?v=` bump | Font strategy must work offline via SW cache; splash colours = new navy |
| `config.js` | Version bump; branding single-source (name/tagline); Supabase values only when cloud is actually provisioned | Do not invent cloud credentials |
| `sw.js` | `VERSION` bump; add font assets to cache list if self-hosted | Keep network-first shell + navigate handling (stale-shell trap) |
| `manifest.webmanifest` | `theme_color`/`background_color` to new navy; description scrub (remove "book-wise") | Keep name/short_name "Mock View", icons, standalone |
| `content-history.js` | **No change** in UI phases (content is verified data) | Only a future seed-version bump if content itself changes |
| `supabase/schema.sql` | Only when cloud is provisioned: add `foundation` kind (or map Foundation into the model), reconcile string ids vs uuid, seed/migration path for categories + History content, scrub `book`/publications if removed | Needs explicit approval before any production DB change; idempotent style must be kept |
| `README.md` | Scrub Books/Khan Sir description; update design/mode description | Docs must match the shipped UI |
| `docs/UI-AUDIT.md` | This file; update per phase with what was done/verified | — |
| `icon.svg` / `icons/*` | Recolour to new navy/electric if brand mark changes | Icons are committed as `.png.b64` and decoded at deploy — regenerate accordingly |

New files that may be justified later (not in Phase 0): self-hosted font
subsets under `fonts/`, and — only if `app.js` becomes unmaintainable — a
split into modules. The master prompt says avoid unnecessary rewrites/
dependencies; a framework migration is **not** recommended by this audit.

---

## 7. Phased plan (mapping to the master prompt)

Each phase: implement → verify in a real browser (mobile + desktop, light +
dark + system, Hindi/English/Bilingual) → report (completed, files, DB
changes, tests/results, bugs, limitations, next phase). No phase claims
done on code inspection alone.

- **Phase 0 — Audit (this document).** Screens, problems, components,
  responsive/a11y, must-preserve list, file map, plan. ✅
- **Phase 1 — Design foundation.** Single token system in `styles.css`
  (navy `#14213D`, electric `#2563EB`, neutrals/semantics, radii/shadows/
  spacing/type), Inter + Noto Sans Devanagari loading, Light/Dark/System
  tri-state (persisted, OS-change listener, pre-paint script, theme-color/
  manifest/splash aligned), breakpoint scale, primitives (buttons, chips,
  fields, modal/dialog with focus trap + Esc, toast, skeleton, empty
  states). Delete dead CSS as components migrate; no v6 override layer.
  *Gate:* contrast check both themes; no screen regresses (§5 spot-checks).
- **Phase 2 — CBT screen (highest priority).** Testbar, question/options,
  palette (side rail desktop, drawer/sticky mobile), single Submit, action
  bar, timer states, language pill, setup/instructions redesign, submit
  confirmation, result + detailed solutions. *Gate:* full test in Exam and
  Practice, resume after reload, auto-submit, keyboard, 360px + desktop,
  both themes, all three languages; autosave verified.
- **Phase 3 — Shell + Auth + Home.** Topbar/bottom-nav/sidebar unification,
  auth redesign, home hierarchy (Foundation first, honest zero states,
  search placement), resume card, recommended/categories/subjects/recent.
- **Phase 4 — Browse & Practice.** Exams, Category, Section, Topic,
  question cards, Practice hub, Bookmarks, Mistake Notebook, search and
  empty-state consistency.
- **Phase 5 — Analysis & Profile.** History (week strip, trend, subject
  performance), attempt review, profile/settings (language, theme control,
  install/help/about, backup entry), heading/landmark/lang semantics pass.
- **Phase 6 — Admin.** Overview, workflow (search/filter/pagination),
  tests, reports, audit, editor modals (question, bulk import preview,
  test config); desktop table-like layouts where they help.
- **Phase 7 — Residue scrub & docs.** Remove Books/publication plumbing and
  dead code/CSS, fix README/manifest descriptions, branding single-source,
  icon recolour if approved. *Gate:* grep proves no Books/Khan Sir strings
  in shipped files; backup import/export still round-trips.
- **Phase 8 — Cloud readiness (only on explicit go-ahead).** Schema
  reconciliation (`foundation` kind, id strategy, seed migration for
  categories + 853 History questions/31 tests), provision Supabase, fill
  `config.js`, verify RLS/RPC contract end-to-end (answer key never reaches
  students, server deadline/scoring, admin-by-JWT). No production data
  change without authorization.
- **Phase 9 — Hardening & release prep.** Accessibility audit (dialogs,
  labels, palette/option semantics, targets, contrast, zoom), performance
  on weak network (font subset sizes, seed payload, SW cache), PWA install
  + offline verification, version/cache bumps, final report.

### Master-prompt compliance checklist (current state → target)

| Requirement | Today | Phase |
|---|---|---|
| Navy `#14213D` + electric `#2563EB` | Navy `#072a63` + yellow `#ffc400`; electric barely present | 1 |
| Light / dark / system | Light/dark only; system only on first visit | 1 |
| Inter + Noto Sans Devanagari | System stack; Noto only if installed on device | 1 |
| CBT highest priority | Functional CBT, phone-stacked layout, palette below fold | 2 |
| No fake data | ✅ Derived stats, honest empty states | preserve all phases |
| Foundation first | ✅ Home + Exams, 853 History Qs live in Local Mode | preserve; cloud in 8 |
| No Books / Khan Sir name | ✅ Not in UI; ❌ residue in README/manifest/code/schema/dead CSS | 7 (docs/manifest earlier if trivial) |
| No unnecessary rewrite/deps | Vanilla, no deps ✅ | preserve |
| Verify before claiming | This audit is static only — browser QA owed per phase | 1–9 gates |
