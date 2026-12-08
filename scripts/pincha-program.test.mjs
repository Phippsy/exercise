import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const data = JSON.parse(readFileSync(new URL("../data/exercises.json", import.meta.url), "utf8"));
const source = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const pincha = data.collections.find((collection) => collection.id === 108);

function createTracker(initialStorage = {}) {
  const storage = new Map(Object.entries(initialStorage));
  const context = vm.createContext({
    console,
    document: {
      addEventListener() {},
      createElement: () => ({}),
      head: { appendChild() {} },
    },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, String(value)),
    },
    fetch: async () => ({ json: async () => structuredClone(data) }),
  });
  vm.runInContext(source, context);
  const tracker = vm.runInContext("Object.create(WorkoutTracker.prototype)", context);
  tracker._markLocalChange = () => {};
  return { tracker, storage };
}

test("fresh installs get a Pincha collection with balanced weekly strength sessions", async () => {
  const { tracker } = createTracker();
  await tracker.loadWorkouts();
  const collection = tracker.collections.find((item) => item.id === pincha.id);
  const maintenance = [47, 48].map((id) => {
    assert.ok(collection.workoutIds.includes(id));
    return tracker.workouts.find((workout) => workout.id === id);
  });

  const names = new Set(maintenance.flatMap((workout) =>
    workout.exercises.map((exercise) => exercise.name)));
  for (const name of [
    "Pull-Ups", "Lat Pulldown", "Seated Cable Row", "Dumbbell Chest Press",
    "Landmine Shoulder Press", "Face Pull / Rear-Delt Fly",
    "Incline Dumbbell Curl / Hammer Curl", "Rope Triceps Pressdown",
    "Reverse Lunge / RFESS", "Stiff-Leg Deadlift / RDL", "Leg Press",
    "Cable Pallof Press", "Dead Bug", "Farmers Carry", "Standing Calf Raise",
  ]) {
    assert.ok(names.has(name), `Weekly strength plan must include ${name}`);
  }
  for (const workout of maintenance) {
    for (const muscle of ["Chest", "Back", "Shoulders", "Biceps", "Triceps", "Core"]) {
      assert.ok(workout.exercises.some((exercise) => exercise.muscle_group === muscle),
        `${workout.name} must include ${muscle}`);
    }
  }
});

test("existing installs receive maintenance workouts in their existing Pincha collection", async () => {
  const history = JSON.stringify([{ exerciseName: "Pull-Ups", sets: [{ reps: 8 }] }]);
  const workouts = structuredClone(data.workouts.filter((workout) => workout.id < 47));
  workouts.find((workout) => workout.id === 42).favorite = true;
  const existing = {
    ...pincha,
    name: "My Pincha block",
    color: "#123456",
    workoutIds: [42, 43, 44, 45, 46, 39],
  };
  delete existing.seed_version;
  const unrelated = { id: 999, name: "My workouts", workoutIds: [1] };
  const { tracker, storage } = createTracker({
    workouts: JSON.stringify(workouts),
    workoutCollections: JSON.stringify([existing, unrelated]),
    exerciseLibrary: "[]",
    workoutSessions: history,
    activeCollectionId: "108",
  });
  await tracker.loadWorkouts();

  const collection = tracker.collections.find((item) => item.id === 108);
  assert.equal(collection.name, existing.name);
  assert.equal(collection.color, existing.color);
  assert.equal(collection.seed_version, pincha.seed_version);
  assert.deepEqual([...collection.workoutIds], [42, 43, 44, 45, 46, 39, 47, 48]);
  assert.deepEqual([...tracker.collections.find((item) => item.id === 999).workoutIds], [1]);
  assert.equal(tracker.activeCollectionId, 108);
  assert.equal(tracker.workouts.find((workout) => workout.id === 42).favorite, true);
  assert.ok(tracker.exerciseLibrary.some((exercise) => exercise.name === "Lat Pulldown"));
  assert.equal(storage.get("workoutSessions"), history);
  const saved = JSON.parse(storage.get("workoutCollections")).find((item) => item.id === 108);
  assert.ok(saved.workoutIds.includes(47) && saved.workoutIds.includes(48));
});

test("the collection upgrade is one-time and respects subsequent membership edits", async () => {
  const { tracker } = createTracker();
  await tracker.loadWorkouts();
  const collection = tracker.collections.find((item) => item.id === 108);
  collection.workoutIds = collection.workoutIds.filter((id) => id !== 47);
  collection.description = "My own schedule";
  tracker.saveCollections();

  await tracker.loadWorkouts();
  const reloaded = tracker.collections.find((item) => item.id === 108);
  assert.ok(!reloaded.workoutIds.includes(47));
  assert.equal(reloaded.description, "My own schedule");
  assert.equal(new Set(reloaded.workoutIds).size, reloaded.workoutIds.length);
});

test("weekly activity uses local Monday-Sunday boundaries, including year and DST changes", () => {
  const { tracker } = createTracker();
  tracker.workouts = data.workouts;
  tracker.sessions = [];
  tracker.workoutHistory = [];
  for (const [now, monday, sunday] of [
    [new Date(2027, 0, 3, 23, 59), "2026-12-28", "2027-01-03"],
    [new Date(2027, 0, 4, 0, 0), "2027-01-04", "2027-01-10"],
    [new Date(2026, 2, 8, 23, 59), "2026-03-02", "2026-03-08"],
    [new Date(2026, 10, 1, 23, 59), "2026-10-26", "2026-11-01"],
  ]) {
    const week = tracker.getProgrammeWeek(pincha, now);
    assert.equal(tracker.getLocalDateKey(week.start), monday);
    assert.equal(week.days[6].key, sunday);
    assert.equal(week.end.getHours(), 0);
    assert.equal(week.end.getDay(), 1);
  }
});

test("weekly goals distinguish started from finished and deduplicate practice days", () => {
  const { tracker } = createTracker();
  tracker.workouts = data.workouts;
  const at = (day, hour = 12) => new Date(2026, 11, day, hour).toISOString();
  const history = (workoutId, day, totalSets = 3) => ({
    workoutId, date: at(day), totalSets,
  });
  tracker.workoutHistory = [
    history(47, 7), history(47, 7), history(47, 8),
    history(42, 8), history(46, 8),
    history(48, 6), history(48, 14), history(48, 9, 0),
    { workoutId: 48, date: "invalid", totalSets: 3 },
    history(39, 9),
  ];
  tracker.sessions = [
    { workoutId: 47, date: at(7), sets: [{ reps: 8 }] },
    { workoutId: 48, date: at(9), sets: [{ reps: 10 }] },
    { workoutId: 43, date: at(8), sets: [{ reps: 8 }] },
    { workoutId: 44, date: at(9), sets: [] },
  ];
  const week = tracker.getProgrammeWeek(pincha, new Date(2026, 11, 9, 20));
  assert.equal(week.target, 5);
  assert.equal(week.completed, 2, "extra A visits must not fill B or practice goals");
  assert.equal(week.goals[0].completedDays.size, 2);
  assert.equal(week.goals[0].startedDays.size, 0);
  assert.equal(week.goals[1].completedDays.size, 0);
  assert.equal(week.goals[1].startedDays.size, 1);
  assert.equal(week.goals[2].completedDays.size, 1, "two practice templates on Tuesday count as one day");
  assert.equal(week.goals[2].startedDays.size, 0);
  assert.equal(week.workouts.length, 5);
  assert.equal(week.workouts.find((workout) => workout.name === "Pincha Month - Full-Body Maintenance A").completedDays.size, 2);
  assert.equal(week.days[2].done, 0);
  assert.equal(week.days[2].inProgress, 1);
  const previous = tracker.getProgrammeWeek(pincha, new Date(2026, 11, 9, 20), -1);
  assert.equal(previous.goals[1].completedDays.size, 1);
});

test("goals can be disabled, and deleted collection members cannot be launched", () => {
  const { tracker } = createTracker();
  tracker.workouts = data.workouts;
  tracker.workoutHistory = [];
  tracker.sessions = [];
  const collection = structuredClone(pincha);
  collection.weeklyGoals[0].target = 0;
  collection.workoutIds = collection.workoutIds.filter((id) => id !== 42);
  const week = tracker.getProgrammeWeek(collection);
  assert.equal(week.target, 4);
  assert.equal(week.goals[2].launchWorkoutId, 43);
  collection.workoutIds = [];
  assert.equal(tracker.getProgrammeGoals(collection).length, 0);
});

test("weekly goal edits survive Drive payload round trips and newer edits win merges", async () => {
  const { tracker } = createTracker();
  await tracker.loadWorkouts();
  tracker.sessions = [];
  tracker.workoutHistory = [];
  tracker.activeSessionDrafts = {};
  tracker._defaultDeviceName = () => "Test";
  const local = tracker.collections.find((collection) => collection.id === 108);
  local.weeklyGoals[2].target = 4;
  local.updatedAt = "2026-12-08T10:00:00Z";
  const payload = JSON.parse(JSON.stringify(tracker._buildSyncPayload()));
  const { tracker: second, storage } = createTracker();
  second.loadUserName = () => {};
  second._applySyncPayload(payload);
  assert.equal(second.collections.find((collection) => collection.id === 108).weeklyGoals[2].target, 4);
  assert.ok(storage.has("workoutCollections"));

  const remotePayload = structuredClone(payload);
  const remote = remotePayload.data.workoutCollections.find((collection) => collection.id === 108);
  remote.weeklyGoals[2].target = 2;
  remote.updatedAt = "2026-12-08T11:00:00Z";
  const merged = tracker._mergePayload(remotePayload);
  assert.equal(merged.data.workoutCollections.find((collection) => collection.id === 108).weeklyGoals[2].target, 2);
  second._applySyncPayload({ data: { workouts: data.workouts } });
  assert.equal(second.collections.find((collection) => collection.id === 108).weeklyGoals[2].target, 4,
    "older payloads without collections must not erase weekly goals");
});
