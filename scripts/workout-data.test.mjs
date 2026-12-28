process.env.TZ = "Europe/London";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const WD = createRequire(import.meta.url)("../workout-data.js");
const readExport = (name) =>
  JSON.parse(readFileSync(new URL(`../exports/${name}`, import.meta.url), "utf8"));

let nextId = 1;
const session = (date, exerciseName, sets, extra = {}) => ({
  id: nextId++,
  workoutId: 1,
  workoutName: "Upper",
  exerciseName,
  muscleGroup: "Back",
  date,
  sets: sets.map(([reps, weight_kg]) => ({ reps, weight_kg })),
  ...extra,
});

test("parsePayload reads the Drive sync file, full backups and session exports", () => {
  const sessions = [session("2026-03-02T12:00:00Z", "Row", [[10, 40]])];
  const drive = WD.parsePayload({
    version: 1,
    deviceName: "iPhone",
    data: { workoutSessions: sessions, workoutHistory: [{ id: 9 }], workouts: [{ id: 1 }] },
  });
  assert.equal(drive.sessions.length, 1);
  assert.equal(drive.history.length, 1);
  assert.equal(drive.meta.deviceName, "iPhone");

  const backup = WD.parsePayload({ exportType: "full", sessions, workouts: [{ id: 1 }] });
  assert.deepEqual([backup.sessions.length, backup.workouts.length, backup.history.length], [1, 1, 0]);

  const exported = readExport("workout-session-1-push-arms-back-2026-01-26.json");
  const raw = WD.parsePayload(exported);
  assert.equal(raw.history.length, 1);
  const ds = WD.build(raw);
  assert.equal(ds.workoutDays.length, 1);
  assert.equal(ds.workoutDays[0].finished, true);
  // The connector's totals must agree with what the tracker itself recorded.
  assert.equal(ds.workoutDays[0].setCount, exported.workoutSummary.totalSets);
  assert.equal(ds.workoutDays[0].volume, exported.workoutSummary.totalVolume);

  assert.throws(() => WD.parsePayload({ hello: "world" }), /doesn't look like/);
});

test("build cleans sets, de-duplicates sessions and derives per-session stats", () => {
  const row = session("2026-03-02T12:00:00Z", "Row", [[10, 40], [8, 50], ["x", 50], [0, 60], [25, 20]]);
  const ds = WD.build({ sessions: [row, { ...row }, { ...row, date: "nope", id: 99 }] });
  assert.equal(ds.sessions.length, 1);
  const [s] = ds.sessions;
  assert.equal(s.setCount, 3);
  assert.equal(s.volume, 10 * 40 + 8 * 50 + 25 * 20);
  assert.deepEqual(s.topSet, { reps: 8, weight: 50 });
  // Best estimate comes from 8x50; the 25-rep set is too long to estimate from.
  assert.equal(s.e1rm, Math.round(50 * (1 + 8 / 30) * 10) / 10);
  assert.equal(s.day, "2026-03-02");
  assert.equal(s.week, "2026-03-02");
});

test("muscle groups collapse to one primary muscle and a movement region", () => {
  const cases = {
    "Quads/Glutes": ["Quads", "legs"],
    "Shoulders (Rear Delt)": ["Shoulders", "push"],
    "Biceps · Triceps · Back": ["Biceps", "pull"],
    "Serratus Anterior": ["Serratus Anterior", "push"],
    "Hip Flexors": ["Hip Flexors", "legs"],
    "Lower Back": ["Lower Back", "core"],
    "Full Body": ["Full Body", "other"],
    "": ["Other", "other"],
  };
  for (const [raw, [muscle, region]] of Object.entries(cases)) {
    assert.equal(WD.canonicalMuscle(raw), muscle);
    assert.equal(WD.regionOf(muscle), region, raw);
  }
});

test("PRs are recomputed from history and the first session is only a baseline", () => {
  const ds = WD.build({
    sessions: [
      session("2026-03-02T12:00:00Z", "Row", [[10, 40]]),
      session("2026-03-09T12:00:00Z", "Row", [[10, 40]]),
      session("2026-03-16T12:00:00Z", "Row", [[10, 45]], { pr: { weight: false } }),
      session("2026-03-02T12:00:00Z", "Pull Ups", [[6, 0]]),
      session("2026-03-09T12:00:00Z", "Pull Ups", [[8, 0], [5, 0]]),
    ],
  });
  const prTypes = (name) =>
    ds.exercises.get(name).sessions.map((s) => s.prs.map((p) => p.type));
  assert.deepEqual(prTypes("row"), [[], [], ["weight", "e1rm", "volume"]]);
  assert.deepEqual(prTypes("pull ups"), [[], ["reps"]]);
  assert.equal(ds.exercises.get("pull ups").weighted, false);
  assert.equal(WD.summarize(ds, 0, Date.now()).prs, 2);
});

test("workout days merge sessions with history, including summary-only entries", () => {
  const ds = WD.build({
    workouts: [{ id: 1, name: "Upper (renamed)", exercises: [] }],
    sessions: [
      session("2026-03-02T09:00:00Z", "Row", [[10, 40]]),
      session("2026-03-02T09:10:00Z", "Curl", [[10, 10], [10, 10]]),
      session("2026-03-03T09:00:00Z", "Row", [[10, 40]]),
    ],
    history: [
      { id: 1, workoutId: 1, date: "2026-03-02T10:00:00Z", totalSets: 3 },
      // Finished, but its set logs were deleted later.
      {
        id: 2, workoutId: 2, workoutName: "Legs", date: "2026-03-04T10:00:00Z", totalSets: 4,
        totalVolume: 800,
        exercises: [{ name: "Squat", muscleGroup: "Quads/Glutes", sets: 4, reps: 20, volume: 800 }],
      },
      // An empty "Finish Workout" is not training.
      { id: 3, workoutId: 3, date: "2026-03-05T10:00:00Z", totalSets: 0, exercises: [] },
    ],
  });
  assert.deepEqual(
    ds.workoutDays.map((d) => [d.day, d.workoutName, d.setCount, d.finished, d.summaryOnly]),
    [
      ["2026-03-02", "Upper (renamed)", 3, true, false],
      ["2026-03-03", "Upper (renamed)", 1, false, false],
      ["2026-03-04", "Legs", 4, true, true],
    ],
  );
  const totals = WD.summarize(ds, 0, Date.now());
  assert.deepEqual([totals.workouts, totals.trainingDays, totals.sets, totals.volume], [3, 3, 8, 1800]);
  assert.equal(WD.muscles(ds, 0, Date.now()).find((m) => m.muscle === "Quads").region, "legs");
});

const at = (iso) => new Date(iso).getTime();
// [first day, last day, days, prior first day, prior last day]
const span = (period, now, firstTs = at("2020-01-01T09:00:00Z")) => {
  const r = WD.periodRange(period, new Date(now), firstTs);
  return [r.start, r.end, r.days, r.prev && r.prev.start, r.prev && r.prev.end].map((v) =>
    v instanceof Date ? WD.dayKey(v) : v);
};

test("periodRange counts whole days back from today and compares like for like", () => {
  const now = "2026-03-18T15:00:00Z";
  assert.deepEqual(span("30", now), ["2026-02-17", "2026-03-18", 30, "2026-01-18", "2026-02-16"]);
  const range = WD.periodRange("30", new Date(now), at("2020-01-01T09:00:00Z"));
  assert.equal(range.running, true);
  // Today is only part over, so the prior window stops at the same time of day.
  assert.equal(range.prev.end.toISOString(), "2026-02-16T15:00:00.000Z");
  assert.equal(range.start.toISOString(), "2026-02-17T00:00:00.000Z");
  assert.deepEqual(span("all", now, at("2026-03-05T08:00:00Z")), ["2026-03-05", "2026-03-18", 14, null, null]);
  // Across the clocks going forward on 29 March: still whole local days.
  assert.deepEqual(span("7", "2026-04-01T09:00:00Z"), ["2026-03-26", "2026-04-01", 7, "2026-03-19", "2026-03-25"]);
});

test("periodRange calendar presets use whole months and years", () => {
  assert.deepEqual(span("last-month", "2026-03-18T15:00:00Z"), ["2026-02-01", "2026-02-28", 28, "2026-01-01", "2026-01-31"]);
  assert.deepEqual(span("last-month", "2026-01-05T15:00:00Z"), ["2025-12-01", "2025-12-31", 31, "2025-11-01", "2025-11-30"]);
  assert.deepEqual(span("last-3-months", "2026-03-18T15:00:00Z"), ["2025-12-01", "2026-02-28", 90, "2025-09-01", "2025-11-30"]);
  // 31 March has no counterpart in February: compare with all of February.
  assert.deepEqual(span("month", "2026-03-31T15:00:00Z"), ["2026-03-01", "2026-03-31", 31, "2026-02-01", "2026-02-28"]);
  assert.deepEqual(span("year", "2026-03-18T15:00:00Z"), ["2026-01-01", "2026-03-18", 77, "2025-01-01", "2025-03-18"]);
  assert.deepEqual(span("last-year", "2026-03-18T15:00:00Z"), ["2025-01-01", "2025-12-31", 365, "2024-01-01", "2024-12-31"]);
});

test("periodRange takes any two dates, both included, and never runs past now", () => {
  const now = "2026-03-18T15:00:00Z";
  assert.deepEqual(span("custom:2026-02-10:2026-02-19", now), ["2026-02-10", "2026-02-19", 10, "2026-01-31", "2026-02-09"]);
  assert.deepEqual(span("custom:2026-02-10:2026-02-10", now), ["2026-02-10", "2026-02-10", 1, "2026-02-09", "2026-02-09"]);
  assert.deepEqual(span("custom:2026-03-10:2026-12-31", now).slice(0, 3), ["2026-03-10", "2026-03-18", 9]);
  const custom = WD.periodRange("custom:2026-02-10:2026-02-19", new Date(now), 0);
  assert.deepEqual([custom.running, custom.end.toISOString()], [false, "2026-02-19T23:59:59.999Z"]);
  for (const bad of ["custom:2026-02-19:2026-02-10", "custom:2026-02-31:2026-03-10", "custom:x", "12", "", null]) {
    assert.equal(WD.isPeriod(bad), false, String(bad));
  }
  assert.ok(WD.isPeriod("custom:2026-02-10:2026-02-10") && WD.PERIOD_IDS.every(WD.isPeriod));
});

test("periodRange drops a comparison that logging does not cover", () => {
  const now = new Date("2026-03-18T15:00:00Z");
  const prior = (first) => {
    return Boolean(WD.periodRange("30", now, at(first)).prev);
  };
  assert.equal(prior("2026-01-18T09:00:00Z"), true);
  assert.equal(prior("2026-01-20T09:00:00Z"), true);
  assert.equal(prior("2026-02-01T09:00:00Z"), false);
  assert.equal(prior("2026-02-17T09:00:00Z"), false);
});

test("timeline keeps empty weeks, splits by region and flags part weeks", () => {
  const ds = WD.build({
    sessions: [
      session("2026-03-02T12:00:00Z", "Row", [[10, 40], [10, 40]]),
      session("2026-03-02T12:10:00Z", "Bench", [[5, 60]], { muscleGroup: "Chest" }),
      session("2026-03-17T12:00:00Z", "Row", [[10, 40]]),
    ],
  });
  const now = new Date("2026-03-18T15:00:00Z");
  const range = WD.periodRange("custom:2026-03-02:2026-03-18", now, ds.firstTs);
  const weeks = WD.timeline(ds, range.start, range.end);
  assert.deepEqual(weeks.map((w) => [w.key, w.sets, w.workouts, w.partial]), [
    ["2026-03-02", 3, 1, false],
    ["2026-03-09", 0, 0, false],
    ["2026-03-16", 1, 1, true],
  ]);
  assert.deepEqual(weeks[0].regions.pull, { sets: 2, volume: 800 });
  assert.deepEqual(weeks[0].regions.push, { sets: 1, volume: 300 });
  const months = WD.timeline(ds, new Date("2026-01-15T00:00:00Z"), now, "month");
  assert.deepEqual(months.map((m) => [m.key, m.sets]), [
    ["2026-01-01", 0], ["2026-02-01", 0], ["2026-03-01", 4],
  ]);
  assert.deepEqual(months.map((m) => m.partial), [true, false, true]);
  // A whole month that has ended is not "part of the month".
  const feb = WD.periodRange("custom:2026-02-01:2026-02-28", now, ds.firstTs);
  assert.deepEqual(WD.timeline(ds, feb.start, feb.end, "month").map((m) => m.partial), [false]);
  const days = WD.timeline(ds, new Date("2026-03-01T00:00:00Z"), new Date("2026-03-03T09:00:00Z"), "day");
  assert.deepEqual(days.map((d) => [d.key, d.sets]), [["2026-03-01", 0], ["2026-03-02", 3], ["2026-03-03", 0]]);
});

test("weekStreak ignores a week that has only just started", () => {
  const ds = WD.build({
    sessions: ["2026-02-02", "2026-02-09", "2026-02-16", "2026-03-02", "2026-03-10"].map(
      (day) => session(`${day}T12:00:00Z`, "Row", [[10, 40]]),
    ),
  });
  assert.deepEqual(WD.weekStreak(ds, new Date("2026-03-16T08:00:00Z")), { current: 2, best: 3 });
  assert.deepEqual(WD.weekStreak(ds, new Date("2026-03-24T08:00:00Z")), { current: 0, best: 3 });
});

test("exercise views report progress and non-dominated rep maxes", () => {
  const ds = WD.build({
    sessions: [
      session("2026-03-02T12:00:00Z", "Row", [[12, 40], [6, 50]]),
      session("2026-03-09T12:00:00Z", "Row", [[12, 45], [10, 45], [5, 50]]),
    ],
  });
  const [stats] = WD.exerciseStats(ds, 0, Date.now());
  assert.deepEqual(stats.best, { weight: 50, reps: 6 });
  // Estimated 1RM: 6x50 = 60 kg, then 12x45 = 63 kg.
  assert.deepEqual(stats.series, [60, 63]);
  assert.equal(stats.change, 0.05);
  const detail = WD.exerciseDetail(ds, "row", 0, Date.now());
  // 10x45 and 5x50 are both beaten by sets with more reps at the same weight.
  assert.deepEqual(detail.repBests.map((b) => [b.reps, b.weight]), [[6, 50], [12, 45]]);
  assert.equal(WD.exerciseDetail(ds, "missing", 0, Date.now()), null);
});

test("highlights pick out quiet groups, shifts, progress, plateaus and dropped exercises", () => {
  const now = new Date("2026-03-25T12:00:00Z"); // a Wednesday
  const day = (offset) => new Date(now.getTime() - offset * 86400000).toISOString();
  const leg = { muscleGroup: "Quads" };
  const push = { muscleGroup: "Chest" };
  const sessions = [
    // Prior 4 weeks: lots of pulling, plus an exercise that is later dropped.
    ...[50, 47, 44, 41, 38, 35].map((d) => session(day(d), "Row", [[10, 40], [10, 40], [10, 40]])),
    ...[49, 42, 36].map((d) => session(day(d), "Face Pull", [[15, 10], [15, 10]])),
    // This period: Row peaks early then stalls; Bench climbs; legs stop after week one.
    session(day(22), "Row", [[10, 50]]),
    ...[20, 16, 12, 8, 2].map((d) => session(day(d), "Row", [[10, 45]])),
    ...[[23, 40], [19, 40], [15, 45], [9, 50], [3, 50]].map(([d, kg]) =>
      session(day(d), "Bench", [[5, kg], [5, kg]], push)),
    ...[23, 21].map((d) => session(day(d), "Squat", [[5, 60], [5, 60]], leg)),
  ];
  const ds = WD.build({ sessions });
  const range = WD.periodRange("custom:2026-03-02:2026-03-25", now, ds.firstTs);
  range.prev = { start: new Date("2026-02-02T00:00:00Z"), end: new Date("2026-02-25T12:00:00Z") };
  const items = WD.highlights(ds, range.start, range.end, range.prev);
  assert.deepEqual(items.map((item) => item.kind), ["quiet", "shift", "improved", "plateau", "dropped"]);
  const [quiet, shift, improved, plateau, dropped] = items;

  assert.deepEqual([quiet.region, quiet.days], ["legs", 21]);
  // Pull: 24 sets (18 Row + 6 Face Pull) in the prior window, 6 in this one.
  assert.deepEqual([shift.region, shift.prevSets, shift.sets, shift.change], ["pull", 24, 6, -0.75]);
  // Estimated 1RM, averaged over the first two and last two sessions.
  assert.deepEqual([improved.key, improved.from, improved.to, improved.sessions], ["bench", 46.7, 58.3, 5]);
  assert.deepEqual([plateau.key, plateau.since, plateau.sessions], ["row", 5, 12]);
  assert.deepEqual([dropped.count, dropped.exercises[0].name], [1, "Face Pull"]);

  // With no comparison window only the within-period findings remain.
  assert.deepEqual(
    WD.highlights(ds, range.start, range.end, null).map((item) => item.kind),
    ["quiet", "improved", "plateau"],
  );
  // A best set after the period ended doesn't undo the plateau within it.
  const later = WD.build({ sessions: [...sessions, session("2026-04-02T12:00:00Z", "Row", [[10, 80]])] });
  assert.deepEqual(
    WD.highlights(later, range.start, range.end, null).find((item) => item.kind === "plateau"),
    plateau,
  );
  assert.deepEqual(WD.highlights(WD.build({}), range.start, range.end, range.prev), []);
});

test("toCsv writes one row per set and neutralises spreadsheet formulas", () => {
  const ds = WD.build({
    sessions: [
      session("2026-03-02T12:00:00Z", '=Row, "wide"', [[10, 40], [30, 0]], { workoutName: "Upper" }),
    ],
  });
  const lines = WD.toCsv(ds).split("\r\n");
  assert.equal(lines.length, 3);
  assert.equal(
    lines[1],
    `2026-03-02,12:00,2026-03-02,Upper,"'=Row, ""wide""",Back,pull,1,10,40,400,53.3`,
  );
  assert.ok(lines[2].endsWith(",2,30,0,0,"));
});

test("fetchDrive downloads the sync file and reports auth and empty states", async () => {
  const calls = [];
  const drive = (files, status = 200) => async (url, options) => {
    calls.push([url, options.headers.Authorization]);
    const body = url.includes("alt=media")
      ? { version: 1, data: { workoutSessions: [session("2026-03-02T12:00:00Z", "Row", [[10, 40]])] } }
      : { files };
    return { status, ok: status === 200, json: async () => body };
  };
  const raw = await WD.fetchDrive("tok", drive([{ id: "f1", modifiedTime: "2026-03-03T00:00:00Z" }]));
  assert.equal(raw.sessions.length, 1);
  assert.equal(raw.meta.modifiedTime, "2026-03-03T00:00:00Z");
  assert.ok(calls[0][0].includes(encodeURIComponent("name='workout-tracker-data.json'")));
  assert.ok(calls[1][0].endsWith("/files/f1?alt=media"));
  assert.equal(calls[1][1], "Bearer tok");
  await assert.rejects(WD.fetchDrive("tok", drive([])), { code: "empty" });
  await assert.rejects(WD.fetchDrive("tok", drive([], 401)), { code: "auth" });
});
