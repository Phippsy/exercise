// Two devices syncing through one Drive file: a workout finished at an awkward
// moment must reach Drive and survive the next pull. Needs the local server:
//   python3 -m http.server 5173
//   node scripts/drive-sync-race-test.mjs      (BROWSER=webkit for Safari's engine)
import assert from "node:assert/strict";
import { chromium, webkit, devices } from "playwright";

const baseURL = process.env.BASE_URL || "http://127.0.0.1:5173";
const browser = await (process.env.BROWSER === "webkit" ? webkit : chromium).launch();
const errors = [];
const WORKOUT = 47;
const NOW = new Date("2026-12-09T12:00:00Z");

// `hold.upload` / `hold.download`: called while that request is in flight.
const drive = { file: null, hold: {} };

async function device(id, storage = {}) {
  const { defaultBrowserType, ...iphone } = devices["iPhone 14 Pro"];
  const context = await browser.newContext({ ...iphone, timezoneId: "Europe/London", locale: "en-GB" });
  const page = await context.newPage();
  await page.clock.install({ time: NOW });
  const serverNow = async () => new Date(await page.evaluate(() => Date.now())).toISOString();
  await context.route("https://accounts.google.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
  await context.route("https://www.googleapis.com/**", async (route) => {
    const request = route.request();
    const url = request.url();
    const json = (body) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    const during = async (kind) => {
      const act = drive.hold[kind];
      delete drive.hold[kind];
      if (act) await act(page);
    };
    if (url.includes("/about")) return json({ user: { emailAddress: "me@example.com" } });
    if (request.method() === "GET" && url.includes("alt=media")) {
      const content = structuredClone(drive.file.content);
      await during("download");
      return json(content);
    }
    if (request.method() === "GET") {
      return json({ files: drive.file ? [{ id: "f1", modifiedTime: drive.file.modifiedTime, size: "10", appProperties: drive.file.appProperties }] : [] });
    }
    const body = request.postData() || "";
    if (url.includes("uploadType=multipart")) {
      const parts = body.split(/--wt-boundary-\d+(?:--)?/).map((p) => p.slice(p.indexOf("\r\n\r\n") + 4).trim()).filter(Boolean);
      drive.file = { content: JSON.parse(parts[1]), appProperties: JSON.parse(parts[0]).appProperties };
    } else if (url.includes("uploadType=media")) {
      await during("upload");
      drive.file.content = JSON.parse(body);
    } else {
      drive.file.appProperties = JSON.parse(body).appProperties;
    }
    drive.file.modifiedTime = await serverNow();
    return json({ id: "f1" });
  });
  await context.addInitScript((items) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
  }, {
    onboardingSeen: "true",
    driveClientId: "test.apps.googleusercontent.com",
    driveDeviceId: id,
    driveDeviceName: id,
    driveAccessToken: "token",
    driveTokenExpiry: String(+NOW + 6 * 3600e3),
    ...storage,
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());
  // The tracker isn't global: catch it as the page creates it.
  await context.route("**/app.js?*", async (route) => {
    const response = await route.fetch();
    const text = await response.text();
    assert.ok(text.includes("const app = new WorkoutTracker();"));
    return route.fulfill({ response, body: text.replace("const app = new WorkoutTracker();", "const app = (window.testApp = new WorkoutTracker());") });
  });
  await page.goto(baseURL + "/index.html");
  await page.locator(".weekly-goal").first().waitFor();
  return { context, page };
}

const logSet = (page, exerciseName) => page.evaluate(([workoutId, name]) => {
  const app = window.testApp;
  app.sessions.push({
    id: Date.now(), workoutId, workoutName: "Test", exerciseName: name, muscleGroup: "Back",
    date: new Date().toISOString(), sets: [{ reps: 8, weight_kg: 10 }],
  });
  app.saveSessions();
}, [WORKOUT, exerciseName]);
const finish = (page) => page.evaluate((id) => {
  const app = window.testApp;
  app.currentWorkout = app.workouts.find((w) => w.id === id);
  app.setCurrentSessionForWorkout(app.currentWorkout);
  app.endCurrentWorkoutSession();
}, WORKOUT);
const sync = (page) => page.evaluate(() => window.testApp._driveAutoSyncNow());
const counts = (page) => page.evaluate(() => ({
  sets: JSON.parse(localStorage.getItem("workoutSessions") || "[]").map((s) => s.exerciseName).sort(),
  finished: JSON.parse(localStorage.getItem("workoutHistory") || "[]").length,
}));
const waiting = (page) => page.evaluate(() => Boolean(localStorage.getItem("driveLastLocalChange")));
// Runs the automatic sync timers until nothing is left to send.
async function settle(page) {
  for (let i = 0; i < 20; i += 1) {
    await page.clock.runFor(5000);
    await page.waitForTimeout(50);
    if (!(await waiting(page)) && !(await page.evaluate(() => window.testApp.driveIsBusy))) return;
  }
  throw new Error("never finished syncing");
}

async function pair() {
  drive.file = null;
  drive.hold = {};
  const phone = await device("phone");
  await settle(phone.page);
  const mac = await device("mac");
  await settle(mac.page);
  // Time passes on both, or one device's uploads would look older than they are.
  const pass = (minutes) => Promise.all([phone, mac].map(({ page }) => page.clock.runFor(minutes * 60000)));
  await pass(2);
  await sync(phone.page);
  await settle(phone.page);
  await pass(2);
  return { phone: phone.page, mac: mac.page, pass, close: () => Promise.all([phone.context.close(), mac.context.close()]) };
}
// The Mac opens, takes what is on Drive, and saves something of its own.
async function macEdits({ mac, pass }) {
  await pass(5);
  await sync(mac);
  await mac.evaluate(() => window.testApp.saveWorkouts());
  await settle(mac);
  await pass(5);
}

try {
  // ---- Finish Workout pressed while the last set is still uploading ----
  let t = await pair();
  await logSet(t.phone, "Pull-Ups");
  drive.hold.upload = finish;
  await sync(t.phone);
  assert.equal((await counts(t.phone)).finished, 1);
  assert.ok(await waiting(t.phone), "the finish is still waiting to sync");
  await settle(t.phone);
  assert.equal(drive.file.content.data.workoutHistory.length, 1, "the finish reached Drive");
  await macEdits(t);
  assert.equal(drive.file.appProperties.deviceId, "mac");
  assert.equal((await counts(t.mac)).finished, 1);
  await sync(t.phone);
  assert.deepEqual(await counts(t.phone), { sets: ["Pull-Ups"], finished: 1 });
  await t.close();

  // ---- A device that already believes it is in sync, but holds more than Drive ----
  t = await pair();
  await logSet(t.phone, "Pull-Ups");
  await sync(t.phone);
  await finish(t.phone);
  await logSet(t.phone, "Leg Press");
  await t.phone.evaluate(() => {
    clearTimeout(window.testApp._driveAutoTimer);
    window.testApp.driveLastLocalChange = "";
    localStorage.setItem("driveLastLocalChange", "");
  });
  // finish() may have synced: put Drive back to the copy without it.
  await t.phone.waitForFunction(() => !window.testApp.driveIsBusy);
  await t.phone.evaluate(() => localStorage.setItem("driveLastLocalChange", ""));
  drive.file.content.data.workoutHistory = [];
  drive.file.content.data.workoutSessions = drive.file.content.data.workoutSessions.filter((s) => s.exerciseName === "Pull-Ups");
  await macEdits(t);
  await t.phone.evaluate(() => { window.testApp.driveLastLocalChange = ""; localStorage.setItem("driveLastLocalChange", ""); });
  await sync(t.phone);
  assert.deepEqual(await counts(t.phone), { sets: ["Leg Press", "Pull-Ups"], finished: 1 }, "a pull keeps what Drive never had");
  await settle(t.phone);
  assert.equal(drive.file.content.data.workoutHistory.length, 1, "and sends it");

  // ---- Something saved while a pull is downloading ----
  await macEdits(t);
  drive.hold.download = (page) => logSet(page, "Dead Bug");
  await sync(t.phone);
  assert.deepEqual((await counts(t.phone)).sets, ["Dead Bug", "Leg Press", "Pull-Ups"]);
  await settle(t.phone);
  assert.equal(drive.file.content.data.workoutSessions.length, 3);

  // ---- Finishing again on one device, and deleting, still carry over ----
  await t.pass(5);
  await sync(t.mac);
  assert.deepEqual(await counts(t.mac), await counts(t.phone));
  await t.mac.evaluate((id) => window.testApp.deleteWorkout(id), WORKOUT);
  await settle(t.mac);
  await t.pass(5);
  await sync(t.phone);
  assert.deepEqual(await counts(t.phone), { sets: [], finished: 0 }, "a workout deleted elsewhere stays deleted");
  assert.equal(await waiting(t.phone), false);
  await t.close();

  // ---- A past day with sets and no finish can be marked as finished ----
  const logged = ["Pull-Ups", "Leg Press"].map((exerciseName, i) => ({
    id: 10 + i, workoutId: WORKOUT, workoutName: "Test", exerciseName, muscleGroup: "Back",
    date: `2026-12-08T1${i}:00:00.000Z`, sets: [{ reps: 8, weight_kg: 10 }, { reps: 7, weight_kg: 10 }],
  }));
  const today = { ...logged[0], id: 20, workoutId: 48, date: "2026-12-09T09:00:00.000Z" };
  drive.file = null;
  const solo = await device("solo", { workoutSessions: JSON.stringify([...logged, today]) });
  const button = solo.page.locator(".weekly-finish-btn");
  assert.equal(await button.count(), 1, "offered for the past day, not for today");
  assert.match(await button.innerText(), /^Mark Tue as finished/);
  for (const width of [320, 393, 430]) {
    await solo.page.setViewportSize({ width, height: 852 });
    const box = await button.boundingBox();
    assert.ok(box.height >= 44 && box.x + box.width <= width, `fits at ${width}px`);
  }
  if (process.env.SHOT) await solo.page.locator("#weeklyProgramme").screenshot({ path: process.env.SHOT });
  await button.click();
  assert.equal(await button.count(), 0);
  const [entry] = await solo.page.evaluate(() => JSON.parse(localStorage.getItem("workoutHistory")));
  assert.equal(entry.date, "2026-12-08T11:00:00.000Z", "keeps the day it was done");
  assert.equal(entry.totalSets, 4);
  assert.equal(entry.totalVolume, 300);
  assert.match(await solo.page.locator("#weeklyProgramme").innerText(), /Done Tue/);
  await solo.context.close();
} finally {
  await browser.close();
}
assert.deepEqual(errors, []);
console.log("drive sync race test passed");
