process.env.TZ = "Europe/London";

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const WD = require("../workout-data.js");
const BD = require("../benchmark-data.js");
const RD = require("../report-data.js");

const NOW = new Date("2026-12-16T12:00:00Z");
let nextId = 1;
const session = (day, exerciseName, sets, extra = {}) => ({
  id: nextId++, workoutId: 1, workoutName: "Upper", exerciseName, muscleGroup: "Chest",
  date: `${day}T08:00:00Z`, sets: sets.map(([reps, weight_kg]) => ({ reps, weight_kg })), ...extra,
});
const november = (ds) => WD.periodRange("custom:2026-11-01:2026-11-30", NOW, ds.firstTs);
const log = (settings = {}, extra = {}) => BD.normalizeLog({ settings, ...extra });
const PRESS = "Dumbbell Chest Press";
const press = (day, reps) => session(day, PRESS, [[8, 10], [reps, 30], [reps - 1, 30]]);
const epley = (reps) => Math.round(30 * (1 + reps / 30) * 10) / 10;

test("a benchmark compares the period with the sessions before it, and ignores later ones", () => {
  const sessions = [
    press("2026-10-05", 6), press("2026-10-12", 10), press("2026-10-19", 10), press("2026-10-26", 11),
    press("2026-11-02", 9), press("2026-11-09", 12), press("2026-11-16", 13), press("2026-11-23", 13),
    press("2026-12-07", 20),
  ];
  const ds = WD.build({ sessions });
  const [row] = RD.benchmarkRows(ds, log({ baselineDate: "2026-10-05" }), november(ds));
  assert.equal(row.name, PRESS);
  assert.equal(row.sessions, 4);
  // Middle of 10, 10, 11 reps going in; middle of 12, 13, 13 at the end.
  assert.deepEqual([row.from, row.now, row.fromInside], [epley(10), epley(13), false]);
  assert.ok(Math.abs(row.change - (43 - 40) / 40) < 1e-9);
  assert.equal(row.tone, "up");
  // Against the baseline date: 43 now, 36 then.
  assert.ok(Math.abs(row.sinceBaseline - (43 - 36) / 36) < 1e-9);
  // Baseline inside or after the period: nothing older to compare with.
  assert.equal(RD.benchmarkRows(ds, log({ baselineDate: "2026-11-10" }), november(ds))[0].sinceBaseline, null);
});

test("benchmarks with no history start from the period's first sessions; idle ones say so", () => {
  const fresh = WD.build({ sessions: ["02", "05", "09", "12", "16"].map((d, i) => press(`2026-11-${d}`, 10 + i)) });
  const [row] = RD.benchmarkRows(fresh, log(), november(fresh));
  assert.deepEqual([row.fromInside, row.from, row.now, row.tone], [true, epley(11), Math.round(43.5 * 10) / 10, "up"]);
  const two = WD.build({ sessions: [press("2026-11-02", 10), press("2026-11-09", 11)] });
  assert.deepEqual(RD.benchmarkRows(two, log(), november(two)).map((r) => [r.tone, r.change]), [["new", null]]);
  const idle = WD.build({ sessions: [press("2026-10-02", 10), press("2026-12-09", 11)] });
  const [untrained] = RD.benchmarkRows(idle, log(), november(idle));
  assert.deepEqual([untrained.tone, untrained.sessions, untrained.now], ["untrained", 0, null]);
  // Only logged after the period ended.
  const later = WD.build({ sessions: [press("2026-12-09", 11)] });
  const [unseen] = RD.benchmarkRows(later, log(), november(later));
  assert.deepEqual([unseen.tone, unseen.from], ["untrained", null]);
});

test("spelling variants of a name are one exercise, and an old saved choice still finds it", () => {
  const pulls = (day, name, reps) => session(day, name, [[reps, 0]], { muscleGroup: "Back" });
  const ds = WD.build({
    sessions: [
      pulls("2026-10-05", "Pull Ups", 8), pulls("2026-10-12", "Pull Ups", 8), pulls("2026-10-19", "pull-up", 8),
      pulls("2026-11-02", "Pull-Ups", 9), pulls("2026-11-09", "Pull\u2011Ups", 10), pulls("2026-11-16", "Pullups", 10),
      pulls("2026-11-17", "Scapular Pull-Ups", 12),
    ],
  });
  assert.deepEqual(Array.from(ds.exercises.keys()), ["pullup", "scapularpullup"]);
  const [row] = RD.benchmarkRows(ds, log({ strength: { pullup: "pull ups" } }), november(ds));
  assert.deepEqual([row.sessions, row.from, row.now, row.tone, row.insteadOf], [3, 8, 10, "up", null]);
});

test("a benchmark lift swapped for another of its kind is shown as that lift", () => {
  const pulls = (day, name, reps) => session(day, name, [[reps, 0]], { muscleGroup: "Back" });
  const ds = WD.build({
    sessions: [
      ...["05", "12", "19"].map((d) => pulls(`2026-10-${d}`, "Pull-Ups", 8)),
      ...["02", "09", "16", "23"].map((d) => pulls(`2026-11-${d}`, "Neutral Grip Pull-Ups", 11)),
      pulls("2026-11-17", "Scapular Pull-Ups", 12),
    ],
  });
  const [row] = RD.benchmarkRows(ds, log({ strength: { pullup: "pull-ups" } }), november(ds));
  assert.deepEqual([row.name, row.insteadOf, row.sessions, row.from], ["Neutral Grip Pull-Ups", "Pull-Ups", 4, 11]);
});

test("the full list has every exercise, with averages over the sets that had a weight", () => {
  const ds = WD.build({
    sessions: [
      session("2026-11-02", "Row", [[10, 40], [8, 50], [12, 0]]),
      ...Array.from({ length: 12 }, (_, i) => session("2026-11-03", `Move ${i}`, [[5, 0]])),
      session("2026-12-02", "Row", [[10, 99]]),
    ],
  });
  const data = RD.build(ds, null, november(ds));
  assert.deepEqual([data.lifts.length, data.allLifts.length], [8, 13]);
  const row = data.allLifts.find((r) => r.name === "Row");
  assert.deepEqual([row.sets, row.reps, row.repsAverage, row.volume, row.weightAverage], [3, 30, 10, 800, 44.4]);
  assert.equal(data.allLifts.find((r) => r.name === "Move 3").weightAverage, null);
});

test("lift rows carry the rep numbers for the period only", () => {
  const ds = WD.build({
    sessions: [
      session("2026-10-20", "Row", [[20, 100]]),
      session("2026-11-03", "Row", [[10, 40], [8, 50]]),
      session("2026-11-10", "Row", [[10, 45], [6, 50]]),
      session("2026-11-10", "Dips", [[9, 0], [12, 0]]),
    ],
  });
  const { rows, total } = RD.liftRows(ds, november(ds), 1);
  assert.equal(total, 2);
  const [row] = rows;
  assert.deepEqual(
    [row.name, row.sessions, row.sets, row.reps, row.repsLow, row.repsHigh, row.best],
    ["Row", 2, 4, 34, 6, 10, { weight: 50, reps: 8 }],
  );
  const dips = RD.liftRows(ds, november(ds)).rows[1];
  assert.deepEqual([dips.name, dips.reps, dips.best.reps, dips.change], ["Dips", 21, 12, null]);
});

test("trend averages two sessions at each end once there are four", () => {
  assert.equal(RD.trend([100]), null);
  assert.equal(RD.trend([100, 110]), 0.1);
  assert.equal(RD.trend([90, 110, 105, 115]), 0.1);
});

test("personal bests collapse to one row per exercise, from where it stood before", () => {
  const ds = WD.build({
    sessions: [
      session("2026-10-20", "Row", [[8, 40]]), session("2026-11-03", "Row", [[8, 45]]),
      session("2026-11-10", "Row", [[5, 50]]), session("2026-12-01", "Row", [[5, 60]]),
      session("2026-10-20", "Dips", [[10, 0]]), session("2026-11-10", "Dips", [[11, 0]]),
    ],
  });
  assert.deepEqual(
    RD.bestRows(ds, november(ds)).map((r) => [r.name, r.from, r.to, r.reps]),
    [["Row", 40, 50, 5], ["Dips", 10, 11, 11]],
  );
});

test("rep ranges count weighted sets and leave out bodyweight holds", () => {
  const ds = WD.build({
    sessions: [
      session("2026-11-03", "Row", [[5, 60], [6, 50], [12, 40], [13, 30]]),
      session("2026-11-03", "Hollow Hold", [[30, 0], [30, 0]]),
    ],
  });
  const ranges = RD.repRanges(ds, november(ds));
  assert.equal(ranges.total, 4);
  assert.deepEqual(ranges.rows.map((r) => r.sets), [1, 2, 1]);
});

test("body figures use readings inside the period only", () => {
  const ds = WD.build({ sessions: [press("2026-11-02", 10)] });
  const entry = (metric, date, value) => ({ id: `${metric}${date}`, metric, date, value });
  const scores = (energy, joints) => ({ energy, recovery: 7, joints, enjoyment: 7, motivation: 7 });
  const raw = {
    entries: [
      entry("restingHr", "2026-10-31", 60), entry("restingHr", "2026-11-01", 54),
      entry("restingHr", "2026-11-30", 51), entry("restingHr", "2026-12-01", 40),
      { ...entry("vo2max", "2026-11-10", 48), deleted: true },
    ],
    checkins: [{ week: "2026-11-09", scores: scores(7, 4) }, { week: "2026-12-07", scores: scores(1, 1) }],
  };
  const feed = [["2026-10-30", 90], ["2026-11-02", 74], ["2026-11-04", 73], ["2026-11-24", 72], ["2026-11-28", 71]]
    .map(([date, kg]) => ({ date, kg }));
  const { body } = RD.build(ds, raw, november(ds), feed);
  assert.deepEqual(body.map((f) => [f.key, f.from, f.to]), [
    ["bodyWeight", 73.5, 71.5], ["restingHr", 54, 51], ["checkin", null, 6.4],
  ]);
  assert.deepEqual(body[2].lowest, { label: "Joint comfort", score: 4 });
  // Under two weeks of weigh-ins there is no trend to claim.
  const [short] = RD.build(ds, raw, november(ds), feed.slice(0, 3)).body;
  assert.deepEqual([short.key, short.from, short.to], ["bodyWeight", null, 73.5]);
});

test("build picks a chart scale to suit the period and survives an empty one", () => {
  const ds = WD.build({ sessions: [press("2026-01-05", 10), press("2026-11-02", 10)] });
  const scale = (period) => RD.build(ds, null, WD.periodRange(period, NOW, ds.firstTs)).granularity;
  assert.deepEqual(["7", "90", "182", "365"].map(scale), ["day", "week", "week", "month"]);
  const empty = RD.build(WD.build({}), null, WD.periodRange("30", NOW, null));
  assert.deepEqual([empty.current.workouts, empty.lifts, empty.benchmarks, empty.previous], [0, [], [], null]);
});
