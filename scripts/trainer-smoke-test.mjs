import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium, webkit, devices } from "playwright";

// The trainer's link from end to end, with an in-memory Google Drive: making
// it in the Report tab, the page the trainer opens (report.html), keeping it up
// to date from the tracker, and turning it off. Needs a local server:
//   python3 -m http.server 5173
//   node scripts/trainer-smoke-test.mjs   (BROWSER=webkit for Safari's engine)

const baseURL = process.env.BASE_URL || "http://127.0.0.1:5173";
const browserName = process.env.BROWSER || "chromium";
const shots = `.screenshots/${browserName}`;
mkdirSync(shots, { recursive: true });

const NOW = new Date("2026-12-16T12:00:00Z");
const DAY = 86400000;
const day = (offset) => new Date(NOW.getTime() - offset * DAY).toISOString().slice(0, 10);
const KEY = "test-key-000000000000000000000000000000";
const PRIVATE = "PRIVATE-WORKOUT-NAME";

const LIFTS = [
  ["Dumbbell Chest Press", "Chest", 20, 0.4],
  ["Pull-Ups", "Back", 0, 0],
  ["Seated Cable Row", "Back", 50, 0.5],
  ["Romanian Deadlift", "Hamstrings", 60, 0.8],
  ["Leg Press", "Quads", 120, 1.5],
  ["Cable Pallof Press <img src=x onerror=alert(1)>", "Core", 20, 0],
];
let id = 1;
const session = (offset, [exerciseName, muscleGroup, start, gain], i, week) => {
  const weight_kg = start ? Math.round((start + gain * week + (week % 3)) * 2) / 2 : 0;
  const reps = start ? 10 - (week % 3) : 6 + Math.floor(week / 5);
  return {
    id: id++, workoutId: 1000 + offset, workoutName: PRIVATE, exerciseName, muscleGroup, rir: 2, notes: PRIVATE,
    date: `${day(offset)}T07:${10 + i}:00Z`,
    sets: [{ reps, weight_kg }, { reps, weight_kg }, { reps: reps - 1, weight_kg }],
  };
};
const sessions = Array.from({ length: 40 }, (_, i) => 39 - i).flatMap((ago) =>
  LIFTS.map((lift, i) => session(2 + ago * 7, lift, i, 39 - ago)),
);

const browser = await (browserName === "webkit" ? webkit : chromium).launch();
const errors = [];
const dialogs = [];

const drive = { files: new Map(), next: 1, calls: [], keyOk: true };
async function driveRoute(route) {
  const request = route.request();
  const url = new URL(request.url());
  const method = request.method();
  const signedIn = /^Bearer /.test(request.headers().authorization || "");
  const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  const [, fileId, sub] = url.pathname.match(/\/files\/([^/]+)(?:\/(\w+))?$/) || [];
  drive.calls.push(`${method} ${sub || (fileId ? "file" : "files")}`);
  if (!signedIn) {
    // What the trainer's browser gets: only shared files, and only with the key.
    const file = drive.files.get(fileId);
    if (!drive.keyOk || url.searchParams.get("key") !== KEY) return json({ error: {} }, 403);
    if (method !== "GET" || !file || !file.shared) return json({ error: {} }, 404);
    return route.fulfill({ status: 200, contentType: "text/plain", body: file.text });
  }
  if (method === "POST" && url.pathname.startsWith("/upload/")) {
    const [, , text] = request.postData().split(/--share-\d+(?:--)?/).map((p) => p.slice(p.indexOf("\r\n\r\n") + 4).trim());
    const name = `file_${drive.next++}-abcdefghijklmnopqrstuvwx`;
    drive.files.set(name, { text, shared: false });
    return json({ id: name });
  }
  if (!drive.files.has(fileId)) return json({ error: {} }, 404);
  if (sub === "permissions") {
    assert.deepEqual(JSON.parse(request.postData()), { type: "anyone", role: "reader", allowFileDiscovery: false });
    drive.files.get(fileId).shared = true;
    return json({ id: "anyoneWithLink" });
  }
  if (method === "PATCH") {
    drive.files.get(fileId).text = request.postData();
    return json({ id: fileId });
  }
  if (method === "DELETE") {
    drive.files.delete(fileId);
    return route.fulfill({ status: 204, body: "" });
  }
  return json({}, 400);
}

async function newPage(options, storage = null, label = "") {
  const { defaultBrowserType, ...device } = options;
  const context = await browser.newContext({ timezoneId: "Europe/London", locale: "en-GB", ...device });
  await context.route("https://accounts.google.com/**", (route) => route.fulfill({ contentType: "text/javascript", body: "" }));
  await context.route("https://www.googleapis.com/**", driveRoute);
  await context.route("**/data/weight.json", (route) => route.fulfill({ json: { unit: "kg", readings: [{ date: day(5), kg: 70.5 }] } }));
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(`${label}: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error" && !/40[34]/.test(message.text())) errors.push(`${label}: ${message.text()}`);
  });
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    dialog.accept();
  });
  await page.clock.setFixedTime(NOW);
  if (storage) {
    await page.addInitScript((items) => {
      window.google = { accounts: { oauth2: { initTokenClient: () => ({
        requestAccessToken() { setTimeout(() => this.callback({ access_token: "token", expires_in: 3599 })); },
      }) } } };
      window.shared = [];
      navigator.share = async (data) => { window.shared.push(data); };
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "1");
      for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
    }, storage);
  }
  return page;
}

const phone = devices["iPhone 14 Pro"];
const mine = {
  onboardingSeen: "true", workoutSessions: JSON.stringify(sessions), insightsPeriod: "90",
  driveClientId: "test.apps.googleusercontent.com", driveDeviceId: "phone", driveDeviceName: "Phone",
  insightsReport: JSON.stringify({ note: "Shoulder is <b>fine</b> now", body: true }),
};

// ---- Making the link ----
const app = await newPage(phone, mine, "app");
await app.goto(`${baseURL}/insights.html#report`);
const linkButton = app.locator('[data-rp-action="link"]');
await linkButton.click();
await app.locator("#rpKeyForm").waitFor();
const input = app.locator('#rpKeyForm [name="key"]');
const submit = app.locator("#rpKeyForm .btn-primary");
await input.fill("nope");
await submit.click();
assert.match(await app.locator("#rpNotice").innerText(), /doesn’t look like an API key/);
await app.screenshot({ path: `${shots}/trainer-setup.png` });

// The name starts as the owner's, and a typed one is remembered.
const nameInput = app.locator("#rpNameInput");
const title = app.locator("#rpTitle");
assert.equal(await title.innerText(), `${await nameInput.inputValue()}’s training report`);
assert.notEqual(await nameInput.inputValue(), "");
await nameInput.fill("");
assert.equal(await title.innerText(), "Training report");
await nameInput.fill("Sam <i>Lee</i>");
assert.equal(await title.innerText(), "Sam <i>Lee</i>’s training report");
await app.reload();
assert.equal(await title.innerText(), "Sam <i>Lee</i>’s training report");
await linkButton.click();

// A key Google refuses leaves nothing shared behind, and the key stays typed in.
await input.fill(KEY.replace("test", "gone"));
await submit.click();
await app.locator("#rpNotice", { hasText: "didn’t accept that key" }).waitFor();
assert.equal(drive.files.size, 0);
assert.equal(await input.inputValue(), KEY.replace("test", "gone"));

await input.fill(KEY);
await submit.click();
await app.locator("#rpLink", { hasText: "link is on" }).waitFor();
assert.equal(drive.files.size, 1);
await linkButton.click();
const [{ url: link }] = await app.evaluate(() => window.shared);
assert.match(link, /\/report\.html#file_[\w-]+\.test-key-0+$/);
await app.screenshot({ path: `${shots}/trainer-link-on.png` });
const shareFile = () => [...drive.files.values()][0];
assert.doesNotMatch(Buffer.from(shareFile().text, "base64").toString("latin1"), new RegExp(PRIVATE));

// ---- What the trainer sees ----
const fits = async (page, label) => {
  const over = await page.evaluate(() => {
    const dialog = document.querySelector("dialog[open]");
    return {
      page: document.documentElement.scrollWidth > innerWidth,
      sheet: Boolean(dialog && dialog.scrollWidth > dialog.clientWidth),
      // An exercise name's tap area is its whole row.
      small: !matchMedia("(pointer: coarse)").matches ? [] : [...(dialog || document).querySelectorAll("button, input, summary")]
        .map((el) => (el.matches(".rp-open") ? el.offsetParent : el))
        .filter((el) => el.getBoundingClientRect().width && el.getBoundingClientRect().height < 43.5)
        .map((el) => `${el.className || el.name || el.textContent.trim()} ${el.getBoundingClientRect().height}`),
      clipped: [...(dialog || document).querySelectorAll("button, .rp-kpi-value, .tr-set, h2, .rp-pill")]
        .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent.trim()),
    };
  });
  assert.deepEqual(over, { page: false, sheet: false, small: [], clipped: [] }, `${label} doesn't fit`);
};

const views = [
  ["320", { ...phone, viewport: { width: 320, height: 640 } }],
  ["375", { ...phone, viewport: { width: 375, height: 667 }, colorScheme: "dark" }],
  ["393", phone],
  ["430", { ...phone, viewport: { width: 430, height: 932 } }],
  ["desktop", { viewport: { width: 1280, height: 900 } }],
  ["desktop-dark", { viewport: { width: 1280, height: 900 }, colorScheme: "dark" }],
];
for (const [name, options] of views) {
  const page = await newPage(options, null, name);
  await page.goto(link);
  await page.locator(".tr-report").waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.locator('.tr-chips [aria-pressed="true"]').innerText(), "90 days", "opens on the shared dates");
  assert.match(await page.locator(".tr-report").innerText(), /Shoulder is <b>fine<\/b> now/);
  assert.equal(await page.locator("#rpTitle").innerText(), "Sam <i>Lee</i>’s training report");
  assert.match(await page.title(), /^Sam <i>Lee<\/i>’s training report · /);
  assert.equal(await page.locator(".tr-report img").count(), 0, "names are text, not markup");
  assert.doesNotMatch(await page.content(), new RegExp(PRIVATE));
  assert.equal(await page.evaluate(() => localStorage.length), 0, "keeps nothing in the trainer's browser");
  await fits(page, name);
  await page.screenshot({ path: `${shots}/trainer-${name}.png`, fullPage: true });
  const pull = page.locator(".rp-every details", { hasText: "Seated Cable Row" });
  if (!(await pull.evaluate((el) => el.open))) await pull.locator("summary").click();
  await fits(page, `${name} opened list`);
  await pull.locator("[data-exercise]", { hasText: "Seated Cable Row" }).click();
  await page.locator("dialog[open] .tr-chart svg").waitFor();
  await page.waitForTimeout(900);
  await fits(page, `${name} exercise`);
  await page.screenshot({ path: `${shots}/trainer-${name}-exercise.png` });
  if (name === "393") {
    await page.locator("dialog").evaluate((el) => { el.scrollTop = el.scrollHeight / 3; });
    await page.screenshot({ path: `${shots}/trainer-${name}-sessions.png` });
  }
  await page.context().close();
}

const trainer = await newPage(phone, null, "trainer");
await trainer.goto(link);
const kpis = () => trainer.locator(".tr-report .rp-kpi-value").allInnerTexts();
await trainer.locator(".tr-report").waitFor();
const ninety = await kpis();
await trainer.locator('[data-period="30"]').click();
await trainer.locator('[data-period="30"][aria-pressed="true"]').waitFor();
assert.notDeepEqual(await kpis(), ninety, "the dates change the report");

await trainer.locator("[data-pick]").click();
await trainer.locator('[name="from"]').fill(day(20));
await trainer.locator('[name="to"]').fill(day(40));
await trainer.locator(".tr-pick button").click();
assert.match(await trainer.locator(".tr-pick .bm-notice").innerText(), /before the second/);
await trainer.locator('[name="from"]').fill(day(60));
await fits(trainer, "date fields");
await trainer.locator(".tr-pick button").click();
await trainer.locator('[data-pick][aria-pressed="true"]', { hasText: "17 Oct" }).waitFor();

// Drilling in: every session, measures, scrubbing, and the back gesture.
await trainer.locator(".rp-every summary", { hasText: "Legs" }).click();
await trainer.locator(".rp-every [data-exercise]", { hasText: "Romanian Deadlift" }).click();
const sheet = trainer.locator("dialog[open]");
assert.match(await sheet.innerText(), /40 sessions/);
assert.equal(await sheet.locator(".tr-session").count(), 12);
await sheet.locator("[data-more]").click();
assert.equal(await sheet.locator(".tr-session").count(), 40);
const readout = () => sheet.locator("#trReadout").innerText();
const latest = await readout();
await sheet.locator('[data-metric="volume"]').click();
assert.notEqual(await readout(), latest);
const chart = await sheet.locator(".tr-chart svg").boundingBox();
await trainer.mouse.move(chart.x + 60, chart.y + 60);
assert.match(await readout(), /(Mar|Apr)/, "following a finger along the line");
await sheet.locator('[data-scope="period"]').click();
assert.ok((await sheet.locator(".tr-session").count()) <= 4, "only the report's dates");
await trainer.goBack();
await sheet.waitFor({ state: "detached" }).catch(() => {});
assert.equal(await trainer.locator("dialog[open]").count(), 0, "back closes the history");
assert.equal(await trainer.locator(".tr-report").count(), 1);
await trainer.locator('[data-period="90"]').click();
await trainer.locator('[data-period="90"][aria-pressed="true"]').waitFor();
assert.deepEqual(await trainer.locator(".rp-every details").evaluateAll((els) => els.filter((el) => el.open).map((el) => el.dataset.group)),
  ["legs"], "a movement left open stays open when the dates change");
// Paper gets the whole list, then the page goes back to how it was.
const openGroups = () => trainer.locator(".rp-every details[open]").count();
await trainer.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
assert.equal(await openGroups(), 4);
await trainer.evaluate(() => window.dispatchEvent(new Event("afterprint")));
assert.equal(await openGroups(), 1);

// ---- A new workout reaches the trainer after the next sync ----
await app.goto(`${baseURL}/index.html`);
const before = shareFile().text;
await app.evaluate(async (extra) => {
  const all = JSON.parse(localStorage.getItem("workoutSessions"));
  localStorage.setItem("workoutSessions", JSON.stringify([...all, extra]));
  await window.ShareDrive.publish(window.DriveAuth.token());
}, { ...session(0, ["Brand New Lift", "Chest", 30, 0], 0, 0) });
assert.notEqual(shareFile().text, before);
await trainer.reload();
await trainer.locator(".rp-every [data-exercise]", { hasText: "Brand New Lift" }).waitFor({ state: "attached" });
const writes = drive.calls.length;
await app.evaluate(() => window.ShareDrive.publish(window.DriveAuth.token()));
assert.equal(drive.calls.length, writes, "nothing new, nothing sent");

// ---- Turning it off ----
await app.goto(`${baseURL}/insights.html#report`);
await app.locator('[data-rp-action="stop"]').click();
await app.locator("#rpNotice", { hasText: "The link is off" }).waitFor();
assert.equal(drive.files.size, 0);
assert.equal(dialogs.length, 1);
await trainer.reload();
await trainer.locator("h2", { hasText: "Can’t open this report" }).waitFor();
assert.match(await trainer.locator("main").innerText(), /turned off/);
await trainer.screenshot({ path: `${shots}/trainer-off.png` });
await trainer.goto(`${baseURL}/report.html#half`);
await trainer.locator("p", { hasText: "Part of this link is missing" }).waitFor();

assert.deepEqual(errors, []);
await browser.close();
console.log(`trainer link OK (${browserName})`);
