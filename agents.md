# Agent Instructions for Workout Tracker

## Mobile Layout Validation (REQUIRED before shipping mobile CSS)

Any change that touches mobile CSS — especially set rows, forms, buttons, or
anything inside a media query — MUST be validated at real iPhone viewport
size before being committed. Desk-reasoning about CSS grids has shipped
broken layouts twice (v1.18.3 and v1.18.5).

Run the smoke test:

```bash
# Start a local server (any port — default is 5173)
python3 -m http.server 5173

# In another shell, from the repo root:
node scripts/iphone-smoke-test.mjs
```

The script launches Playwright against an iPhone 14 Pro viewport, seeds a
bodyweight exercise (Pull Ups), navigates to the set-logging screen, and
asserts:

- set row is a single horizontal line (height < 120px)
- label / reps / weight / remove sit left-to-right in that order
- each input is > 40px wide and visible
- a weight of `102.5` and reps of `100` are shown in full (not cut off)
- no button or input in the row overlaps another

A screenshot is written to `.screenshots/iphone-pull-ups.png` — view it
before shipping. The test takes ~3 seconds.

First-time setup (once per machine):

```bash
npm install --no-save playwright@1.59.1
npx playwright install chromium
```

### Insights page

`insights.html` (training insights) has its own checks. Run both after any
change to `insights.*` or `workout-data.js`:

```bash
node --test scripts/workout-data.test.mjs    # data connector, no browser
node scripts/insights-smoke-test.mjs         # needs the local server; BROWSER=webkit for Safari's engine
```

The smoke test seeds 40 weeks of training, compares the on-screen figures
with numbers counted straight from that fixture, and fails on any horizontal
overflow at 320/375/393/1280px. Screenshots land in
`.screenshots/<browser>/insights-*.png` — view them before shipping.

### Report tab

The Report tab (`report.js`, `report-data.js`, `report-image.js`) reads both
data files, so run its checks after a change to any of those, to
`workout-data.js` or to `benchmark-data.js`:

```bash
node --test scripts/report-data.test.mjs     # figures, no browser
node scripts/report-smoke-test.mjs           # needs the local server; BROWSER=webkit for Safari's engine
```

`report-image.js` draws only what the report uses. Pseudo-elements, shadows,
gradients, images and letter-spacing do not reach the picture, so avoid them
inside `.rp-page`. The smoke test compares the picture with the page.

The trainer's page shares `report-view.js` and the data files with it. After a
change to those, to `format.js`, `trainer.*`, `share-*.js` or `report.html`:

```bash
node --test scripts/share-data.test.mjs      # packing, no browser
node scripts/trainer-smoke-test.mjs          # needs the local server; Drive is faked, BROWSER=webkit for Safari's engine
```

### Benchmarks tab

The Benchmarks tab (`benchmarks.js`, `benchmark-data.js`) and the
reps-in-reserve field it adds to the tracker have their own checks. Run both
after any change to those files, to `workout-data.js`, or to the session
form / save code in `app.js`:

```bash
node --test scripts/benchmark-data.test.mjs scripts/fetch-weight.test.mjs  # rules, data and the sheet reader; no browser
node scripts/benchmarks-smoke-test.mjs       # needs the local server; BROWSER=webkit for Safari's engine
```

The smoke test seeds five lifts with a known outcome each (stable, up, one
low session, down, no session since baseline), checks the statuses and
verdict against that, adds and removes readings, and logs reps in reserve in
the tracker. Screenshots: `.screenshots/<browser>/benchmarks-*.png`.

## Cache Busting for JavaScript and CSS

### Why This Matters

When deploying updates to GitHub Pages (or any static hosting), browsers—especially Safari and iOS home screen apps—aggressively cache static files like `app.js` and `styles.css`. This can cause users to run old versions of the app even after you've pushed new code.

To solve this, we use **versioned URLs** (query parameter cache busting) so that each deployment is treated as a new resource by the browser.

### How It Works

In `index.html`, the JavaScript and CSS files are loaded with version query parameters:

```html
<link rel="stylesheet" href="styles.css?v=1.0.0" />
<script src="app.js?v=1.0.0"></script>
```

The `?v=1.0.0` portion makes the URL unique. When you change this version number, browsers treat it as a completely new file and fetch it fresh.

### CRITICAL: Increment Version on Every Deploy

**Whenever you make changes to `app.js` or `styles.css`, you MUST increment the version number in `index.html`.**

#### Version Numbering Convention

Use semantic versioning (MAJOR.MINOR.PATCH):

- **MAJOR** (e.g., 1.x.x → 2.x.x): Breaking changes or major new features
- **MINOR** (e.g., 1.0.x → 1.1.x): New features, non-breaking changes
- **PATCH** (e.g., 1.0.0 → 1.0.1): Bug fixes, minor tweaks

Examples:

- Bug fix in weight validation → `1.0.0` → `1.0.1`
- New feature: muscle badges → `1.0.1` → `1.1.0`
- Complete UI overhaul → `1.1.0` → `2.0.0`

#### Steps for Every Code Change

1. Make your changes to `app.js` and/or `styles.css`
2. Open `index.html`
3. Find both version parameters:
   - `<link rel="stylesheet" href="styles.css?v=X.X.X" />`
   - `<script src="app.js?v=X.X.X"></script>`
4. Increment the version appropriately
5. `index.html`, `insights.html` and `report.html` load every script and
   stylesheet with the same `?v=` parameter. Set all of them, on all three
   pages, to the new version whenever any of those files changes
   (`scripts/app-update-smoke-test.mjs` checks that they match)
6. Commit and deploy

### Current Version

**Current Version: 1.39.0** (as of 2027-01-01)

- 1.39.0: Drive sync no longer loses a finished workout.
  Cause: `drivePush()` cleared `driveLastLocalChange` when an upload ended, even if something had been saved since that upload's copy was made. Automatic uploads start about four seconds after a set is saved (since 1.34.0), so pressing Finish Workout just then left the finish on the device but marked as synced. Once another device pushed, the next pull replaced the history without it: the sets stayed, the finish went.
  Fix: `_driveChangesSent()` clears the flag only if nothing changed since. Automatic pulls go through `_keepUnsyncedRecords()`, which keeps (and then uploads) sets and finishes that Drive doesn't have, unless their workout or exercise was deleted on the other device. A change saved during a download is merged. "Pull" in Manage still replaces everything, after asking. Check: `node scripts/drive-sync-race-test.mjs` (needs the local server).
  New: in This week, a past day with sets but no finish offers "Mark Thu as finished" (`finishPastWorkout()`), which adds the history record with the day's real date. It adds no sets and sends nothing to Google Sheets.

- 1.38.1: "Every exercise" starts with every movement open, on phones too. Folding one away is remembered while the page is open.

- 1.38.0: The report is laid out for skimming. Order: summary, note, talking points, benchmarks, bests, volume, body, most trained, every exercise. On narrow cards each section has a band above it and a larger heading, benchmark rows are two lines, and "Every exercise" folds by movement (`ReportView.fold()`, called after each render; the picture and the printout open it). Totals show the earlier figure ("was 30") rather than a bare difference. Explanations of how figures are worked out live in the footer.

- 1.37.0: The report carries a name ("Donal’s training report"), typed next to the note in the Report tab and shown on the trainer's page, the picture and the printout. The default is `DEFAULT_NAME` in `share-drive.js`; a cleared name stays cleared. `ShareDrive.reportOptions()` is now the one reader of the saved name, note and body choice.

- 1.36.0: A share link for the trainer, and the app notices new versions.
  Trainer's page: `report.html` (`trainer.js`, `trainer.css`) shows the report read-only, with dates the trainer can change and a history sheet behind every exercise. Its address is `report.html#<Drive file id>.<API key>`. Its CSP allows only this site and `www.googleapis.com`; treat the file as untrusted and escape everything.
  Data: `share-data.js` packs the sets (names, days, reps, weights, RIR, benchmark choices, the trainer's note, body figures if ticked). Workout names and other notes never go in. `share-drive.js` creates that file in the user's Drive, shares it by link, and updates it after each tracker sync and from the Report tab. "Turn off" deletes it. State is `trainerShare` in localStorage on the device that made the link. The API key is pasted in by the user: never write one in this repository.
  Shared code: `report-view.js` is the report's markup, used by the tab and the trainer's page; `format.js` holds the number and date wording that used to live in `insights.js`.
  Updates: An iPhone home-screen app stays in memory for days and GitHub Pages lets the page be cached, so a deploy could go unseen. New `app-update.js`, loaded last by the tracker and the insights page, re-reads the page from the server on opening and on coming back into view (at most once a minute) and compares the `?v=` on its own tag. Newer and untouched since opening: it reloads once. Otherwise a banner offers Update, since a reload would lose a half-entered set. The running version shows at the bottom of the insights Data menu and the tracker's Manage panel; tapping it checks. It only works if its `?v=` is bumped with the rest, on both pages. Check: `node scripts/app-update-smoke-test.mjs` (needs the local server).

- 1.35.1: Exercise names, a phone-width picture and the full exercise list.
  Names: exercises were keyed by lower-case name, so "Pull Ups" and "Pull-Ups" were two exercises and a benchmark fixed to one showed 0 sessions once the other was logged. New `exercise-names.js` (`window.ExerciseNames.key()`), loaded by both pages before the data modules, ignores case, spaces, punctuation and plurals. Always use it to compare names. Saved benchmark choices and old `#exercises/` links are converted on read; stored sessions are not changed.
  Report: a benchmark lift not trained in the period gives way to another exercise that fits the same slot (`insteadOf`), labelled as such. New "Every exercise" list at the end, by movement. On a phone the picture uses the stacked layout at 360px and 3x; the printout is highlights on sheet one, the list from sheet two.

- 1.35.0: Any dates on the insights page, and a one-page report for a trainer.
  Dates: the period buttons are now 30 d, 90 d, 6 mo, 1 yr and All, and a dates button opens more presets (last 7 days, this month, last full month, last 3 full months, this year, last year) and two date pickers. `WorkoutData.periodRange()` replaces `rangeFor()`: windows are whole local days instead of Monday-aligned weeks, and carry a like-for-like comparison window. The comparison is dropped unless logging had begun within its first tenth. Saved periods from older versions are carried over (4 wk becomes 30 days, 12 wk becomes 90). `timeline()` marks part weeks with `partial` (was `inProgress`) and has a `day` scale. A plateau in "What stands out" no longer looks past the end of the period.
  Report: new tab with totals, the strength benchmarks across the chosen period and since the baseline date, sets / reps / best set for the most-trained exercises, weekly sets, training mix, rep ranges, new bests, body figures (optional), talking points and a free-text note. "Share picture" opens the share sheet with a PNG (a download on computers); "Print or PDF" fits one A4 sheet in light colours. The note and the body-figures choice live in a device-only `insightsReport` localStorage key; they are not synced.

- 1.34.0: Google Drive sync that looks after itself.
  Sign-in: new `drive-auth.js` (`window.DriveAuth`), loaded by both pages, owns the Google token. The token and its expiry are now kept in localStorage instead of sessionStorage, so closing the tab or the installed app no longer signs you out; it lasts until Google's one-hour limit. The Google account is remembered and passed as `login_hint`, so renewing skips the account chooser. A silent renewal is tried when the app opens, when it comes back into view and when the hour runs out. There is still no refresh token (that needs a server), and Safari / the installed iOS app usually block the silent renewal, so after an hour away expect one tap.
  Reminder: when Drive is set up but signed out, a one-line banner appears above the current screen in the tracker ("Google Drive is signed out. Changes on this device are waiting to sync." with Sign in and a dismiss button). One tap signs in and syncs. It does not appear after a deliberate Sign out, when both automatic options are off, or offline. The insights page shows the same banner, pinned to the bottom, when benchmark readings are waiting.
  Automatic sync: any saved change (session, workout, exercise, collection, history) is pushed about four seconds after the last edit, not only after Finish Workout. Coming back to the app checks Drive (at most once a minute) and pulls or merges what another device pushed. Both options now default to on for anyone who has not set them (`driveAutoSync`, `driveAutoPull`); the labels in Manage > Sync are "Sync changes automatically" and "Pull other devices' changes automatically".
  Benchmarks: the insights page now uploads benchmark readings and check-ins itself, by merging this device's `maintenanceLog` into the Drive file and leaving the rest of the file untouched. If another device has pushed changes this one has not pulled, or there is no Drive file yet, it leaves the change flagged and the tracker merges it next time it opens.
  Fixes found on the way: after a pull the tracker kept reporting "Drive has new data" until the next push (it compared only against the last push; now against the last push or pull). A failed file lookup during a push was treated as "no file on Drive" and could have created a second sync file; writes now stop on a failed lookup.
  New check: `node scripts/drive-sync-smoke-test.mjs` (needs the local server; `BROWSER=webkit` for Safari's engine). Google is replaced by an in-memory Drive. Run it after any change to `drive-auth.js`, the Drive section of `app.js`, or the Drive code in `insights.js`.

- 1.33.0: Benchmarks trimmed to what is actually tracked, and body weight made automatic.
  Removed from the Benchmarks tab: the muscle and body composition measurements (upper arm, mid-thigh, waist, scale muscle mass, photos), the two running benchmarks, and the whole Mobility and function section. What remains: Strength, Body weight, Cardiovascular fitness (resting heart rate and estimated VO₂ max only), the weekly check-in and When to act. The "muscle measurements are down" verdict and rule are gone; "Maintenance is working" now means strength is holding and check-in scores are up. Readings already logged for the removed measurements stay in `maintenanceLog` untouched; they are just not shown.
  Body weight is no longer typed in or imported from a CSV. New workflow `.github/workflows/update-weight.yml` runs every two hours, reads the smart-scale Google Sheet via `scripts/fetch-weight.mjs`, and commits `data/weight.json` (date and kg only, one person, one reading per day) when it changes. `insights.js` fetches that file and `BenchmarkData.summarize()` uses it as the body-weight readings; a reading typed in earlier is kept only on days the feed lacks. Needs repository secrets `GOOGLE_SHEETS_KEY` and `WEIGHT_SHEET_ID`. The sheet ID is a secret because the repo is public and the sheet is open to anyone with the link: do not write it in code, docs or commit messages. The key is sent as a header, never in the URL.

- 1.32.0: Maintenance benchmarks dashboard (new Benchmarks tab on the insights page).
  Tracks outcomes rather than inputs: is strength, size, fitness and mobility holding up on a reduced training dose? A verdict card at the top applies fixed rules ("when to act"), then five sections: Strength, Muscle and body composition, Cardiovascular fitness, Mobility and function, and a weekly check-in.
  Strength: five benchmark slots (upper-body push, relative pulling, horizontal pull, posterior chain, lower body) matched to the user's own exercises by name and fixed on first visit; changeable under "Baseline and benchmark exercises". Each session is reduced to its first working set (warm-ups under 85% of the top weight are skipped), then to estimated 1RM (weighted) or reps (bodyweight), and compared with a baseline: the median of the last three sessions on or before the baseline date. "Down" means 5% or more below baseline on three sessions running; one or two low sessions are flagged but not acted on.
  Reps in reserve: the tracker now asks for RIR (0 to 4+) under the sets of benchmark exercises only, stored as `rir` on the session record. It is optional. RIR is added to the reps for comparison only when both sides have it (see `strengthBenchmark` in `benchmark-data.js`); otherwise weight and reps alone are used.
  Measurements and check-ins: stored in a new `maintenanceLog` localStorage key (entries, weekly check-ins, settings). Body weight is averaged per week. Removed readings are kept as tombstones so a sync cannot bring them back. Body weight and muscle mass can be imported from a smart-scale CSV; a household export asks whose readings to use rather than blending people.
  Sync: `maintenanceLog` is included in Google Drive push/pull/merge (merge is per-record, newest edit wins) and in the full backup export/import. Older Drive files and backups without it leave the device's log untouched. The insights page reads it from whichever source is selected and is read-only for Drive and file sources.
  The insights tabs now stay visible when no workouts are logged, so Benchmarks is reachable on a device with no training data.

- 1.31.0: Insights reachable from the home screen, plus a visual pass over the whole app.
  Insights: added to the mobile bottom bar (six equal slots; 60px each on a 393px iPhone, 48px at 320px). In 1.30.0 the only way in on a phone was a card inside Workout History. The exercise screen's Exercise Insights card also gets a "Full progress" link that opens that exercise on the insights page. `insights.html` is inside the manifest `scope`, so the installed iOS app opens it in-app; the page now covers the translucent status bar so content no longer scrolls up under the clock.
  New "What stands out" card on the insights overview, from `WorkoutData.highlights()`: a movement group not trained for 2+ weeks, a 30%+ shift in a group's sets against the prior period, the most improved exercise, a regularly trained exercise with no new best in 4+ sessions, and exercises that dropped out. The Exercises tab shows how many exercises match.
  Set rows on mobile (fix): weights of four or more characters ("72.5", "102.5") were cut off in the 42px input, and the fill-down arrow overlapped the next button (by up to 5px at 393px wide and 14px at 375px). The arrow now sits at the end of the REPS / WEIGHT label line, the weight column is wider than the reps column (6:5), and below 375px the "SET n" label moves onto its own line. Measured in Chromium and WebKit at 393/375/320px, single and paired forms: no clipping, no overlap. The iPhone smoke test now asserts both.
  Exercise Insights card: replaced "Typical volume" (always blank for bodyweight moves) with the best set, and the unlabelled volume bars (invisible for bodyweight moves) with the best set of each of the last ten sessions, with values and dates.
  Home and workout charts: 14-day bars now have weekday letters and a baseline. Coach tab: "Sets by exercise" is a ranked list with names and counts instead of unreadable bars. Long workout notes collapse to three lines on phones with Show more. Bodyweight sets read "19 reps" rather than "19 reps × 0 kg", and bodyweight sessions show reps rather than "0.0 kg-reps". Exercise list shows "Last: Sat 5 Dec" instead of a full timestamp. Fixed the Sheets auto-sync checkbox (stacked and centred), the paired view's full-width muscle badge and missing space above Add Set, unstyled `.form-hint` text, and the Collections section touching its card edge.

- 1.30.0: Training insights page + data connector.
  New `workout-data.js` is the single place that knows how workout data is stored. It reads from this device's localStorage, the Google Drive sync file (read-only) or a backup/export file, and normalises everything into analysis-ready tables: one record per exercise session with derived stats (volume, top set, estimated 1RM), one per workout day, an exercise index, and a flat one-row-per-set CSV export. It has no DOM access, so it also runs under Node for tests. PRs are recomputed from history because the stored `pr` flags are missing on paired (superset) saves and imported sessions.
  New `insights.html` (`insights.js` / `insights.css`) builds on that: period filter (4 wk to all time) with like-for-like comparison against the previous period, weekly training load stacked by movement group (push / pull / legs / core), muscle balance, personal bests, a consistency calendar, per-exercise progress charts (estimated 1RM, top set, volume, reps) with rep maxes and a full session log, and a per-workout log. Charts are hand-rolled SVG, so there is no new dependency. The page never writes workout data.
  Tracker changes are limited to two links into the page: an Insights item in the desktop header and a card at the top of Workout History (the only way to reach it inside the installed iOS app, which has no address bar).

- 1.27.0: Replaced Running A/B/C with the updated pull/press/lunge/arms, row/legs/shoulders/arms/lower-leg, and optional upper/pincha/athletic-support programs. Added one-time seed revisions for workout IDs 39-41 so existing installs receive the new templates while retaining favorites; updated session drafts and added any new exercises to the local library.

- 1.26.0: Added 3 running support workouts (Running A - Full-Body Strength, Running B - Pull + Lower Control, Running C - Scapular + Mobility Strength) grouped under a new "running" collection (green, id=107). IDs 39-41. Bodyweight defaults in these workouts use 0kg as requested; range/alternative loading guidance is preserved in exercise notes.
- 1.25.0: Added 9 yoga workouts (Compression/Float Strength, Dolphin/Pincha/Overhead Control, Active Mobility Finisher, Additional Compression/Float, Active Hamstring/Hip Mobility, Straight-Arm Strength/Handstand Prep, Wrist Prep, Floating Forward Progressions, Pincha/Dolphin Refinement) grouped under a new "Yoga" collection (green, id=106). IDs 30-38.
- 1.24.0: Kill the giant black overlay on Save Session for real this time.
  Root cause: a stale mobile media-query rule on `.success-message` was forcing `top: 10px !important; left: 10px !important; right: 10px !important; width: auto !important` on the toast. My newer base rule set `bottom: calc(96px + safe-area)`. Those don't override each other - they combine. Setting BOTH `top: 10px` and `bottom: 130px` on a `position: fixed` element stretches it to fill the entire viewport height. Then the `transform: translate(-50%, 0)` shifted that giant stretched element half its own width to the left, producing the huge dark rectangle covering the left side of the screen. v1.22.1 and v1.23.1 (dropping backdrop-filter / color-mix) didn't touch this rule so the bug survived.
  Fix: deleted the stale mobile override entirely and rebuilt the toast without `transform`-for-centring. Now centred via `left:0 + right:0 + margin: 0 auto + width: max-content`, with a simple `opacity` transition instead of a `transform` animation. Verified via Playwright at iPhone 14 Pro viewport: toast measures 131x44px near the bottom (was previously stretching to the full 393x660 viewport).
  Also stripped `will-change: transform` + `transform: translateZ(0)` from `body::before` while I was in there. Those flags promoted the fixed background gradient into its own iOS Safari compositor layer which then confused the compositor when a new fixed element (toast, modal) got appended to body. Neither flag was needed.
- 1.23.2: Cross-device sync: workout edits (reorders, removed exercises) made on one device now surface on the other after pulling from Google Drive.
  Root cause: v1.22.1 made the active session draft the source of truth for the exercise-list screen so that session-level removes (red X) survived navigation. Unfortunately that meant any edit to the workout template (via the Manage panel OR pulled in via Drive sync) was masked by the stale draft that this device still remembered - the Edit modal read directly from the template so it showed the new order, but tapping the workout card from Your Workouts reused the draft and showed the old order.
  Fix: introduce a `userModifiedExercises` flag on each session draft. It only flips to `true` when the user actively edits the session via the red X, the Add exercise panel, or a reorder. `setCurrentSessionForWorkout` now:
    - preserves the draft's exercise list verbatim when the flag is `true` (session removes/adds still stick across nav)
    - rebuilds from the current workout template when the flag is `false` (template edits made elsewhere flow through cleanly)
  Also: `_rerenderAllAfterSync` (fires after every Drive push/pull/merge) resets every draft's `userModifiedExercises` flag back to `false`, so a pulled workout template always wins on the next open.
- 1.23.1: Kill remaining iOS Safari overlay artefacts.
  Every `position: fixed` element still using `backdrop-filter: blur(20px) saturate(140%)` combined with a `color-mix(in oklab, ...)` translucent background got stripped down to a solid `var(--bg-surface)`. This is the same iOS Safari compositor bug that produced the giant dark circle on save in v1.22.0 - it also produced the giant dark rectangle behind the Manage panel when the Google OAuth popup opened. Elements changed: `.app-header`, `.header-actions`, `.bottom-back-bar`, `.mobile-bottom-nav`, `.management-overlay`, and the `radial-gradient(color-mix(...))` background on `.management-panel`. Slight cosmetic loss (frosted-glass header is now plain surface) accepted in exchange for reliability.
- 1.23.0: New workout + Ben Sessions collection.
  Added "On the Rack with Ben" (id=29): 19-exercise rack + TRX + bar session from ben-session.md covering warm-up, pull/push supersets (pull-ups + dips, TRX row + pike push-up), shoulder-health round, direct arms via TRX curls + triceps press, and a core round. Each exercise carries the block / cue context in its notes.
  Seeded a new "Ben Sessions" collection (id=105, sky-blue) grouping the new workout with the existing "Ben loves the gym" (id=6) so both show up under a single phase-style chip on the workout list.
  Adds seven new exercises to the library on first load: Scapular Pull-Up, Incline Push-Up, TRX Y-Raise, Dips, Pike Push-Up, TRX Face Pull, TRX Body Saw.
- 1.22.1: Regressions fix.
  Session-level add / remove exercise now persists across navigation. `setCurrentSessionForWorkout` was rebuilding `currentSession.exercises` from the workout template on every re-entry, silently discarding the user's session-only add/remove. Now the persisted draft is the source of truth for the exercise list; template exercises the draft didn't know about are appended so nothing goes missing.
  Fill-down buttons for reps and weight are back on mobile (they were hidden in v1.18.5 to make room for the number inputs). Now a compact 30x38 icon-only button lives inside the input stepper cluster so users can copy a value down to every following set with one tap.
  Toast (success-message) simplified for iOS Safari: dropped `backdrop-filter`, `color-mix` background, and `border-radius: pill` (which combined into a rendering bug on some iOS versions where the toast rendered as a giant dark circle). Now uses a plain surface background, `radius-md`, plain box-shadow, and separate `from`+`to` in the leave animation.
- 1.22.0: Quality-of-life pass.
  Compact filter bar on the workout list: search + Favourites now sit on a single row (star-only on narrow screens) and the 13-chip muscle filter collapses behind a disclosure with a live "All" / "n/12" count. Frees roughly 250px of above-the-fold real estate so the phase chips and workout cards get the attention.
  Subtle card entry stagger (cardEnter keyframe + inline --stagger-index cap of 8) applied to workout cards and phase section headers so the list resolves gracefully on load. Gated by prefers-reduced-motion.
  Haptic feedback: single delegated pointerdown listener fires navigator.vibrate(6) on primary interactions (primary/secondary buttons, workout cards, exercise items, favourite toggle, bottom nav, collection chips, +/- steppers, management tabs). Silent no-op on desktops.
  Toast: showSuccessMessage rebuilt as a bottom-centred glass pill with proper enter/leave animation, role=status, safe-area-aware bottom offset, prefers-reduced-motion gate. Replaces the inline-styled top-right box.
  History empty state upgraded from bare text to a designed empty state with an accent-tinted icon tile, sharper copy, and a "Pick a workout to start" CTA that jumps back to the workout list.
  Session-quick-actions callout on the exercise-list screen tightened: shorter copy ("Log or tweak today's session. The original template stays untouched.") and the CTA is now just "Add exercise".
- 1.21.0: Design fixes + typography retune.
  Typography: dropped Instrument Serif entirely (too tall, wrong tone for a fitness tracker). Every display heading now uses Geist at semibold/bold with tighter negative letter-spacing. One type family across the whole app for cohesion, mono for numbers only.
  Consistency pass across every screen: Manage view now sits above the app header (was hidden behind the fixed header), Manage tabs get proper hover/active/focus states, section-collapsible containers no longer clip their expanded content with `overflow: hidden` (this was cutting Collections and New workout sections to a 2px sliver), collapsed disclosures now show their summary rows correctly.
  Buttons: fixed the mobile blanket-stretch rule that made Edit/Duplicate/Delete render as giant stacked blocks on Manage cards — full-width now applies only inside `.form-actions` or when explicitly `.btn-full`. `.btn-soft` gets full standalone button styling (Download .md was rendering as a broken box). Reorder buttons in exercise list get proper size + focus rings. Close button (×) in Manage panel gets a real design.
  Workout notes callout on the exercise-list screen upgraded to a proper tinted card. Session-quick-actions row aligns the CTA properly. Muscle badge on exercise detail gets a tinted pill with color dot instead of solid saturated purple. Muscle-group filter chips move from 12 dominant solid-purple pills to softer tinted-fill pills so they no longer compete with the primary content.
  History list items, previous-set rows, workout-manager cards, coach summary buttons, exercise-library items — all upgraded for design consistency (mono metadata, softer elevation, accent-tinted hover).
  Coach summary output now uses Geist Mono with ligatures + contextual alternates disabled so hyphens stop rendering as em-dashes (fixes "kg-reps" showing as "kg—reps" on some devices).
  Fixed the collection filter bug (from v1.20.0) where tapping a phase chip could show an empty state even when workouts exist — the muscle-filter "inactive" check now reads the `[data-muscle="all"]` chip's active class directly instead of trying to count-compare against every muscle group present in the workouts (which double-counted values like "Serratus Anterior" and "Quads/Glutes" that have no chip).
- 1.20.0: Taste-skill design overhaul + phase discoverability.
  Design system: swapped Inter for Geist + Instrument Serif (editorial accent) + Geist Mono (numbers). Softened radius scale (6/10/16/22), replaced hard black shadows with two-part tinted-accent elevation, unified all easing on a single `--ease-standard` variable and added `--ease-out-soft`, retuned dark canvas to a warm off-black (`#0d0c11`), light canvas to a warm bone (`#faf8f5`). Buttons gain tactile hover-lift + `:active` scale + focus rings tinted with accent. Cards and workout cards use softer radii, tinted-accent hover shadows, and Instrument Serif for titles. Set rows use mono-typed labels and inputs. Global em-dash + en-dash purge from user-visible prose (kept the "—" numeric placeholder convention). Success messages lose trailing exclamation marks.
  Phases discoverability: workout list now groups by collection when no filter is active. Each phase gets a colored section header (dot + Serif title + count pill + description) so all 12 phase workouts are visible at a glance; existing workouts appear under "Other workouts". Filter chip bar label is now "Training phase". Added two missing optional exercises (Phase 1C Overhead Cable Triceps Extension, Phase 3A Reverse Pec Deck) so all 12 phase workouts now match phases.md exactly.
- 1.19.0: Training phases + workout collections — introduced a first-class collections system (folders for grouping workouts, e.g. training phases). Added 12 new coach-authored workouts covering Phase 0 Consolidation, Phase 1 Capacity, Phase 2 Strength, Phase 3 Athletic/Yoga Integration, and Week 13 Deload/Test. Seeded 5 default collections mapped to those phases with per-collection color. Workout list view now has a horizontal-scrollable chip bar to filter by collection; cards show colored collection badges. Manage > Workouts tab gains a Collections section for creating/renaming/recoloring/deleting collections and toggling workout membership via chips. Collections sync via Google Drive/localStorage using a new `workoutCollections` key
- 1.18.6: Actually fix single-row set layout on mobile — v1.18.5 used `:nth-of-type(1..3)` on `.input-group` but `.set-label` is also a `<div>` so the indices were off by one (reps landed in the weight column, weight landed in the remove column, remove auto-placed wrong). Now uses explicit `:nth-child(2..4)` and `> .set-label` selectors. Added a headless iPhone-viewport Playwright smoke test (`scripts/iphone-smoke-test.mjs`) that seeds state, renders Pull Ups at iPhone 14 Pro size, and asserts single-row layout + visible inputs before shipping
- 1.18.5: Restore single-row set layout on mobile — the v1.18.3 stacked layout was ugly. Set row is now a compact 4-col grid (label / reps / weight / remove) with the fill-down buttons hidden on narrow screens (still available on desktop) so the number inputs get real breathing room
- 1.18.4: Fix unreachable close button in Manage panel on iPhone — `.management-header` had no safe-area-inset padding so on devices with Dynamic Island / notch and `viewport-fit=cover`, the close (×) button sat behind the status bar. Now respects safe-area-inset-top/left/right; tab content also respects safe-area-inset-bottom so the last row isn't hidden under the home indicator
- 1.18.3: Fix squashed reps/weight inputs on mobile — set row had label + reps-cluster + weight-cluster + remove all on one line (10+ buttons across ~327px), leaving the number inputs ~8px wide. Set row now stacks reps and weight on their own full-width rows on narrow screens with proper input breathing room
- 1.18.2: Fix workout edits not appearing on detail screen — `setCurrentSessionForWorkout` was preserving the stale `activeSessionDrafts` exercise list instead of reconciling it with the updated workout template, so newly added / removed / reordered exercises didn't show up until the draft was cleared. Now the draft's exercise list is always rebuilt from the latest workout definition (per-set progress lives in `this.sessions` so nothing is lost)
- 1.18.1: Fix workout edits disappearing — removed a loadWorkouts seed-merge block that was silently re-adding seed exercises from `data/exercises.json` into existing local workouts on every page load, clobbering user edits
- 1.18.0: Manage section revamp — collapsible Create forms (Exercise + Workout), richer cards (muscle badges, default chips, usage stats, last-done relative time), sort controls (A-Z / By muscle / Most used / Recently used for exercises; Favourites / A-Z / Recent / Most exercises for workouts), header stats counter, Duplicate actions for both exercises and workouts, smarter delete-confirm with usage warning, friendly empty states with CTAs
- 1.17.1: Fix desktop scroll lock — simplified html/body height rules (removed `html { height: 100% }` + body `overflow-x: hidden` combo that broke wheel scroll on desktop)
- 1.17.0: iPhone PWA polish pass — added web manifest + apple-touch-icon, `viewport-fit=cover` for Dynamic Island, `100dvh` throughout, moved body gradients to fixed pseudo-layer (fixes iOS scroll jank), global `touch-action: manipulation` + tap-highlight, `overscroll-behavior-y: none`, `inputmode=numeric/decimal` + `enterkeyhint` on all reps/weight inputs, bigger mobile tap targets (36×40 for +/- buttons, 54px-wide bottom-nav), horizontal safe-area padding, defined previously-missing `--text-secondary` and `--bg-subtle` CSS vars, `visualViewport` resize hook for keyboard
- 1.16.0: Google Drive sync — bi-directional cross-device sync (workouts, exercises, sessions, history). Smart sync button detects push/pull/merge state, with sophisticated merge (union by id) for conflict-free cross-device editing. Stores a single `workout-tracker-data.json` in user's Drive using `drive.file` scope (no backend, no credentials on server)
- 1.15.0: Simplified sync — single "Log" sheet (date/workout/exercise/muscle/set/reps/kg), GET-only (fixes POST redirect), 15-row chunks
- 1.14.3: Robust sync — batch writes in Apps Script, smaller chunks (5), 90s timeouts, response debugging
- 1.14.2: Fixed sync to use POST (avoids URL length limits), improved CORS error messages, clearer setup instructions
- 1.14.1: Fixed iOS PWA scroll lock in Manage/Edit modals, improved close button visibility
- 1.14.0: Added Google Sheets sync — auto-sync on workout finish, bulk export, Sync tab in Manage view
- 1.6.1: Added bottom bar action buttons (Finish Workout/Save Session) on mobile
- 1.6.0: Reduced border radiuses, made back buttons purple outlined, improved mobile spacing
- 1.5.0: Fixed exercises.json data types, git rollback to stable export version
- 1.4.0: Made exercise highlight persistent
- 1.3.0: Added muscle group badges to exercise lists
- 1.2.0: Made weight field optional for sessions
- 1.1.0: Added workout history view, shareable recap cards, and finish-workout flow
- 1.0.2: Made exercise highlight persistent until user takes new action
- 1.0.1: Added visual highlight feedback when exercises are reordered
- 1.0.0: Initial versioned release

### Quick Reference

| Change Type  | Example                       | Version Update       |
| ------------ | ----------------------------- | -------------------- |
| Bug fix      | Fixed weight field validation | PATCH: 1.0.0 → 1.0.1 |
| New feature  | Added muscle group badges     | MINOR: 1.0.1 → 1.1.0 |
| Major update | Redesigned entire UI          | MAJOR: 1.1.0 → 2.0.0 |

---

**Remember:** If users report seeing old behavior after a deploy, the version number likely wasn't incremented!
