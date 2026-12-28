/*
 * What a trainer's page is given: every logged set, packed small.
 *
 * In: exercise names, dates, sets, reps, weights and reps in reserve; the
 * name and note on the report; the benchmark choices; and, only if ticked, body weight,
 * watch readings and check-in scores. Out: workout names and notes, notes on
 * readings, and everything else the tracker stores.
 *
 * collect(raw, log, scaleReadings, options) -> share
 * encode(share)  -> text, a few kilobytes for a year of training. It is
 *                   what share-drive.js keeps in Google Drive.
 * decode(text)   -> share, or throws an Error worded for the reader
 * toRaw(share)   -> raw data for WorkoutData.build(), with its maintenanceLog
 *
 * A phone and the trainer's browser can be on different releases: if the
 * packing changes, use a new VERSION and keep reading this one.
 *
 * No DOM access; `window.ShareData` or `require()` in Node.
 */
(function (root, factory) {
  const node = typeof module === "object" && module.exports;
  const api = factory(
    node ? require("./workout-data.js") : root.WorkoutData,
    node ? require("./benchmark-data.js") : root.BenchmarkData,
  );
  if (node) module.exports = api;
  else root.ShareData = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (WD, BD) {
  "use strict";

  const VERSION = "1";
  // Ends every text, so a cut-off one is noticed.
  const END = "z";
  const MAX_BYTES = 4e6;
  const EPOCH = Date.UTC(2000, 0, 1);
  const DAY_MS = 86400000;

  const dayNumber = (key) => Math.round((Date.parse(`${key}T00:00:00Z`) - EPOCH) / DAY_MS);
  const dayFrom = (n) => new Date(EPOCH + n * DAY_MS).toISOString().slice(0, 10);

  // ---------- collect ----------

  function collect(raw, rawLog, scaleReadings, { now, period, name = "", note = "", body = true }) {
    const ds = WD.build(raw);
    const log = BD.withWeightFeed(BD.normalizeLog(rawLog), scaleReadings);
    const workouts = [];
    const workoutOf = (key) => {
      if (!workouts.includes(key)) workouts.push(key);
      return workouts.indexOf(key);
    };
    return {
      day: WD.dayKey(now),
      period,
      name: name.trim(),
      note: note.trim(),
      baselineDate: log.settings.baselineDate,
      strength: log.settings.strength,
      exercises: Array.from(ds.exercises.values(), (exercise) => ({
        name: exercise.name,
        region: exercise.region,
        sessions: exercise.sessions.map((session) => ({
          day: session.day,
          // Which workout, as a number: enough to count them.
          workout: workoutOf(session.workoutKey),
          rir: session.rir,
          sets: session.sets,
        })),
      })),
      // Finished workouts whose sets are gone still count towards totals.
      extra: ds.workoutDays.filter((d) => d.summaryOnly).map((d) => ({
        day: d.day, workout: workoutOf(d.workoutKey), sets: d.setCount, reps: Math.round(d.reps), volume: Math.round(d.volume),
      })),
      readings: body
        ? log.entries.filter((e) => !e.deleted && BD.METRIC_BY_KEY[e.metric]).map((e) => ({ metric: e.metric, day: e.date, value: e.value }))
        : [],
      checkins: body
        ? log.checkins.filter((c) => !c.deleted).map((c) => ({ week: c.week, scores: BD.CHECKIN_ITEMS.map((i) => c.scores[i.key]) }))
        : [],
    };
  }

  // ---------- numbers <-> bytes ----------

  const REGIONS = WD.REGIONS.map((r) => r.key);
  const METRICS = BD.METRICS.map((m) => m.key);

  // Whole numbers, small ones in one byte. Each kind of number has its own
  // stream: alike values side by side compress far better.
  const STREAMS = ["count", "day", "workout", "rir", "size", "reps", "weight", "other"];

  function writer() {
    const streams = Object.fromEntries(STREAMS.map((name) => [name, []]));
    const put = (name, value) => {
      let n = Math.round(value) || 0;
      n = n < 0 ? -n * 2 - 1 : n * 2;
      while (n > 127) {
        streams[name].push((n % 128) | 128);
        n = Math.floor(n / 128);
      }
      streams[name].push(n);
    };
    return { streams, put };
  }

  function reader(streams) {
    const at = {};
    return (name) => {
      let n = 0;
      let scale = 1;
      for (;;) {
        const byte = streams[name][at[name] || 0];
        if (byte === undefined || scale > 2 ** 42) throw new Error("cut off");
        at[name] = (at[name] || 0) + 1;
        n += (byte & 127) * scale;
        if (byte < 128) break;
        scale *= 128;
      }
      return n % 2 ? -(n + 1) / 2 : n / 2;
    };
  }

  function pack(share) {
    const { streams, put } = writer();
    share.exercises.forEach((exercise) => {
      put("count", exercise.sessions.length);
      let day = 0;
      let reps = 0;
      let weight = 0;
      exercise.sessions.forEach((session) => {
        const n = dayNumber(session.day);
        put("day", n - day);
        day = n;
        put("workout", session.workout);
        put("rir", session.rir == null ? 0 : session.rir + 1);
        put("size", session.sets.length);
        session.sets.forEach((set) => {
          put("reps", set.reps - reps);
          reps = Math.round(set.reps);
          const grams = Math.round(set.weight * 100);
          put("weight", grams - weight);
          weight = grams;
        });
      });
    });
    const groups = [
      share.extra.map((e) => [dayNumber(e.day), e.workout, e.sets, e.reps, e.volume]),
      share.readings.map((r) => [METRICS.indexOf(r.metric), dayNumber(r.day), r.value * 100]),
      share.checkins.map((c) => [dayNumber(c.week), ...c.scores]),
    ];
    groups.forEach((rows) => {
      put("other", rows.length);
      const previous = [];
      rows.forEach((row) => row.forEach((value, i) => {
        put("other", Math.round(value) - (previous[i] || 0));
        previous[i] = Math.round(value);
      }));
    });
    const head = JSON.stringify({
      d: share.day, p: share.period, w: share.name, n: share.note, b: share.baselineDate, s: share.strength,
      e: share.exercises.map((e) => e.name),
      r: share.exercises.map((e) => REGIONS.indexOf(e.region)).join(""),
      l: STREAMS.map((name) => streams[name].length),
    });
    const text = new TextEncoder().encode(head);
    return Uint8Array.from([
      text.length & 255, (text.length >> 8) & 255, (text.length >> 16) & 255,
      ...text, ...STREAMS.flatMap((name) => streams[name]),
    ]);
  }

  function unpack(bytes) {
    const size = bytes[0] | (bytes[1] << 8) | (bytes[2] << 16);
    const head = JSON.parse(new TextDecoder().decode(bytes.subarray(3, 3 + size)));
    const streams = {};
    let at = 3 + size;
    STREAMS.forEach((name, i) => {
      streams[name] = bytes.subarray(at, at + head.l[i]);
      at += head.l[i];
    });
    const take = reader(streams);
    // A count can't be larger than the bytes that are left to fill it.
    const times = (n, make) => {
      if (n < 0 || n > bytes.length) throw new Error("bad count");
      return Array.from({ length: n }, make);
    };
    const exercises = head.e.map((name, i) => {
      let day = 0;
      let reps = 0;
      let weight = 0;
      return {
        name: String(name).slice(0, 200),
        region: REGIONS[Number(head.r[i])] || "other",
        sessions: times(take("count"), () => {
          day += take("day");
          const workout = take("workout");
          const rir = take("rir");
          return {
            day: dayFrom(day), workout, rir: rir ? rir - 1 : null,
            sets: times(take("size"), () => {
              reps += take("reps");
              weight += take("weight");
              return { reps, weight: weight / 100 };
            }),
          };
        }),
      };
    });
    const rows = (width) => {
      const previous = new Array(width).fill(0);
      return times(take("other"), () => previous.map((_, i) => (previous[i] += take("other"))));
    };
    return {
      day: String(head.d),
      period: WD.isPeriod(head.p) ? head.p : "30",
      name: String(head.w || "").slice(0, 100),
      note: String(head.n || "").slice(0, 1000),
      baselineDate: head.b,
      strength: head.s,
      exercises,
      extra: rows(5).map(([day, workout, sets, reps, volume]) => ({ day: dayFrom(day), workout, sets, reps, volume })),
      readings: rows(3).map(([metric, day, value]) => ({ metric: METRICS[metric], day: dayFrom(day), value: value / 100 })),
      checkins: rows(1 + BD.CHECKIN_ITEMS.length).map(([week, ...scores]) => ({ week: dayFrom(week), scores })),
    };
  }

  // ---------- bytes <-> text ----------

  async function pipe(bytes, stream, limit = Infinity) {
    const input = stream.writable.getWriter();
    input.write(bytes).catch(() => {});
    input.close().catch(() => {});
    const output = stream.readable.getReader();
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await output.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new Error("too big");
      parts.push(value);
    }
    const all = new Uint8Array(size);
    let at = 0;
    parts.forEach((part) => {
      all.set(part, at);
      at += part.length;
    });
    return all;
  }

  function toText(bytes) {
    let binary = "";
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    return btoa(binary);
  }
  const toBytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

  async function encode(share) {
    const bytes = pack(share);
    // "d" is compressed, "p" plain, for Safari before 16.4.
    if (typeof CompressionStream === "undefined") return `${VERSION}p${toText(bytes)}${END}`;
    return `${VERSION}d${toText(await pipe(bytes, new CompressionStream("deflate-raw")))}${END}`;
  }

  async function decode(raw) {
    const incomplete = () => new Error("Part of the report is missing. Try again in a minute.");
    const text = String(raw || "").trim();
    if (/^[2-9]/.test(text)) throw new Error("This page is out of date. Reload it to see the report.");
    if (!/^1[dp][A-Za-z0-9+/=]+$/.test(text) || !text.endsWith(END)) throw incomplete();
    if (text[1] === "d" && typeof DecompressionStream === "undefined") {
      throw new Error("This browser is too old to open the report. Update it, or try another device.");
    }
    try {
      let bytes = toBytes(text.slice(2, -END.length));
      if (text[1] === "d") bytes = await pipe(bytes, new DecompressionStream("deflate-raw"), MAX_BYTES);
      const share = unpack(bytes);
      if (Number.isNaN(Date.parse(share.day))) throw incomplete();
      return share;
    } catch (_) {
      throw incomplete();
    }
  }

  // ---------- back to the tracker's own shape ----------

  // Only a group is shared, so give each one a muscle that maps back to it.
  const MUSCLES = { push: "Chest", pull: "Back", legs: "Legs", core: "Core", other: "Other" };

  function toRaw(share) {
    // Noon, so a day is the same day in the reader's time zone.
    const at = (day, minute = 0) => {
      const date = WD.parseDayKey(day);
      date.setHours(12, minute % 60);
      return date.toISOString();
    };
    let id = 0;
    return {
      sessions: share.exercises.flatMap((exercise) =>
        exercise.sessions.map((session) => ({
          id: (id += 1),
          workoutId: session.workout,
          workoutName: "Workout",
          exerciseName: exercise.name,
          muscleGroup: MUSCLES[exercise.region],
          date: at(session.day),
          rir: session.rir,
          sets: session.sets.map((set) => ({ reps: set.reps, weight_kg: set.weight })),
        })),
      ),
      history: share.extra.map((e) => ({
        id: (id += 1), workoutId: e.workout, workoutName: "Workout", date: at(e.day),
        totalSets: e.sets, totalReps: e.reps, totalVolume: e.volume,
      })),
      maintenanceLog: {
        settings: { baselineDate: share.baselineDate, strength: share.strength },
        entries: share.readings.map((r, i) => ({ id: i, metric: r.metric, date: r.day, value: r.value })),
        checkins: share.checkins.map((c) => ({
          week: c.week,
          scores: Object.fromEntries(BD.CHECKIN_ITEMS.map((item, i) => [item.key, c.scores[i]])),
        })),
      },
    };
  }

  return { collect, encode, decode, toRaw };
});
