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
