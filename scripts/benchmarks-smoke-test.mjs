import assert from "node:assert/strict";
import { readFileSync, mkdirSync } from "node:fs";
import { chromium, webkit, devices } from "playwright";

// Browser checks for the Benchmarks tab (insights.html#benchmarks) and the
// reps-in-reserve field it adds to the tracker. Needs a local server:
//   python3 -m http.server 5173
//   node scripts/benchmarks-smoke-test.mjs   (BROWSER=webkit for Safari's engine)

const baseURL = process.env.BASE_URL || "http://127.0.0.1:5173";
const browserName = process.env.BROWSER || "chromium";
assert.ok(["chromium", "webkit"].includes(browserName), "BROWSER must be chromium or webkit");
const screenshots = new URL(`../.screenshots/${browserName}/`, import.meta.url);
mkdirSync(screenshots, { recursive: true });

const NOW = new Date("2026-12-16T12:00:00Z"); // a Wednesday
const DAY = 86400000;
const day = (offset) => new Date(NOW.getTime() - offset * DAY).toISOString().slice(0, 10);

// One workout holding the five benchmark lifts and one ordinary exercise.
const LIFTS = [
  ["Dumbbell Chest Press", "Chest", 27.5],
  ["Pull-Ups", "Back", 0],
  ["Seated Cable Row", "Back", 60],
  ["Romanian Deadlift", "Hamstrings", 70],
  ["Leg Press", "Quads", 140],
  ["Cable Pallof Press", "Core", 20],
];
const workout = {
  id: 900, name: "Benchmark Day", notes: null, date: null, favorite: false,
  exercises: LIFTS.map(([name, muscle_group, weight_kg]) => ({
    name, muscle_group, sets: 3, reps: 10, weight_kg: weight_kg || null, notes: null, form_notes: null, form_video: null,
  })),
};
// Reps on the first working set, weekly from 66 days ago to 3 days ago.
// The baseline date is 28 days ago, so the last four sessions are "after".
const WEEKS = [66, 59, 52, 45, 38, 31, 24, 17, 10, 3];
const REPS = {
  "Dumbbell Chest Press": [10, 10, 11, 10, 10, 10, 10, 9, 10, 10], // stable
  "Pull-Ups": [8, 8, 8, 8, 8, 8, 9, 9, 9, 10], // up
  "Seated Cable Row": [10, 10, 10, 10, 10, 10, 10, 10, 10, 8], // one low session
  "Romanian Deadlift": [10, 10, 10, 10, 10, 10, 8, 8, 8, 7], // down
  "Leg Press": [10, 10, 10, 10, 10, 10], // nothing since the baseline
  "Cable Pallof Press": [12, 12, 12, 12, 12, 12, 12, 12, 12, 12],
};
let id = 1;
const sessions = LIFTS.flatMap(([name, muscleGroup, weight]) =>
  REPS[name].map((reps, i) => ({
    id: id++, workoutId: 900, workoutName: workout.name, exerciseName: name, muscleGroup,
    date: `${day(WEEKS[i])}T07:${String(10 + LIFTS.findIndex((l) => l[0] === name)).padStart(2, "0")}:00Z`,
    // A lighter warm-up first: the benchmark must skip it.
    sets: (weight ? [{ reps: 8, weight_kg: Math.round(weight / 5) * 2.5 }] : []).concat(
      { reps, weight_kg: weight }, { reps: reps - 1, weight_kg: weight },
    ),
    ...(name === "Dumbbell Chest Press" && i >= 8 ? { rir: 2 } : {}),
  })),
);

const entry = (metric, offset, value, note = "") => ({
  id: `seed-${metric}-${offset}`, metric, date: day(offset), value, note, updatedAt: "2026-12-01T00:00:00.000Z",
});
const scores = (n) => ({ energy: n, recovery: n, joints: n, enjoyment: n, motivation: n });
const maintenanceLog = {
  version: 1,
  settings: { baselineDate: day(28), strength: {}, updatedAt: "2026-12-01T00:00:00.000Z" },
  entries: [
    entry("upperArm", 60, 36.0), entry("upperArm", 30, 36.1), entry("upperArm", 2, 36.0),
    entry("midThigh", 30, 56.0),
    entry("bodyWeight", 30, 74.8), entry("bodyWeight", 16, 74.6), entry("bodyWeight", 9, 74.4), entry("bodyWeight", 2, 74.2),
    entry("restingHr", 35, 52), entry("restingHr", 5, 50),
    entry("shoulderFlexion", 30, 150, "Ribs flaring"), entry("shoulderFlexion", 1, 160),
  ],
  checkins: [[21, 6], [14, 6], [7, 7]].map(([offset, n]) => ({
    week: day(offset + 2), scores: scores(n), updatedAt: "2026-12-01T00:00:00.000Z", // Mondays
  })),
};

const browser = await (browserName === "webkit" ? webkit : chromium).launch();
const errors = [];

async function open(contextOptions, storage, path) {
  const context = await browser.newContext({ timezoneId: "Europe/London", locale: "en-GB", ...contextOptions });
  await context.route("https://accounts.google.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("dialog", (dialog) => dialog.accept());
  await page.clock.setFixedTime(NOW);
  await page.addInitScript((items) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
  }, storage);
  await page.goto(baseURL + path);
  return { context, page };
}

const storage = (extra = {}) => ({
  workouts: JSON.stringify([workout]),
  workoutSessions: JSON.stringify(sessions),
  maintenanceLog: JSON.stringify(maintenanceLog),
  onboardingSeen: "true",
  ...extra,
});

async function assertFits(page, label) {
  const result = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth > innerWidth,
    outside: [...document.querySelectorAll(".ins-card, .bm-row, .bm-form > *, .bm-chip, .ins-chart svg, .ins-toolbar > *")]
      .filter((el) => el.getBoundingClientRect().width && el.getBoundingClientRect().right > innerWidth + 0.5)
      .map((el) => el.className.baseVal ?? el.className),
    // Text that doesn't fit its box: tab labels, pills, row values.
    clipped: [...document.querySelectorAll(".ins-tabs a, .bm-pill, .bm-delta, .bm-row-name, .bm-list-value, .bm-form input[type=date]")]
      .filter((el) => el.clientWidth && (el.scrollWidth > el.clientWidth + 1 || (el.type === "date" && el.clientWidth < 150)))
      .map((el) => `${el.className}: ${el.textContent.trim().slice(0, 30)}`),
  }));
  assert.deepEqual(result, { page: false, outside: [], clipped: [] }, `${label} overflows`);
}

const shot = (page, name, fullPage = true) =>
  page.screenshot({ path: new URL(name, screenshots).pathname, fullPage, animations: "disabled" });
const logOf = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("maintenanceLog")));
const pills = (page, scope) => page.locator(`${scope} .bm-pill`).allInnerTexts();
const row = (page, key) => page.locator(`[data-bm-open="${key}"]`);

try {
  // ---- iPhone: read the dashboard ----
  const phone = await open(
    { ...devices["iPhone 14 Pro"], viewport: { width: 393, height: 852 }, permissions: browserName === "chromium" ? ["clipboard-read", "clipboard-write"] : [] },
    storage(), "/insights.html#benchmarks",
  );
  let { page } = phone;
  await page.locator("#bmVerdict").waitFor();
  assert.equal(await page.locator(".ins-tabs a[aria-current]").innerText(), "Benchmarks");
  assert.equal(await page.locator("#insPeriod").isVisible(), false, "no period filter: the baseline is the comparison");

  // Each lift's status, straight from the fixture's design.
  assert.deepEqual(await pills(page, "#bm-strength"), [
    "Stable", "Up", "One low session", "Down 4 sessions running", "Baseline set",
  ]);
  assert.equal(await page.locator("#bmVerdict").innerText(), "Strength is slipping");
  assert.match(await page.locator(".bm-verdict-line").first().innerText(), /^Romanian Deadlift is down 5% or more on three sessions running/);
  assert.match(await page.locator(".bm-verdict").innerText(), /Seated Cable Row had a low session recently/);
  assert.match(await page.locator(".bm-meta").innerText(), /^Baseline 18 Nov 2026 · week 5 · next 8-week review 13 Jan 2027$/);
  // The warm-up set (35 kg) is skipped; 70 kg x 7 is the first working set.
  assert.match(await row(page, "lift-hinge").locator(".bm-row-meta").innerText(), /^70 kg × 7 · 3d ago$/);
  assert.match(await row(page, "lift-push").locator(".bm-row-meta").innerText(), /^27\.5 kg × 10 · 2 in reserve/);
  assert.deepEqual(await page.locator(".bm-chip").allInnerTexts(), [
    "Weekly check-in", "1 of 3 weigh-ins this week", "Due: mid-thigh",
  ]);
  assert.deepEqual(await page.locator(".bm-rules li.is-current .bm-rule-response").allInnerTexts(), [
    "Ignore in isolation", "Investigate recovery, nutrition and training dose",
  ]);
  assert.deepEqual(await pills(page, "#bm-body"), ["Steady", "Due", "Not started", "Optional", "Not started"]);
  assert.deepEqual((await pills(page, "#bm-mobility")).slice(0, 2), ["Improved", "Not started"]);
  await assertFits(page, "iPhone benchmarks");
  await shot(page, "benchmarks-iphone.png");

  // The first visit fixes which exercises are the benchmarks.
  assert.deepEqual((await logOf(page)).settings.strength, {
    push: "dumbbell chest press", pullup: "pull-ups", row: "seated cable row", hinge: "romanian deadlift", legs: "leg press",
  });

  // A lift opens to its chart, baseline and recent sessions.
  await row(page, "lift-hinge").locator("summary").tap();
  const chart = row(page, "lift-hinge").locator(".ins-chart svg");
  await chart.waitFor();
  assert.equal(await chart.locator(".bm-baseline, .bm-limit").count(), 2);
  assert.deepEqual(await row(page, "lift-hinge").locator(".bm-legend li").allInnerTexts(), [
    "Baseline 93.3", "Counts as a decline", "Baseline sessions",
  ]);
  assert.equal(await chart.locator(".bm-dot-base").count(), 3, "three baseline sessions");
  assert.equal(await chart.locator(".bm-dot-after").count(), 4);
  assert.match(await row(page, "lift-hinge").locator(".ins-note").innerText(), /^Baseline 93\.3 kg est\. 1RM: the middle of 3 sessions, 1 Nov to 15 Nov\. 4 sessions since\./);
  await chart.tap({ position: { x: 300, y: 60 } });
  assert.match(await page.locator("#insTooltip").innerText(), /70 kg × \d+\n[\d.]+ kg est\. 1RM · −\d/);
  await page.locator(".bm-kicker").tap();
  assert.equal(await page.locator("#insTooltip").isHidden(), true);
  await assertFits(page, "iPhone benchmarks, lift open");
  await row(page, "lift-hinge").evaluate((el) => scrollTo(0, el.getBoundingClientRect().top + scrollY - 20));
  await shot(page, "benchmarks-iphone-lift.png", false);
  await row(page, "lift-hinge").locator("summary").tap();

  // ---- Add readings ----
  await page.locator(".bm-chip", { hasText: "Due: mid-thigh" }).tap();
  const thigh = row(page, "m-midThigh");
  assert.equal(await thigh.evaluate((el) => el.open), true, "the chip opens the row that is due");
  const add = async (scope, value) => {
    await scope.locator('input[name="value"]').fill(value);
    await scope.locator('button[type="submit"]').tap();
  };
  await add(thigh, "abc");
  assert.match(await thigh.locator(".bm-notice.is-error").innerText(), /Enter a number/);
  await add(thigh, "560");
  assert.match(await thigh.locator(".bm-notice.is-error").innerText(), /too high/);
  await add(thigh, "55,8");
  assert.equal(await thigh.locator(".bm-notice").innerText(), "Added 55.8 cm.");
  assert.deepEqual(await thigh.locator(".bm-pill").allInnerTexts(), ["Steady"]);
  assert.equal(await thigh.locator(".bm-delta").innerText(), "−0.2 cm");
  assert.equal(await thigh.locator(".ins-chart svg").count(), 1, "two readings make a trend");
  assert.equal(await page.locator(".bm-chip", { hasText: "mid-thigh" }).count(), 0);
  let saved = await logOf(page);
  assert.deepEqual(saved.entries.filter((e) => e.metric === "midThigh").map((e) => [e.date, e.value]), [[day(30), 56], [day(0), 55.8]]);
  assert.equal(await page.evaluate(() => localStorage.getItem("driveLastLocalChange")), NOW.toISOString(), "flagged for the next Drive sync");
  await assertFits(page, "iPhone benchmarks, form open");
  await shot(page, "benchmarks-iphone-form.png", false);

  const pace = row(page, "m-runPace");
  await pace.locator("summary").tap();
  await add(pace, "5.45");
  assert.match(await pace.locator(".bm-notice.is-error").innerText(), /minutes:seconds/);
  await add(pace, "5:45");
  assert.equal(await pace.locator(".bm-notice").innerText(), "Added 5:45 /km.");
  const photos = row(page, "m-photos");
  await photos.locator("summary").tap();
  await photos.locator('button[type="submit"]').tap();
  assert.match(await photos.locator(".bm-row-meta").innerText(), /^Last taken 16 Dec · Today$/);
  assert.deepEqual(await photos.locator(".bm-pill").allInnerTexts(), ["Up to date"]);

  // Removing a reading keeps a tombstone so a sync can't bring it back.
  await pace.locator(".bm-remove").tap();
  assert.deepEqual(await pace.locator(".bm-pill").allInnerTexts(), ["Not started"]);
  saved = await logOf(page);
  assert.equal(saved.entries.find((e) => e.metric === "runPace").deleted, true);

  // ---- Weekly check-in ----
  const checkin = page.locator("#bm-checkin");
  assert.equal(await checkin.locator("#bmOverall").innerText(), "7.0");
  // Playwright can't fill a range input, so move it the way a drag would.
  const slide = (name, value) =>
    checkin.locator(`input[name="${name}"]`).evaluate((input, value) => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);
  await slide("energy", "9");
  await slide("joints", "8");
  assert.equal(await checkin.locator("#bmOverall").innerText(), "7.6");
  if (browserName === "chromium") {
    await checkin.locator('[data-bm-action="copy-checkin"]').tap();
    await checkin.locator(".bm-notice").waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(copied, /^Weekly physical wellbeing check-in \(week of 14 Dec 2026\)\nGeneral energy: 9\/10\n/);
    assert.match(copied, /Overall wellbeing score: 7\.6\/10$/);
    assert.equal(await checkin.locator("#bmOverall").innerText(), "7.6", "copying keeps the unsaved scores");
  }
  await checkin.locator('button[type="submit"]').tap();
  assert.equal(await checkin.locator(".bm-notice").innerText(), "Check-in saved for this week.");
  assert.equal(await page.locator(".bm-chip", { hasText: "Weekly check-in" }).count(), 0);
  assert.match(await checkin.locator(".ins-note").last().innerText(), /^Overall wellbeing is up: 7\.3 lately against 6\.0 over your first two check-ins\.$/);
  assert.equal(await checkin.locator(".ins-chart .ins-dot").count(), 4);
  saved = await logOf(page);
  assert.deepEqual(saved.checkins.at(-1), { week: "2026-12-14", scores: { ...scores(7), energy: 9, joints: 8 }, updatedAt: NOW.toISOString() });

  // ---- Settings: stop tracking the lift that is down ----
  await page.locator(".bm-settings summary").tap();
  await page.locator('select[name="slot-hinge"]').selectOption("none");
  await page.locator('.bm-settings-form button[type="submit"]').tap();
  assert.equal(await page.locator("#bmVerdict").innerText(), "Maintenance is working");
  assert.match(
    await page.locator(".bm-verdict-line").first().innerText(),
    /^Strength is holding on 3 of 4 benchmarks, and your check-in scores are up and overhead shoulder flexion has improved\.$/,
  );
  assert.deepEqual(await page.locator(".bm-rules li.is-current .bm-rule-response").allInnerTexts(), [
    "Continue", "Ignore in isolation", "A successful maintenance phase",
  ]);
  // A later baseline date re-bases every comparison.
  await page.locator('input[name="baselineDate"]').fill(day(1));
  await page.locator('.bm-settings-form button[type="submit"]').tap();
  assert.deepEqual((await pills(page, "#bm-strength")).slice(0, 3), ["Baseline set", "Baseline set", "Baseline set"]);
  assert.equal(await page.locator("#bmVerdict").innerText(), "Building your baseline");
  await page.locator('input[name="baselineDate"]').fill(day(28));
  await page.locator('.bm-settings-form button[type="submit"]').tap();

  // ---- Smart-scale CSV ----
  // A household export: someone else's readings must not be blended in.
  const scaleFile = {
    name: "scale.csv", mimeType: "text/csv",
    buffer: Buffer.from(
      "Time,Family Members,WEIGHT (lbs),BMI,MUSCLE MASS (lbs),MUSCLE MASS %\r\n" +
        `${day(1)} 06:10:00,me,164.02,24.3,120.4,0\r\n${day(0)} 06:20:00,me,163.36,24.2,0,0\r\n${day(2)} 06:20:00,me,170,24.2,0,0\r\n` +
        `${day(1)} 06:30:00,other,132.3,21,90,0\r\n${day(0)} 06:30:00,other,132.1,21,90,0\r\n${day(4)} 06:30:00,other,132.1,21,90,0\r\n${day(5)} 06:30:00,other,132.1,21,90,0\r\n`,
    ),
  };
  await page.locator("#bmScaleFile").setInputFiles(scaleFile);
  await page.locator(".bm-members").waitFor();
  assert.match(await page.locator(".bm-members p").innerText(), /readings for 2 people\. Whose are yours\?/);
  assert.deepEqual(
    (await page.locator(".bm-members button").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim()),
    ["other 4 readings", "me 3 readings"],
  );
  assert.equal((await logOf(page)).entries.filter((e) => e.metric === "bodyWeight").length, 4, "nothing imported before choosing");
  await page.locator(".bm-members button", { hasText: "me" }).tap();
  await page.locator(".bm-import .bm-notice").waitFor();
  // The reading already logged for two days ago is not duplicated.
  assert.equal(await page.locator(".bm-import .bm-notice").innerText(), "Added 2 weight readings and 1 muscle-mass reading.");
  assert.match(await row(page, "m-bodyWeight").locator(".bm-row-meta").innerText(), /^74\.2 kg average · week of 14 Dec · 3 weigh-ins$/);
  assert.equal(await page.locator(".bm-chip", { hasText: "weigh-ins" }).count(), 0);
  // The choice is remembered, so next month's export doesn't ask again.
  await page.locator("#bmScaleFile").setInputFiles(scaleFile);
  await page.locator(".bm-import .bm-notice").waitFor();
  assert.equal(await page.locator(".bm-import .bm-notice").innerText(), "No new readings in that file.");
  assert.equal(await page.locator(".bm-members").count(), 0);

  // ---- Everything survives a reload, and fits narrower phones ----
  await page.reload();
  await page.locator("#bmVerdict").waitFor();
  assert.equal(await page.locator("#bmVerdict").innerText(), "Maintenance is working");
  assert.equal(await page.locator(".bm-todo-label").innerText(), "Nothing due this week");
  for (const width of [375, 320]) {
    await page.setViewportSize({ width, height: 812 });
    await page.waitForTimeout(250);
    await assertFits(page, `${width}px benchmarks`);
  }
  await row(page, "m-upperArm").locator("summary").tap();
  await assertFits(page, "320px benchmarks, form open");
  await shot(page, "benchmarks-320.png");
  const finalLog = await logOf(page);
  await phone.context.close();

  // ---- A backup file is shown read-only ----
  const desktop = await open({ viewport: { width: 1280, height: 900 } }, { theme: "light" }, "/insights.html#benchmarks");
  page = desktop.page;
  await page.locator("#bmVerdict").waitFor();
  assert.equal(await page.locator("#bmVerdict").innerText(), "Building your baseline", "usable before any workout is logged");
  assert.equal((await logOf(page)).settings.baselineDate, day(0), "first visit fixes the baseline to today");
  await page.locator("#insFileInput").setInputFiles({
    name: "backup.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ version: "2.0", exportType: "full", sessions, workouts: [workout], maintenanceLog })),
  });
  await page.waitForFunction(() => document.querySelector("#bmVerdict").textContent === "Strength is slipping");
  assert.match(await page.locator(".bm-readonly").innerText(), /^Viewing backup\.json\. Switch to This device/);
  assert.equal(await page.locator(".bm-form, .bm-remove, .bm-settings, .bm-import, #bm-checkin button").count(), 0);
  assert.equal(await page.locator('#bm-checkin input[name="energy"]').isDisabled(), true);
  // No check-in this week in the file, so it shows the latest one it has.
  assert.match(await page.locator("#bm-checkin .ins-card-head p").innerText(), /^Week of 7 Dec · /);
  assert.equal(await page.locator("#bm-checkin #bmOverall").innerText(), "7.0");
  assert.equal((await logOf(page)).entries.length, 0, "viewing a file never writes to this device");
  await row(page, "lift-pullup").locator("summary").click();
  await row(page, "m-upperArm").locator("summary").click();
  await assertFits(page, "desktop benchmarks");
  await shot(page, "benchmarks-desktop-light.png");
  await desktop.context.close();

  // ---- Tracker: reps in reserve on benchmark exercises only ----
  const tracker = await open(
    { ...devices["iPhone 14 Pro"], viewport: { width: 393, height: 852 } },
    storage({ maintenanceLog: JSON.stringify(finalLog) }), "/index.html",
  );
  page = tracker.page;
  await page.locator(".workout-card", { hasText: "Benchmark Day" }).first().tap();
  await page.locator("#exerciseListView:not(.hidden)").waitFor();
  const openExercise = async (name) => {
    await page.locator("#exerciseList .exercise-item", { hasText: name }).tap();
    await page.locator("#exerciseDetailView:not(.hidden)").waitFor();
  };
  await openExercise("Cable Pallof Press");
  assert.equal(await page.locator("#rirField").isVisible(), false, "ordinary exercises are not asked");
  await page.locator("#bottomBackBtn").tap();
  await openExercise("Romanian Deadlift");
  assert.equal(await page.locator("#rirField").isVisible(), false, "a slot set to Not tracked is not asked either");
  await page.locator("#bottomBackBtn").tap();

  await openExercise("Dumbbell Chest Press");
  const rir = page.locator("#rirField");
  await rir.scrollIntoViewIfNeeded();
  assert.match(await rir.locator(".rir-hint").innerText(), /Last time: 2\.$/);
  const options = await rir.locator(".rir-option").evaluateAll((buttons) =>
    buttons.map((b) => ({ text: b.textContent, ...JSON.parse(JSON.stringify(b.getBoundingClientRect())) })));
  assert.deepEqual(options.map((o) => o.text), ["0", "1", "2", "3", "4+"]);
  assert.ok(options.every((o, i) => o.width >= 44 && o.height >= 44 && o.right <= 393 && (i === 0 || o.left >= options[i - 1].right)),
    "five separate, comfortable tap targets");
  await page.screenshot({ path: new URL("benchmarks-tracker-rir.png", screenshots).pathname });
  await page.setViewportSize({ width: 320, height: 568 });
  const narrow = await rir.locator(".rir-option").evaluateAll((buttons) => buttons.map((b) => b.getBoundingClientRect().toJSON()));
  assert.ok(narrow.every((o, i) => o.width >= 40 && o.right <= 320 && (i === 0 || o.left >= narrow[i - 1].right)), "fits a 320px phone");
  await page.setViewportSize({ width: 393, height: 852 });
  await rir.locator(".rir-option", { hasText: "1" }).tap();
  await rir.locator(".rir-option", { hasText: "3" }).tap();
  assert.deepEqual(await rir.locator('.rir-option[aria-pressed="true"]').allInnerTexts(), ["3"]);
  await page.locator("#bottomActionBtn").tap();
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("workoutSessions")));
  assert.equal((await stored()).at(-1).rir, 3);
  assert.match(await page.locator("#previousSession .session-meta").innerText(), /· 3 in reserve$/);
  // Leaving it blank stores nothing: the field is optional.
  await page.locator("#bottomActionBtn").tap();
  assert.equal("rir" in (await stored()).at(-1), false);

  // Paired logging asks per exercise.
  await page.locator("#bottomBackBtn").tap();
  await page.locator("#pairModeToggle").tap();
  const boxes = page.locator("#exerciseList input[type=checkbox]");
  await boxes.nth(1).tap(); // Pull-Ups
  await boxes.nth(5).tap(); // Cable Pallof Press
  await page.locator("#pairedExerciseView:not(.hidden)").waitFor();
  assert.deepEqual(
    [await page.locator("#pairedRirField1").isVisible(), await page.locator("#pairedRirField2").isVisible()],
    [true, false],
  );
  await page.locator("#pairedRirField1").scrollIntoViewIfNeeded();
  await page.screenshot({ path: new URL("benchmarks-tracker-rir-paired.png", screenshots).pathname });
  await page.locator("#pairedRirField1 .rir-option", { hasText: "2" }).tap();
  await page.locator("#bottomActionBtn").tap();
  const pair = (await stored()).slice(-2);
  assert.deepEqual(pair.map((s) => [s.exerciseName, s.rir]), [["Pull-Ups", 2], ["Cable Pallof Press", undefined]]);

  // The full backup now carries the benchmark log.
  await page.locator("#bottomBackBtn").tap();
  await page.locator("#bottomBackBtn").tap();
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#mobileExportDataBtn").tap()]);
  const backup = JSON.parse(readFileSync(await download.path(), "utf8"));
  assert.equal(backup.maintenanceLog.entries.length, finalLog.entries.length);
  assert.equal(backup.maintenanceLog.checkins.length, 4);
  await tracker.context.close();

  assert.deepEqual(errors, [], "No browser runtime errors");
  console.log(`${browserName}: benchmarks checks passed: statuses vs fixture, verdict rules, charts, adding and removing`);
  console.log("readings, check-in, settings, scale CSV, persistence, read-only sources, reps in reserve in the");
  console.log("tracker (single and paired), backup export, 320/375/393/1280px.");
} finally {
  await browser.close();
}
