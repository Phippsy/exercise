/*
 * Trainer report: the figures behind the one-page summary of a period.
 *
 * No DOM access, so it runs in the browser (as `window.ReportData`) and in
 * Node (`require("./report-data.js")`). Reads a WorkoutData dataset and a
 * benchmark log; report.js words and draws the result.
 *
 * build() returns everything on the page. Its parts are also exported:
 * liftRows(), benchmarkRows(), bestRows(), repRanges(), bodyFigures().
 */
(function (root, factory) {
  const node = typeof module === "object" && module.exports;
  const api = factory(
    node ? require("./workout-data.js") : root.WorkoutData,
    node ? require("./benchmark-data.js") : root.BenchmarkData,
  );
  if (node) module.exports = api;
  else root.ReportData = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (WD, BD) {
  "use strict";

  const MAX_LIFTS = 8;
  // "Now" on a benchmark: the middle of this many of the period's last sessions.
  const NOW_SESSIONS = 3;
  // Change that counts as real, the same as on the Benchmarks tab.
  const THRESHOLD = BD.STRENGTH_THRESHOLD;
  const REP_RANGES = [
    { key: "low", label: "1 to 5", max: 5 },
    { key: "mid", label: "6 to 12", max: 12 },
    { key: "high", label: "13 or more", max: Infinity },
  ];

  const within = (items, range) =>
    items.filter((item) => item.ts >= +range.start && item.ts <= +range.end);
  const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
  const round1 = (n) => Math.round(n * 10) / 10;

  function median(values) {
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  const toneOf = (change) =>
    change == null
      ? "none"
      : change >= THRESHOLD - 1e-9
        ? "up"
        : change <= -THRESHOLD + 1e-9
          ? "down"
          : "level";

  // First to last, averaging two sessions at each end once there are four, so
  // one good or bad day doesn't set the trend.
  function trend(values) {
    if (values.length < 2) return null;
    const n = values.length >= 4 ? 2 : 1;
    const from = mean(values.slice(0, n));
    return from > 0 ? (mean(values.slice(-n)) - from) / from : null;
  }

  // Every exercise in the period with its rep numbers, most trained first:
  // `rows` is the first `limit` of them, `all` the lot.
  function liftRows(ds, range, limit = MAX_LIFTS) {
    const rows = WD.exerciseStats(ds, +range.start, +range.end).map((row) => {
      const sets = within(ds.exercises.get(row.key).sessions, range).flatMap((s) => s.sets);
      const reps = sets.map((set) => set.reps);
      const total = reps.reduce((a, b) => a + b, 0);
      const loaded = sets.filter((set) => set.weight > 0);
      const lifted = loaded.reduce((sum, set) => sum + set.reps * set.weight, 0);
      return {
        key: row.key,
        name: row.name,
        region: row.region,
        weighted: row.weighted,
        sessions: row.sessions,
        sets: row.sets,
        reps: total,
        repsAverage: round1(total / sets.length),
        volume: Math.round(lifted),
        // Per rep, over the sets that had a weight.
        weightAverage: loaded.length ? round1(lifted / loaded.reduce((sum, set) => sum + set.reps, 0)) : null,
        repsLow: Math.min(...reps),
        repsHigh: Math.max(...reps),
        best: row.best,
        series: row.series,
        change: trend(row.series),
      };
    });
    rows.sort((a, b) => b.sessions - a.sessions || b.sets - a.sets || a.name.localeCompare(b.name));
    return { rows: rows.slice(0, limit), all: rows, total: rows.length };
  }

  // One lift against where it stood on `baselineDate`, seen from the end of the
  // period: later sessions are left out, so an old report never changes.
  function against(exercise, range, baselineDate) {
    const sessions = exercise.sessions.filter((s) => s.ts <= +range.end);
    const result = BD.strengthBenchmark({ ...exercise, sessions }, baselineDate);
    const after = within(result.points, range).filter((p) => p.role === "after");
    if (!after.length) return { result, now: null, change: null };
    const recent = after.slice(-NOW_SESSIONS);
    return {
      result,
      now: round1(median(recent.map((p) => p.value))),
      change: median(recent.map((p) => p.change)),
    };
  }

  /**
   * The benchmark lifts chosen on the Benchmarks tab, over the period.
   * `from`: the middle of the last three sessions before the period began, or
   * of the first three in it for a lift with no history (`fromInside`).
   * `now`: the middle of the last three sessions in the period.
   * `sinceBaseline`: the same "now" against the baseline date set on the
   * Benchmarks tab, when that is before the period.
   * `insteadOf`: the chosen lift, when it wasn't trained in the period but
   * another of the same movement was. The row is then that other lift, against
   * its own history.
   */
  function benchmarkRows(ds, log, range) {
    const before = WD.dayKey(WD.addDays(range.start, -1));
    const baselineDate = log.settings.baselineDate;
    const candidates = BD.candidatesFromDataset(ds);
    const chosen = BD.resolveStrength(log, candidates).filter((entry) => entry.key);
    const taken = new Set(chosen.map((entry) => entry.key));
    const inPeriod = (key) => within(ds.exercises.get(key).sessions, range).length;
    return chosen
      .map((entry) => {
        if (inPeriod(entry.key)) return entry;
        const [other] = candidates
          .filter((c) => !taken.has(c.key) && BD.fitsSlot(entry.slot, c.name) && inPeriod(c.key))
          .sort((a, b) => inPeriod(b.key) - inPeriod(a.key) || b.lastTs - a.lastTs);
        return other ? { ...entry, key: other.key, name: other.name, insteadOf: entry.name } : entry;
      })
      .map((entry) => {
        const exercise = ds.exercises.get(entry.key);
        const { result, now, change } = against(exercise, range, before);
        const sessions = within(exercise.sessions, range).length;
        const row = {
          slot: entry.slot.label,
          key: entry.key,
          name: entry.name,
          insteadOf: entry.insteadOf || null,
          sessions,
          unit: result.unit,
          basis: result.basis,
          from: result.baseline == null ? null : result.baseline,
          fromInside: result.points.length > 0 && result.baselineToTs >= +range.start,
          now,
          change,
          tone: !sessions ? "untrained" : change == null ? "new" : toneOf(change),
          series: result.points.filter((p) => p.role !== "before").map((p) => p.value),
          sinceBaseline: null,
        };
        if (baselineDate && baselineDate < before) {
          row.sinceBaseline = against(exercise, range, baselineDate).change;
        }
        return row;
      });
  }

  // One row per exercise with a new best: where it was going in, and the best
  // it reached. Biggest gain first.
  function bestRows(ds, range) {
    const rows = new Map();
    within(ds.sessions, range).forEach((session) =>
      session.prs.forEach((pr) => {
        if ((pr.type !== "weight" && pr.type !== "reps") || !(pr.previous > 0)) return;
        const row = rows.get(session.exerciseKey) || {
          key: session.exerciseKey,
          name: session.exercise,
          type: pr.type,
          from: pr.previous,
        };
        row.to = pr.value;
        row.reps = pr.type === "weight" ? session.topSet.reps : pr.value;
        row.ts = session.ts;
        row.gain = (row.to - row.from) / row.from;
        rows.set(session.exerciseKey, row);
      }),
    );
    return Array.from(rows.values()).sort((a, b) => b.gain - a.gain || b.ts - a.ts);
  }

  // Share of weighted sets by rep range. Bodyweight sets are left out: holds
  // are logged there with seconds as reps.
  function repRanges(ds, range) {
    const counts = REP_RANGES.map(() => 0);
    within(ds.sessions, range).forEach((session) =>
      session.sets.forEach((set) => {
        if (set.weight > 0) counts[REP_RANGES.findIndex((r) => set.reps <= r.max)] += 1;
      }),
    );
    const total = counts.reduce((a, b) => a + b, 0);
    return {
      total,
      rows: REP_RANGES.map((r, i) => ({ ...r, sets: counts[i], share: total ? counts[i] / total : 0 })),
    };
  }

  // Body weight, watch readings and check-ins that fall inside the period.
  function bodyFigures(log, range) {
    const from = WD.dayKey(range.start);
    const to = WD.dayKey(range.end);
    const readings = (metric) =>
      log.entries
        .filter((e) => e.metric === metric && !e.deleted && e.date >= from && e.date <= to)
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const figures = [];

    const weights = readings("bodyWeight");
    if (weights.length) {
      const first = WD.parseDayKey(weights[0].date);
      const last = WD.parseDayKey(weights[weights.length - 1].date);
      const average = (items) => round1(mean(items.map((e) => e.value)));
      // Weight swings daily, so compare the first and last seven days, and
      // only when they don't overlap.
      const early = WD.dayKey(WD.addDays(first, 6));
      const late = WD.dayKey(WD.addDays(last, -6));
      const compared = early < late;
      figures.push({
        key: "bodyWeight",
        count: weights.length,
        from: compared ? average(weights.filter((e) => e.date <= early)) : null,
        to: average(compared ? weights.filter((e) => e.date >= late) : weights),
      });
    }
    ["restingHr", "vo2max"].forEach((key) => {
      const items = readings(key);
      if (!items.length) return;
      figures.push({
        key,
        count: items.length,
        from: items.length > 1 ? items[0].value : null,
        to: items[items.length - 1].value,
      });
    });

    const checkins = log.checkins.filter(
      (c) => !c.deleted && c.week >= BD.weekKey(from) && c.week <= to,
    );
    if (checkins.length) {
      const items = BD.CHECKIN_ITEMS.map((item) => ({
        label: item.label,
        score: round1(mean(checkins.map((c) => c.scores[item.key]))),
      }));
      figures.push({
        key: "checkin",
        count: checkins.length,
        from: null,
        to: round1(mean(checkins.map((c) => BD.overallOf(c.scores)))),
        lowest: items.reduce((a, b) => (b.score < a.score ? b : a)),
      });
    }
    return figures;
  }

  // Set counts by movement group, with the prior period's share alongside.
  function movementMix(ds, range) {
    const count = (window) => {
      const sets = {};
      let total = 0;
      WD.muscles(ds, +window.start, +window.end).forEach((row) => {
        sets[row.region] = (sets[row.region] || 0) + row.sets;
        total += row.sets;
      });
      return { sets, total };
    };
    const current = count(range);
    const before = range.prev && count(range.prev);
    return WD.REGIONS.map((region) => ({
      ...region,
      sets: current.sets[region.key] || 0,
      share: (current.sets[region.key] || 0) / Math.max(1, current.total),
      prevShare: before && before.total ? (before.sets[region.key] || 0) / before.total : null,
    })).filter((region) => region.sets > 0);
  }

  // `range` is WorkoutData.periodRange(); `weightReadings` the scale feed.
  function build(ds, rawLog, range, weightReadings = null) {
    const log = BD.withWeightFeed(BD.normalizeLog(rawLog), weightReadings);
    const granularity = range.days <= 14 ? "day" : range.weeks <= 27 ? "week" : "month";
    const lifts = liftRows(ds, range);
    return {
      range,
      baselineDate: log.settings.baselineDate,
      current: WD.summarize(ds, +range.start, +range.end),
      previous: range.prev && WD.summarize(ds, +range.prev.start, +range.prev.end),
      benchmarks: benchmarkRows(ds, log, range),
      lifts: lifts.rows,
      liftCount: lifts.total,
      allLifts: lifts.all,
      bests: bestRows(ds, range),
      mix: movementMix(ds, range),
      repRanges: repRanges(ds, range),
      granularity,
      timeline: WD.timeline(ds, range.start, range.end, granularity),
      body: bodyFigures(log, range),
      highlights: WD.highlights(ds, range.start, range.end, range.prev),
    };
  }

  return { build, liftRows, benchmarkRows, bestRows, repRanges, bodyFigures, movementMix, trend, toneOf };
});
