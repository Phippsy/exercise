import assert from "node:assert/strict";
import { readFileSync, mkdirSync } from "node:fs";
import { chromium, webkit, devices } from "playwright";

// Browser checks for the Report tab (insights.html#report): the figures, the
// picture, the printout and the phone layout. Needs a local server:
//   python3 -m http.server 5173
//   node scripts/report-smoke-test.mjs   (BROWSER=webkit for Safari's engine)

const baseURL = process.env.BASE_URL || "http://127.0.0.1:5173";
const browserName = process.env.BROWSER || "chromium";
assert.ok(["chromium", "webkit"].includes(browserName), "BROWSER must be chromium or webkit");
const screenshots = new URL(`../.screenshots/${browserName}/`, import.meta.url);
mkdirSync(screenshots, { recursive: true });

const NOW = new Date("2026-12-16T12:00:00Z");
const DAY = 86400000;
const day = (offset) => new Date(NOW.getTime() - offset * DAY).toISOString().slice(0, 10);

// Weekly for 20 weeks. Reps move by the amount given, over the last four weeks.
const LIFTS = [
  ["Dumbbell Chest Press", "Chest", 27.5, 0],
  ["Pull-Ups", "Back", 0, 3],
  ["Seated Cable Row", "Back", 60, 0],
  ["Romanian Deadlift", "Hamstrings", 70, -4],
  ["Leg Press", "Quads", 140, 4],
  ["Cable Pallof Press <b>half-kneeling</b>", "Core", 20, 0],
  ["Angled Cable Chest Fly (High-to-Low)", "Chest", 15, 0],
  ["Single Arm Pulldown - Kneeling", "Back", 45, 0],
  ["Lateral Raise", "Shoulders", 8, 0],
];
let id = 1;
const sessions = Array.from({ length: 20 }, (_, week) => 2 + week * 7).flatMap((offset) =>
  LIFTS.map(([exerciseName, muscleGroup, weight_kg, shift], i) => {
    const reps = 10 + (offset < 28 ? shift : 0);
    return {
      id: id++, workoutId: 900, workoutName: "Full body", muscleGroup,
      // Typed differently before the last month: still one exercise.
      exerciseName: exerciseName === "Pull-Ups" && offset >= 28 ? "Pull Ups" : exerciseName,
      date: `${day(offset)}T07:${10 + i}:00Z`,
      sets: [{ reps, weight_kg }, { reps: reps - 1, weight_kg }, { reps: reps - 1, weight_kg }],
    };
  }),
);
const scores = { energy: 7, recovery: 6, joints: 5, enjoyment: 8, motivation: 8 };
const maintenanceLog = {
  version: 1,
  settings: { baselineDate: day(100), strength: { pullup: "pull ups" }, updatedAt: "2026-12-01T00:00:00.000Z" },
  entries: [["restingHr", 25, 54], ["restingHr", 3, 51]].map(([metric, offset, value]) => ({
    id: `${metric}-${offset}`, metric, date: day(offset), value, updatedAt: "2026-12-01T00:00:00.000Z",
  })),
  checkins: [{ week: day(16), scores, updatedAt: "2026-12-01T00:00:00.000Z" }],
};
const FEED = [28, 25, 9, 4].map((offset) => ({ date: day(offset), kg: 70 + offset / 10 }));

const browser = await (browserName === "webkit" ? webkit : chromium).launch();
const errors = [];

async function open(contextOptions, extra = {}, init = null) {
  const context = await browser.newContext({ timezoneId: "Europe/London", locale: "en-GB", ...contextOptions });
  await context.route("https://accounts.google.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
  await context.route("**/data/weight.json", (route) => route.fulfill({ json: { unit: "kg", readings: FEED } }));
  if (init) await context.addInitScript(init);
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
  }, {
    workoutSessions: JSON.stringify(sessions), maintenanceLog: JSON.stringify(maintenanceLog),
    insightsPeriod: "30", ...extra,
  });
  await page.goto(`${baseURL}/insights.html#report`);
  await page.locator(".rp-kpi-label", { hasText: "Body weight" }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  return { context, page };
}

async function assertFits(page, label) {
  const result = await page.evaluate(() => {
    const right = document.querySelector(".rp-page").getBoundingClientRect().right;
    return {
      page: document.documentElement.scrollWidth > innerWidth,
      outside: [...document.querySelectorAll(".rp-page *, .rp-tools *, .ins-toolbar > *")]
        .filter((el) => el.getBoundingClientRect().width && el.getBoundingClientRect().right > Math.max(right, innerWidth - 14) + 0.5)
        .map((el) => el.className.baseVal ?? el.className),
      clipped: [...document.querySelectorAll(".ins-tabs a, .rp-cell, .rp-pill, .rp-kpi-value, .rp-list b, .rp-every summary, .rp-kpi-label, .rp-lift-side, .rp-mix small, .rp-verdict, .rp-actions button")]
        .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.textContent.trim()),
    };
  });
  assert.deepEqual(result, { page: false, outside: [], clipped: [] }, `${label} overflows`);
}

const shot = (page, name) =>
  page.screenshot({ path: new URL(name, screenshots).pathname, fullPage: true, animations: "disabled" });
const pdfPages = (pdf) => (pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) || []).length;

async function savePicture(page) {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator('[data-rp-action="image"]').click(),
  ]);
  return { name: download.suggestedFilename(), png: readFileSync(await download.path()) };
}

try {
  // ---- Page layout: figures against the fixture ----
  // This width makes the page on screen exactly as wide as the picture.
  const desk = await open({ viewport: { width: 746, height: 1000 }, deviceScaleFactor: 2 });
  let { page } = desk;
  const text = (selector) => page.locator(selector).innerText();
  assert.equal(await text("#rpDates"), "17 Nov to 16 Dec 2026");
  assert.match(await text(".rp-compare"), /30 days\s+Compared with 18 Oct to 16 Nov 2026/);
  // Inside: 2, 9, 16 and 23 days ago. Before: 30, 37, 44, 51 and 58.
  assert.match(await text(".rp-headline"), /^4 workouts, 0\.9 a week\.\s+Benchmark lifts: 2 up, 2 holding, 1 down \(Romanian Deadlift\)\./);
  const kpis = await page.locator(".rp-kpis .rp-kpi-value").allInnerTexts();
  assert.match(await text(".rp-kpis"), /^Workouts\s+4\s+was 5/);
  assert.deepEqual(kpis.slice(0, 3), ["4", "4", String(4 * LIFTS.length * 3)]);
  const benchmarks = await page.locator(".rp-benchmarks .rp-row").evaluateAll((rows) =>
    rows.map((row) => [row.querySelector(".rp-name").firstChild.data, row.querySelector(".rp-pill").textContent]));
  assert.deepEqual(benchmarks, [
    ["Dumbbell Chest Press", "Holding"], ["Pull-Ups", "Up"], ["Seated Cable Row", "Holding"],
    ["Romanian Deadlift", "Down"], ["Leg Press", "Up"],
  ]);
  assert.match(await page.locator(".rp-benchmarks .rp-row").nth(1).innerText(), /\+30%[\s\S]*\+30%/);
  assert.equal(await page.locator(".rp-lifts .rp-row").count(), 8);
  assert.equal(await page.locator(".rp-every .rp-row").count(), LIFTS.length);
  assert.match(await page.locator(".rp-every .rp-row", { hasText: "Seated Cable Row" }).innerText(), /4\s+12\s+112\s+9\.3\s+60 kg\s+6,720 kg/);
  assert.equal(await page.locator(".rp-page .rp-name b").count(), 0, "names are text, never markup");
  assert.match(await text(".rp-body"), /Body weight\s+70\.7 kg\s+from 72\.7, weekly avg/);
  assert.match(await text(".rp-body"), /51 bpm\s+from 54[\s\S]*6\.8\/10\s+lowest: joint comfort 5/);

  // ---- Note and body figures: shown on the page, and remembered ----
  assert.equal(await page.locator("#rpNote").isVisible(), false);
  await page.locator("#rpNoteInput").fill("Left shoulder is tight.\nWant to push <pull-ups>.");
  assert.match(await text("#rpNote"), /Left shoulder is tight\.\nWant to push <pull-ups>\./);
  await assertFits(page, "page layout");
  await shot(page, "report-page.png");

  // ---- The picture looks like the page ----
  const { name, png } = await savePicture(page);
  assert.equal(name, "training-report-2026-11-17-to-2026-12-16.png");
  const onScreen = await page.locator(".rp-page").screenshot({ animations: "disabled" });
  const compare = await page.evaluate(async ([a, b]) => {
    const load = async (data) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    };
    const [x, y] = [await load(a), await load(b)];
    const width = Math.min(x.width, y.width);
    const height = Math.min(x.height, y.height);
    let different = 0;
    // Averages over 8px blocks: text anti-aliasing varies, content must not.
    for (let top = 0; top + 8 <= height; top += 8) {
      for (let left = 0; left + 8 <= width; left += 8) {
        const sum = [0, 0, 0];
        for (let j = 0; j < 64; j += 1) {
          const at = (row, w) => 4 * ((top + (j >> 3)) * w + left + (j & 7)) + row;
          for (let c = 0; c < 3; c += 1) sum[c] += x.data[at(c, x.width)] - y.data[at(c, y.width)];
        }
        if (sum.some((s) => Math.abs(s) / 64 > 40)) different += 1;
      }
    }
    return { sizes: [x.width, x.height, y.width, y.height], share: different / ((width * height) / 64) };
  }, [png.toString("base64"), onScreen.toString("base64")]);
  const [w1, h1, w2, h2] = compare.sizes;
  assert.ok(w1 === 1436 && Math.abs(w1 - w2) <= 2 && Math.abs(h1 - h2) <= 2, `same size: ${compare.sizes}`);
  assert.ok(compare.share < 0.004, `picture differs from the page in ${(compare.share * 100).toFixed(2)}% of blocks`);

  // ---- One sheet of A4, in light colours, however long the note ----
  if (browserName === "chromium") {
    await page.locator("#rpNoteInput").fill("A long note. ".repeat(30));
    await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
    assert.equal(await page.evaluate(() => document.body.classList.contains("light-mode")), true);
    assert.equal(pdfPages(await page.pdf({ preferCSSPageSize: true, printBackground: true })), 2, "highlights, then every exercise");
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
    assert.equal(await page.evaluate(() => document.body.classList.contains("light-mode")), false, "the theme comes back");
  }

  await page.locator("#rpNoteInput").fill("Short note");
  await page.locator("#rpBody").uncheck();
  assert.equal(await page.locator(".rp-body").count(), 0);
  await page.reload();
  await page.locator(".rp-page").waitFor();
  assert.match(await text("#rpNote"), /Short note/);
  assert.equal(await page.locator("#rpBody").isChecked(), false);
  assert.equal(await page.locator(".rp-body").count(), 0, "the choice is remembered");

  // ---- Other periods, including one with nothing in it ----
  const show = async (from, to) => {
    await page.locator("#insDates summary").click();
    await page.locator('#insDatesForm [name="from"]').fill(from);
    await page.locator('#insDatesForm [name="to"]').fill(to);
    await page.locator("#insDatesForm button").click();
  };
  await show(day(50), day(40));
  assert.match(await text(".rp-headline"), /^1 workout in 11 days\./);
  assert.match(await page.locator(".rp-section h3", { hasText: "Sets per" }).innerText(), /Sets per day/);
  await show("2025-01-01", "2025-01-31");
  assert.match(await text(".ins-empty h2"), /Nothing logged from 1 Jan to 31 Jan 2025/);
  await desk.context.close();

  // ---- Phone: stacked, readable, and shared through the share sheet ----
  const phone = await open(
    { ...devices["iPhone 14 Pro"], viewport: { width: 393, height: 852 } },
    { insightsPeriod: "90" },
    () => {
      navigator.canShare = () => true;
      navigator.share = async ({ files }) => {
        const { width, height } = await createImageBitmap(files[0]);
        window.shared = { name: files[0].name, type: files[0].type, size: files[0].size, width, height };
      };
    },
  );
  page = phone.page;
  await assertFits(page, "iPhone report");
  await shot(page, "report-iphone.png");
  // Everything new is a comfortable tap, and the report starts on the first screen.
  const small = await page.locator(".ins-toolbar a, .ins-toolbar button, .ins-toolbar summary, .rp-tools button, .rp-tools textarea, .rp-check")
    .evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().height && el.getBoundingClientRect().height < 44).map((el) => el.textContent.trim()));
  assert.deepEqual(small, [], "tap targets are at least 44px high");
  assert.ok((await page.locator(".rp-page").boundingBox()).y < 630, "the report starts on the first screen");
  assert.equal(await page.locator(".rp-lifts .rp-cell").first().isVisible(), false);
  assert.match(await page.locator(".rp-benchmarks .rp-row").nth(1).innerText(), /^Pull-Ups\s+10 → 13 reps in a set[\s\S]*Up\s+\+30%$/);
  const sections = await page.locator(".rp-page .rp-section:visible h3").allInnerTexts();
  assert.deepEqual(sections.map((s) => s.replace(/per .*/, "")), ["Worth talking about", "Strength benchmarks", "New personal bests", "Sets ", "Training mix", "Body and recovery", "Most trained", "Every exercise"]);
  // The full list starts open, and a tap folds one movement away.
  assert.equal(await page.locator(".rp-every .rp-row:visible").count(), LIFTS.length);
  await page.locator(".rp-every summary", { hasText: "Legs" }).tap();
  assert.equal(await page.locator(".rp-every .rp-row:visible").count(), LIFTS.length - 2);
  assert.match(await page.locator(".rp-lifts .rp-row").first().innerText(), /13 sessions · 39 sets · 364 reps\s+15 kg × 10\s+9 to 10 a set/);
  assert.equal(await page.locator('[data-rp-action="image"]').innerText(), "Share picture");
  await page.locator('[data-rp-action="image"]').tap();
  await page.waitForFunction(() => window.shared);
  const shared = await page.evaluate(() => window.shared);
  assert.equal(shared.type, "image/png");
  assert.ok(shared.size > 50000);
  assert.equal(shared.width, 1080, "360px wide at 3x: a phone's width, readable without zooming");
  assert.ok(shared.height > 2 * shared.width);
  assert.equal(await page.locator(".rp-offscreen").count(), 0, "nothing left behind");
  // iOS draws nothing on a canvas over 16.7 million pixels.
  const long = await page.evaluate(() => {
    const el = document.createElement("div");
    el.style.cssText = "width:360px;height:9000px";
    document.body.append(el);
    const { width, height } = window.paintElement(el, 3);
    el.remove();
    return { width, height };
  });
  assert.ok(long.width * long.height <= 16.7e6 && long.height <= 16384, `canvas too big: ${JSON.stringify(long)}`);
  for (const width of [430, 375, 320]) {
    await page.setViewportSize({ width, height: 812 });
    await page.waitForTimeout(250);
    await assertFits(page, `${width}px report`);
  }
  await phone.context.close();

  const light = await open({ viewport: { width: 1280, height: 900 } }, { theme: "light" });
  await assertFits(light.page, "desktop report");
  await shot(light.page, "report-desktop-light.png");
  await light.context.close();

  assert.deepEqual(errors, [], "No browser runtime errors");
  console.log(`${browserName}: report checks passed: figures vs fixture, note, body figures, dates, picture vs page,`);
  console.log("printout, phone-width picture, share sheet, 320/375/393/430/718/1280px, light and dark.");
} finally {
  await browser.close();
}
