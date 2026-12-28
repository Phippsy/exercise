import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium, webkit, devices } from "playwright";

// A phone with the app open must move to a new version by itself, and must
// never reload under someone who is entering a set. Needs a local server:
//   python3 -m http.server 5173
//   node scripts/app-update-smoke-test.mjs   (BROWSER=webkit for Safari's engine)

const baseURL = process.env.BASE_URL || "http://127.0.0.1:5173";
const browserName = process.env.BROWSER || "chromium";
const file = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const pages = ["index.html", "insights.html"];
const current = file("index.html").match(/app-update\.js\?v=([\d.]+)/)[1];
const NEXT = "99.0.0";

// Every file on both pages carries the same version, or a phone could mix two.
for (const name of [...pages, "report.html"]) {
  const versions = new Set([...file(name).matchAll(/(?:src|href)="[\w-]+\.(?:js|css)\?v=([\d.]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...versions], [current], `${name} mixes versions`);
  assert.doesNotMatch(file(name), /(?:src|href)="[\w-]+\.(?:js|css)"/, `${name} loads a file without a version`);
}

const browser = await (browserName === "webkit" ? webkit : chromium).launch();
const errors = [];

// `served(n)`: the version in the page the server returns the nth time.
async function open(path, served) {
  const context = await browser.newContext({ ...devices["iPhone 14 Pro"] });
  await context.route(/accounts\.google\.com|fonts\.g|googleapis/, (route) => route.fulfill({ status: 200, body: "" }));
  let loads = 0;
  let checks = 0;
  await context.route(/\/(?:index|insights)\.html/, (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    const isPage = route.request().resourceType() === "document";
    if (isPage) loads += 1;
    else checks += 1;
    const version = served({ isPage, loads });
    return route.fulfill({ contentType: "text/html", body: file(name).replaceAll(`?v=${current}`, `?v=${version}`) });
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${baseURL}/${path}`);
  return { page, context, loads: () => loads, checks: () => checks };
}
// As if the app had been in the background for two minutes.
const comeBack = (page) => page.evaluate(() => {
  const now = Date.now;
  Date.now = () => now() + 120000;
  document.dispatchEvent(new Event("visibilitychange"));
});
const versionOn = (page) => page.locator("[data-app-version]").textContent();

try {
  for (const path of pages) {
    // Opened from an old cached page: reloads once, by itself.
    let app = await open(path, ({ isPage, loads }) => (isPage && loads === 1 ? current : NEXT));
    await app.page.waitForFunction((v) => document.querySelector("[data-app-version]")?.textContent.includes(v), NEXT);
    await app.page.waitForTimeout(500);
    assert.equal(app.loads(), 2);
    assert.equal(await app.page.locator(".app-update").count(), 0);
    await app.context.close();

    // The reload still gets the old page: offer it instead of looping.
    app = await open(path, ({ isPage }) => (isPage ? current : NEXT));
    await app.page.locator(".app-update").waitFor();
    assert.equal(app.loads(), 2);
    await app.context.close();

    // Up to date, then a deploy while the app is in the background and in use.
    let live = current;
    app = await open(path, () => live);
    await app.page.waitForTimeout(500);
    assert.equal(app.loads(), 1);
    assert.match(await versionOn(app.page), new RegExp(`^Version ${current.replaceAll(".", "\\.")} · Check for updates$`));
    await app.page.locator("body").tap({ position: { x: 4, y: 400 } });
    live = NEXT;
    await comeBack(app.page);
    await app.page.locator(".app-update").waitFor();
    assert.equal(app.loads(), 1, "never reloads under someone using it");
    const box = await app.page.locator(".app-update").boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 393 && box.y >= 0);
    await app.page.screenshot({ path: new URL(`../.screenshots/app-update-${path}.png`, import.meta.url).pathname });
    await app.page.locator(".app-update .drive-reminder-dismiss").tap();
    assert.equal(await app.page.locator(".app-update").count(), 0);
    await comeBack(app.page);
    await app.page.waitForTimeout(300);
    assert.equal(await app.page.locator(".app-update").count(), 0, "not now means not now");
    // Asking brings it back, and Update takes it.
    await app.page.evaluate(() => document.querySelector("[data-app-version]").click());
    await app.page.locator(".app-update .drive-reminder-action").tap();
    await app.page.waitForFunction((v) => document.querySelector("[data-app-version]")?.textContent.includes(v), NEXT);
    await app.context.close();

    // An older copy from the server is not an update; no network is not an error.
    app = await open(path, ({ isPage }) => (isPage ? current : "1.0.0"));
    await app.page.waitForTimeout(400);
    assert.deepEqual([app.loads(), await app.page.locator(".app-update").count()], [1, 0]);
    await app.context.setOffline(true);
    await app.context.unroute(/\/(?:index|insights)\.html/);
    await app.page.evaluate(() => document.querySelector("[data-app-version]").click());
    await app.page.waitForFunction(() => /Couldn’t check/.test(document.querySelector("[data-app-version]").textContent));
    await app.context.close();
  }
  assert.deepEqual(errors, [], "No browser runtime errors");
  console.log(`${browserName}: app update checks passed on both pages.`);
} finally {
  await browser.close();
}
