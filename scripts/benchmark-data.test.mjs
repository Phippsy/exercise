process.env.TZ = "Europe/London";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const WD = require("../workout-data.js");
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
  return BD.strengthBenchmark(ds.exercises.get(name.toLowerCase()), baselineDate);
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
  ].map(([name, sessions]) => ({ key: name.toLowerCase(), name, sessions, lastTs: 1 }));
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
  assert.deepEqual(raw.map((c) => [c.key, c.sessions]), [["pull-ups", 2]]);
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
    ["upperArm", 60, 36.0], ["upperArm", 30, 36.2], ["upperArm", 2, 35.2],
    ["restingHr", 40, 52], ["restingHr", 20, 55], ["restingHr", 3, 56],
    ["lsit", 35, 20], ["lsit", 5, 24],
    ["waist", 35, 84], ["waist", 5, 82],
  ]);
  const summary = (key, baseline = day(45)) =>
    BD.metricSummary(log, BD.METRIC_BY_KEY[key], baseline, NOW);

  // Baseline 36.0: 36.2 is fine, 35.2 is 2.2% down on one reading only.
  const arm = summary("upperArm");
  assert.deepEqual([arm.status, arm.baseline.value, arm.latest.value], ["dip", 36, 35.2]);
  assert.deepEqual(arm.points.map((p) => p.role), ["base", "after", "after"]);
  // A later baseline uses the last reading on or before it.
  assert.equal(summary("upperArm", day(10)).baseline.value, 36.2);

  // Resting heart rate: lower is better, and it is up on two readings running.
  const rhr = summary("restingHr");
  assert.deepEqual([rhr.status, Math.round(rhr.change * 1000)], ["down", 77]);
  assert.equal(summary("lsit").status, "up");
  // Waist has no good direction; photos have no value at all.
  assert.deepEqual([summary("waist").status, Math.round(summary("waist").change * 1000)], ["context", -24]);
  assert.equal(summary("photos").status, "none");

  // Due again once the cadence has passed since the last reading.
  assert.deepEqual([arm.due, arm.daysSince, summary("lsit").due, summary("restingHr").due], [false, 2, false, false]);
  const later = new Date(NOW.getTime() + 26 * 86400000);
  assert.equal(BD.metricSummary(log, BD.METRIC_BY_KEY.upperArm, day(45), later).due, true);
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

  // Thigh down on two measurements running outranks an otherwise steady picture.
  const thin = logWith([["midThigh", 30, 56], ["midThigh", 14, 54.5], ["midThigh", 2, 54.4]], baseline);
  assert.deepEqual(
    [verdictFor([[5, press(10)]], thin).level, verdictFor([[5, press(10)]], thin).muscleDown],
    ["review", ["Mid-thigh"]],
  );
  // Holding strength while mobility improves is the successful outcome.
  const mobile = logWith([["shoulderFlexion", 30, 150], ["shoulderFlexion", 2, 162]], baseline);
  const working = verdictFor([[5, press(10)]], mobile);
  assert.deepEqual([working.level, working.mobilityUp], ["working", ["Overhead shoulder flexion"]]);

  // Schedule: baseline 9 weeks ago, so the eight-week review is due this week.
  const log = logWith(
    [["bodyWeight", 2, 74], ["bodyWeight", 1, 74.2], ["bodyWeight", 1, 74.3], ["upperArm", 40, 36], ["waist", 3, 84], ["vo2max", 10, 48]],
    { settings: { baselineDate: day(58) } },
  );
  const due = BD.summarize(WD.build({}), log, NOW).due;
  assert.deepEqual(due.weighIns, { done: 2, target: 3 });
  assert.deepEqual(
    due.groups.map((g) => [g.key, g.state, g.due]),
    [["body", "due", ["upperArm"]], ["cardio", "ok", []], ["mobility", "new", []]],
  );
  assert.deepEqual([due.checkin, due.weeksIn, due.reviewDue, due.nextReview], [true, 9, true, day(58 - 112)]);
});

test("logs validate input, survive junk and merge across devices", () => {
  const log = BD.normalizeLog({ entries: [{ id: 1 }, null, "x"], checkins: [{ week: "2026-12-14" }], settings: 5 });
  assert.deepEqual([log.entries, log.checkins, log.settings.baselineDate], [[], [], null]);
  assert.match(BD.addEntry(log, { metric: "upperArm", date: day(0), value: "abc" }, NOW), /number/);
  assert.match(BD.addEntry(log, { metric: "upperArm", date: day(0), value: 360 }, NOW), /too high/);
  assert.match(BD.addEntry(log, { metric: "upperArm", date: day(-1), value: 36 }, NOW), /future/);
  assert.match(BD.updateSettings(log, { baselineDate: day(-1) }, NOW), /future/);
  assert.equal(BD.addEntry(log, { metric: "photos", date: day(0) }, NOW), null);
  assert.equal(BD.hasContent(log), true);

  // Same starting point on two devices, then each makes its own changes.
  const start = logWith([["upperArm", 30, 36], ["waist", 30, 84]]);
  const [arm, waist] = start.entries;
  const phone = BD.normalizeLog(start);
  const laptop = BD.normalizeLog(start);
  const t = (minutes) => new Date(NOW.getTime() + minutes * 60000);
  BD.removeEntry(phone, arm.id, t(1));
  BD.addEntry(phone, { metric: "lsit", date: day(0), value: 20 }, t(2));
  BD.updateSettings(phone, { baselineDate: day(7) }, t(3));
  BD.addEntry(laptop, { metric: "balance", date: day(0), value: 45 }, t(4));
  BD.updateSettings(laptop, { baselineDate: day(3), strength: { push: "bench" } }, t(5));
  BD.saveCheckin(laptop, day(0), { energy: 7, recovery: 7, joints: 7, enjoyment: 7, motivation: 7 }, t(6));

  for (const merged of [BD.mergeLogs(phone, laptop), BD.mergeLogs(laptop, phone)]) {
    assert.deepEqual(merged.entries.filter((e) => !e.deleted).map((e) => e.metric).sort(), ["balance", "lsit", "waist"]);
    assert.equal(merged.entries.find((e) => e.id === arm.id).deleted, true, "a removed reading stays removed");
    assert.deepEqual([merged.settings.baselineDate, merged.settings.strength.push, merged.checkins.length], [day(3), "bench", 1]);
    assert.equal(BD.metricSummary(merged, BD.METRIC_BY_KEY.upperArm, day(0), NOW).status, "none");
  }
  assert.deepEqual(BD.mergeLogs(null, start).entries.map((e) => e.id), [arm.id, waist.id]);
  // Readings for a metric this version doesn't know are kept, not dropped.
  assert.equal(BD.normalizeLog({ entries: [{ id: "z", metric: "futureMetric", date: day(0), value: 1 }] }).entries.length, 1);
});

test("smart-scale CSV exports become kg readings, one per morning", () => {
  const csv =
    "\uFEFFTime,Family Members,WEIGHT (lbs),BMI,BODY FAT %,MUSCLE MASS (lbs),MUSCLE MASS %,SKELETAL MUSCLE MASS (lbs)\r\n" +
    "2026-03-14 19:40:00,me,166.00,24.3,23.0,121.00,0.0,65.9\r\n" +
    "2026-03-14 06:17:25,me,164.46,24.3,23.0,120.37,0.0,65.9\r\n" +
    "2026-03-12 07:31:39,me,165.35,24.3,23.0,0,0.0,65.9\r\n" +
    "not a date,me,1,1,1,1,1,1\r\n";
  const readings = BD.parseScaleCsv(csv);
  assert.deepEqual(readings, [
    { metric: "bodyWeight", date: "2026-03-12", value: 75 },
    { metric: "bodyWeight", date: "2026-03-14", value: 74.6 },
    { metric: "muscleMass", date: "2026-03-14", value: 54.6 },
  ]);
  assert.deepEqual(BD.parseScaleCsv("Date,Weight (kg)\n2026-03-12,75.2\n"), [
    { metric: "bodyWeight", date: "2026-03-12", value: 75.2 },
  ]);
  assert.throws(() => BD.parseScaleCsv("a,b\n1,2\n"), /date and weight columns/);

  // A household scale exports everyone together: never blend two people.
  const shared =
    "Time,Family Members,WEIGHT (lbs)\n2026-03-14 06:00:00,alex,165.35\n2026-03-14 06:05:00,sam,132.28\n" +
    "2026-03-13 06:00:00,alex,165.35\n2026-03-12 06:05:00,sam,132.28\n2026-03-11 06:05:00,sam,132.28\n";
  assert.deepEqual(BD.scaleMembers(shared), [{ name: "sam", readings: 3 }, { name: "alex", readings: 2 }]);
  assert.throws(() => BD.parseScaleCsv(shared), (error) => error.members.length === 2 && /2 people/.test(error.message));
  assert.throws(() => BD.parseScaleCsv(shared, "someone else"), /2 people/);
  assert.deepEqual(BD.parseScaleCsv(shared, "alex"), [
    { metric: "bodyWeight", date: "2026-03-13", value: 75 },
    { metric: "bodyWeight", date: "2026-03-14", value: 75 },
  ]);
  assert.deepEqual(BD.scaleMembers("Date,Weight (kg)\n2026-03-12,75.2\n"), []);

  const log = logWith([["bodyWeight", 0, 74]]);
  assert.deepEqual(BD.importReadings(log, readings, NOW), { bodyWeight: 2, muscleMass: 1 });
  assert.deepEqual(BD.importReadings(log, readings, NOW), {}, "importing the same file twice adds nothing");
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
    },
  });
  for (const file of ["../benchmark-data.js", "../app.js"]) {
    vm.runInContext(readFileSync(new URL(file, import.meta.url), "utf8"), context);
  }
  const tracker = vm.runInContext("Object.create(WorkoutTracker.prototype)", context);
  Object.assign(tracker, {
    workouts: [], collections: [], exerciseLibrary: [], sessions: [], workoutHistory: [],
    activeSessionDrafts: {}, driveDeviceId: "phone", driveDeviceName: "iPhone",
  });
  const stored = () => JSON.parse(storage.get("maintenanceLog"));
  const live = () => stored().entries.filter((e) => !e.deleted).map((e) => e.metric).sort();

  const phone = logWith([["upperArm", 30, 36], ["waist", 30, 84]]);
  storage.set("maintenanceLog", JSON.stringify(phone));
  // The laptop started from the same data, removed the waist reading and added more.
  const laptop = BD.normalizeLog(phone);
  const later = new Date(NOW.getTime() + 60000);
  BD.removeEntry(laptop, phone.entries[1].id, later);
  BD.addEntry(laptop, { metric: "lsit", date: day(0), value: 20 }, later);
  BD.saveCheckin(laptop, day(0), { energy: 7, recovery: 7, joints: 7, enjoyment: 7, motivation: 7 }, later);

  assert.deepEqual(tracker._buildSyncPayload().data.maintenanceLog.entries.length, 2);
  const merged = tracker._mergePayload({ data: { maintenanceLog: laptop } });
  tracker._applySyncPayload(merged);
  assert.deepEqual(live(), ["lsit", "upperArm"]);
  assert.equal(stored().checkins.length, 1);

  // A Drive file or backup written before 1.32.0 has no log: keep this device's.
  tracker._applySyncPayload({ data: { workouts: [] } });
  assert.deepEqual(live(), ["lsit", "upperArm"]);
  assert.equal(tracker._mergePayload({ data: {} }).data.maintenanceLog.entries.length, 3);
  assert.equal(tracker._mergeMaintenanceLog(undefined), false);

  // Importing a backup merges rather than replaces.
  const backup = logWith([["balance", 3, 40]]);
  assert.equal(tracker._mergeMaintenanceLog(backup), true);
  assert.deepEqual(live(), ["balance", "lsit", "upperArm"]);
  assert.ok(storage.get("driveLastLocalChange"), "flagged for the next Drive push");

  // A benchmark exercise is recognised before it has ever been logged.
  storage.delete("maintenanceLog");
  assert.equal(tracker.isBenchmarkExercise("Leg Press"), true);
  assert.equal(tracker.isBenchmarkExercise("Cable Pallof Press"), false);
});
