/*
 * Maintenance benchmarks: tracks outcomes (is strength, size, fitness and
 * mobility holding up?) alongside the workout log, which tracks inputs.
 *
 * No DOM access, so it runs in the browser (as `window.BenchmarkData`) and in
 * Node (`require("./benchmark-data.js")`). Strength benchmarks are read from a
 * WorkoutData dataset; everything else lives in one log object stored under
 * STORAGE_KEY:
 *
 *   { version, settings: { baselineDate, strength: { slot: exerciseKey } },
 *     entries:  [{ id, metric, date, value, note, updatedAt, deleted? }],
 *     checkins: [{ week, scores: { energy, ... }, updatedAt }] }
 *
 * Log:    readLog(), writeLog(), normalizeLog(), mergeLogs(), addEntry(),
 *         removeEntry(), saveCheckin(), updateSettings(), importReadings()
 * Views:  summarize() and its parts: resolveStrength(), strengthBenchmark(),
 *         metricSummary(), checkinSummary(), dueItems(), verdict()
 * Import: parseScaleCsv()
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.BenchmarkData = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const STORAGE_KEY = "maintenanceLog";
  const DAY_MS = 86400000;
  const LB_TO_KG = 0.45359237;

  // "Down by around 5-10% across three comparable sessions" is the trigger.
  const STRENGTH_THRESHOLD = 0.05;
  const STREAK_SESSIONS = 3;
  const BASELINE_SESSIONS = 3;
  // Warm-up sets are lighter than this share of the session's heaviest set.
  const WORKING_SET_RATIO = 0.85;
  const WEIGH_INS_PER_WEEK = 3;
  const REVIEW_WEEKS = 8;
  // Reps in reserve only count if logging began this soon after the baseline;
  // otherwise the comparison would quietly restart from a later date.
  const RIR_START_DAYS = 35;
  // Change in the 1-10 wellbeing score that counts as a real shift.
  const WELLBEING_SHIFT = 0.5;

  const STRENGTH_SLOTS = [
    {
      key: "push",
      label: "Upper-body push",
      match: [/dumbbell chest press/i, /chest press/i, /bench press/i],
    },
    {
      key: "pullup",
      label: "Relative pulling",
      match: [/^pull[- ]?ups?$/i, /\b(?:pull|chin)[- ]?ups?\b/i],
      exclude: /scap|assist/i,
    },
    {
      key: "row",
      label: "Horizontal pull",
      match: [/seated cable row/i, /cable row/i, /\brows?\b/i],
      exclude: /scap/i,
    },
    {
      key: "hinge",
      label: "Posterior chain",
      match: [/romanian deadlift|\brdl\b/i, /stiff[- ]leg deadlift/i, /deadlift/i],
      exclude: /single[- ]leg/i,
    },
    {
      key: "legs",
      label: "Lower body",
      match: [/^leg press$/i, /leg press/i, /squat/i],
    },
  ];

  const GROUPS = [
    { key: "body", label: "Muscle and body composition" },
    { key: "cardio", label: "Cardiovascular fitness" },
    { key: "mobility", label: "Mobility and function" },
  ];

  // `better` says which direction is good; null means context only.
  // `threshold` is the share of the baseline that counts as a real change.
  const METRICS = [
    {
      key: "bodyWeight", cadence: "3 mornings a week", group: "body", label: "Body weight", unit: "kg",
      better: null, weekly: true, cadenceDays: 7, min: 30, max: 250, step: 0.1,
      hint: "Three mornings a week, before eating. The weekly average is what counts.",
    },
    {
      key: "upperArm", cadence: "Monthly", group: "body", label: "Upper arm", unit: "cm",
      better: "higher", threshold: 0.02, muscle: true, cadenceDays: 28,
      min: 15, max: 70, step: 0.1,
      hint: "Relaxed, at the midpoint between shoulder and elbow. Same arm each time.",
    },
    {
      key: "midThigh", cadence: "Monthly", group: "body", label: "Mid-thigh", unit: "cm",
      better: "higher", threshold: 0.02, muscle: true, cadenceDays: 28,
      min: 25, max: 100, step: 0.1,
      hint: "Standing, midway between hip crease and kneecap. Same leg each time.",
    },
    {
      key: "waist", cadence: "Monthly", group: "body", label: "Waist", unit: "cm",
      better: null, cadenceDays: 28, min: 40, max: 200, step: 0.1,
      hint: "At the navel, relaxed, after breathing out. Context for the other measurements.",
    },
    {
      key: "muscleMass", cadence: "Optional", group: "body", label: "Scale muscle mass", unit: "kg",
      better: "higher", optional: true, cadenceDays: 28, min: 10, max: 150, step: 0.1,
      hint: "Smart-scale estimate. A rough long-term trend only.",
    },
    {
      key: "photos", cadence: "Every 4 to 8 weeks", group: "body", label: "Progress photos", kind: "done",
      better: null, cadenceDays: 42,
      hint: "Front, side and rear, same light and distance, every 4 to 8 weeks.",
    },
    {
      key: "restingHr", cadence: "Weekly", group: "cardio", label: "Resting heart rate", unit: "bpm",
      better: "lower", cadenceDays: 7, min: 25, max: 130, step: 1,
      hint: "Weekly average from your watch.",
    },
    {
      key: "vo2max", cadence: "Monthly", group: "cardio", label: "Estimated VO₂ max", unit: "ml/kg/min",
      better: "higher", cadenceDays: 28, min: 10, max: 95, step: 0.1,
      hint: "Monthly, from your watch. Read the trend, not the single figure.",
    },
    {
      key: "runHr", cadence: "Every 2 to 4 weeks", group: "cardio", label: "Heart rate at a familiar pace", unit: "bpm",
      better: "lower", cadenceDays: 28, min: 60, max: 220, step: 1,
      hint: "Average heart rate on the same comfortable route at your usual pace.",
    },
    {
      key: "runPace", cadence: "Every 2 to 4 weeks", group: "cardio", label: "Pace at a familiar heart rate",
      unit: "/km", kind: "pace", better: "lower", cadenceDays: 28, min: 150, max: 900,
      hint: "Minutes:seconds per km on the same route at a steady, easy heart rate.",
    },
    {
      key: "shoulderFlexion", cadence: "Every 4 weeks", group: "mobility", label: "Overhead shoulder flexion",
      unit: "°", better: "higher", cadenceDays: 28, min: 60, max: 200, step: 1,
      hint: "Arm overhead, angle from a side-on photo. Ribs down, no arching.",
    },
    {
      key: "deepSquat", cadence: "Every 4 weeks", group: "mobility", label: "Deep squat", unit: "/5",
      kind: "score", better: "higher", threshold: 0.2, cadenceDays: 28,
      min: 1, max: 5, step: 1,
      hint: "Score depth, comfort and control together: 1 is restricted, 5 is deep and easy.",
    },
    {
      key: "balance", cadence: "Every 4 weeks", group: "mobility", label: "Single-leg balance", unit: "s",
      better: "higher", cadenceDays: 28, min: 1, max: 600, step: 1,
      hint: "Controlled time on one leg. Same leg and same eyes-open or closed rule each time.",
    },
    {
      key: "pincha", cadence: "Every 4 weeks", group: "mobility", label: "Pincha hold", unit: "s",
      better: "higher", cadenceDays: 28, min: 1, max: 600, step: 1,
      hint: "Unsupported hold. Note the quality (line, exit) alongside the time.",
    },
    {
      key: "handstand", cadence: "Every 4 weeks", group: "mobility", label: "Handstand hold", unit: "s",
      better: "higher", cadenceDays: 28, min: 1, max: 600, step: 1,
      hint: "Controlled hold. Note alignment alongside the time.",
    },
    {
      key: "lsit", cadence: "Every 4 weeks", group: "mobility", label: "L-sit hold", unit: "s",
      better: "higher", cadenceDays: 28, min: 1, max: 600, step: 1,
      hint: "Hold at the same progression each time, and note which one.",
    },
  ];
  const METRIC_BY_KEY = Object.fromEntries(METRICS.map((m) => [m.key, m]));

  const CHECKIN_ITEMS = [
    { key: "energy", label: "General energy" },
    { key: "recovery", label: "Muscular recovery" },
    { key: "joints", label: "Joint comfort" },
    { key: "enjoyment", label: "Enjoyment of exercise" },
    { key: "motivation", label: "Motivation to train" },
  ];

  // ---------- dates (local time, Monday-start weeks, like the tracker) ----------

  const pad = (n) => String(n).padStart(2, "0");
  const isDayKey = (value) =>
    typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

  function dayKey(date) {
    const d = new Date(date);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function parseDayKey(key) {
    const [y, m, d] = key.split("-").map(Number);
    return new Date(y, m - 1, d);
  }

  function weekKey(date) {
    const d = typeof date === "string" ? parseDayKey(date) : new Date(date);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return dayKey(d);
  }

  const daysBetween = (laterKey, earlierKey) =>
    Math.round((parseDayKey(laterKey) - parseDayKey(earlierKey)) / DAY_MS);

  // ---------- log ----------

  const list = (value) => (Array.isArray(value) ? value : []);
  const stamp = (value) => Date.parse(value || 0) || 0;

  function validScores(scores) {
    return (
      scores &&
      typeof scores === "object" &&
      CHECKIN_ITEMS.every(
        (item) =>
          Number.isInteger(scores[item.key]) &&
          scores[item.key] >= 1 &&
          scores[item.key] <= 10,
      )
    );
  }

  // Tolerates anything (old versions, hand-edited files, null) and keeps
  // entries for metrics this version doesn't know, so they survive a round trip.
  function normalizeLog(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const settings =
      src.settings && typeof src.settings === "object" ? src.settings : {};
    const strength = {};
    if (settings.strength && typeof settings.strength === "object") {
      Object.entries(settings.strength).forEach(([slot, key]) => {
        if (typeof key === "string") strength[slot] = key;
      });
    }
    return {
      version: 1,
      settings: {
        baselineDate: isDayKey(settings.baselineDate) ? settings.baselineDate : null,
        strength,
        updatedAt: settings.updatedAt || null,
      },
      entries: list(src.entries)
        .filter(
          (e) =>
            e &&
            e.id != null &&
            typeof e.metric === "string" &&
            isDayKey(e.date) &&
            (e.deleted || Number.isFinite(e.value)),
        )
        .map((e) => ({ ...e })),
      checkins: list(src.checkins)
        .filter((c) => c && isDayKey(c.week) && validScores(c.scores))
        .map((c) => ({ ...c, scores: { ...c.scores } })),
    };
  }

  function readLog(storage) {
    try {
      return normalizeLog(JSON.parse(storage.getItem(STORAGE_KEY) || "null"));
    } catch (_) {
      return normalizeLog(null);
    }
  }

  function writeLog(storage, log) {
    storage.setItem(STORAGE_KEY, JSON.stringify(normalizeLog(log)));
  }

  const hasContent = (log) =>
    Boolean(
      log &&
        (log.entries.length || log.checkins.length || log.settings.baselineDate),
    );

  // Union of two devices' logs; the most recently edited copy of each record
  // wins. Removed readings stay as tombstones so they are not resurrected.
  function mergeLogs(a, b) {
    const left = normalizeLog(a);
    const right = normalizeLog(b);
    const newer = (x, y) => (stamp(y.updatedAt) > stamp(x.updatedAt) ? y : x);
    const union = (xs, ys, keyOf) => {
      const map = new Map();
      xs.concat(ys).forEach((item) => {
        const key = keyOf(item);
        map.set(key, map.has(key) ? newer(map.get(key), item) : item);
      });
      return Array.from(map.values());
    };
    return {
      version: 1,
      settings: newer(left.settings, right.settings),
      entries: union(left.entries, right.entries, (e) => String(e.id)),
      checkins: union(left.checkins, right.checkins, (c) => c.week),
    };
  }

  let idCounter = 0;
  const newId = (now) =>
    `${new Date(now).getTime().toString(36)}-${(idCounter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  function checkValue(metric, value) {
    if (!Number.isFinite(value)) return "Enter a number.";
    if (metric.min != null && value < metric.min) {
      return `That looks too low for ${metric.label.toLowerCase()}.`;
    }
    if (metric.max != null && value > metric.max) {
      return `That looks too high for ${metric.label.toLowerCase()}.`;
    }
    return null;
  }

  // Returns an error message, or null after adding the reading to `log`.
  function addEntry(log, { metric: metricKey, date, value, note }, now = new Date()) {
    const metric = METRIC_BY_KEY[metricKey];
    if (!metric) return "Unknown measurement.";
    if (!isDayKey(date)) return "Choose a date.";
    if (date > dayKey(now)) return "That date is in the future.";
    const number = metric.kind === "done" ? 1 : Number(value);
    const problem = metric.kind === "done" ? null : checkValue(metric, number);
    if (problem) return problem;
    log.entries.push({
      id: newId(now),
      metric: metricKey,
      date,
      value: number,
      note: String(note || "").trim().slice(0, 140),
      updatedAt: new Date(now).toISOString(),
    });
    return null;
  }

  function removeEntry(log, id, now = new Date()) {
    const entry = log.entries.find((e) => String(e.id) === String(id));
    if (!entry) return false;
    entry.deleted = true;
    entry.updatedAt = new Date(now).toISOString();
    return true;
  }

  function saveCheckin(log, date, scores, now = new Date()) {
    if (!validScores(scores)) return "Each score needs to be between 1 and 10.";
    const week = weekKey(date);
    const record = {
      week,
      scores: Object.fromEntries(CHECKIN_ITEMS.map((i) => [i.key, scores[i.key]])),
      updatedAt: new Date(now).toISOString(),
    };
    const index = log.checkins.findIndex((c) => c.week === week);
    if (index === -1) log.checkins.push(record);
    else log.checkins[index] = record;
    return null;
  }

  function updateSettings(log, changes, now = new Date()) {
    if (changes.baselineDate !== undefined) {
      if (!isDayKey(changes.baselineDate)) return "Choose a date.";
      if (changes.baselineDate > dayKey(now)) return "The baseline can't be in the future.";
      log.settings.baselineDate = changes.baselineDate;
    }
    if (changes.strength) {
      log.settings.strength = { ...log.settings.strength, ...changes.strength };
    }
    log.settings.updatedAt = new Date(now).toISOString();
    return null;
  }

  // Adds readings (from a file import), skipping any metric + day already logged.
  function importReadings(log, readings, now = new Date()) {
    const seen = new Set(
      log.entries.filter((e) => !e.deleted).map((e) => `${e.metric}|${e.date}`),
    );
    const added = {};
    readings.forEach((reading) => {
      const key = `${reading.metric}|${reading.date}`;
      if (seen.has(key)) return;
      if (addEntry(log, reading, now) === null) {
        seen.add(key);
        added[reading.metric] = (added[reading.metric] || 0) + 1;
      }
    });
    return added;
  }

  // ---------- smart-scale CSV ----------

  function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = "";
    let quoted = false;
    const source = String(text).replace(/^\uFEFF/, "");
    for (let i = 0; i < source.length; i += 1) {
      const char = source[i];
      if (quoted) {
        if (char === '"' && source[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else if (char === '"') quoted = false;
        else cell += char;
      } else if (char === '"') quoted = true;
      else if (char === ",") {
        row.push(cell);
        cell = "";
      } else if (char === "\n" || char === "\r") {
        if (char === "\r" && source[i + 1] === "\n") i += 1;
        row.push(cell);
        rows.push(row);
        row = [];
        cell = "";
      } else cell += char;
    }
    if (cell || row.length) {
      row.push(cell);
      rows.push(row);
    }
    return rows.filter((r) => r.some((c) => c.trim()));
  }

  const MEMBER_COLUMN = /^(family members?|user|name|profile)$/i;

  // People in a shared scale export: [{ name, readings }], most readings first.
  function scaleMembers(text) {
    const rows = parseCsv(text);
    const column = rows.length ? rows[0].findIndex((h) => MEMBER_COLUMN.test(h.trim())) : -1;
    if (column === -1) return [];
    const counts = new Map();
    rows.slice(1).forEach((row) => {
      const name = String(row[column] || "").trim();
      if (name) counts.set(name, (counts.get(name) || 0) + 1);
    });
    return Array.from(counts, ([name, readings]) => ({ name, readings })).sort(
      (a, b) => b.readings - a.readings || a.name.localeCompare(b.name),
    );
  }

  /**
   * Reads a smart-scale export: a date/time column, "WEIGHT (lbs|kg)" and
   * optionally "MUSCLE MASS (lbs|kg)". Returns one reading per metric per day
   * (the earliest, i.e. the morning weigh-in), in kg.
   *
   * A household scale exports everyone in one file. Pass `member` to pick a
   * person; with several people and no choice this throws an error whose
   * `members` lists them, rather than blending their readings.
   */
  function parseScaleCsv(text, member) {
    const rows = parseCsv(text);
    if (rows.length < 2) throw new Error("That file has no readings in it.");
    const header = rows[0].map((h) => h.trim());
    const find = (pattern) => header.findIndex((h) => pattern.test(h));
    const memberCol = find(MEMBER_COLUMN);
    const members = scaleMembers(text);
    if (members.length > 1 && !members.some((m) => m.name === member)) {
      throw Object.assign(
        new Error(`That file has readings for ${members.length} people.`),
        { members },
      );
    }
    const timeCol = find(/^(time|date|timestamp)\b/i);
    const columns = [
      ["bodyWeight", find(/^(body )?weight\b(?!.*%)/i)],
      ["muscleMass", find(/^muscle mass\b(?!.*%)/i)],
    ].filter(([, index]) => index !== -1);
    if (timeCol === -1 || !columns.some(([metric]) => metric === "bodyWeight")) {
      throw new Error("Couldn't find date and weight columns in that file.");
    }
    const toKg = (index) => (/\blbs?\b|pounds/i.test(header[index]) ? LB_TO_KG : 1);

    const byKey = new Map();
    rows.slice(1).forEach((row) => {
      if (members.length > 1 && String(row[memberCol] || "").trim() !== member) return;
      const when = new Date(String(row[timeCol] || "").trim().replace(" ", "T"));
      if (Number.isNaN(when.getTime())) return;
      columns.forEach(([metric, index]) => {
        const value = Number(row[index]) * toKg(index);
        if (!(value > 0)) return;
        const key = `${metric}|${dayKey(when)}`;
        const existing = byKey.get(key);
        if (!existing || when < existing.when) {
          byKey.set(key, {
            when,
            metric,
            date: dayKey(when),
            value: Math.round(value * 100) / 100,
          });
        }
      });
    });
    return Array.from(byKey.values())
      .sort((a, b) => a.when - b.when)
      .map(({ metric, date, value }) => ({ metric, date, value }));
  }

  // ---------- strength benchmarks ----------

  // `candidates`: [{ key, name, sessions, lastTs }] for every logged exercise.
  function resolveStrength(log, candidates) {
    const chosen = (log && log.settings && log.settings.strength) || {};
    const byKey = new Map(candidates.map((c) => [c.key, c]));
    return STRENGTH_SLOTS.map((slot) => {
      const explicit = chosen[slot.key];
      if (explicit === "none") return { slot, key: null, name: null, auto: false };
      if (explicit && byKey.has(explicit)) {
        return { slot, key: explicit, name: byKey.get(explicit).name, auto: false };
      }
      for (const pattern of slot.match) {
        const hits = candidates.filter(
          (c) => pattern.test(c.name) && !(slot.exclude && slot.exclude.test(c.name)),
        );
        if (hits.length) {
          hits.sort((a, b) => b.sessions - a.sessions || b.lastTs - a.lastTs);
          return { slot, key: hits[0].key, name: hits[0].name, auto: true };
        }
      }
      return { slot, key: null, name: null, auto: true };
    });
  }

  // Candidates from the tracker's raw `workoutSessions` records.
  function candidatesFromSessions(rawSessions) {
    const map = new Map();
    list(rawSessions).forEach((session) => {
      const name = String((session && session.exerciseName) || "").trim();
      if (!name || !list(session.sets).length) return;
      const key = name.toLowerCase();
      const row = map.get(key) || { key, name, sessions: 0, lastTs: 0 };
      const ts = stamp(session.date);
      row.sessions += 1;
      if (ts >= row.lastTs) {
        row.lastTs = ts;
        row.name = name;
      }
      map.set(key, row);
    });
    return Array.from(map.values());
  }

  // Candidates from a WorkoutData dataset.
  const candidatesFromDataset = (ds) =>
    Array.from(ds.exercises.values(), (exercise) => ({
      key: exercise.key,
      name: exercise.name,
      sessions: exercise.sessions.length,
      lastTs: exercise.sessions[exercise.sessions.length - 1].ts,
    }));

  // Sets are { reps, weight }. Skips lighter warm-up sets.
  function firstWorkingSet(sets) {
    const top = Math.max(0, ...sets.map((set) => set.weight));
    if (!(top > 0)) return sets[0] || null;
    return sets.find((set) => set.weight >= top * WORKING_SET_RATIO) || null;
  }

  function median(values) {
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  const round1 = (n) => Math.round(n * 10) / 10;

  /**
   * One benchmark exercise against its baseline.
   *
   * Each session is reduced to its first working set, then to one comparable
   * number: estimated 1RM for weighted lifts (Epley), reps for bodyweight
   * moves.
   *
   * Baseline: the median of the last three sessions on or before
   * `baselineDate`, or of the first three sessions if there are none.
   *
   * Reps in reserve are added to the reps, so a grind and an easy set are
   * not treated as equal, but only when both sides of the comparison have
   * them: three baseline sessions with RIR (starting within RIR_START_DAYS
   * of the plain baseline), a later one, and RIR on one of the last two
   * sessions. Otherwise weight and reps alone are compared (`basis: "reps"`).
   */
  function strengthBenchmark(exercise, baselineDate) {
    const weighted = exercise.weighted;
    const all = exercise.sessions
      .map((session) => {
        const set = firstWorkingSet(session.sets);
        if (!set || (weighted && !(set.weight > 0))) return null;
        return {
          ts: session.ts,
          day: session.day,
          workoutName: session.workoutName,
          reps: set.reps,
          weight: set.weight,
          rir: session.rir == null ? null : session.rir,
        };
      })
      .filter(Boolean);
    const empty = { weighted, unit: weighted ? "kg" : "reps", points: [], status: "none" };
    if (!all.length) return empty;

    const onOrBefore = (points) => points.filter((p) => p.day <= baselineDate);
    const pick = (points) => {
      const before = onOrBefore(points);
      const base = before.length
        ? before.slice(-BASELINE_SESSIONS)
        : points.slice(0, BASELINE_SESSIONS);
      const lastBase = base[base.length - 1];
      return { base, pool: points.filter((p) => p.ts > lastBase.ts) };
    };
    const withRir = all.filter((p) => p.rir != null);
    const plain = pick(all);
    const effort = withRir.length ? pick(withRir) : null;
    const lastOf = (points) => points[points.length - 1];
    const rirLate = Boolean(
      effort &&
        lastOf(effort.base).ts > lastOf(plain.base).ts + RIR_START_DAYS * DAY_MS,
    );
    const useEffort =
      effort &&
      !rirLate &&
      effort.pool.length > 0 &&
      effort.base.length >= plain.base.length &&
      all.slice(-2).some((p) => p.rir != null);
    const basis = useEffort ? "rir" : "reps";
    const { base, pool } = useEffort ? effort : plain;

    const capacity = (p) => {
      const reps = p.reps + (basis === "rir" ? p.rir : 0);
      return weighted ? p.weight * (1 + reps / 30) : reps;
    };
    const baseline = median(base.map(capacity));
    const changeOf = (p) => (capacity(p) - baseline) / baseline;
    const points = all
      .filter((p) => basis === "reps" || p.rir != null)
      .map((p) => ({
        ...p,
        value: round1(capacity(p)),
        change: changeOf(p),
        role: base.includes(p) ? "base" : pool.includes(p) ? "after" : "before",
      }));

    const streak = (test) => {
      let count = 0;
      for (let i = pool.length - 1; i >= 0 && test(changeOf(pool[i])); i -= 1) count += 1;
      return count;
    };
    const lowStreak = streak((c) => c <= -STRENGTH_THRESHOLD + 1e-9);
    const highStreak = streak((c) => c >= STRENGTH_THRESHOLD - 1e-9);
    let status = "stable";
    if (!pool.length) status = "baseline";
    else if (lowStreak >= STREAK_SESSIONS) status = "down";
    else if (lowStreak >= 1) status = "weak";
    else if (highStreak >= STREAK_SESSIONS) status = "up";

    return {
      weighted,
      unit: weighted ? "kg" : "reps",
      basis,
      status,
      lowStreak,
      baseline: round1(baseline),
      baselineSessions: base.length,
      baselineFromTs: base[0].ts,
      baselineToTs: base[base.length - 1].ts,
      sessionsAfter: pool.length,
      latest: all[all.length - 1],
      latestChange: pool.length ? changeOf(pool[pool.length - 1]) : null,
      rirLogged: withRir.length,
      rirLate,
      points,
    };
  }

  // ---------- measurements ----------

  const liveEntries = (log, metricKey) =>
    log.entries
      .filter((e) => e.metric === metricKey && !e.deleted)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : stamp(a.updatedAt) - stamp(b.updatedAt)));

  // Readings as chart points. Weekly metrics collapse to one average per week.
  function metricPoints(log, metric) {
    const entries = liveEntries(log, metric.key);
    if (!metric.weekly) {
      return entries.map((e) => ({
        day: e.date,
        ts: parseDayKey(e.date).getTime(),
        value: e.value,
        note: e.note || "",
      }));
    }
    const weeks = new Map();
    entries.forEach((e) => {
      const week = weekKey(e.date);
      const bucket = weeks.get(week) || { day: week, total: 0, count: 0 };
      bucket.total += e.value;
      bucket.count += 1;
      weeks.set(week, bucket);
    });
    return Array.from(weeks.values(), (w) => ({
      day: w.day,
      ts: parseDayKey(w.day).getTime(),
      value: Math.round((w.total / w.count) * 100) / 100,
      count: w.count,
      note: "",
    }));
  }

  /**
   * One measurement against its baseline: the last reading on or before
   * `baselineDate`, or the first reading if there are none.
   * Status: "down" when the last two readings are both worse than baseline by
   * the metric's threshold, "dip" when only the latest is, "up" when the
   * latest is better by it, otherwise "steady". "context" metrics have no
   * good direction.
   */
  function metricSummary(log, metric, baselineDate, now = new Date()) {
    const entries = liveEntries(log, metric.key);
    const today = dayKey(now);
    const last = entries[entries.length - 1] || null;
    const daysSince = last ? daysBetween(today, last.date) : null;
    const summary = {
      metric,
      entries,
      points: [],
      status: "none",
      latest: null,
      baseline: null,
      change: null,
      daysSince,
      due: last ? daysSince >= metric.cadenceDays : false,
    };
    if (!entries.length || metric.kind === "done") return summary;

    const points = metricPoints(log, metric);
    const anchor = metric.weekly ? weekKey(baselineDate) : baselineDate;
    let baseIndex = 0;
    points.forEach((p, i) => {
      if (p.day <= anchor) baseIndex = i;
    });
    const base = points[baseIndex];
    const after = points.slice(baseIndex + 1);
    const latest = points[points.length - 1];
    const threshold = metric.threshold || 0.05;
    // Positive means better, whichever direction "better" is.
    const gain = (p) => {
      const change = (p.value - base.value) / base.value;
      return metric.better === "lower" ? -change : change;
    };

    summary.points = points.map((p, i) => ({ ...p, role: i === baseIndex ? "base" : i < baseIndex ? "before" : "after" }));
    summary.latest = latest;
    summary.baseline = base;
    summary.change = after.length ? (latest.value - base.value) / base.value : null;
    if (!metric.better) summary.status = "context";
    else if (!after.length) summary.status = "baseline";
    else if (after.length >= 2 && after.slice(-2).every((p) => gain(p) <= -threshold + 1e-9)) {
      summary.status = "down";
    } else if (gain(latest) <= -threshold + 1e-9) summary.status = "dip";
    else if (gain(latest) >= threshold - 1e-9) summary.status = "up";
    else summary.status = "steady";
    return summary;
  }

  // ---------- weekly check-in ----------

  const overallOf = (scores) =>
    CHECKIN_ITEMS.reduce((sum, item) => sum + scores[item.key], 0) / CHECKIN_ITEMS.length;

  /**
   * Wellbeing trend: the average of the first two check-ins from the baseline
   * week onwards, against the average of the latest one or two.
   */
  function checkinSummary(log, baselineDate, now = new Date()) {
    const all = log.checkins
      .filter((c) => !c.deleted)
      .slice()
      .sort((a, b) => (a.week < b.week ? -1 : 1))
      .map((c) => ({
        week: c.week,
        ts: parseDayKey(c.week).getTime(),
        scores: c.scores,
        overall: overallOf(c.scores),
      }));
    const thisWeek = weekKey(now);
    const fromBaseline = all.filter((c) => c.week >= weekKey(baselineDate));
    const phase = fromBaseline.length ? fromBaseline : all;
    const summary = {
      all,
      current: all.find((c) => c.week === thisWeek) || null,
      latest: all[all.length - 1] || null,
      dueThisWeek: !all.some((c) => c.week === thisWeek),
      status: all.length ? "baseline" : "none",
      baseline: null,
      recent: null,
      change: null,
    };
    if (phase.length < 3) return summary;
    const mean = (items) => items.reduce((n, c) => n + c.overall, 0) / items.length;
    summary.baseline = mean(phase.slice(0, 2));
    summary.recent = mean(phase.slice(-Math.min(2, phase.length - 2)));
    summary.change = summary.recent - summary.baseline;
    summary.status =
      summary.change >= WELLBEING_SHIFT - 1e-9
        ? "up"
        : summary.change <= -WELLBEING_SHIFT + 1e-9
          ? "down"
          : "steady";
    return summary;
  }

  function checkinText(scores, weekLabel) {
    return [`Weekly physical wellbeing check-in (${weekLabel})`]
      .concat(CHECKIN_ITEMS.map((item) => `${item.label}: ${scores[item.key]}/10`))
      .concat(`Overall wellbeing score: ${overallOf(scores).toFixed(1)}/10`)
      .join("\n");
  }

  // ---------- schedule ----------

  function dueItems(log, metrics, checkin, baselineDate, now = new Date()) {
    const today = dayKey(now);
    const thisWeek = weekKey(now);
    const weighIns = new Set(
      liveEntries(log, "bodyWeight")
        .filter((e) => weekKey(e.date) === thisWeek)
        .map((e) => e.date),
    ).size;

    const groups = GROUPS.map((group) => {
      const members = METRICS.filter((m) => m.group === group.key && !m.weekly);
      const started = members.filter((m) => metrics[m.key].entries.length);
      const due = started.filter((m) => metrics[m.key].due);
      return {
        key: group.key,
        label: group.label,
        state: !started.length ? "new" : due.length ? "due" : "ok",
        due: due.map((m) => m.key),
      };
    });

    const daysIn = Math.max(0, daysBetween(today, baselineDate));
    const cycle = REVIEW_WEEKS * 7;
    const completed = Math.floor(daysIn / cycle);
    return {
      checkin: checkin.dueThisWeek,
      weighIns: { done: weighIns, target: WEIGH_INS_PER_WEEK },
      groups,
      weeksIn: Math.floor(daysIn / 7) + 1,
      // Due during the week after each eight-week mark.
      reviewDue: completed >= 1 && daysIn % cycle < 7,
      nextReview: dayKey(
        new Date(parseDayKey(baselineDate).getTime() + (completed + 1) * cycle * DAY_MS + DAY_MS / 2),
      ),
    };
  }

  // ---------- verdict ----------

  /**
   * Applies the "when to intervene" rules, most serious first:
   *   investigate  a strength benchmark is down 5%+ on three sessions running
   *   review       arm or thigh is down on the last two measurements
   *   working      strength is holding and wellbeing or mobility has improved
   *   steady       strength is holding
   *   collecting   no benchmark has a session after its baseline yet
   */
  function verdict(strength, metrics, checkin) {
    const withStatus = (status) => strength.filter((b) => b.result.status === status);
    const down = withStatus("down");
    const weak = withStatus("weak");
    const tracked = strength.filter((b) => ["stable", "up", "weak"].includes(b.result.status));
    const muscleDown = METRICS.filter((m) => m.muscle && metrics[m.key].status === "down");
    const mobilityUp = METRICS.filter(
      (m) => m.group === "mobility" && metrics[m.key].status === "up",
    );
    const wellbeingUp = checkin.status === "up";

    let level = "steady";
    if (down.length) level = "investigate";
    else if (muscleDown.length) level = "review";
    else if (!tracked.length) level = "collecting";
    else if ((wellbeingUp || mobilityUp.length) && checkin.status !== "down") level = "working";

    return {
      level,
      down: down.map((b) => b.name),
      weak: weak.map((b) => b.name),
      tracked: tracked.length,
      assigned: strength.filter((b) => b.key).length,
      muscleDown: muscleDown.map((m) => m.label),
      mobilityUp: mobilityUp.map((m) => m.label),
      wellbeing: checkin.status,
    };
  }

  // Everything the dashboard shows, from a WorkoutData dataset and a log.
  function summarize(ds, rawLog, now = new Date()) {
    const log = normalizeLog(rawLog);
    const baselineDate = log.settings.baselineDate || dayKey(now);
    const strength = resolveStrength(log, candidatesFromDataset(ds)).map((slot) => ({
      ...slot,
      result: slot.key
        ? strengthBenchmark(ds.exercises.get(slot.key), baselineDate)
        : { status: "none", points: [] },
    }));
    const metrics = Object.fromEntries(
      METRICS.map((metric) => [metric.key, metricSummary(log, metric, baselineDate, now)]),
    );
    const checkin = checkinSummary(log, baselineDate, now);
    return {
      baselineDate,
      strength,
      metrics,
      checkin,
      due: dueItems(log, metrics, checkin, baselineDate, now),
      verdict: verdict(strength, metrics, checkin),
    };
  }

  return {
    STORAGE_KEY,
    STRENGTH_THRESHOLD,
    STREAK_SESSIONS,
    STRENGTH_SLOTS,
    GROUPS,
    METRICS,
    METRIC_BY_KEY,
    CHECKIN_ITEMS,
    dayKey,
    parseDayKey,
    weekKey,
    normalizeLog,
    readLog,
    writeLog,
    hasContent,
    mergeLogs,
    addEntry,
    removeEntry,
    saveCheckin,
    updateSettings,
    importReadings,
    scaleMembers,
    parseScaleCsv,
    resolveStrength,
    candidatesFromSessions,
    candidatesFromDataset,
    firstWorkingSet,
    strengthBenchmark,
    metricPoints,
    metricSummary,
    overallOf,
    checkinSummary,
    checkinText,
    dueItems,
    verdict,
    summarize,
  };
});
