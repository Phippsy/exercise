// Drive sign-in persistence, automatic sync and the sign-in reminder, with
// Google stubbed out by an in-memory Drive. Needs the local server:
//   python3 -m http.server 5173
//   node scripts/drive-sync-smoke-test.mjs      (BROWSER=webkit for Safari's engine)
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium, webkit, devices } from "playwright";

const baseURL = process.env.BASE_URL || "http://127.0.0.1:5173";
const browserName = process.env.BROWSER || "chromium";
const shots = `.screenshots/${browserName}`;
mkdirSync(shots, { recursive: true });

const browser = await (browserName === "webkit" ? webkit : chromium).launch();
const errors = [];

// One sync file, as Drive would hold it.
const drive = { file: null, writes: [], status: 200 };

async function newContext(storage) {
  const { defaultBrowserType, ...iphone } = devices["iPhone 14 Pro"];
  const context = await browser.newContext({ ...iphone, timezoneId: "Europe/London", locale: "en-GB" });
  await context.route("https://accounts.google.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
  await context.route("https://www.googleapis.com/**", async (route) => {
    const request = route.request();
    const url = request.url();
    const json = (body) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (drive.status !== 200) return route.fulfill({ status: drive.status, body: "{}" });
    if (url.includes("/about")) return json({ user: { emailAddress: "me@example.com" } });
    if (request.method() === "GET" && url.includes("alt=media")) return json(drive.file.content);
    if (request.method() === "GET") {
      return json({ files: drive.file ? [{ id: "f1", modifiedTime: drive.file.modifiedTime, size: "10", appProperties: drive.file.appProperties }] : [] });
    }
    const body = request.postData() || "";
    if (url.includes("uploadType=multipart")) {
      const parts = body.split(/--wt-boundary-\d+(?:--)?/).map((p) => p.slice(p.indexOf("\r\n\r\n") + 4).trim()).filter(Boolean);
      drive.file = { content: JSON.parse(parts[1]), appProperties: JSON.parse(parts[0]).appProperties, modifiedTime: new Date().toISOString() };
      drive.writes.push("create");
    } else if (url.includes("uploadType=media")) {
      drive.file.content = JSON.parse(body);
      drive.file.modifiedTime = new Date().toISOString();
      drive.writes.push("content");
    } else {
      drive.file.appProperties = JSON.parse(body).appProperties;
      drive.writes.push("properties");
    }
    return json({ id: "f1" });
  });
  // Google's sign-in library. `grant` decides whether a silent request works;
  // a tap (prompt "") always does.
  await context.addInitScript((items) => {
    if (!sessionStorage.getItem("seeded")) {
      sessionStorage.setItem("seeded", "1");
      for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
    }
    window.gisCalls = [];
    window.google = { accounts: { oauth2: {
      revoke() {},
      initTokenClient: () => ({
        requestAccessToken(options) {
          window.gisCalls.push(options);
          setTimeout(() => {
            if (options.prompt === "none" && !window.gisSilentOk) this.error_callback({ type: "popup_failed_to_open" });
            else this.callback({ access_token: "token-" + window.gisCalls.length, expires_in: 3599 });
          });
        },
      }),
    } } };
  }, storage);
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/401/.test(message.text())) errors.push(message.text());
  });
  return { context, page };
}

const ls = (page, key) => page.evaluate((k) => localStorage.getItem(k), key);
const reminder = (page) => page.locator("#driveReminder");

// ---- Tracker: signed out, so the reminder appears; one tap signs in and syncs ----
const base = { onboardingSeen: "true", driveClientId: "test.apps.googleusercontent.com", driveDeviceId: "mac", driveDeviceName: "MacBook" };
let { context, page } = await newContext(base);
await page.goto(baseURL + "/index.html");
await reminder(page).waitFor({ state: "visible" });
assert.match(await page.locator("#driveReminderText").innerText(), /signed out/);
assert.deepEqual(await page.evaluate(() => window.gisCalls.map((c) => c.prompt)), ["none"], "tries silently first");
const box = await reminder(page).boundingBox();
assert.ok(box.x >= 0 && box.x + box.width <= 393 && box.height < 90, "reminder fits the phone");
assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
await page.screenshot({ path: `${shots}/drive-reminder-tracker.png` });

await page.locator("#driveReminderSignIn").click();
await reminder(page).waitFor({ state: "hidden" });
assert.match(await ls(page, "driveAccessToken"), /^token-/);
assert.ok(Number(await ls(page, "driveTokenExpiry")) > Date.now() + 50 * 60 * 1000, "expiry is stored");
await page.waitForFunction(() => localStorage.getItem("driveAccountHint") === "me@example.com");

// ---- A local change uploads by itself ----
const before = drive.writes.length;
await page.locator(".favorite-toggle, .favorite-btn, [data-action='favorite']").first().click();
assert.ok(await ls(page, "driveLastLocalChange"), "change is flagged");
await page.waitForFunction(() => !localStorage.getItem("driveLastLocalChange"), null, { timeout: 15000 });
assert.ok(drive.writes.length > before, "pushed without being asked");
assert.equal(drive.file.appProperties.deviceId, "mac");
assert.ok(drive.file.content.data.workouts.some((w) => w.favorite || w.isFavorite || w.favourite));

// ---- Reopening within the hour: still signed in, no Google call, no reminder ----
await page.reload();
await page.waitForTimeout(2500);
assert.equal(await reminder(page).isVisible(), false);
assert.deepEqual(await page.evaluate(() => window.gisCalls), [], "stored token reused");

// ---- Another device pushed: coming back to the app pulls it in ----
const remote = structuredClone(drive.file.content);
remote.data.workouts[0].name = "Renamed on iPhone";
drive.file = { content: remote, appProperties: { deviceId: "iphone", deviceName: "iPhone" }, modifiedTime: new Date(Date.now() + 5000).toISOString() };
await page.reload();
await page.getByText("Renamed on iPhone").first().waitFor();

// ---- Token expired and Google won't renew silently: reminder; renewing uses the account hint ----
await page.evaluate(() => localStorage.setItem("driveTokenExpiry", String(Date.now() - 1000)));
await page.reload();
await reminder(page).waitFor({ state: "visible" });
assert.equal((await page.evaluate(() => window.gisCalls))[0].login_hint, "me@example.com");
// ...but when Google does allow it, nothing is asked of the user.
await page.evaluate(() => sessionStorage.setItem("silentOk", "1"));
await context.addInitScript(() => { window.gisSilentOk = true; });
await page.reload();
await page.waitForFunction(() => /^token-/.test(localStorage.getItem("driveAccessToken") || ""));
assert.equal(await reminder(page).isVisible(), false);

// ---- Signing out on purpose: no nagging ----
await page.evaluate(() => { localStorage.removeItem("driveAccessToken"); localStorage.setItem("driveSignedOut", "1"); });
await page.reload();
await page.waitForTimeout(2500);
assert.equal(await reminder(page).isVisible(), false);
assert.deepEqual(await page.evaluate(() => window.gisCalls), []);
await context.close();

// ---- Insights page: a benchmark reading uploads itself ----
const today = new Date().toISOString().slice(0, 10);
const signedIn = { ...base, driveAccessToken: "token-x", driveTokenExpiry: String(Date.now() + 3e6), driveLastPush: new Date().toISOString() };
drive.file = {
  content: { version: 1, deviceId: "mac", data: { workouts: [{ id: 1, name: "Kept" }], workoutSessions: [], maintenanceLog: null } },
  appProperties: { deviceId: "mac", deviceName: "MacBook" },
  modifiedTime: new Date(Date.now() - 60000).toISOString(),
};
drive.writes.length = 0;
({ context, page } = await newContext(signedIn));
await context.route("**/data/weight.json", (route) => route.fulfill({ json: { unit: "kg", readings: [] } }));
await page.goto(baseURL + "/insights.html#benchmarks");
const form = page.locator('form[data-metric="restingHr"]');
await page.locator('[data-bm-open="m-restingHr"] summary').click();
await form.locator('input[name="value"]').fill("52");
await form.locator('button[type="submit"]').click();
await page.waitForFunction(() => !localStorage.getItem("driveLastLocalChange"), null, { timeout: 15000 });
assert.deepEqual(drive.writes, ["content"]);
const pushed = drive.file.content.data.maintenanceLog.entries.find((e) => e.metric === "restingHr");
assert.equal(pushed.value, 52);
assert.equal(pushed.date, today);
assert.equal(drive.file.content.data.workouts[0].name, "Kept", "the rest of the file is untouched");

// Signed out with a reading waiting: reminder, then one tap uploads it.
await page.evaluate(() => localStorage.setItem("driveTokenExpiry", "1"));
await form.locator('input[name="value"]').fill("51");
await form.locator('button[type="submit"]').click();
const insReminder = page.locator("#insDriveReminder");
await insReminder.waitFor({ state: "visible" });
assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
await page.screenshot({ path: `${shots}/drive-reminder-insights.png` });
await page.locator("#insDriveReminderSignIn").click();
await page.waitForFunction(() => !localStorage.getItem("driveLastLocalChange"), null, { timeout: 15000 });
assert.equal(await insReminder.isVisible(), false);
assert.ok(drive.file.content.data.maintenanceLog.entries.some((e) => e.metric === "restingHr" && !e.deleted && e.value === 51));

// Another device has pushed since: leave the file alone and keep the change flagged for the tracker's merge.
drive.file.appProperties = { deviceId: "iphone" };
drive.file.modifiedTime = new Date(Date.now() + 60000).toISOString();
drive.writes.length = 0;
await form.locator('input[name="value"]').fill("50");
await form.locator('button[type="submit"]').click();
await page.waitForTimeout(4500);
assert.deepEqual(drive.writes, []);
assert.ok(await ls(page, "driveLastLocalChange"));
await context.close();

await browser.close();
assert.deepEqual(errors, [], "no console errors");
console.log(`drive sync smoke test passed (${browserName})`);
