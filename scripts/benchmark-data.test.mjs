process.env.TZ = "Europe/London";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const WD = require("../workout-data.js");
const NAMES = require("../exercise-names.js");
const BD = require("../benchmark-data.js");

const NOW = new Date("2026-12-16T12:00:00Z"); // a Wednesday
const day = (offset) => BD.dayKey(new Date(NOW.getTime() - offset * 86400000));

let nextId = 1;
// [daysAgo, [[reps, kg], ...], rir?]
const sessionsFor = (exerciseName, rows) =>
  rows.map(([offset, sets, rir]) => ({
    id: nextId++,
    workoutId: 1,
    workoutName: "Upper",
    exerciseName,
    muscleGroup: "Chest",
    date: `${day(offset)}T08:00:00Z`,
    sets: sets.map(([reps, weight_kg]) => ({ reps, weight_kg })),
    ...(rir == null ? {} : { rir }),
  }));
const benchmark = (rows, baselineDate, name = "Dumbbell Chest Press") => {
  const ds = WD.build({ sessions: sessionsFor(name, rows) });
  return BD.strengthBenchmark(ds.exercises.get(NAMES.key(name)), baselineDate);
};
const logWith = (entries, extra = {}) => {
  const log = BD.normalizeLog(extra);
  entries.forEach(([metric, offset, value]) =>
    assert.equal(BD.addEntry(log, { metric, date: day(offset), value }, NOW), null));
  return log;
};

test("benchmark slots pick the user's own exercises and avoid lookalikes", () => {
  const names = [
    ["Chest Press - Flat Bench (Dumbbells)", 10], ["Dumbbell Chest Press", 3],
    ["Cable Pallof Press", 9], ["Straddle Compression Drills", 4],
    ["Pull-Ups", 9], ["Scapular Pull-Ups", 12], ["Lat Pulldown or Assisted Pull-Up", 20],
    ["Seated Cable Row", 9], ["TRX Scap Row", 30], ["Close-Grip Cable Row", 7],
    ["Stiff-Leg Deadlift / RDL", 2], ["Single-Leg Romanian Deadlift", 8], ["Stiff-Leg Deadlift", 7],
    ["Leg Press", 10], ["Leg Press (quad bias)", 12], ["TRX Assisted Squat", 20],
  ].map(([name, sessions]) => ({ key: NAMES.key(name), name, sessions, lastTs: 1 }));
  const pick = (log) => BD.resolveStrength(log, names).map((s) => s.name);
  assert.deepEqual(pick(BD.normalizeLog()), [
    "Dumbbell Chest Press", "Pull-Ups", "Seated Cable Row", "Stiff-Leg Deadlift / RDL", "Leg Press",
  ]);
  // An explicit choice wins, "none" switches a slot off, a stale choice falls back.
  const chosen = BD.normalizeLog({
    settings: { strength: { push: "chest press - flat bench (dumbbells)", legs: "none", row: "gone" } },
  });
  assert.deepEqual(pick(chosen), [
    "Chest Press - Flat Bench (Dumbbells)", "Pull-Ups", "Seated Cable Row", "Stiff-Leg Deadlift / RDL", null,
  ]);
  // The tracker resolves from raw session records and must agree.
  const raw = BD.candidatesFromSessions(sessionsFor("Pull-Ups", [[3, [[8, 0]]], [1, [[9, 0]]]]));
  assert.deepEqual(raw.map((c) => [c.key, c.sessions]), [["pullup", 2]]);
});

test("a session is judged on its first working set, not its warm-ups", () => {
  const set = (reps, weight) => ({ reps, weight });
  assert.deepEqual(BD.firstWorkingSet([set(8, 14), set(8, 19), set(10, 27.5), set(9, 27.5)]), set(10, 27.5));
  assert.deepEqual(BD.firstWorkingSet([set(10, 25), set(8, 27.5)]), set(10, 25));
  assert.deepEqual(BD.firstWorkingSet([set(9, 0), set(7, 0)]), set(9, 0));
});

test("strength status follows the intervention rules", () => {
  const press = (reps) => [[reps, 27.5], [reps - 1, 27.5]];
  const history = [[30, press(10)], [23, press(11)], [16, press(10)]];
  const run = (...after) => benchmark(history.concat(after.map(([d, r]) => [d, press(r)])), day(14));
  const epley = (reps) => Math.round(27.5 * (1 + reps / 30) * 10) / 10;

  const fresh = run();
  assert.deepEqual([fresh.status, fresh.baseline, fresh.baselineSessions], ["baseline", epley(10), 3]);

  // Ordinary wobble either side of baseline.
  const stable = run([9, 10], [5, 9], [2, 10]);
  assert.deepEqual([stable.status, stable.lowStreak, stable.sessionsAfter], ["stable", 0, 3]);
  assert.equal(Math.round(stable.latestChange * 1000), 0);

  // 10 -> 8 reps at the same weight is a 5% drop in estimated max.
  const weak = run([9, 10], [5, 10], [2, 8]);
  assert.deepEqual([weak.status, weak.lowStreak], ["weak", 1]);
  const two = run([9, 10], [5, 8], [2, 8]);
  assert.deepEqual([two.status, two.lowStreak], ["weak", 2]);
  const down = run([9, 8], [5, 8], [2, 7]);
  assert.deepEqual([down.status, down.lowStreak], ["down", 3]);
  // One good session in between resets the count.
  assert.equal(run([12, 8], [9, 8], [5, 10], [2, 8]).status, "weak");
  assert.equal(run([9, 12], [5, 12], [2, 13]).status, "up");

  // With no session before the baseline date, the first three become the baseline.
  const late = benchmark(history, day(60));
  assert.deepEqual([late.status, late.baselineSessions, late.sessionsAfter], ["baseline", 3, 0]);
  assert.deepEqual(late.points.map((p) => p.role), ["base", "base", "base"]);
});

test("reps in reserve are used only when both sides of the comparison have them", () => {
  const set = [[10, 27.5]];
  const history = [[30, set], [23, set], [16, set]];
  const grind = [[9, 27.5]];
  // One rep fewer and nothing left in the tank: reads as noise without RIR.
  const some = benchmark(history.concat([[9, set, 2], [5, set, 2], [2, grind, 0]]), day(14));
  assert.deepEqual([some.basis, some.status, some.rirLogged], ["reps", "stable", 3]);

  // A fourth RIR session makes the first three the effort baseline: 12 reps
  // to failure then, 9 now.
  const enough = benchmark(history.concat([[12, set, 2], [9, set, 2], [5, set, 2], [2, grind, 0]]), day(14));
  assert.deepEqual([enough.basis, enough.status, enough.baselineSessions], ["rir", "weak", 3]);
  assert.equal(enough.baseline, Math.round(27.5 * (1 + 12 / 30) * 10) / 10);
  assert.deepEqual(enough.points.map((p) => p.role), ["base", "base", "base", "after"]);

  // Forgetting once changes nothing; stopping for two sessions falls back to
  // weight and reps rather than freezing on the last session that had RIR.
  const rirRun = history.concat([[12, set, 2], [9, set, 2], [5, set, 2], [3, grind, 0]]);
  assert.equal(benchmark(rirRun.concat([[1, set]]), day(14)).basis, "rir");
  const stopped = benchmark(rirRun.concat([[2, set], [1, set]]), day(14));
  assert.deepEqual([stopped.basis, stopped.status, stopped.rirLate], ["reps", "stable", false]);

  // RIR that starts months after the baseline can't re-base the comparison:
  // the drop from 10 to 8 reps since the baseline must still show.
  const weaker = [[8, 27.5]];
  const late = benchmark(
    [[120, set], [113, set], [106, set], [28, weaker, 2], [21, weaker, 2], [14, weaker, 2], [7, weaker, 2]],
    day(100),
  );
  assert.deepEqual([late.basis, late.rirLate, late.status, late.lowStreak], ["reps", true, "down", 4]);

  // Bodyweight moves compare reps (plus reserve) directly.
  const pulls = benchmark(
    [[20, [[8, 0]], 2], [16, [[8, 0]], 2], [12, [[9, 0]], 1], [8, [[8, 0]], 1], [4, [[7, 0]], 2], [1, [[8, 0]], 1]],
    day(10), "Pull-Ups",
  );
  assert.deepEqual([pulls.unit, pulls.basis, pulls.baseline, pulls.status], ["reps", "rir", 10, "down"]);
});

test("measurements compare against the baseline reading in the right direction", () => {
  const log = logWith([
    ["restingHr", 40, 52], ["restingHr", 20, 55], ["restingHr", 3, 56],
    ["vo2max", 60, 48], ["vo2max", 30, 48.4], ["vo2max", 2, 45.5],
  ]);
  const summary = (key, baseline = day(45)) =>
    BD.metricSummary(log, BD.METRIC_BY_KEY[key], baseline, NOW);

  // Resting heart rate: lower is better, and it is 5%+ up on two readings running.
  const rhr = summary("restingHr");
  assert.deepEqual([rhr.status, rhr.baseline.value, Math.round(rhr.change * 1000)], ["down", 52, 77]);
  assert.deepEqual(rhr.points.map((p) => p.role), ["base", "after", "after"]);
  // A later baseline uses the last reading on or before it: 55, then 56.
  const rebased = summary("restingHr", day(10));
  assert.deepEqual([rebased.baseline.value, rebased.status], [55, "steady"]);

  // VO2 max: higher is better. 48 -> 48.4 is noise; 45.5 is 5.2% down, once.
  assert.equal(summary("vo2max").status, "dip");
  const fitter = logWith([["vo2max", 60, 48], ["vo2max", 2, 50.5]]);
  assert.equal(BD.metricSummary(fitter, BD.METRIC_BY_KEY.vo2max, day(45), NOW).status, "up");
  assert.equal(BD.metricSummary(BD.normalizeLog(), BD.METRIC_BY_KEY.vo2max, day(45), NOW).status, "none");

  // Due again once the cadence has passed since the last reading.
  assert.deepEqual([rhr.due, rhr.daysSince, summary("vo2max").due], [false, 3, false]);
  const later = new Date(NOW.getTime() + 5 * 86400000);
  assert.equal(BD.metricSummary(log, BD.METRIC_BY_KEY.restingHr, day(45), later).due, true);
});

test("body weight is averaged per week before it is compared", () => {
  const log = logWith([
    ["bodyWeight", 16, 75.0], ["bodyWeight", 14, 74.0], ["bodyWeight", 12, 76.0],
    ["bodyWeight", 9, 74.4], ["bodyWeight", 7, 74.8],
    ["bodyWeight", 1, 74.0],
  ]);
  // The baseline date (a Tuesday) falls in the week of 7 Dec.
  const weight = BD.metricSummary(log, BD.METRIC_BY_KEY.bodyWeight, day(8), NOW);
  assert.deepEqual(
    weight.points.map((p) => [p.day, p.value, p.count, p.role]),
    [["2026-11-30", 75, 3, "before"], ["2026-12-07", 74.6, 2, "base"], ["2026-12-14", 74, 1, "after"]],
  );
  assert.equal(weight.status, "context");
});

test("check-ins overwrite within a week and show the wellbeing trend", () => {
  const log = BD.normalizeLog();
  const scores = (n, extra = {}) => ({ energy: n, recovery: n, joints: n, enjoyment: n, motivation: n, ...extra });
  assert.match(BD.saveCheckin(log, day(0), scores(11), NOW), /between 1 and 10/);
  [[21, 6], [14, 6], [7, 7]].forEach(([offset, n]) =>
    assert.equal(BD.saveCheckin(log, day(offset), scores(n), NOW), null));
  let summary = BD.checkinSummary(log, day(30), NOW);
  assert.deepEqual([summary.status, summary.change, summary.dueThisWeek], ["up", 1, true]);

  // Monday and Wednesday of this week are the same check-in.
  BD.saveCheckin(log, day(2), scores(7), NOW);
  BD.saveCheckin(log, day(0), scores(7, { energy: 8, joints: 9 }), NOW);
  summary = BD.checkinSummary(log, day(30), NOW);
  assert.equal(log.checkins.length, 4);
  assert.deepEqual([summary.dueThisWeek, summary.current.overall, summary.status], [false, 7.6, "up"]);
  assert.equal(Math.round(summary.change * 10), 13);
  assert.equal(
    BD.checkinText(summary.current.scores, "week of 14 Dec"),
    "Weekly physical wellbeing check-in (week of 14 Dec)\nGeneral energy: 8/10\nMuscular recovery: 7/10\n" +
      "Joint comfort: 9/10\nEnjoyment of exercise: 7/10\nMotivation to train: 7/10\nOverall wellbeing score: 7.6/10",
  );
});

test("summarize applies the verdict rules and works out what is due", () => {
  const press = (reps) => [[reps, 27.5]];
  const lifts = (after) => sessionsFor("Dumbbell Chest Press", [[40, press(10)], [33, press(10)], [26, press(10)], ...after]);
  const verdictFor = (after, log) =>
    BD.summarize(WD.build({ sessions: lifts(after) }), log, NOW).verdict;
  const baseline = { settings: { baselineDate: day(21) } };

  assert.equal(BD.summarize(WD.build({}), null, NOW).verdict.level, "collecting");
  assert.equal(verdictFor([], baseline).level, "collecting");
  const steady = verdictFor([[12, press(10)], [5, press(8)]], baseline);
  assert.deepEqual([steady.level, steady.weak, steady.tracked, steady.assigned], ["steady", ["Dumbbell Chest Press"], 1, 1]);
  const slipping = verdictFor([[15, press(8)], [10, press(8)], [5, press(8)]], baseline);
  assert.deepEqual([slipping.level, slipping.down], ["investigate", ["Dumbbell Chest Press"]]);

  // Holding strength while the check-in scores improve is the successful outcome.
  const scores = (n) => ({ energy: n, recovery: n, joints: n, enjoyment: n, motivation: n });
  const better = BD.normalizeLog(baseline);
  [[21, 6], [14, 6], [7, 8]].forEach(([offset, n]) => BD.saveCheckin(better, day(offset), scores(n), NOW));
  const working = verdictFor([[5, press(10)]], better);
  assert.deepEqual([working.level, working.wellbeing], ["working", "up"]);
  // Better scores don't outrank slipping strength.
  assert.equal(verdictFor([[15, press(8)], [10, press(8)], [5, press(8)]], better).level, "investigate");

  // Schedule: baseline 9 weeks ago, so the eight-week review is due this week.
  const log = logWith(
    [["restingHr", 9, 52], ["bodyWeight", 30, 75.5], ["bodyWeight", 20, 75]],
    { settings: { baselineDate: day(58) } },
  );
  const feed = [{ date: day(20), kg: 74.9 }, { date: day(2), kg: 74 }, { date: day(1), kg: 74.2 }, { date: "junk", kg: 1 }];
  const view = BD.summarize(WD.build({}), log, NOW, feed);
  // The scale feed is the body weight; a typed-in reading survives only on a day the feed lacks.
  assert.deepEqual(
    view.metrics.bodyWeight.entries.map((e) => [e.date, e.value, Boolean(e.feed)]),
    [[day(30), 75.5, false], [day(20), 74.9, true], [day(2), 74, true], [day(1), 74.2, true]],
  );
  assert.deepEqual(view.due.weighIns, { done: 2, target: 3 });
  // Only typed-in measurements can be due: resting HR weekly, VO2 max not started.
  assert.deepEqual(view.due.groups.map((g) => [g.key, g.state, g.due]), [["cardio", "due", ["restingHr"]]]);
  assert.deepEqual(
    [view.due.checkin, view.due.weeksIn, view.due.reviewDue, view.due.nextReview],
    [true, 9, true, day(58 - 112)],
  );
  assert.equal(BD.summarize(WD.build({}), log, NOW).metrics.bodyWeight.entries.length, 2, "no feed: the log is used as it is");
  assert.equal(log.entries.length, 3, "the stored log is never changed by the feed");
});

test("logs validate input, survive junk and merge across devices", () => {
  const log = BD.normalizeLog({ entries: [{ id: 1 }, null, "x"], checkins: [{ week: "2026-12-14" }], settings: 5 });
  assert.deepEqual([log.entries, log.checkins, log.settings.baselineDate], [[], [], null]);
  assert.match(BD.addEntry(log, { metric: "restingHr", date: day(0), value: "abc" }, NOW), /number/);
  assert.match(BD.addEntry(log, { metric: "restingHr", date: day(0), value: 400 }, NOW), /too high/);
  assert.match(BD.addEntry(log, { metric: "restingHr", date: day(-1), value: 50 }, NOW), /future/);
  assert.match(BD.addEntry(log, { metric: "upperArm", date: day(0), value: 36 }, NOW), /Unknown/);
  assert.match(BD.updateSettings(log, { baselineDate: day(-1) }, NOW), /future/);
  assert.equal(BD.hasContent(log), false);

  // Same starting point on two devices, then each makes its own changes.
  const start = logWith([["restingHr", 30, 52], ["vo2max", 30, 48]]);
  const [rhr, vo2] = start.entries;
  const phone = BD.normalizeLog(start);
  const laptop = BD.normalizeLog(start);
  const t = (minutes) => new Date(NOW.getTime() + minutes * 60000);
  BD.removeEntry(phone, rhr.id, t(1));
  BD.addEntry(phone, { metric: "vo2max", date: day(0), value: 49 }, t(2));
  BD.updateSettings(phone, { baselineDate: day(7) }, t(3));
  BD.addEntry(laptop, { metric: "restingHr", date: day(0), value: 51 }, t(4));
  BD.updateSettings(laptop, { baselineDate: day(3), strength: { push: "bench" } }, t(5));
  BD.saveCheckin(laptop, day(0), { energy: 7, recovery: 7, joints: 7, enjoyment: 7, motivation: 7 }, t(6));

  for (const merged of [BD.mergeLogs(phone, laptop), BD.mergeLogs(laptop, phone)]) {
    assert.deepEqual(
      merged.entries.filter((e) => !e.deleted).map((e) => [e.metric, e.value]).sort(),
      [["restingHr", 51], ["vo2max", 48], ["vo2max", 49]],
    );
    assert.equal(merged.entries.find((e) => e.id === rhr.id).deleted, true, "a removed reading stays removed");
    assert.deepEqual([merged.settings.baselineDate, merged.settings.strength.push, merged.checkins.length], [day(3), "bench", 1]);
  }
  assert.deepEqual(BD.mergeLogs(null, start).entries.map((e) => e.id), [rhr.id, vo2.id]);
  // Readings for a measurement this version doesn't show (arm, thigh and so
  // on from 1.32.0) are kept in the log, not dropped.
  assert.equal(BD.normalizeLog({ entries: [{ id: "z", metric: "upperArm", date: day(0), value: 36 }] }).entries.length, 1);
});

test("smart-scale rows become one kg reading per morning, for one person", () => {
  const header = ["Time", "Family Members", "WEIGHT (lbs)", "BMI", "BODY FAT %"];
  // A real date cell arrives from the Sheets API as a serial number.
  const serial = (Date.UTC(2026, 2, 15) - Date.UTC(1899, 11, 30)) / 86400000 + 0.27;
  const rows = [
    header,
    ["2026-03-14 19:40:00", "me", "166.00", "24.3", "23"],
    ["2026-03-14 06:17:25", "me", "164.46", "24.3", "23"],
    ["2026-03-12 07:31:39", "me", 165.35],
    [serial, "me", 165.35],
    ["not a date", "me", "165"],
    ["2026-03-10 07:00:00", "me"],
    ["2026-03-09 07:00:00", "me", "16.5"],
    [],
  ];
  assert.deepEqual(BD.parseScaleRows(rows), {
    readings: [
      { date: "2026-03-12", kg: 75 },
      { date: "2026-03-14", kg: 74.6 },
      { date: "2026-03-15", kg: 75 },
    ],
    skipped: 3,
  });
  assert.deepEqual(BD.parseScaleRows([["Date", "Weight (kg)"], ["2026-03-12", 75.2]]), {
    readings: [{ date: "2026-03-12", kg: 75.2 }],
    skipped: 0,
  });
  assert.throws(() => BD.parseScaleRows([["a", "b"], [1, 2]]), /date and weight columns/);
  assert.throws(() => BD.parseScaleRows([header]), /no readings/);
  assert.deepEqual(BD.parseCsv('\uFEFFTime,"WEIGHT, lbs"\r\n2026-03-12,"1,5"\r\n\r\n'), [["Time", "WEIGHT, lbs"], ["2026-03-12", "1,5"]]);

  // A household scale records everyone together: never blend two people.
  const shared = [
    ["Time", "Family Members", "WEIGHT (lbs)"],
    ["2026-03-14 06:00:00", "alex", 165.35], ["2026-03-14 06:05:00", "sam", 132.28],
    ["2026-03-13 06:00:00", "alex", 165.35], ["2026-03-12 06:05:00", "sam", 132.28],
    ["2026-03-11 06:05:00", "sam", 132.28],
  ];
  assert.deepEqual(BD.scaleMembers(shared), [{ name: "sam", readings: 3 }, { name: "alex", readings: 2 }]);
  assert.throws(() => BD.parseScaleRows(shared), (error) => error.members.length === 2 && /2 people/.test(error.message));
  assert.throws(() => BD.parseScaleRows(shared, "someone else"), /2 people/);
  assert.deepEqual(BD.parseScaleRows(shared, "alex").readings, [
    { date: "2026-03-13", kg: 75 },
    { date: "2026-03-14", kg: 75 },
  ]);
  assert.deepEqual(BD.scaleMembers([["Date", "Weight (kg)"], ["2026-03-12", 75.2]]), []);
});

test("the workout connector carries reps in reserve and the benchmark log", () => {
  const sessions = sessionsFor("Pull-Ups", [[3, [[8, 0]], 2], [2, [[8, 0]], "x"], [1, [[8, 0]], 0]]);
  assert.deepEqual(WD.build({ sessions }).sessions.map((s) => s.rir), [2, null, 0]);
  const maintenanceLog = { entries: [], checkins: [] };
  assert.equal(WD.parsePayload({ version: 1, data: { workoutSessions: sessions, maintenanceLog } }).maintenanceLog, maintenanceLog);
  assert.equal(WD.parsePayload({ exportType: "full", sessions, maintenanceLog }).maintenanceLog, maintenanceLog);
  assert.equal(WD.parsePayload({ exportType: "full", sessions }).maintenanceLog, null);
});

test("the tracker carries the benchmark log through Drive merge, pull and backup import", () => {
  // The real tracker code, loaded the way scripts/pincha-program.test.mjs does.
  const storage = new Map();
  const context = vm.createContext({
    console,
    document: { addEventListener() {}, createElement: () => ({}), head: { appendChild() {} }, getElementById: () => null },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
  });
  for (const file of ["../exercise-names.js", "../benchmark-data.js", "../app.js"]) {
    vm.runInContext(readFileSync(new URL(file, import.meta.url), "utf8"), context);
  }
  const tracker = vm.runInContext("Object.create(WorkoutTracker.prototype)", context);
  Object.assign(tracker, {
    workouts: [], collections: [], exerciseLibrary: [], sessions: [], workoutHistory: [],
    activeSessionDrafts: {}, driveDeviceId: "phone", driveDeviceName: "iPhone",
  });
  const stored = () => JSON.parse(storage.get("maintenanceLog"));
  const live = () => stored().entries.filter((e) => !e.deleted).map((e) => e.metric).sort();

  const phone = logWith([["restingHr", 30, 52], ["vo2max", 30, 48]]);
  storage.set("maintenanceLog", JSON.stringify(phone));
  // The laptop started from the same data, removed the VO2 max reading and added more.
  const laptop = BD.normalizeLog(phone);
  const later = new Date(NOW.getTime() + 60000);
  BD.removeEntry(laptop, phone.entries[1].id, later);
  BD.addEntry(laptop, { metric: "bodyWeight", date: day(0), value: 74 }, later);
  BD.saveCheckin(laptop, day(0), { energy: 7, recovery: 7, joints: 7, enjoyment: 7, motivation: 7 }, later);

  assert.deepEqual(tracker._buildSyncPayload().data.maintenanceLog.entries.length, 2);
  const merged = tracker._mergePayload({ data: { maintenanceLog: laptop } });
  tracker._applySyncPayload(merged);
  assert.deepEqual(live(), ["bodyWeight", "restingHr"]);
  assert.equal(stored().checkins.length, 1);

  // A Drive file or backup written before 1.32.0 has no log: keep this device's.
  tracker._applySyncPayload({ data: { workouts: [] } });
  assert.deepEqual(live(), ["bodyWeight", "restingHr"]);
  assert.equal(tracker._mergePayload({ data: {} }).data.maintenanceLog.entries.length, 3);
  assert.equal(tracker._mergeMaintenanceLog(undefined), false);

  // Importing a backup merges rather than replaces.
  const backup = logWith([["vo2max", 3, 47]]);
  assert.equal(tracker._mergeMaintenanceLog(backup), true);
  assert.deepEqual(live(), ["bodyWeight", "restingHr", "vo2max"]);
  assert.ok(storage.get("driveLastLocalChange"), "flagged for the next Drive push");

  // A benchmark exercise is recognised before it has ever been logged.
  storage.delete("maintenanceLog");
  assert.equal(tracker.isBenchmarkExercise("Leg Press"), true);
  assert.equal(tracker.isBenchmarkExercise("Cable Pallof Press"), false);
});
