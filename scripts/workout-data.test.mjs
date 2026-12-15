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

test("rangeFor is week-aligned and compares against a like-for-like prior window", () => {
  const now = new Date("2026-03-18T15:00:00Z"); // a Wednesday
  const range = WD.rangeFor(4, now, null);
  assert.equal(WD.dayKey(range.start), "2026-02-23");
  assert.equal(WD.dayKey(range.prev.start), "2026-01-26");
  assert.equal(range.prev.end.toISOString(), "2026-02-18T15:00:00.000Z");
  const all = WD.rangeFor("all", now, new Date("2026-03-05T08:00:00Z").getTime());
  assert.deepEqual([WD.dayKey(all.start), all.weeks, all.prev], ["2026-03-02", 3, null]);
});

test("timeline keeps empty weeks, splits by region and flags the week in progress", () => {
  const ds = WD.build({
    sessions: [
      session("2026-03-02T12:00:00Z", "Row", [[10, 40], [10, 40]]),
      session("2026-03-02T12:10:00Z", "Bench", [[5, 60]], { muscleGroup: "Chest" }),
      session("2026-03-17T12:00:00Z", "Row", [[10, 40]]),
    ],
  });
  const now = new Date("2026-03-18T15:00:00Z");
  const range = WD.rangeFor(3, now, ds.firstTs);
  const weeks = WD.timeline(ds, range.start, range.end);
  assert.deepEqual(weeks.map((w) => [w.key, w.sets, w.workouts, w.inProgress]), [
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
  const range = WD.rangeFor(4, now, ds.firstTs);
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
