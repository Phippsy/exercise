import assert from "node:assert/strict";
import { readFileSync, mkdirSync } from "node:fs";
import { chromium, webkit, devices } from "playwright";

const data = JSON.parse(readFileSync(new URL("../data/exercises.json", import.meta.url), "utf8"));
const baseURL = process.env.BASE_URL || "http://127.0.0.1:5173";
const browserName = process.env.BROWSER || "chromium";
assert.ok(["chromium", "webkit"].includes(browserName), "BROWSER must be chromium or webkit");
const screenshots = new URL(`../.screenshots/${browserName}/`, import.meta.url);
mkdirSync(screenshots, { recursive: true });
const browser = await (browserName === "webkit" ? webkit : chromium).launch();
const errors = [];

async function assertFits(page) {
  const overflow = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth > innerWidth,
    goals: [...document.querySelectorAll(".weekly-goal, .weekly-programme select")]
      .some((element) => element.getBoundingClientRect().right > innerWidth),
  }));
  assert.deepEqual(overflow, { page: false, goals: false });
}

async function screenshot(page, name) {
  await page.screenshot({
    path: new URL(name, screenshots).pathname,
    animations: "disabled",
  });
  assert.equal(await page.locator("#workoutListView").evaluate((view) =>
    getComputedStyle(view).opacity), "1");
}

try {
  const context = await browser.newContext({
    ...devices["iPhone 14 Pro"],
    viewport: { width: 393, height: 852 },
    timezoneId: "Europe/London",
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.install({ time: new Date("2026-12-09T12:00:00Z") });
  await page.addInitScript((seed) => {
    const collections = structuredClone(seed.collections);
    const pincha = collections.find((collection) => collection.id === 108);
    pincha.seed_version = 1;
    delete pincha.weeklyGoals;
    const history = (id, workoutId, date) => ({
      id, workoutId, date, totalSets: 3, totalReps: 24,
      workoutName: seed.workouts.find((workout) => workout.id === workoutId).name,
      totalVolume: 0, exercises: [], completionPct: 100,
    });
    localStorage.setItem("workouts", JSON.stringify(seed.workouts));
    localStorage.setItem("workoutCollections", JSON.stringify(collections));
    localStorage.setItem("workoutHistory", JSON.stringify([
      history(1, 47, "2026-12-07T10:00:00Z"),
      history(2, 47, "2026-12-07T10:01:00Z"),
      history(3, 42, "2026-12-08T10:00:00Z"),
      history(4, 46, "2026-12-08T10:01:00Z"),
      history(5, 48, "2026-12-06T10:00:00Z"),
    ]));
    localStorage.setItem("workoutSessions", JSON.stringify([{
      id: 20, workoutId: 48, workoutName: "Pincha Month - Full-Body Maintenance B",
      exerciseName: "Lat Pulldown", muscleGroup: "Back",
      date: "2026-12-09T11:00:00Z", sets: [{ reps: 10, weight_kg: 30 }],
    }]));
    localStorage.setItem("onboardingSeen", "true");
  }, data);
  // Only seed once so reload tests exercise actual persisted changes.
  await page.goto(baseURL);
  await page.locator(".weekly-goal").first().waitFor();
  assert.match(await page.locator(".weekly-progress-copy").innerText(), /2\s*\/ 5/);
  assert.match(await page.locator(".weekly-goal").nth(1).innerText(), /Started Wed/);
  assert.match(await page.locator(".weekly-goal").nth(2).innerText(), /1 \/ 3/);
  assert.equal(await page.locator(".weekly-days li").count(), 7);
  await page.locator(".weekly-breakdown summary").click();
  assert.equal(await page.locator(".weekly-breakdown li").count(), 4);
  assert.match(await page.locator(".weekly-breakdown").innerText(), /Week 1 Foundation/);
  await page.locator(".weekly-breakdown summary").click();
  await assertFits(page);
  await screenshot(page, "weekly-iphone-dark.png");

  await page.getByRole("button", { name: "Previous week", exact: true }).click();
  assert.match(await page.locator("#weeklyProgrammeTitle").innerText(), /Week in review/);
  assert.match(await page.locator(".weekly-progress-copy").innerText(), /1\s*\/ 5/);
  await page.getByRole("button", { name: "Next week", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "Next week", exact: true }).isDisabled(), true);

  await page.getByRole("button", { name: "Open Maintenance B", exact: true }).click();
  await page.locator("#exerciseListView:not(.hidden)").waitFor();
  await page.locator("#bottomActionBtn").click();
  await page.locator("#workoutHistoryView:not(.hidden)").waitFor();
  await page.locator("#bottomBackBtn").click();
  assert.match(await page.locator(".weekly-progress-copy").innerText(), /3\s*\/ 5/);
  assert.equal(await page.locator(".weekly-goal.is-met").count(), 2);

  // Empty Finish Workout must not add a completed practice day.
  await page.getByRole("button", { name: "Open Pincha practice", exact: true }).click();
  await page.locator("#bottomActionBtn").click();
  await page.locator("#workoutHistoryView:not(.hidden)").waitFor();
  await page.locator("#bottomBackBtn").click();
  assert.match(await page.locator(".weekly-goal").nth(2).innerText(), /1 \/ 3/);

  await page.locator("[data-goal-workout]").selectOption("46");
  await page.getByRole("button", { name: "Open Pincha practice", exact: true }).click();
  await page.locator("#exerciseList .exercise-item").filter({ hasText: "Wrist Rocks" }).click();
  await page.locator("#exerciseDetailView:not(.hidden)").waitFor();
  await page.locator('#setsContainer input[id^="reps-"]').first().fill("30");
  await page.locator("#bottomActionBtn").click();
  await page.locator("#bottomBackBtn").click();
  await page.locator("#bottomBackBtn").click();
  assert.match(await page.locator(".weekly-goal").nth(2).innerText(), /Started Wed/);
  assert.match(await page.locator(".weekly-progress-copy").innerText(), /3\s*\/ 5/);
  await page.getByRole("button", { name: "Open Pincha practice", exact: true }).click();
  await page.locator("#bottomActionBtn").click();
  await page.locator("#workoutHistoryView:not(.hidden)").waitFor();
  await page.locator("#bottomBackBtn").click();
  assert.match(await page.locator(".weekly-progress-copy").innerText(), /4\s*\/ 5/);
  await page.clock.runFor(4500);
  await screenshot(page, "weekly-iphone-progress.png");

  await page.locator(".weekly-settings summary").click();
  const target = page.getByRole("spinbutton", { name: "Pincha practice days per week" });
  await target.fill("4");
  await target.press("Tab");
  assert.match(await page.locator(".weekly-progress-copy").innerText(), /4\s*\/ 6/);
  await target.fill("8");
  await target.press("Tab");
  assert.equal(await target.evaluate((input) => input.validity.valid), false);
  assert.equal(await page.evaluate(() =>
    JSON.parse(localStorage.getItem("workoutCollections"))
      .find((collection) => collection.id === 108).weeklyGoals[2].target), 4);
  await target.fill("0");
  await target.press("Tab");
  assert.match(await page.locator(".weekly-progress-copy").innerText(), /Weekly goals met/);
  await page.getByRole("spinbutton", { name: "Pincha practice days per week" }).fill("3");
  await page.getByRole("spinbutton", { name: "Pincha practice days per week" }).press("Tab");
  await page.locator(".weekly-settings summary").click();

  const persisted = await page.evaluate(() => ({ ...localStorage }));
  const reloadContext = await browser.newContext({ ...devices["iPhone 14 Pro"] });
  const reloaded = await reloadContext.newPage();
  await reloaded.clock.install({ time: new Date("2026-12-09T13:00:00Z") });
  await reloaded.addInitScript((saved) => {
    for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value);
  }, persisted);
  await reloaded.goto(baseURL);
  await reloaded.locator(".weekly-goal").first().waitFor();
  assert.match(await reloaded.locator(".weekly-progress-copy").innerText(), /4\s*\/ 5/);
  assert.equal(await reloaded.locator("[data-goal-workout]").inputValue(), "46");
  await reloadContext.close();

  await page.locator("#weeklyProgrammeSelect").selectOption("107");
  assert.equal(await page.locator(".weekly-goal").count(), 3);
  await page.locator("#weeklyProgrammeSelect").selectOption("108");
  await page.locator("#mobileThemeToggleBtn").click();
  await page.evaluate(() => scrollTo(0, 0));
  await assertFits(page);
  await screenshot(page, "weekly-iphone-light.png");
  for (const width of [375, 320]) {
    await page.setViewportSize({ width, height: 812 });
    await assertFits(page);
    await screenshot(page, `weekly-${width}.png`);
  }
  await page.setViewportSize({ width: 1280, height: 1000 });
  await screenshot(page, "weekly-desktop-light.png");
  await page.locator("#themeToggleBtn").click();
  await screenshot(page, "weekly-desktop-dark.png");
  await assertFits(page);
  assert.equal(await page.locator(".mobile-bottom-nav").isVisible(), false);
  assert.deepEqual(errors, [], "No browser runtime errors");
  await context.close();
  console.log(`${browserName}: Weekly programme browser checks passed: upgrade, counts, navigation, quick start,`);
  console.log("save/finish, empty finish, targets, persistence, programmes, themes and 4 viewport sizes.");
} finally {
  await browser.close();
}
