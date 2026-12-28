/*
 * Maintenance benchmarks: tracks outcomes (is strength, body weight and
 * fitness holding up?) alongside the workout log, which tracks inputs.
 *
 * No DOM access, so it runs in the browser (as `window.BenchmarkData`) and in
 * Node (`require("./benchmark-data.js")`). Strength benchmarks are read from a
 * WorkoutData dataset. Body weight comes from the smart-scale feed in
 * data/weight.json (written by scripts/fetch-weight.mjs). Everything else
 * lives in one log object stored under STORAGE_KEY:
 *
 *   { version, settings: { baselineDate, strength: { slot: exerciseKey } },
 *     entries:  [{ id, metric, date, value, note, updatedAt, deleted? }],
 *     checkins: [{ week, scores: { energy, ... }, updatedAt }] }
 *
 * Log:    readLog(), writeLog(), normalizeLog(), mergeLogs(), addEntry(),
 *         removeEntry(), saveCheckin(), updateSettings()
 * Views:  summarize() and its parts: resolveStrength(), strengthBenchmark(),
 *         metricSummary(), checkinSummary(), dueItems(), verdict()
 * Scale:  parseCsv(), scaleMembers(), parseScaleRows(), withWeightFeed()
 */
(function (root, factory) {
  const node = typeof module === "object" && module.exports;
  const api = factory(node ? require("./exercise-names.js") : root.ExerciseNames);
  if (node) module.exports = api;
  else root.BenchmarkData = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (ExerciseNames) {
  "use strict";

  const STORAGE_KEY = "maintenanceLog";
  const DAY_MS = 86400000;
  const LB_TO_KG = 0.45359237;

  // "Down by around 5-10% across three comparable sessions" is the trigger.
  const STRENGTH_THRESHOLD = 0.05;
  const STREAK_SESSIONS = 3;
  const BASELINE_SESSIONS = 3;
  // Share of the baseline that counts as a real change in a measurement.
  const METRIC_THRESHOLD = 0.05;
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
    { key: "weight", label: "Body weight" },
    { key: "cardio", label: "Cardiovascular fitness" },
  ];

  // `better` says which direction is good; null means context only.
  // `auto` metrics are fed from the smart-scale feed, not typed in.
  const METRICS = [
    {
      key: "bodyWeight", cadence: "3 mornings a week", group: "weight", label: "Body weight",
      unit: "kg", better: null, weekly: true, auto: true, cadenceDays: 7, min: 30, max: 250,
      hint: "Updated automatically from your smart scale. The weekly average is what counts.",
    },
    {
      key: "restingHr", cadence: "Weekly", group: "cardio", label: "Resting heart rate",
      unit: "bpm", better: "lower", cadenceDays: 7, min: 25, max: 130,
      hint: "Weekly average from your watch.",
    },
    {
      key: "vo2max", cadence: "Monthly", group: "cardio", label: "Estimated VO₂ max",
      unit: "ml/kg/min", better: "higher", cadenceDays: 28, min: 10, max: 95,
      hint: "Monthly, from your watch. Read the trend, not the single figure.",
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
        // Before 1.35.1 a key was the lower-case name.
        if (typeof key === "string") strength[slot] = ExerciseNames.key(key);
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
    const number = Number(value);
    const problem = checkValue(metric, number);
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

  // ---------- smart-scale readings ----------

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
  const SHEET_EPOCH = Date.UTC(1899, 11, 30);

  const dataRows = (rows) =>
    list(rows).filter(
      (row) => Array.isArray(row) && row.some((cell) => String(cell ?? "").trim()),
    );

  // People in a shared scale table: [{ name, readings }], most readings first.
  function scaleMembers(rows) {
    const table = dataRows(rows);
    const column = table.length
      ? table[0].findIndex((h) => MEMBER_COLUMN.test(String(h).trim()))
      : -1;
    if (column === -1) return [];
    const counts = new Map();
    table.slice(1).forEach((row) => {
      const name = String(row[column] ?? "").trim();
      if (name) counts.set(name, (counts.get(name) || 0) + 1);
    });
    return Array.from(counts, ([name, readings]) => ({ name, readings })).sort(
      (a, b) => b.readings - a.readings || a.name.localeCompare(b.name),
    );
  }

  // A time cell as { day, order }: text such as "2026-03-14 06:17:25", or a
  // spreadsheet serial number (days since 30 Dec 1899). null if it is neither.
  // `order` is the fraction of the day, used to find the earliest reading.
  function scaleTime(cell) {
    if (typeof cell === "number" && Number.isFinite(cell) && cell > 0) {
      const d = new Date(SHEET_EPOCH + Math.floor(cell) * DAY_MS);
      return {
        day: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
        order: cell % 1,
      };
    }
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(
      String(cell ?? "").trim(),
    );
    if (!match) return null;
    const [, y, m, d, hh = 0, mm = 0, ss = 0] = match;
    return {
      day: `${y}-${m}-${d}`,
      order: (Number(hh) * 3600 + Number(mm) * 60 + Number(ss)) / 86400,
    };
  }

  /**
   * Body-weight readings from a smart-scale table: a header row, then rows
   * with a date/time column and "WEIGHT (lbs|kg)". Returns
   * { readings: [{ date, kg }], skipped }: one reading per day (the earliest,
   * i.e. the morning weigh-in), oldest first. `skipped` counts rows with an
   * unreadable date or an implausible weight.
   *
   * A household scale records everyone in one table. Pass `member` to pick a
   * person; with several people and no valid choice this throws an error
   * whose `members` lists them, rather than blending their readings.
   */
  function parseScaleRows(rows, member) {
    const table = dataRows(rows);
    if (table.length < 2) throw new Error("There are no readings in that data.");
    const header = table[0].map((h) => String(h).trim());
    const find = (pattern) => header.findIndex((h) => pattern.test(h));
    const timeCol = find(/^(time|date|timestamp)\b/i);
    const weightCol = find(/^(body )?weight\b(?!.*%)/i);
    if (timeCol === -1 || weightCol === -1) {
      throw new Error("Couldn't find date and weight columns in that data.");
    }
    const memberCol = find(MEMBER_COLUMN);
    const members = scaleMembers(table);
    if (members.length > 1 && !members.some((m) => m.name === member)) {
      throw Object.assign(
        new Error(`That data has readings for ${members.length} people.`),
        { members },
      );
    }
    const toKg = /\blbs?\b|pounds/i.test(header[weightCol]) ? LB_TO_KG : 1;
    const { min, max } = METRIC_BY_KEY.bodyWeight;

    const byDay = new Map();
    let skipped = 0;
    table.slice(1).forEach((row) => {
      if (members.length > 1 && String(row[memberCol] ?? "").trim() !== member) return;
      const time = scaleTime(row[timeCol]);
      const kg = Math.round(Number(row[weightCol]) * toKg * 100) / 100;
      if (!time || !(kg >= min && kg <= max)) {
        skipped += 1;
        return;
      }
      const existing = byDay.get(time.day);
      if (!existing || time.order < existing.order) {
        byDay.set(time.day, { date: time.day, kg, order: time.order });
      }
    });
    return {
      readings: Array.from(byDay.values())
        .sort((a, b) => (a.date < b.date ? -1 : 1))
        .map(({ date, kg }) => ({ date, kg })),
      skipped,
    };
  }

  // The log with the smart-scale feed ([{ date, kg }]) as its body-weight
  // readings. A reading typed in by hand is kept only on days the feed lacks.
  function withWeightFeed(log, readings) {
    const feed = list(readings).filter(
      (r) => r && isDayKey(r.date) && Number.isFinite(r.kg),
    );
    if (!feed.length) return log;
    const days = new Set(feed.map((r) => r.date));
    return {
      ...log,
      entries: log.entries
        .filter((e) => !(e.metric === "bodyWeight" && days.has(e.date)))
        .concat(
          feed.map((r) => ({
            id: `feed-${r.date}`,
            metric: "bodyWeight",
            date: r.date,
            value: r.kg,
            feed: true,
          })),
        ),
    };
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

  // Whether a name belongs to a slot, by any of its patterns.
  const fitsSlot = (slot, name) =>
    slot.match.some((pattern) => pattern.test(name)) && !(slot.exclude && slot.exclude.test(name));

  // Candidates from the tracker's raw `workoutSessions` records.
  function candidatesFromSessions(rawSessions) {
    const map = new Map();
    list(rawSessions).forEach((session) => {
      const name = String((session && session.exerciseName) || "").trim();
      if (!name || !list(session.sets).length) return;
      const key = ExerciseNames.key(name);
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
   * METRIC_THRESHOLD, "dip" when only the latest is, "up" when the latest is
   * better by it, otherwise "steady". "context" metrics have no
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
    if (!entries.length) return summary;

    const points = metricPoints(log, metric);
    const anchor = metric.weekly ? weekKey(baselineDate) : baselineDate;
    let baseIndex = 0;
    points.forEach((p, i) => {
      if (p.day <= anchor) baseIndex = i;
    });
    const base = points[baseIndex];
    const after = points.slice(baseIndex + 1);
    const latest = points[points.length - 1];
    const threshold = METRIC_THRESHOLD;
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

    // Only measurements that are typed in can be "due".
    const groups = GROUPS.map((group) => {
      const members = METRICS.filter((m) => m.group === group.key && !m.auto);
      if (!members.length) return null;
      const started = members.filter((m) => metrics[m.key].entries.length);
      const due = started.filter((m) => metrics[m.key].due);
      return {
        key: group.key,
        label: group.label,
        state: !started.length ? "new" : due.length ? "due" : "ok",
        due: due.map((m) => m.key),
      };
    }).filter(Boolean);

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
   *   working      strength is holding and the check-in scores have improved
   *   steady       strength is holding
   *   collecting   no benchmark has a session after its baseline yet
   */
  function verdict(strength, checkin) {
    const withStatus = (status) => strength.filter((b) => b.result.status === status);
    const down = withStatus("down");
    const weak = withStatus("weak");
    const tracked = strength.filter((b) => ["stable", "up", "weak"].includes(b.result.status));

    let level = "steady";
    if (down.length) level = "investigate";
    else if (!tracked.length) level = "collecting";
    else if (checkin.status === "up") level = "working";

    return {
      level,
      down: down.map((b) => b.name),
      weak: weak.map((b) => b.name),
      tracked: tracked.length,
      assigned: strength.filter((b) => b.key).length,
      wellbeing: checkin.status,
    };
  }

  // Everything the dashboard shows, from a WorkoutData dataset, a log and
  // (optionally) the smart-scale feed's readings.
  function summarize(ds, rawLog, now = new Date(), weightReadings = null) {
    const log = withWeightFeed(normalizeLog(rawLog), weightReadings);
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
      verdict: verdict(strength, checkin),
    };
  }

  return {
    STORAGE_KEY,
    STRENGTH_THRESHOLD,
    METRIC_THRESHOLD,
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
    parseCsv,
    scaleMembers,
    parseScaleRows,
    withWeightFeed,
    resolveStrength,
    fitsSlot,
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
