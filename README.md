# Workout Tracker Application

A clean, minimalist workout tracking application designed to help you monitor your weekly workouts, track reps and weights, and monitor your progress over time.

## Features

✅ **Workout Management**

- View all your predefined workouts
- See exercise count for each workout
- Quick navigation between workouts

✅ **Exercise Tracking**

- Select exercises from your workout
- View last session details automatically
- See when you last performed each exercise

✅ **Session Logging**

- Auto-populate sets from previous session
- Easy increment/decrement controls for reps and weights
- Add or remove sets as needed
- Save sessions with one click

✅ **Progress Monitoring**

- View complete session history for each exercise
- See your last 5 sessions at a glance
- Track improvements over time

✅ **Data Persistence**

- All sessions saved to browser localStorage
- Data persists between sessions
- No account or server required

## Getting Started

### Installation

1. Ensure all files are in the same directory:

   ```
   /exercise
   ├── index.html
   ├── styles.css
   ├── app.js
   ├── README.md
   └── data/
       └── exercises.json
   ```

2. Open `index.html` in a modern web browser

### Usage

#### 1. Select a Workout

- When you open the app, you'll see all your available workouts
- Click on any workout to view its exercises

#### 2. Choose an Exercise

- Browse the list of exercises in your selected workout
- Each exercise shows when it was last performed
- Click on an exercise to open the tracking interface

#### 3. Log Your Session

- The "Previous Session" section shows what you did last time
- The form auto-populates with your last session's data
- Use the **+/-** buttons to quickly adjust weights and reps
- Click **Add Set** to add more sets
- Click the **X** button to remove a set
- Click **Save Session** when done

#### 4. Monitor Progress

- The "Session History" section shows your last 5 sessions
- Each entry shows the date and all sets performed
- Use this to track your progress over time

## Pincha month: keep the full-body base

The **Pincha Mayurasana - Month 1** collection includes two full-body
maintenance workouts, not just inversion drills. Repeat **Maintenance A and B
every week**, alongside the current week's Pincha workout.

| Day (example) | Session |
| --- | --- |
| Monday | Maintenance A: pull-ups, chest press, lunges, RDL, landmine press, curls, triceps, Pallof press and calves |
| Thursday | Maintenance B: lat pulldown, row, chest press, leg press, single-leg RDL, rear delts, curls, triceps, dead bug, carries and soleus |
| Saturday | Current week's Pincha drill workout, scaled to comfortable ability |

These replace normal gym sessions for the month; do not add them on top of
the existing strength rotation. Leave about 48 hours between strength
sessions, use familiar loads with 2-3 reps in reserve, and keep normal
comfortable aerobic activity. In week 4, reduce 3-set strength exercises to
2 sets.

For extra skill exposure, choose just two easy Pincha drills for 5-10 minutes
before lifting. The micro-practice is an optional alternative, not extra
shoulder volume to complete every day. Count yoga training weekends toward
shoulder loading and reduce drills when fatigued. Stop painful movements;
use a qualified teacher to check inversion setup and safe exits.

New maintenance workouts and collection membership are added to existing
installs once, without changing logged sessions or collection names/colors.
Subsequent collection membership edits are respected.

Run the programme and collection-upgrade checks with:

```bash
node --test scripts/pincha-program.test.mjs
```

## Weekly programme dashboard

The **This week** card at the top of the home screen shows a local-time,
Monday-to-Sunday checklist. Pick any collection to track it as a programme.
Pincha starts with Maintenance A once, Maintenance B once, and practice on
three separate days. These are adjustable targets, not a requirement to
complete a full drill workout each time.

- Use the arrow beside a goal to open that workout immediately.
- Under Pincha practice, choose the current week's drill template or the
  short micro-practice. The app does not advance drill weeks automatically.
- A non-empty **Finish Workout** history entry counts as done. Saved exercise
  sets without a finish show as started, not completed.
- Forgot to finish on an earlier day? Tap **Mark Thu as finished** under that
  goal. It goes into Workout History with the day you did it.
- Repeated finishes on the same day count once per workout; different Pincha
  drill templates on the same day count as one practice day.
- Use the date arrows to review earlier weeks. No manual reset is needed
  when Monday arrives.
- Expand **Workout breakdown** for the frequency and days of each actual
  workout, including individual drill templates within the practice goal.
- **Adjust weekly goals** changes the recurring target (0-7 days). Zero keeps
  tracking activity without a target. Goal changes apply to past-week reviews
  too; historical target snapshots are not stored.

Goals and the selected drill template are stored with collections and included
in Google Drive push/pull/merge. The selected dashboard programme stays local
to the device. Older Drive backups without collections leave these goals intact.

With the local server running, exercise the browser workflow with:

```bash
node scripts/weekly-programme-smoke-test.mjs
BROWSER=webkit node scripts/weekly-programme-smoke-test.mjs
node scripts/iphone-smoke-test.mjs
```

The weekly browser checks cover quick starts, save/finish behaviour, goal
editing, persistence, past weeks, light/dark themes and 320/375/393/1280px
viewports. WebKit requires `npx playwright install webkit` once.

## Training insights

`insights.html` is a separate page for digging into everything you have
logged. Open it from **Insights** in the bottom bar on a phone (or the header
on desktop). **Full progress** on any exercise's screen jumps straight to that
exercise. In the installed iOS app the page opens inside the app.

- **Overview**: workouts, training days, sets, volume and personal bests for
  the chosen period, each compared with the period before; **What stands
  out** (see below); weekly training load stacked by movement group (push /
  pull / legs / core); sets per muscle with a weekly average; and a calendar
  of training days.
- **Exercises**: every exercise with its trend. Open one for a progress chart
  (estimated 1RM, top set, volume or reps), the heaviest weight lifted at each
  rep count, and every session.
- **Log**: how often each workout was done and its typical size, then every
  session by week with its sets.
- **Benchmarks**: whether a reduced training dose is holding your strength,
  body weight and fitness. See [Maintenance benchmarks](#maintenance-benchmarks).
- **Report**: one page to hand to your trainer. See [Trainer report](#trainer-report).

The period buttons (30 d to All) cover the usual windows. The dates button
next to them opens more presets (last 7 days, this month, last full month,
last 3 full months, this year, last year) and two date pickers for any other
range. The choice applies to every tab except Benchmarks and is remembered.

Days are whole local days and today counts as one. Each period is compared
with the same number of days before it, or with the month, three months or
year before for the calendar presets; while a period is still running, the
comparison stops at the same point. There is no comparison when logging began
part-way through the earlier period. Weeks in the charts run Monday to Sunday,
so the first and last bars can be part weeks (shown faded).

**What stands out** lists up to five findings for the chosen period:

| Finding | Rule |
| --- | --- |
| No pushing / pulling / leg / core work for N days | The group is at least 5% of the period's sets, and its last session is 14+ days before your latest training day |
| A group is up or down N% | Its sets changed by 30% or more against the prior period (needs 12+ sets there) |
| An exercise is up N% | Best set (bodyweight) or estimated 1RM (weighted), averaged over the first two and last two sessions, rose 5% or more across 4+ sessions |
| An exercise has levelled off | 6+ sessions in total, trained in the last 3 weeks, and no new best in the last 4+ sessions |
| Exercises dropped out | Trained 3+ times in the prior period and not at all in this one |

### Trainer report

The **Report** tab sums up any period:

| Section | What it shows |
| --- | --- |
| Summary and totals | Workouts a week, benchmark lifts and new bests in a line each, then totals with the period before |
| Name and note | Whose report it is, shown in the title, and anything you type for your trainer. Remembered on this device; clear the name to leave it out |
| Worth talking about | Gaps, plateaus and dropped exercises from **What stands out** |
| Strength benchmarks | Each lift chosen on the Benchmarks tab: where it stood going into the period, where it is now, and the change since your baseline date |
| Personal bests, sets per week, training mix | The biggest new bests, consistency, push / pull / legs / core split and rep ranges |
| Body and recovery | Body weight, resting heart rate, VO₂ max and check-ins from the period. Untick it to leave it out |
| Most trained | The eight exercises trained most often: sessions, sets, total reps, reps a set, best set and trend |
| Every exercise | Each exercise in the period by movement, with sessions, sets, reps, average reps, average weight and volume. Tap a movement to fold it away |

**Share link** gives your trainer a page of their own (`report.html`) with the
same report. They can change the dates and tap any exercise for its whole
history: a chart, the best at each rep count, and every session's sets. They
see no workout names, no private notes and no way into the tracker.

The page reads a small copy of your sets from a file in your Google Drive,
which the app updates after each sync. To set it up:

1. Connect Drive under Manage > Sync, if it isn't already.
2. Tap **Share link** on the device you log workouts with, and follow the steps
   for a Google API key: Google Cloud, **Credentials**, in the project you use
   for Drive sync. Restrict it to **Websites** (this site's address followed by
   `/*`) and to the **Google Drive API**. The trainer isn't signed in to
   Google, so their page needs it to read the file.

The key stays on your device and in the link, not in this repository. Anyone
with the link can open the report. **Turn off** deletes the file, and the old
link stops working for good.

**Share picture** (phone) or **Save picture** (computer) makes a PNG of the
report. On a phone the picture is a phone's width and as tall as it needs to
be, so it reads without zooming; on a computer it has the A4 layout. **Print
or PDF** puts the highlights on one sheet of A4 and every exercise on the
next.

If a benchmark lift wasn't trained in the period but another of the same kind
was (Neutral Grip Pull-Ups for Pull-Ups), the row shows that one and says so.

"Going in" is the middle value of the last three sessions before the period,
and "now" the middle of the last three in it, so one good or bad day doesn't
decide it. Up or down means 5% or more, as on the Benchmarks tab. Sessions
after the period are ignored, so last month's strength figures don't change
as you keep training.

`report-data.js` holds the figures (no DOM, runs in Node), `report.js` the
Report tab, `report-view.js` the page itself (shared with `report.html`), and
`report-image.js` draws the picture on a canvas. `trainer.js` is the trainer's
page, `share-data.js` packs the sets and `share-drive.js` looks after the file.

### Where the data comes from

The **Data** menu chooses the source. Nothing on this page writes to your
workout data.

| Source | What it reads |
| --- | --- |
| This device | What the tracker has saved in this browser (the default) |
| Google Drive | The `workout-tracker-data.json` file the tracker syncs, read-only. Needs Drive sync set up under Manage > Sync |
| Backup file | A full backup, a single workout-session export, or a downloaded copy of the Drive sync file |

**Download CSV** exports one row per logged set (date, workout, exercise,
muscle group, reps, weight, volume, estimated 1RM) for a spreadsheet or
notebook.

### Using the data yourself

An exercise is recognised however its name was typed: "Pull-Ups", "Pull Ups"
and "pull-up" are one exercise (`exercise-names.js`). Different words are
different exercises.

`workout-data.js` is the connector the page is built on, and can be reused
for other views. It has no DOM dependency, so it works in a browser
(`window.WorkoutData`) and in Node:

```javascript
const WD = require("./workout-data.js");
const ds = WD.build(WD.parsePayload(JSON.parse(backupFileText)));

const range = WD.periodRange("90", new Date(), ds.firstTs); // or "last-month", "custom:2026-11-01:2026-11-30"
WD.summarize(ds, range.start, range.end);     // workouts, sets, volume, PRs
WD.timeline(ds, range.start, range.end);      // per-week load by movement group
WD.muscles(ds, range.start, range.end);       // sets per muscle
WD.exerciseStats(ds, range.start, range.end); // per-exercise trend
WD.highlights(ds, range.start, range.end, range.prev); // what stands out
WD.toCsv(ds);                                 // one row per set
```

How figures are derived:

- **Volume** is weight × reps. Bodyweight sets logged with no weight add
  sets and reps, but no volume.
- **Estimated 1RM** uses the Epley formula on the best set of a session, for
  sets of 20 reps or fewer. Treat it as a trend line rather than a tested max.
- **Personal bests** are recalculated from the full history: the heaviest set
  on weighted lifts, or the most reps in a set on bodyweight moves. The first
  session of an exercise is the baseline, not a best.
- **Muscle groups** use the first muscle listed ("Quads/Glutes" counts as
  Quads), which is then mapped to a movement group.
- A workout counts once per day. Sets saved without tapping Finish Workout
  still count as training.

```bash
node --test scripts/workout-data.test.mjs   # connector
node --test scripts/report-data.test.mjs    # trainer report figures
node scripts/insights-smoke-test.mjs        # page, needs the local server
node --test scripts/share-data.test.mjs     # what the trainer's link carries
node scripts/report-smoke-test.mjs          # Report tab, needs the local server
node scripts/trainer-smoke-test.mjs         # trainer's link, against a fake Drive; needs the local server
```

## Maintenance benchmarks

The **Benchmarks** tab on the insights page answers a different question from
the rest of it. The workout log records inputs (sets, reps, volume); this
records outcomes: is your strength, body weight and fitness holding up?

Everything is compared with a **baseline date**, which is the day you first
open the tab unless you change it under **Baseline and benchmark exercises**.
Set it to the day the maintenance phase started.

### What it tracks

| Section | Where it comes from | How often |
| --- | --- | --- |
| Strength | Your workout log: the first working set of five benchmark exercises | Every session |
| Body weight | Your smart scale, automatically (see below), averaged per week | 3 mornings a week |
| Cardiovascular fitness | Resting heart rate and estimated VO₂ max, typed in from your watch | Weekly and monthly |
| Weekly check-in | Energy, recovery, joint comfort, enjoyment, motivation (1 to 10) | Weekly |

Open a row to see its trend against the baseline. Resting heart rate and VO₂
max rows also have a form to add a reading and a Remove link on each one. The
**To do** chips at the top list what is due and jump to it.

### Body weight from the smart scale

Body weight is not typed in. The **Update weight data** workflow
(`.github/workflows/update-weight.yml`) runs every two hours, reads the
smart-scale Google Sheet with `scripts/fetch-weight.mjs`, and commits
`data/weight.json` when there is a new reading. The Benchmarks tab loads that
file. It holds one reading per day (the earliest, so the morning weigh-in) as
a date and a weight in kg, for one person only. Because the site is public,
so is that file.

Setup, once, under **Settings > Secrets and variables > Actions > Secrets**:

| Secret | Value |
| --- | --- |
| `GOOGLE_SHEETS_KEY` | A read-only Google Sheets API key |
| `WEIGHT_SHEET_ID` | The spreadsheet ID (the long string in the sheet's URL) |

The sheet has to be viewable by anyone with the link, which is why its ID is
a secret rather than written in this repo. The script reads the `Weights` tab
and uses the `Time`, `Family Members` and `WEIGHT (lbs)` columns; whose
readings to use is set by `WEIGHT_MEMBER` in the workflow file. Run the
workflow by hand from the Actions tab to check it, or locally:

```bash
GOOGLE_SHEETS_KEY=... WEIGHT_SHEET_ID=... WEIGHT_MEMBER=donal node scripts/fetch-weight.mjs
```

### Strength benchmarks

The five slots are upper-body push, relative pulling, horizontal pull,
posterior chain and lower body. The first time you open the tab it picks the
closest match from the exercises you have logged (for example Dumbbell Chest
Press, Pull-Ups, Seated Cable Row, Stiff-Leg Deadlift / RDL, Leg Press) and
keeps that choice. Change any of them, or set one to **Not tracked**, under
**Baseline and benchmark exercises**.

- Each session counts its **first working set**: sets lighter than 85% of the
  session's heaviest are treated as warm-ups.
- That set becomes one number: estimated 1RM for weighted lifts, reps for
  bodyweight moves.
- The **baseline** is the middle value of the last three sessions on or
  before the baseline date (or the first three sessions if there are none).
- When logging a benchmark exercise, the tracker asks for **reps in reserve**
  (0 to 4+) on that first working set. It is optional. Once three baseline
  sessions and a later one have it, reps in reserve are added to the reps, so
  a hard set and an easy set at the same weight are no longer treated as
  equal. Logging has to start within five weeks of the baseline for this.

### When to act

The verdict at the top applies these rules, most serious first:

| What it sees | Verdict |
| --- | --- |
| A benchmark is 5% or more below baseline on three sessions running | Strength is slipping: look at recovery, nutrition and training dose |
| Strength is holding and your check-in scores have improved | Maintenance is working |
| Strength is holding | Holding steady |
| No benchmark has a session after its baseline yet | Building your baseline |

One or two low sessions are shown but do not change the verdict. These
thresholds are practical guidelines, not established cut-offs. None of this
needs a maximal test.

Heart-rate and VO₂ max readings and check-ins are stored on this device and
included in Google Drive sync and the full backup, so they move between
devices with the rest of your data. Viewing a Drive copy or a backup file on the insights page is
read-only.

```bash
node --test scripts/benchmark-data.test.mjs scripts/fetch-weight.test.mjs  # rules, data, sheet reader
node scripts/benchmarks-smoke-test.mjs       # page and tracker, needs the local server
```

### Google Drive sync

Once Drive is connected under Manage > Sync, syncing is automatic: a change
is uploaded a few seconds after you make it, benchmark readings are uploaded
from the insights page, and opening or returning to the app pulls in what
other devices pushed. Both behaviours can be turned off under "Advanced & auto-sync".

Google signs a browser-only app in for one hour at a time. The app remembers
that sign-in across tabs and restarts and renews it silently where the
browser allows. When it can't (Safari and the installed iOS app usually
block it), a "Google Drive is signed out" banner appears; one tap on Sign in
reconnects and syncs anything that was waiting.

```bash
node scripts/drive-sync-smoke-test.mjs       # sign-in, auto-sync and reminder against a fake Drive; needs the local server
```

## Design Philosophy

This application follows these core principles:

### Clarity 🎯

- Clear labels and explicit data context
- Numeric counts and precise metadata
- Unambiguous action buttons

### Simplicity

- Clean, dark interface reduces eye strain
- Focus on the essential data
- No unnecessary features or distractions

### Accessibility ♿

- Full keyboard navigation support
- High contrast ratios (WCAG 2.1 AA compliant)
- Visible focus indicators
- Semantic HTML structure

### Trust 🛡️

- All data stored locally in your browser
- Complete session history maintained
- Easy to review past performance

## Design System

The application uses a cohesive design system inspired by modern UI principles:

- **Color Palette**: Purple primary accent with semantic status colors
- **Typography**: Inter font family optimized for readability
- **Spacing**: Consistent 4px-based spacing system
- **Components**: Reusable card, button, and form components

## Technical Details

### Technologies Used

- **HTML5**: Semantic structure
- **CSS3**: Modern styling with CSS custom properties
- **JavaScript (ES6+)**: Vanilla JS, no frameworks
- **localStorage**: Browser-based data persistence

### Browser Compatibility

- Chrome/Edge (latest)
- Firefox (latest)
- Safari (latest)

### Data Storage

All data lives in browser localStorage (`workoutSessions`, `workoutHistory`,
`workouts`, `workoutCollections`, `exerciseLibrary`, plus `maintenanceLog` for
benchmark measurements and check-ins) and, when Drive sync is
on, in a single `workout-tracker-data.json` in your Google Drive.
`workout-data.js` reads either one (see Training insights). A trainer's link adds
a second, shared file (see Trainer report).

Sessions are stored as JSON, one record per exercise logged:

```javascript
{
  id: timestamp,
  workoutId: number,
  workoutName: string,
  exerciseName: string,
  muscleGroup: string,
  date: ISO string,
  sets: [{ reps: number, weight_kg: number }],
  rir: number // optional: reps in reserve on the first working set (0-4)
}
```

## Keyboard Navigation

- **Tab**: Navigate between interactive elements
- **Enter/Space**: Activate buttons and select items
- **Escape**: (Future enhancement) Close modals

## Tips for Best Results

1. **Be Consistent**: Log your workouts immediately after completing them
2. **Progressive Overload**: Use the increment buttons to gradually increase weights
3. **Track Everything**: Even if you don't increase weight, tracking helps identify patterns
4. **Review History**: Check your progress regularly to stay motivated

## Customization

### Adding New Workouts

Edit `data/exercises.json` to add new workouts or exercises:

```json
{
  "id": 5,
  "name": "Your Workout Name",
  "date": null,
  "exercises": [
    {
      "name": "Exercise Name",
      "muscle_group": "Muscle Group",
      "sets": 3,
      "reps": 10,
      "weight_kg": 20,
      "notes": null
    }
  ]
}
```

### Modifying Colors

Edit CSS custom properties in `styles.css`:

```css
:root {
  --color-primary: #633c99; /* Change to your preferred color */
  --dark-bg-page: #0a0a0a; /* Background color */
  /* ... more variables */
}
```

## Future Enhancements

Potential features for future versions:

- Export/import data functionality
- Charts and progress graphs
- Rest timer between sets
- Exercise notes and form cues
- Workout templates
- Mobile app version

## Troubleshooting

**Q: My sessions aren't saving**

- Check that your browser allows localStorage
- Try refreshing the page
- Check browser console for errors

**Q: How do I reset my data?**

- Open browser developer tools (F12)
- Go to Application/Storage → Local Storage
- Find and delete `workoutSessions` key

**Q: Can I access this on multiple devices?**

- Currently no - data is stored locally per browser
- Consider exporting data manually if needed

## License

This is a personal project. Feel free to modify and use as needed.

## Credits

- Design inspiration from Focus Portal Design System
- Icons: Inline SVG (similar to Lucide Icons style)
- Font: Inter by Rasmus Andersson

---

**Made for tracking gains, one rep at a time.** 💪
