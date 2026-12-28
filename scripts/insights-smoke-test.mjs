import assert from "node:assert/strict";
import { readFileSync, mkdirSync } from "node:fs";
import { chromium, webkit, devices } from "playwright";

// Browser checks for insights.html. Needs a local server:
//   python3 -m http.server 5173
//   node scripts/insights-smoke-test.mjs   (BROWSER=webkit for Safari's engine)

const seed = JSON.parse(readFileSync(new URL("../data/exercises.json", import.meta.url), "utf8"));
const exportFile = new URL("../exports/workout-session-1-push-arms-back-2026-01-26.json", import.meta.url).pathname;
const baseURL = process.env.BASE_URL || "http://127.0.0.1:5173";
const browserName = process.env.BROWSER || "chromium";
assert.ok(["chromium", "webkit"].includes(browserName), "BROWSER must be chromium or webkit");
const screenshots = new URL(`../.screenshots/${browserName}/`, import.meta.url);
mkdirSync(screenshots, { recursive: true });

const NOW = new Date("2026-12-09T12:00:00Z"); // a Wednesday
const MONDAY = new Date("2026-12-07T00:00:00Z");
const DAY = 86400000;

// Forty weeks of plausible training: four workouts a week, steady overload,
// a two-week break, and an unfinished current week.
function buildTraining() {
  let state = 7;
  const random = () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
  const byId = new Map(seed.workouts.map((workout) => [workout.id, workout]));
  const plan = [[0, 1], [2, 8], [4, 5], [5, 2]];
  const sessions = [];
  const history = [];
  let id = 1;
  for (let week = 39; week >= 0; week -= 1) {
    if (week === 17 || week === 18) continue;
    plan.forEach(([weekday, workoutId], slot) => {
      if (slot === 3 && week % 2) return;
      const start = new Date(MONDAY.getTime() + (weekday - week * 7) * DAY + 7 * 3600000);
      if (start > NOW) return;
      const workout = byId.get(workoutId);
      let totalSets = 0;
      workout.exercises.slice(0, 6).forEach((exercise, index) => {
        const base = Number(exercise.weight_kg) || 0;
        const weight = base ? Math.round((base * (1 + (39 - week) * 0.006)) / 2.5) * 2.5 : 0;
        const reps = (Number(exercise.reps) || 10) + (base ? 0 : Math.floor((39 - week) / 8));
        const sets = Array.from({ length: Number(exercise.sets) || 3 }, () => ({
          reps: Math.max(1, reps + Math.floor(random() * 3) - 1),
          weight_kg: weight,
        }));
        totalSets += sets.length;
        sessions.push({
          id: id++,
          workoutId,
          workoutName: workout.name,
          exerciseName: exercise.name,
          muscleGroup: exercise.muscle_group,
          date: new Date(start.getTime() + index * 6 * 60000).toISOString(),
          sets,
        });
      });
      history.push({
        id: id++, workoutId, workoutName: workout.name, totalSets, exercises: [],
        date: new Date(start.getTime() + 50 * 60000).toISOString(),
      });
    });
  }
  return { sessions, history };
}

const training = buildTraining();
const TODAY = new Date("2026-12-09T00:00:00Z").getTime();
const since = (days) => TODAY - (days - 1) * DAY;
// Counted straight from the fixture, independently of workout-data.js.
function expected(days, until = Infinity) {
  const inRange = training.sessions.filter((s) => {
    const ts = new Date(s.date).getTime();
    return ts >= since(days) && ts < until;
  });
  return {
    sets: inRange.reduce((n, s) => n + s.sets.length, 0),
    workouts: new Set(inRange.map((s) => `${s.date.slice(0, 10)}|${s.workoutId}`)).size,
  };
}

const browser = await (browserName === "webkit" ? webkit : chromium).launch();
const errors = [];

async function open(contextOptions, storage = {}, path = "/insights.html") {
  const context = await browser.newContext({ timezoneId: "Europe/London", locale: "en-GB", ...contextOptions });
  await context.route("https://accounts.google.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.clock.setFixedTime(NOW);
  await page.addInitScript((items) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
  }, storage);
  await page.goto(baseURL + path);
  return { context, page };
}

const trackerStorage = (extra = {}) => ({
  workouts: JSON.stringify(seed.workouts),
  workoutSessions: JSON.stringify(training.sessions),
  workoutHistory: JSON.stringify(training.history),
  onboardingSeen: "true",
  ...extra,
});

async function assertFits(page, label) {
  const overflow = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth > innerWidth,
    parts: [...document.querySelectorAll(".ins-card, .ins-kpi, .ins-chart svg, .ins-toolbar > *, .ins-header > *")]
      .filter((el) => el.getBoundingClientRect().right > innerWidth + 0.5)
      .map((el) => el.className.baseVal ?? el.className),
    clipped: [...document.querySelectorAll(".ins-table-wrap, .ins-chart")]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => el.className),
  }));
  assert.deepEqual(overflow, { page: false, parts: [], clipped: [] }, `${label} overflows the viewport`);
}

const shot = (page, name) =>
  page.screenshot({ path: new URL(name, screenshots).pathname, fullPage: true, animations: "disabled" });
const kpi = (page, index) => page.locator("#insMain > .ins-kpis .ins-kpi-value").nth(index).innerText();
const number = (text) => Number(text.replace(/[^\d.]/g, ""));

try {
  // ---- iPhone: overview ----
  const phone = await open({ ...devices["iPhone 14 Pro"], viewport: { width: 393, height: 852 } }, trackerStorage());
  let { page } = phone;
  await page.locator("#insLoadChart svg").waitFor();
  assert.match(await page.locator("#insSource").innerText(), /^This device · [\d,]+ sets in \d+ workouts · 9 Mar 2026 to 9 Dec 2026$/);
  assert.equal(number(await kpi(page, 0)), expected(90).workouts);
  assert.equal(number(await kpi(page, 2)), expected(90).sets);
  // 90 days from Friday 11 September: part weeks at both ends.
  assert.equal(await page.locator("#insDatesLabel").innerText(), "11 Sept to 9 Dec 2026");
  assert.equal(await page.locator("#insLoadChart .ins-bar").count(), 14);
  assert.equal(await page.locator("#insLoadChart .ins-bar.is-partial").count(), 2);
  assert.ok((await page.locator("#insHeatmap .ins-heat").count()) > 100);
  assert.ok((await page.locator(".ins-bar-row").count()) >= 5, "muscle balance lists muscles");
  assert.ok((await page.locator(".ins-prs li").count()) > 0, "overload in the fixture produces PRs");
  // Steady overload shows up as an improving lift, linked to its detail view.
  const improved = page.locator(".ins-hl.is-up a").first();
  assert.match(await improved.innerText(), / is up \d+%/);
  assert.match(await improved.getAttribute("href"), /^#exercises\/.+/);
  await assertFits(page, "iPhone overview");
  await shot(page, "insights-iphone-overview.png");

  // Tapping a bar explains it, and the tooltip stays on screen.
  await page.locator("#insLoadChart .ins-bar").nth(10).tap();
  const tip = page.locator("#insTooltip");
  await tip.waitFor();
  assert.match(await tip.innerText(), /\d+ sets · \d workouts?/);
  const tipBox = await tip.boundingBox();
  assert.ok(tipBox.x >= 0 && tipBox.x + tipBox.width <= 393, "tooltip stays inside the viewport");
  await page.locator(".ins-title").tap();
  assert.equal(await tip.isHidden(), true);

  // Period and metric switches re-aggregate.
  await page.locator("#insPeriod button", { hasText: "30 d" }).tap();
  assert.equal(await page.locator("#insLoadChart .ins-bar").count(), 5);
  assert.equal(number(await kpi(page, 2)), expected(30).sets);
  await page.locator("#insPeriod button", { hasText: "All" }).tap();
  assert.equal(number(await kpi(page, 2)), expected(400).sets);
  assert.equal(await page.locator("#insLoadChart .ins-bar").count(), 40);
  await page.locator('[data-seg="loadMetric"] button', { hasText: "Volume" }).tap();
  assert.match(await page.locator("#insLoadChart svg").getAttribute("aria-label"), /^Volume per week/);
  await assertFits(page, "iPhone overview, all time");
  await page.locator("#insPeriod button", { hasText: "90 d" }).tap();

  // ---- iPhone: presets and date pickers ----
  const dates = page.locator("#insDates");
  await dates.locator("summary").tap();
  await assertFits(page, "iPhone dates panel");
  const panelBox = await page.locator("#insDatesPanel").boundingBox();
  assert.ok(panelBox.x >= 0 && panelBox.x + panelBox.width <= 393, "dates panel stays on screen");
  await page.screenshot({ path: new URL("insights-iphone-dates.png", screenshots).pathname });
  await dates.locator("[data-period]", { hasText: "Last full month" }).tap();
  assert.equal(await dates.getAttribute("open"), null, "choosing a preset closes the panel");
  assert.equal(await page.locator("#insDatesLabel").innerText(), "1 Nov to 30 Nov 2026");
  const november = [39, TODAY - 8 * DAY]; // 1 November is 39 days back, today included
  assert.equal(number(await kpi(page, 2)), expected(...november).sets);
  assert.match(await page.locator("#insMain > .ins-kpis .ins-kpi-sub").first().innerText(), /October$/);
  await dates.locator("summary").tap();
  assert.equal(await page.locator('#insDatesForm [name="from"]').inputValue(), "2026-11-01", "pickers start from the current period");
  await page.locator('#insDatesForm [name="from"]').fill("2026-11-20");
  await page.locator('#insDatesForm [name="to"]').fill("2026-11-10");
  await page.locator("#insDatesForm button").tap();
  assert.match(await page.locator("#insDatesError").innerText(), /before the second/);
  await page.locator('#insDatesForm [name="to"]').fill("2026-11-30");
  await page.locator("#insDatesForm button").tap();
  assert.equal(await page.locator("#insDatesLabel").innerText(), "20 Nov to 30 Nov 2026");
  assert.equal(number(await kpi(page, 2)), expected(20, TODAY - 8 * DAY).sets);
  assert.equal(await page.locator('#insPeriod [aria-pressed="true"]').count(), 0);
  await page.reload();
  await page.locator("#insLoadChart svg").waitFor();
  assert.equal(await page.locator("#insDatesLabel").innerText(), "20 Nov to 30 Nov 2026", "custom dates are remembered");
  // A period saved by an older version carries over.
  await page.evaluate(() => localStorage.setItem("insightsPeriod", "4"));
  await page.reload();
  await page.locator("#insLoadChart svg").waitFor();
  assert.equal(await page.locator('#insPeriod [aria-pressed="true"]').innerText(), "30 d");
  await page.locator("#insPeriod button", { hasText: "90 d" }).tap();

  // ---- iPhone: exercises (list and detail are separate screens) ----
  await page.locator(".ins-tabs a", { hasText: "Exercises" }).tap();
  const rows = page.locator(".ins-ex-row");
  await rows.first().waitFor();
  const allRows = await rows.count();
  assert.ok(allRows >= 12);
  assert.equal(await page.locator("#insExCount").innerText(), `${allRows} exercises trained in the last 90 days`);
  assert.equal(await page.locator("#insExDetail").isVisible(), false);
  await page.locator("#insSearch").fill("curl");
  assert.ok((await rows.count()) < allRows && (await rows.count()) > 0);
  assert.equal(await page.locator("#insExCount").innerText(), `${await rows.count()} of ${allRows} exercises`);
  assert.equal(await page.evaluate(() => document.activeElement.id), "insSearch", "typing keeps focus");
  await page.locator("#insSearch").fill("");
  await page.locator("#insMuscle").selectOption("Back");
  const name = (await rows.first().locator(".ins-ex-name").innerText()).trim();
  await rows.first().tap();
  await page.locator("#insExChart svg").waitFor();
  assert.equal((await page.locator(".ins-detail-head h2").innerText()).trim(), name);
  assert.equal(await page.locator(".ins-ex-listpane").isVisible(), false);
  assert.ok((await page.locator("#insExChart .ins-dot").count()) >= 10, "one point per session");
  assert.ok((await page.locator("#insExChart .ins-dot.is-best").count()) > 0, "progression marks new bests");
  assert.ok((await page.locator(".ins-table tbody tr").count()) > 0, "weighted lifts get rep maxes");
  await assertFits(page, "iPhone exercise detail");
  await shot(page, "insights-iphone-exercise.png");
  await page.locator('[data-seg="exMetric"] button', { hasText: "Volume" }).tap();
  assert.equal(await page.locator('[data-seg="exMetric"] button[aria-pressed="true"]').innerText(), "Volume");
  await page.locator(".ins-detail-back").tap();
  await rows.first().waitFor();
  assert.equal(await page.locator("#insMuscle").inputValue(), "Back", "filters survive a round trip");

  // ---- iPhone: log ----
  await page.locator(".ins-tabs a", { hasText: "Log" }).tap();
  await page.locator(".ins-day").first().waitFor();
  assert.equal(await page.locator(".ins-day").count(), expected(90).workouts);
  await page.locator(".ins-day summary").first().tap();
  assert.ok((await page.locator(".ins-day[open] li").count()) >= 5);
  await assertFits(page, "iPhone log");
  await shot(page, "insights-iphone-log.png");
  for (const width of [375, 320]) {
    await page.setViewportSize({ width, height: 812 });
    await page.waitForTimeout(250);
    await assertFits(page, `${width}px log`);
    await page.locator(".ins-tabs a", { hasText: "Overview" }).tap();
    await page.locator("#insLoadChart svg").waitFor();
    await assertFits(page, `${width}px overview`);
    await page.locator(".ins-tabs a", { hasText: "Log" }).tap();
  }
  await shot(page, "insights-320-log.png");

  // CSV export: one row per logged set.
  await page.locator("#insMenu summary").tap();
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#insCsvBtn").tap()]);
  assert.equal(download.suggestedFilename(), "workout-sets-2026-12-09.csv");
  const csv = readFileSync(await download.path(), "utf8").split("\r\n");
  assert.equal(csv[0], "date,time,week_start,workout,exercise,muscle_group,region,set,reps,weight_kg,volume_kg,est_1rm_kg");
  assert.equal(csv.length - 1, training.sessions.reduce((n, s) => n + s.sets.length, 0));
  await phone.context.close();

  // ---- Desktop: two-pane exercises, deep link, light theme ----
  const desktop = await open(
    { viewport: { width: 1280, height: 900 } },
    trackerStorage({ theme: "light", driveClientId: "test.apps.googleusercontent.com" }),
    "/insights.html#exercises",
  );
  page = desktop.page;
  await page.locator("#insExChart svg").waitFor();
  assert.equal(await page.locator(".ins-ex-listpane").isVisible(), true);
  assert.equal(await page.locator(".ins-ex-row.is-active").count(), 1, "first exercise is preselected");
  assert.equal(await page.locator(".ins-detail-back").isVisible(), false);
  await page.locator(".ins-ex-row").nth(3).click();
  assert.match(page.url(), /#exercises\/.+/);
  // The address changes first; the page draws just after.
  await page.locator('.ins-ex-row.is-active[href="' + new URL(page.url()).hash + '"]').waitFor();
  assert.equal(
    (await page.locator(".ins-detail-head h2").innerText()).trim(),
    (await page.locator(".ins-ex-row.is-active .ins-ex-name").innerText()).trim(),
  );
  await page.locator("#insExChart svg").hover({ position: { x: 300, y: 100 } });
  assert.match(await page.locator("#insTooltip").innerText(), /\d{1,2} \w{3}\n[\d.]+ (kg|reps)/);
  await assertFits(page, "desktop exercises");
  await shot(page, "insights-desktop-exercises-light.png");
  await page.locator(".ins-tabs a", { hasText: "Overview" }).click();
  await page.locator("#insLoadChart svg").waitFor();
  assert.equal(await page.locator("#insHeatmap svg").evaluate((svg) => svg.querySelectorAll("rect").length > 300), true);
  await assertFits(page, "desktop overview");
  await shot(page, "insights-desktop-overview-light.png");

  // ---- Google Drive source (read-only), with Google stubbed out ----
  const driveSessions = training.sessions.filter((s) => new Date(s.date).getTime() >= since(30));
  let driveStatus = 200;
  const driveCalls = [];
  await desktop.context.route("https://www.googleapis.com/**", (route) => {
    const request = route.request();
    driveCalls.push(request.headers().authorization);
    if (driveStatus !== 200) return route.fulfill({ status: driveStatus, body: "{}" });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        request.url().includes("alt=media")
          ? { version: 1, deviceName: "iPhone", data: { workoutSessions: driveSessions, workoutHistory: [] } }
          : { files: [{ id: "f1", modifiedTime: NOW.toISOString() }] },
      ),
    });
  });
  await page.evaluate(() => {
    window.google = { accounts: { oauth2: { initTokenClient: () => ({
      requestAccessToken() { setTimeout(() => this.callback({ access_token: "test-token" })); },
    }) } } };
  });
  const localBefore = await page.evaluate(() => localStorage.getItem("workoutSessions").length);
  await page.locator("#insMenu summary").click();
  await page.locator("#insDriveBtn").click();
  await page.waitForFunction(() => document.querySelector("#insSource").textContent.startsWith("Google Drive"));
  assert.match(await page.locator("#insSource").innerText(), /^Google Drive \(last synced from iPhone\) · /);
  assert.deepEqual([...new Set(driveCalls)], ["Bearer test-token"]);
  await page.locator("#insPeriod button", { hasText: "All" }).click();
  assert.equal(number(await kpi(page, 2)), expected(30).sets, "figures now come from the Drive copy");
  assert.equal(await page.evaluate(() => localStorage.getItem("workoutSessions").length), localBefore, "Drive view never overwrites local data");
  driveStatus = 401;
  await page.locator("#insMenu summary").click();
  await page.locator("#insDriveBtn").click();
  await page.waitForFunction(() => /expired/.test(document.querySelector("#insSource").textContent));
  assert.equal(await page.evaluate(() => localStorage.getItem("driveAccessToken")), null);
  assert.equal(number(await kpi(page, 2)), expected(30).sets, "a failed load keeps the current data");
  await page.locator("#insMenu summary").click();
  await page.locator('.ins-menu-item[data-source="local"]').click();
  assert.equal(number(await kpi(page, 2)), expected(400).sets);
  errors.length = 0; // the stubbed 401 is logged by the browser as a failed request
  await page.evaluate(() => localStorage.setItem("theme", "dark"));
  await page.reload();
  await page.locator("#insLoadChart svg").waitFor();
  await shot(page, "insights-desktop-overview-dark.png");
  await desktop.context.close();

  // ---- No data: explain, then load a real export file ----
  const empty = await open({ viewport: { width: 1280, height: 900 } });
  page = empty.page;
  assert.match(await page.locator(".ins-empty h2").innerText(), /No training data here yet/);
  assert.equal(await page.locator("#insPeriod").isVisible(), false, "no period filter without data");
  assert.equal(await page.locator('.ins-tabs a[data-tab="benchmarks"]').isVisible(), true, "Benchmarks is reachable with no workouts logged");
  assert.equal(await page.locator('.ins-empty [data-source="drive"]').isDisabled(), true, "Drive needs sync set up first");
  await page.locator("#insFileInput").setInputFiles({ name: "notes.json", mimeType: "application/json", buffer: Buffer.from("{\"a\":1}") });
  await page.waitForFunction(() => document.querySelector("#insSource").classList.contains("is-error"));
  assert.match(await page.locator("#insSource").innerText(), /Couldn't read notes\.json/);
  await page.locator("#insFileInput").setInputFiles(exportFile);
  // The export is from January: nothing in the last 90 days, so offer all time.
  await page.locator('[data-period="all"]').click();
  await page.locator("#insLoadChart svg").waitFor();
  assert.match(await page.locator("#insSource").innerText(), /^workout-session-1-push-arms-back-2026-01-26\.json · 28 sets in 1 workout/);
  assert.equal(number(await kpi(page, 3)), 11250, "volume matches the tracker's own summary");
  await empty.context.close();

  // ---- The tracker links here ----
  const tracker = await open({ ...devices["iPhone 14 Pro"], viewport: { width: 393, height: 852 } }, trackerStorage(), "/index.html");
  page = tracker.page;
  await page.locator(".workout-card").first().waitFor();

  // Bottom bar on the home screen: the way in for the installed iOS app.
  const navFits = (width) => page.evaluate((width) => {
    const items = [...document.querySelectorAll(".mobile-bottom-nav > *")].map((el) => el.getBoundingClientRect());
    return {
      count: items.length,
      onScreen: items.every((r) => r.left >= 0 && r.right <= width && r.bottom <= innerHeight),
      tappable: items.every((r) => r.width >= 44 && r.height >= 44),
      separate: items.every((r, i) => i === 0 || r.left >= items[i - 1].right - 0.5),
      labelsFit: [...document.querySelectorAll(".mobile-nav-label")].every((el) => el.scrollWidth <= el.parentElement.clientWidth),
    };
  }, width);
  const fits = { count: 6, onScreen: true, tappable: true, separate: true, labelsFit: true };
  assert.deepEqual(await navFits(393), fits);
  await page.screenshot({ path: new URL("insights-link-iphone-home.png", screenshots).pathname });
  await page.setViewportSize({ width: 320, height: 568 });
  assert.deepEqual(await navFits(320), fits, "bottom bar at 320px");
  await page.setViewportSize({ width: 393, height: 852 });
  // iOS keeps a link inside the installed app only if it is within the manifest scope.
  const manifest = JSON.parse(readFileSync(new URL("../manifest.webmanifest", import.meta.url), "utf8"));
  const scope = new URL(manifest.scope, new URL("/manifest.webmanifest", baseURL)).href;
  const navLink = page.locator("#mobileInsightsLink");
  assert.ok((await navLink.evaluate((a) => a.href)).startsWith(scope), "insights.html is inside the app scope");
  assert.equal(await navLink.getAttribute("target"), null, "opens in the same window");
  await navLink.tap();
  await page.waitForURL(/insights\.html$/);
  await page.locator("#insLoadChart svg").waitFor();
  await page.locator(".ins-back").tap();
  await page.waitForURL(/index\.html/);

  // An exercise's own screen links straight to its progress page.
  await page.locator(".workout-card", { hasText: seed.workouts.find((w) => w.id === 1).name }).first().tap();
  await page.locator("#exerciseListView:not(.hidden)").waitFor();
  const exerciseName = (await page.locator("#exerciseList .exercise-item-name").first().innerText()).trim();
  await page.locator("#exerciseList .exercise-item").first().tap();
  await page.locator("#exerciseDetailView:not(.hidden)").waitFor();
  assert.equal(await page.locator("#exerciseChart .mini-bar").count(), 10, "last ten sessions charted");
  await page.locator("#exerciseInsightsLink").tap();
  await page.waitForURL(/insights\.html#exercises\/.+/);
  await page.locator("#insExChart svg").waitFor();
  assert.equal((await page.locator(".ins-detail-head h2").innerText()).trim(), exerciseName);
  await page.goto(baseURL + "/index.html");
  await page.locator(".workout-card").first().waitFor();
  await page.locator("#mobileHistoryBtn").tap();
  await page.locator("#workoutHistoryView:not(.hidden)").waitFor();
  const link = page.locator("#workoutHistoryView .insights-link");
  await link.scrollIntoViewIfNeeded();
  const linkBox = await link.boundingBox();
  assert.ok(linkBox.height >= 40 && linkBox.x >= 0 && linkBox.x + linkBox.width <= 393, "insights link is a comfortable, on-screen tap target");
  await page.screenshot({ path: new URL("insights-link-iphone-history.png", screenshots).pathname });
  await link.tap();
  await page.waitForURL(/insights\.html/);
  await page.locator("#insLoadChart svg").waitFor();
  await page.locator(".ins-back").tap();
  await page.waitForURL(/index\.html/);
  await tracker.context.close();

  assert.deepEqual(errors, [], "No browser runtime errors");
  console.log(`${browserName}: insights checks passed: KPIs vs fixture, periods, charts, tooltips, exercise drill-down,`);
  console.log("log, CSV, Drive and file sources, empty states, tracker links (bottom bar, history, exercise),");
  console.log("320/375/393/1280px, light and dark.");
} finally {
  await browser.close();
}
