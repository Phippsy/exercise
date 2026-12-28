process.env.TZ = "Europe/London";

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const WD = require("../workout-data.js");
const RD = require("../report-data.js");
const Share = require("../share-data.js");

const NOW = new Date("2026-12-16T22:00:00Z");
const raw = {
  workouts: [{ id: 1, name: "SECRET workout", notes: "SECRET plan", exercises: [] }],
  sessions: Array.from({ length: 40 }, (_, i) => ({
    id: i + 1, workoutId: i % 3, workoutName: "SECRET workout", notes: "SECRET",
    exerciseName: ["Leg Press", "Pull-Ups", "Curl (é) <b>"][i % 3],
    muscleGroup: ["Quads/Glutes", "Back", "Biceps"][i % 3],
    // Either side of midnight and of both clock changes.
    date: new Date(Date.UTC(2026, 1, 1 + i * 8, i % 2 ? 23 : 0, 20)).toISOString(),
    rir: i % 4 === 0 ? 2 : undefined,
    sets: [[8 + (i % 5), i % 3 === 1 ? 0 : 22.5 + i * 1.25], [7, i % 3 === 1 ? 0 : 20.25]].map(([reps, weight_kg]) => ({ reps, weight_kg })),
  })),
  history: [{ id: 99, workoutId: 7, workoutName: "SECRET run", date: "2026-11-20T09:00:00Z", totalSets: 5, totalReps: 50, totalVolume: 1200 }],
};
const log = {
  settings: { baselineDate: "2026-07-01", strength: { legs: "legpress" } },
  entries: [
    { id: "a", metric: "restingHr", date: "2026-12-01", value: 51, note: "SECRET note" },
    { id: "b", metric: "restingHr", date: "2026-12-02", value: 60, deleted: true },
  ],
  checkins: [{ week: "2026-12-07", scores: { energy: 7, recovery: 6, joints: 5, enjoyment: 8, motivation: 9 } }],
};
const scale = [{ date: "2026-11-20", kg: 72.4 }, { date: "2026-12-14", kg: 71.35 }];
const collect = (options = {}) =>
  Share.collect(raw, log, scale, { now: NOW, period: "90", name: "Sam", note: "Hello\nthere", body: true, ...options });
const report = (source, logged, weights) => {
  const ds = WD.build(source);
  const { range, highlights, ...data } = RD.build(ds, logged, WD.periodRange("90", NOW, ds.firstTs), weights);
  return data;
};

test("the trainer gets the same report", async () => {
  const text = await Share.encode(collect());
  assert.match(text, /^1d[A-Za-z0-9+/=]+z$/);
  const share = await Share.decode(`${text}\n`);
  assert.deepEqual([share.day, share.period, share.name, share.note], ["2026-12-16", "90", "Sam", "Hello\nthere"]);
  const back = Share.toRaw(share);
  // The day is shared, not the time.
  const plain = (value) => JSON.parse(JSON.stringify(value, (k, v) => (k === "ts" ? WD.dayKey(v) : v)));
  assert.deepEqual(plain(report(back, back.maintenanceLog)), plain(report(raw, log, scale)));
});

test("every set survives, on its own day, in any time zone", async () => {
  const text = await Share.encode(collect());
  const sets = (source) => WD.setRows(WD.build(source)).map((r) => [r.date, r.exercise, r.reps, r.weight_kg ?? r.weight]).sort();
  const here = sets(raw);
  assert.equal(here.length, 80);
  for (const zone of ["Europe/London", "Pacific/Auckland", "America/Los_Angeles"]) {
    process.env.TZ = zone;
    assert.deepEqual(sets(Share.toRaw(await Share.decode(text))), here, zone);
  }
  process.env.TZ = "Europe/London";
});

test("private text stays out, and body figures follow the tick", async () => {
  assert.doesNotMatch(JSON.stringify(Share.toRaw(await Share.decode(await Share.encode(collect())))), /SECRET/);
  assert.doesNotMatch(JSON.stringify(collect()), /SECRET/);
  const without = await Share.decode(await Share.encode(collect({ body: false })));
  assert.deepEqual([without.readings, without.checkins], [[], []]);
  assert.equal(without.exercises.length, 3);
});

test("a damaged copy says so instead of showing half a report", async () => {
  const text = await Share.encode(collect());
  for (const bad of [text.slice(0, -1), text.slice(0, 200), `${text.slice(0, 200)}z`, text.replace(/.{20}z$/, "z"), "1dz", "1p////z", "", "<html>"]) {
    await assert.rejects(Share.decode(bad), /Part of the report is missing/, bad.slice(-12));
  }
  await assert.rejects(Share.decode(`2${text.slice(1)}`), /Reload it/);
});

test("without compression it still works, only longer", async () => {
  const { CompressionStream: original } = globalThis;
  delete globalThis.CompressionStream;
  const text = await Share.encode(collect());
  globalThis.CompressionStream = original;
  assert.match(text, /^1p/);
  assert.equal((await Share.decode(text)).exercises.length, 3);
});
