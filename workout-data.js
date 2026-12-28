/*
 * Workout data connector.
 *
 * One place that knows how workout data is stored, and turns it into
 * analysis-ready tables. No DOM access, so it runs in the browser (as
 * `window.WorkoutData`) and in Node (`require("./workout-data.js")`).
 *
 * Sources -> raw:   readLocal(), parsePayload(), fetchDrive()
 * raw -> dataset:   build()
 * dataset -> views: periodRange(), summarize(), timeline(), muscles(),
 *                   exerciseStats(), exerciseDetail(), calendar(),
 *                   weekStreak(), workoutStats(), highlights(),
 *                   setRows(), toCsv()
 */
(function (root, factory) {
  const node = typeof module === "object" && module.exports;
  const api = factory(node ? require("./exercise-names.js") : root.ExerciseNames);
  if (node) module.exports = api;
  else root.WorkoutData = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (ExerciseNames) {
  "use strict";

  const STORAGE_KEYS = {
    sessions: "workoutSessions",
    history: "workoutHistory",
    workouts: "workouts",
    collections: "workoutCollections",
    exerciseLibrary: "exerciseLibrary",
    // Benchmark measurements and check-ins; interpreted by benchmark-data.js.
    maintenanceLog: "maintenanceLog",
  };
  const DRIVE_FILE_NAME = "workout-tracker-data.json";
  const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

  // Epley gets unreliable at high reps, so longer sets get no estimate.
  const E1RM_MAX_REPS = 20;

  const REGIONS = [
    { key: "push", label: "Push" },
    { key: "pull", label: "Pull" },
    { key: "legs", label: "Legs" },
    { key: "core", label: "Core" },
    { key: "other", label: "Other" },
  ];

  const REGION_RULES = [
    ["core", ["lower back", "core", "abs", "abdominal", "oblique"]],
    ["pull", ["back", "lats", "bicep", "forearm", "grip", "trap", "rhomboid"]],
    ["push", ["chest", "pec", "shoulder", "delt", "tricep", "serratus"]],
    [
      "legs",
      ["quad", "hamstring", "glute", "calf", "calves", "leg", "adductor", "abductor", "hip"],
    ],
  ].map(([region, words]) => [
    region,
    new RegExp(`\\b(?:${words.join("|")})`, "i"),
  ]);

  // ---------- dates (local time, Monday-start weeks, like the tracker) ----------

  const DAY_MS = 86400000;
  const pad = (n) => String(n).padStart(2, "0");

  function dayKey(date) {
    const d = new Date(date);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function parseDayKey(key) {
    const [y, m, d] = key.split("-").map(Number);
    return new Date(y, m - 1, d);
  }

  function startOfDay(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    return d;
  }

  function startOfWeek(date) {
    const d = startOfDay(date);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d;
  }

  function addDays(date, days) {
    const d = new Date(date);
    d.setDate(d.getDate() + days);
    return d;
  }

  // ---------- sources ----------

  const list = (value) => (Array.isArray(value) ? value : []);

  function normalizeRaw(raw = {}) {
    return {
      sessions: list(raw.sessions),
      history: list(raw.history),
      workouts: list(raw.workouts),
      collections: list(raw.collections),
      exerciseLibrary: list(raw.exerciseLibrary),
      maintenanceLog:
        raw.maintenanceLog && typeof raw.maintenanceLog === "object"
          ? raw.maintenanceLog
          : null,
      meta: { ...(raw.meta || {}) },
    };
  }

  function readLocal(storage) {
    const read = (key) => {
      try {
        return JSON.parse(storage.getItem(key) || "null");
      } catch (_) {
        return null;
      }
    };
    return normalizeRaw({
      sessions: read(STORAGE_KEYS.sessions),
      history: read(STORAGE_KEYS.history),
      workouts: read(STORAGE_KEYS.workouts),
      collections: read(STORAGE_KEYS.collections),
      exerciseLibrary: read(STORAGE_KEYS.exerciseLibrary),
      maintenanceLog: read(STORAGE_KEYS.maintenanceLog),
      meta: { format: "local" },
    });
  }

  // Accepts the Drive sync file, a full backup export, or a single
  // workout-session export.
  function parsePayload(json) {
    if (Array.isArray(json)) {
      return normalizeRaw({ sessions: json, meta: { format: "sessions" } });
    }
    if (json && typeof json === "object") {
      const data = json.data || json.payload;
      if (
        data &&
        typeof data === "object" &&
        (Array.isArray(data.workoutSessions) || Array.isArray(data.workoutHistory))
      ) {
        return normalizeRaw({
          sessions: data.workoutSessions,
          history: data.workoutHistory,
          workouts: data.workouts,
          collections: data.workoutCollections,
          exerciseLibrary: data.exerciseLibrary,
          maintenanceLog: data.maintenanceLog,
          meta: {
            format: "drive-sync",
            exportedAt: json.exportedAt,
            deviceName: json.deviceName,
          },
        });
      }
      if (Array.isArray(json.sessions)) {
        return normalizeRaw({
          sessions: json.sessions,
          history:
            json.workoutHistory ||
            (json.workoutSummary ? [json.workoutSummary] : []),
          workouts: json.workouts || (json.workout ? [json.workout] : []),
          collections: json.workoutCollections,
          exerciseLibrary: json.exerciseLibrary,
          maintenanceLog: json.maintenanceLog,
          meta: {
            format: json.exportType || "export",
            exportedAt: json.exportDate,
          },
        });
      }
    }
    throw new Error(
      "This file doesn't look like Workout Tracker data (no sessions found).",
    );
  }

  // Read-only: downloads the sync file the tracker keeps in Google Drive.
  async function fetchDrive(accessToken, fetchImpl) {
    const doFetch = fetchImpl || fetch;
    const call = async (url) => {
      const resp = await doFetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (resp.status === 401) {
        throw Object.assign(new Error("Google session expired"), {
          code: "auth",
        });
      }
      if (!resp.ok) throw new Error(`Drive API error (${resp.status})`);
      return resp.json();
    };
    const q = encodeURIComponent(`name='${DRIVE_FILE_NAME}' and trashed=false`);
    const found = await call(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,modifiedTime)&spaces=drive`,
    );
    const file = found.files && found.files[0];
    if (!file) {
      throw Object.assign(
        new Error("No Workout Tracker backup on Google Drive yet"),
        { code: "empty" },
      );
    }
    const raw = parsePayload(
      await call(
        `https://www.googleapis.com/drive/v3/files/${file.id}?alt=media`,
      ),
    );
    raw.meta.modifiedTime = file.modifiedTime;
    return raw;
  }

  // ---------- normalisation ----------

  const nameKey = ExerciseNames.key;

  // "Quads/Glutes" -> "Quads", "Shoulders (Rear Delt)" -> "Shoulders"
  function canonicalMuscle(raw) {
    return String(raw || "").split(/[\/·,&(+]/)[0].trim() || "Other";
  }

  function regionOf(muscle) {
    const hit = REGION_RULES.find(([, pattern]) => pattern.test(muscle || ""));
    return hit ? hit[0] : "other";
  }

  function estimate1rm(weight, reps) {
    if (!(weight > 0) || !(reps >= 1) || reps > E1RM_MAX_REPS) return 0;
    return reps === 1 ? weight : weight * (1 + reps / 30);
  }

  const round1 = (n) => Math.round(n * 10) / 10;

  function cleanSet(set) {
    const reps = Number(set && set.reps);
    if (!Number.isFinite(reps) || reps <= 0) return null;
    const weight = Number(set.weight_kg);
    return { reps, weight: Number.isFinite(weight) && weight > 0 ? weight : 0 };
  }

  function cleanRir(value) {
    const rir = Number(value);
    return value != null && value !== "" && Number.isFinite(rir) && rir >= 0 && rir <= 10
      ? rir
      : null;
  }

  function build(rawInput) {
    const raw = normalizeRaw(rawInput);

    const libraryMuscle = new Map();
    raw.workouts.forEach((workout) =>
      list(workout && workout.exercises).forEach((exercise) => {
        if (exercise && exercise.name) {
          libraryMuscle.set(nameKey(exercise.name), exercise.muscle_group);
        }
      }),
    );
    raw.exerciseLibrary.forEach((exercise) => {
      if (exercise && exercise.name) {
        libraryMuscle.set(nameKey(exercise.name), exercise.muscle_group);
      }
    });
    const workoutNames = new Map(
      raw.workouts.filter((w) => w && w.name).map((w) => [w.id, w.name]),
    );
    const workoutKeyOf = (entry) =>
      String(entry.workoutId != null ? entry.workoutId : entry.workoutName || "");
    const workoutNameOf = (entry) =>
      workoutNames.get(entry.workoutId) || entry.workoutName || "Unassigned";

    const seen = new Set();
    const sessions = [];
    raw.sessions.forEach((entry) => {
      if (!entry || !nameKey(entry.exerciseName)) return;
      const date = new Date(entry.date);
      if (Number.isNaN(date.getTime())) return;
      const sets = list(entry.sets).map(cleanSet).filter(Boolean);
      if (!sets.length) return;

      const exerciseKey = nameKey(entry.exerciseName);
      const id = entry.id != null ? entry.id : `${entry.date}`;
      const dedupeKey = `${id}|${exerciseKey}`;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);

      let topSet = sets[0];
      let volume = 0;
      let reps = 0;
      let maxReps = 0;
      let e1rm = 0;
      sets.forEach((set) => {
        volume += set.reps * set.weight;
        reps += set.reps;
        maxReps = Math.max(maxReps, set.reps);
        e1rm = Math.max(e1rm, estimate1rm(set.weight, set.reps));
        if (
          set.weight > topSet.weight ||
          (set.weight === topSet.weight && set.reps > topSet.reps)
        ) {
          topSet = set;
        }
      });

      sessions.push({
        id,
        ts: date.getTime(),
        day: dayKey(date),
        week: dayKey(startOfWeek(date)),
        workoutKey: workoutKeyOf(entry),
        workoutName: workoutNameOf(entry),
        exercise: String(entry.exerciseName).trim(),
        exerciseKey,
        muscleRaw: entry.muscleGroup || libraryMuscle.get(exerciseKey) || "",
        sets,
        setCount: sets.length,
        reps,
        maxReps,
        volume: round1(volume),
        topWeight: topSet.weight,
        topSet,
        e1rm: round1(e1rm),
        // Reps in reserve on the first working set, when the tracker logged it.
        rir: cleanRir(entry.rir),
        prs: [],
      });
    });
    sessions.sort((a, b) => a.ts - b.ts);

    // Exercise index. The most recent name / muscle group wins so that
    // an exercise is never split across two muscle rows.
    const exercises = new Map();
    sessions.forEach((session) => {
      let exercise = exercises.get(session.exerciseKey);
      if (!exercise) {
        exercise = { key: session.exerciseKey, sessions: [], weighted: false };
        exercises.set(session.exerciseKey, exercise);
      }
      exercise.name = session.exercise;
      exercise.muscleRaw = session.muscleRaw || exercise.muscleRaw || "";
      exercise.sessions.push(session);
      if (session.topWeight > 0) exercise.weighted = true;
    });
    exercises.forEach((exercise) => {
      exercise.muscle = canonicalMuscle(exercise.muscleRaw);
      exercise.region = regionOf(exercise.muscle);
      const best = { weight: 0, e1rm: 0, volume: 0, reps: 0 };
      exercise.sessions.forEach((session, index) => {
        session.exercise = exercise.name;
        session.muscle = exercise.muscle;
        session.region = exercise.region;
        // PRs are recomputed here because the stored flags are missing on
        // paired (superset) saves and on imported sessions.
        if (index > 0) {
          const pr = (type, value, previous) =>
            session.prs.push({ type, value, previous });
          if (exercise.weighted) {
            if (session.topWeight > best.weight) pr("weight", session.topWeight, best.weight);
            if (session.e1rm > best.e1rm) pr("e1rm", session.e1rm, best.e1rm);
            if (session.volume > best.volume) pr("volume", session.volume, best.volume);
          } else if (session.maxReps > best.reps) {
            pr("reps", session.maxReps, best.reps);
          }
        }
        best.weight = Math.max(best.weight, session.topWeight);
        best.e1rm = Math.max(best.e1rm, session.e1rm);
        best.volume = Math.max(best.volume, session.volume);
        best.reps = Math.max(best.reps, session.maxReps);
      });
    });

    // One row per workout performed on a given day.
    const dayMap = new Map();
    sessions.forEach((session) => {
      const key = `${session.day}|${session.workoutKey}`;
      let workoutDay = dayMap.get(key);
      if (!workoutDay) {
        workoutDay = {
          key,
          day: session.day,
          week: session.week,
          ts: session.ts,
          workoutKey: session.workoutKey,
          workoutName: session.workoutName,
          sessions: [],
          setCount: 0,
          reps: 0,
          volume: 0,
          finished: false,
          summaryOnly: false,
        };
        dayMap.set(key, workoutDay);
      }
      workoutDay.sessions.push(session);
      workoutDay.setCount += session.setCount;
      workoutDay.reps += session.reps;
      workoutDay.volume = round1(workoutDay.volume + session.volume);
    });

    // History entries mark a workout as finished. An entry whose set logs
    // no longer exist still counts towards totals via `summaries`.
    const summaries = [];
    raw.history.forEach((entry) => {
      if (!entry) return;
      const date = new Date(entry.date);
      if (Number.isNaN(date.getTime())) return;
      const day = dayKey(date);
      const key = `${day}|${workoutKeyOf(entry)}`;
      const existing = dayMap.get(key);
      if (existing) {
        existing.finished = true;
        return;
      }
      const parts = list(entry.exercises).filter((e) => e && e.sets > 0);
      const setCount =
        Number(entry.totalSets) || parts.reduce((n, e) => n + e.sets, 0);
      if (!(setCount > 0)) return;

      const week = dayKey(startOfWeek(date));
      const records = parts.length
        ? parts.map((e) => {
            const muscle = canonicalMuscle(e.muscleGroup);
            return {
              ts: date.getTime(),
              day,
              week,
              muscle,
              region: regionOf(muscle),
              setCount: e.sets,
              reps: Number(e.reps) || 0,
              volume: Number(e.volume) || 0,
            };
          })
        : [
            {
              ts: date.getTime(),
              day,
              week,
              muscle: "Other",
              region: "other",
              setCount,
              reps: Number(entry.totalReps) || 0,
              volume: Number(entry.totalVolume) || 0,
            },
          ];
      summaries.push(...records);
      dayMap.set(key, {
        key,
        day,
        week,
        ts: date.getTime(),
        workoutKey: workoutKeyOf(entry),
        workoutName: workoutNameOf(entry),
        sessions: [],
        setCount: records.reduce((n, r) => n + r.setCount, 0),
        reps: records.reduce((n, r) => n + r.reps, 0),
        volume: round1(records.reduce((n, r) => n + r.volume, 0)),
        finished: true,
        summaryOnly: true,
      });
    });

    const workoutDays = Array.from(dayMap.values()).sort((a, b) => a.ts - b.ts);
    const stamps = workoutDays.map((d) => d.ts);

    return {
      meta: raw.meta,
      sessions,
      summaries,
      exercises,
      workoutDays,
      firstTs: stamps.length ? Math.min(...stamps) : null,
      lastTs: stamps.length ? Math.max(...stamps) : null,
    };
  }

  // ---------- views ----------

  const within = (items, start, end) =>
    items.filter((item) => item.ts >= start && item.ts <= end);

  // Sessions plus summary-only history rows, as one stream of training load.
  const loadRecords = (ds, start, end) =>
    within(ds.sessions, start, end).concat(within(ds.summaries, start, end));

  const ROLLING_DAYS = { 7: 7, 30: 30, 90: 90, 182: 182, 365: 365 };
  const PERIOD_IDS = [
    ...Object.keys(ROLLING_DAYS),
    "month", "last-month", "last-3-months", "year", "last-year", "all",
  ];
  const CUSTOM_PERIOD = /^custom:(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2})$/;

  // The two dates of a "custom:2026-11-01:2026-11-30" period, or null.
  function customDates(period) {
    const match = CUSTOM_PERIOD.exec(period || "");
    if (!match) return null;
    const dates = [parseDayKey(match[1]), parseDayKey(match[2])];
    // "2026-02-31" parses to 3 March; only accept dates that round-trip.
    return dayKey(dates[0]) === match[1] && dayKey(dates[1]) === match[2] && match[1] <= match[2]
      ? dates
      : null;
  }

  const isPeriod = (period) => PERIOD_IDS.includes(period) || customDates(period) !== null;

  /**
   * The reporting window for a period, in whole local days, never past `now`.
   * `period` is one of PERIOD_IDS (a number is that many days, today included)
   * or "custom:<from>:<to>", both dates included.
   *
   * `prev` is the comparison window: the calendar month(s) or year before for
   * the calendar periods, otherwise the same number of days immediately
   * before. When the period is still running, `prev` stops at the same point
   * so the two are like-for-like. It is null unless logging had begun
   * within its first tenth: against a part-empty window everything looks "up".
   */
  function periodRange(period, now, firstTs) {
    const at = new Date(now);
    const today = startOfDay(at);
    const y = at.getFullYear();
    const m = at.getMonth();
    const endOf = (nextStart) => new Date(nextStart.getTime() - 1);
    const custom = customDates(period);
    let start;
    let end = at;
    let prev = null;

    if (period === "all") {
      start = firstTs != null ? startOfDay(firstTs) : today;
    } else if (period === "month") {
      start = new Date(y, m, 1);
      const sameDay = Math.min(at.getDate(), new Date(y, m, 0).getDate());
      prev = {
        start: new Date(y, m - 1, 1),
        end: new Date(y, m - 1, sameDay, at.getHours(), at.getMinutes(), at.getSeconds()),
      };
    } else if (period === "last-month" || period === "last-3-months") {
      const months = period === "last-month" ? 1 : 3;
      start = new Date(y, m - months, 1);
      end = endOf(new Date(y, m, 1));
      prev = { start: new Date(y, m - 2 * months, 1), end: endOf(start) };
    } else if (period === "year") {
      start = new Date(y, 0, 1);
      prev = {
        start: new Date(y - 1, 0, 1),
        end: new Date(y - 1, m, at.getDate(), at.getHours(), at.getMinutes(), at.getSeconds()),
      };
    } else if (period === "last-year") {
      start = new Date(y - 1, 0, 1);
      end = endOf(new Date(y, 0, 1));
      prev = { start: new Date(y - 2, 0, 1), end: endOf(start) };
    } else {
      if (custom) {
        start = custom[0];
        end = new Date(Math.min(at, endOf(addDays(custom[1], 1))));
        if (start > end) start = startOfDay(end);
      } else {
        start = addDays(today, 1 - (ROLLING_DAYS[period] || 90));
      }
      const span = Math.round((startOfDay(end) - start) / DAY_MS) + 1;
      prev = { start: addDays(start, -span), end: addDays(end, -span) };
    }

    const days = Math.round((startOfDay(end) - start) / DAY_MS) + 1;
    if (prev) {
      const grace = Math.max(DAY_MS, (prev.end - prev.start) / 10);
      if (firstTs == null || firstTs > prev.start.getTime() + grace) prev = null;
    }
    return {
      start,
      end,
      days,
      // Never under one, so a two-day-old month doesn't read as "7 per week".
      weeks: Math.max(1, days / 7),
      running: end.getTime() === at.getTime(),
      prev,
    };
  }

  const isHeadlinePr = (pr) => pr.type === "weight" || pr.type === "reps";

  function summarize(ds, start, end) {
    const records = loadRecords(ds, start, end);
    const days = within(ds.workoutDays, start, end);
    const sessions = within(ds.sessions, start, end);
    const sum = (key) => records.reduce((n, r) => n + r[key], 0);
    return {
      workouts: days.length,
      trainingDays: new Set(days.map((d) => d.day)).size,
      sets: sum("setCount"),
      reps: sum("reps"),
      volume: round1(sum("volume")),
      exercises: new Set(sessions.map((s) => s.exerciseKey)).size,
      prs: sessions.reduce((n, s) => n + s.prs.filter(isHeadlinePr).length, 0),
    };
  }

  function emptyRegions() {
    return Object.fromEntries(
      REGIONS.map((r) => [r.key, { sets: 0, volume: 0 }]),
    );
  }

  // Training load per day, calendar week or month, split by movement region.
  // `partial` marks a week or month that the window only covers part of.
  function timeline(ds, start, end, granularity = "week") {
    const monthly = granularity === "month";
    const daily = granularity === "day";
    const keyOf = (ts) => {
      const d = new Date(ts);
      if (daily) return dayKey(d);
      return monthly
        ? dayKey(new Date(d.getFullYear(), d.getMonth(), 1))
        : dayKey(startOfWeek(d));
    };
    const buckets = [];
    const byKey = new Map();
    let cursor = parseDayKey(keyOf(start));
    while (cursor <= end) {
      const next = monthly
        ? new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1)
        : addDays(cursor, daily ? 1 : 7);
      const bucket = {
        key: dayKey(cursor),
        start: cursor,
        end: addDays(next, -1),
        partial: !daily && (cursor < start || next.getTime() - 1 > +end),
        sets: 0,
        volume: 0,
        workouts: 0,
        regions: emptyRegions(),
      };
      buckets.push(bucket);
      byKey.set(bucket.key, bucket);
      cursor = next;
    }
    loadRecords(ds, start, end).forEach((record) => {
      const bucket = byKey.get(keyOf(record.ts));
      if (!bucket) return;
      bucket.sets += record.setCount;
      bucket.volume += record.volume;
      bucket.regions[record.region].sets += record.setCount;
      bucket.regions[record.region].volume += record.volume;
    });
    within(ds.workoutDays, start, end).forEach((workoutDay) => {
      const bucket = byKey.get(keyOf(workoutDay.ts));
      if (bucket) bucket.workouts += 1;
    });
    return buckets;
  }

  function muscles(ds, start, end) {
    const map = new Map();
    let total = 0;
    loadRecords(ds, start, end).forEach((record) => {
      const row = map.get(record.muscle) || {
        muscle: record.muscle,
        region: record.region,
        sets: 0,
        volume: 0,
      };
      row.sets += record.setCount;
      row.volume += record.volume;
      total += record.setCount;
      map.set(record.muscle, row);
    });
    return Array.from(map.values())
      .map((row) => ({ ...row, share: total ? row.sets / total : 0 }))
      .sort((a, b) => b.sets - a.sets || a.muscle.localeCompare(b.muscle));
  }

  // The metric that best tracks progress for an exercise.
  const primaryMetric = (exercise) => (exercise.weighted ? "e1rm" : "maxReps");

  function exerciseStats(ds, start, end) {
    const rows = [];
    ds.exercises.forEach((exercise) => {
      const sessions = within(exercise.sessions, start, end);
      if (!sessions.length) return;
      const metric = primaryMetric(exercise);
      const series = sessions.map((s) => s[metric]).filter((v) => v > 0);
      const first = series[0];
      const last = series[series.length - 1];
      const best = sessions.reduce((a, b) => {
        if (!exercise.weighted) return b.maxReps > a.maxReps ? b : a;
        return b.topWeight > a.topWeight ||
          (b.topWeight === a.topWeight && b.topSet.reps > a.topSet.reps)
          ? b
          : a;
      });
      rows.push({
        key: exercise.key,
        name: exercise.name,
        muscle: exercise.muscle,
        region: exercise.region,
        weighted: exercise.weighted,
        metric,
        sessions: sessions.length,
        sets: sessions.reduce((n, s) => n + s.setCount, 0),
        lastTs: sessions[sessions.length - 1].ts,
        series,
        change: series.length > 1 && first > 0 ? (last - first) / first : null,
        best: exercise.weighted
          ? { weight: best.topWeight, reps: best.topSet.reps }
          : { reps: best.maxReps },
      });
    });
    return rows;
  }

  function exerciseDetail(ds, key, start, end) {
    const exercise = ds.exercises.get(key);
    if (!exercise) return null;
    const all = exercise.sessions;
    const top = (metric) =>
      all.reduce((a, b) => (b[metric] > a[metric] ? b : a));

    // Heaviest weight at each rep count, keeping only entries that are not
    // beaten by a set of the same-or-more reps at the same-or-more weight.
    const byReps = new Map();
    all.forEach((session) =>
      session.sets.forEach((set) => {
        if (!(set.weight > 0)) return;
        const current = byReps.get(set.reps);
        if (!current || set.weight > current.weight) {
          byReps.set(set.reps, { reps: set.reps, weight: set.weight, ts: session.ts });
        }
      }),
    );
    const repBests = [];
    Array.from(byReps.values())
      .sort((a, b) => b.reps - a.reps)
      .forEach((entry) => {
        const last = repBests[repBests.length - 1];
        if (!last || entry.weight > last.weight) repBests.push(entry);
      });

    return {
      exercise,
      sessions: within(all, start, end),
      totalSessions: all.length,
      firstTs: all[0].ts,
      lastTs: all[all.length - 1].ts,
      bestE1rm: top("e1rm"),
      heaviest: top("topWeight"),
      mostReps: top("maxReps"),
      repBests: repBests.reverse(),
    };
  }

  // Sets per day for the `weeks` calendar weeks ending with the current one.
  function calendar(ds, now, weeks) {
    const start = addDays(startOfWeek(now), -7 * (weeks - 1));
    const days = new Map();
    within(ds.workoutDays, start.getTime(), new Date(now).getTime()).forEach(
      (workoutDay) => {
        const cell = days.get(workoutDay.day) || { sets: 0, workouts: [] };
        cell.sets += workoutDay.setCount;
        cell.workouts.push(workoutDay.workoutName);
        days.set(workoutDay.day, cell);
      },
    );
    return { start, weeks, days };
  }

  // Consecutive weeks with at least one workout. A week that has only just
  // started does not break the current streak.
  function weekStreak(ds, now) {
    const weeks = new Set(ds.workoutDays.map((d) => d.week));
    let cursor = startOfWeek(now);
    if (!weeks.has(dayKey(cursor))) cursor = addDays(cursor, -7);
    let current = 0;
    while (weeks.has(dayKey(cursor))) {
      current += 1;
      cursor = addDays(cursor, -7);
    }
    let best = 0;
    weeks.forEach((week) => {
      if (weeks.has(dayKey(addDays(parseDayKey(week), -7)))) return;
      let run = 0;
      let step = parseDayKey(week);
      while (weeks.has(dayKey(step))) {
        run += 1;
        step = addDays(step, 7);
      }
      best = Math.max(best, run);
    });
    return { current, best };
  }

  function workoutStats(ds, start, end) {
    const map = new Map();
    within(ds.workoutDays, start, end).forEach((workoutDay) => {
      const row = map.get(workoutDay.workoutKey) || {
        key: workoutDay.workoutKey,
        count: 0,
        sets: 0,
        volume: 0,
      };
      row.name = workoutDay.workoutName;
      row.count += 1;
      row.sets += workoutDay.setCount;
      row.volume += workoutDay.volume;
      row.lastTs = workoutDay.ts;
      map.set(workoutDay.workoutKey, row);
    });
    return Array.from(map.values())
      .map((row) => ({
        ...row,
        avgSets: row.sets / row.count,
        avgVolume: row.volume / row.count,
      }))
      .sort((a, b) => b.count - a.count || b.lastTs - a.lastTs);
  }

  // ---------- highlights ----------

  const MAIN_REGIONS = ["push", "pull", "legs", "core"];
  const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

  /**
   * The few things most worth knowing about a period, as plain data for the
   * page to word. `prev` is the comparison window from periodRange(), or null.
   * Kinds, in the order returned:
   *   quiet     a movement group not trained for 2+ weeks while training went on
   *   shift     a movement group's sets moved 30%+ against the prior period
   *   improved  the exercise whose best set / estimated 1RM rose the most
   *   plateau   a regularly trained exercise with no new best in 4+ sessions
   *   dropped   exercises trained in the prior period and not at all in this one
   */
  function highlights(ds, start, end, prev) {
    const startMs = +start;
    const endMs = +end;
    const records = loadRecords(ds, startMs, endMs);
    if (!records.length) return [];
    const items = [];

    const setsByRegion = (list) => {
      const totals = {};
      list.forEach((record) => {
        totals[record.region] = (totals[record.region] || 0) + record.setCount;
      });
      return totals;
    };
    const current = setsByRegion(records);
    const totalSets = records.reduce((n, record) => n + record.setCount, 0);
    const latestTs = Math.max(...records.map((record) => record.ts));
    const dayGap = (later, earlier) =>
      Math.round((startOfDay(later) - startOfDay(earlier)) / DAY_MS);

    let quiet = null;
    MAIN_REGIONS.forEach((region) => {
      const share = (current[region] || 0) / totalSets;
      if (share < 0.05) return;
      const lastTs = Math.max(
        ...records.filter((r) => r.region === region).map((r) => r.ts),
      );
      // Measured against the latest training day, so a holiday is not a gap.
      if (dayGap(latestTs, lastTs) < 14) return;
      const days = dayGap(endMs, lastTs);
      if (!quiet || days > quiet.days) {
        quiet = { kind: "quiet", region, days, lastTs, share };
      }
    });
    if (quiet) items.push(quiet);

    if (prev) {
      const before = setsByRegion(loadRecords(ds, +prev.start, +prev.end));
      let shift = null;
      MAIN_REGIONS.forEach((region) => {
        const prevSets = before[region] || 0;
        if (prevSets < 12 || (quiet && quiet.region === region)) return;
        const sets = current[region] || 0;
        const change = (sets - prevSets) / prevSets;
        if (Math.abs(change) < 0.3) return;
        if (!shift || Math.abs(change) > Math.abs(shift.change)) {
          shift = { kind: "shift", region, sets, prevSets, change };
        }
      });
      if (shift) items.push(shift);
    }

    let improved = null;
    let plateau = null;
    ds.exercises.forEach((exercise) => {
      const metric = primaryMetric(exercise);
      const inRange = within(exercise.sessions, startMs, endMs).filter(
        (session) => session[metric] > 0,
      );
      if (inRange.length < 4) return;

      // Two-session averages at each end, so one off day is not a trend.
      const from = mean(inRange.slice(0, 2).map((s) => s[metric]));
      const to = mean(inRange.slice(-2).map((s) => s[metric]));
      const change = (to - from) / from;
      if (change >= 0.05 && (!improved || change > improved.change)) {
        improved = {
          kind: "improved",
          key: exercise.key,
          name: exercise.name,
          metric,
          from: round1(from),
          to: round1(to),
          change,
          sessions: inRange.length,
        };
      }

      // Nothing after the period: a past period reads as it stood then.
      const all = exercise.sessions.filter((session) => session.ts <= endMs);
      const last = all[all.length - 1];
      if (all.length < 6 || last.ts < endMs - 21 * DAY_MS) return;
      let best = all[0];
      let bestIndex = 0;
      all.forEach((session, index) => {
        if (session[metric] > best[metric]) {
          best = session;
          bestIndex = index;
        }
      });
      const since = all.length - 1 - bestIndex;
      if (
        since >= 4 &&
        (!plateau ||
          since > plateau.since ||
          (since === plateau.since && all.length > plateau.sessions))
      ) {
        plateau = {
          kind: "plateau",
          key: exercise.key,
          name: exercise.name,
          metric,
          since,
          best: best[metric],
          bestTs: best.ts,
          sessions: all.length,
        };
      }
    });
    if (improved) items.push(improved);
    if (plateau && !(improved && improved.key === plateau.key)) {
      items.push(plateau);
    }

    if (prev) {
      const dropped = [];
      ds.exercises.forEach((exercise) => {
        const before = within(exercise.sessions, +prev.start, +prev.end).length;
        if (before >= 3 && !within(exercise.sessions, startMs, endMs).length) {
          dropped.push({ key: exercise.key, name: exercise.name, sessions: before });
        }
      });
      if (dropped.length) {
        dropped.sort(
          (a, b) => b.sessions - a.sessions || a.name.localeCompare(b.name),
        );
        items.push({ kind: "dropped", count: dropped.length, exercises: dropped });
      }
    }

    return items;
  }

  // ---------- flat export ----------

  // One row per logged set: the shape spreadsheets and notebooks want.
  function setRows(ds) {
    const rows = [];
    ds.sessions.forEach((session) => {
      const date = new Date(session.ts);
      session.sets.forEach((set, index) => {
        rows.push({
          date: session.day,
          time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
          week_start: session.week,
          workout: session.workoutName,
          exercise: session.exercise,
          muscle_group: session.muscle,
          region: session.region,
          set: index + 1,
          reps: set.reps,
          weight_kg: set.weight,
          volume_kg: round1(set.reps * set.weight),
          est_1rm_kg: round1(estimate1rm(set.weight, set.reps)) || "",
        });
      });
    });
    return rows;
  }

  function toCsv(ds) {
    const rows = setRows(ds);
    const columns = [
      "date", "time", "week_start", "workout", "exercise", "muscle_group",
      "region", "set", "reps", "weight_kg", "volume_kg", "est_1rm_kg",
    ];
    const cell = (value) => {
      let text = String(value);
      // Stop spreadsheets treating a name like "=SUM(..)" as a formula.
      if (typeof value === "string" && /^[=+\-@]/.test(text)) text = `'${text}`;
      return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    return [columns.join(",")]
      .concat(rows.map((row) => columns.map((c) => cell(row[c])).join(",")))
      .join("\r\n");
  }

  return {
    STORAGE_KEYS,
    DRIVE_FILE_NAME,
    DRIVE_SCOPE,
    E1RM_MAX_REPS,
    REGIONS,
    dayKey,
    parseDayKey,
    startOfDay,
    startOfWeek,
    addDays,
    canonicalMuscle,
    regionOf,
    estimate1rm,
    readLocal,
    parsePayload,
    fetchDrive,
    build,
    PERIOD_IDS,
    isPeriod,
    periodRange,
    summarize,
    timeline,
    muscles,
    primaryMetric,
    exerciseStats,
    exerciseDetail,
    calendar,
    weekStreak,
    workoutStats,
    highlights,
    setRows,
    toCsv,
  };
});
