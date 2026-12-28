/*
 * Wording shared by the insights page and the trainer's report page: numbers,
 * dates and escaping. `window.Format`.
 */
window.Format = (function () {
  "use strict";

  const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]);
  const intFormat = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
  const decFormat = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });
  const compactFormat = new Intl.NumberFormat("en-GB", {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const fmtInt = (n) => intFormat.format(n);
  const fmtNum = (n) => decFormat.format(n);
  const fmtCompact = (n) => compactFormat.format(n);
  const fmtBig = (n) => (Math.abs(n) >= 100000 ? fmtCompact(n) : fmtInt(n));
  const plural = (n, word) => `${fmtInt(n)} ${word}${n === 1 ? "" : "s"}`;

  function fmtDate(ts, { weekday = false, year } = {}) {
    const date = new Date(ts);
    const showYear = year ?? date.getFullYear() !== new Date().getFullYear();
    return date.toLocaleDateString("en-GB", {
      weekday: weekday ? "short" : undefined,
      day: "numeric",
      month: "short",
      year: showYear ? "numeric" : undefined,
    });
  }

  const PERIOD_NAMES = {
    7: "Last 7 days",
    30: "Last 30 days",
    90: "Last 90 days",
    182: "Last 6 months",
    365: "Last 12 months",
    month: "This month",
    "last-month": "Last full month",
    "last-3-months": "Last 3 full months",
    year: "This year",
    "last-year": "Last year",
    all: "All time",
  };

  // "1 Nov to 30 Nov 2026", with the year on both ends only if they differ.
  function rangeText({ start, end }) {
    if (start.toDateString() === end.toDateString()) return fmtDate(start, { year: true });
    return `${fmtDate(start, { year: start.getFullYear() !== end.getFullYear() })} to ${fmtDate(end, { year: true })}`;
  }

  // A period in a sentence: "trained <inWords>", "against 40 in
  // <prior>", "vs <priorShort>".
  function periodWords(range, period) {
    const month = (date) => date.toLocaleDateString("en-GB", { month: "long" });
    const days = `prior ${plural(range.days, "day")}`;
    const words = { inWords: `from ${rangeText(range)}`, prior: `the ${days}`, priorShort: days };
    const named = (inWords, prior, priorShort = prior) => ({ inWords, prior, priorShort });
    switch (period) {
      case "all":
        return named("so far", "", "");
      case "month":
        return named("this month", range.prev ? `the same days of ${month(range.prev.start)}` : "", range.prev ? month(range.prev.start) : "");
      case "last-month":
        return named(`in ${month(range.start)}`, range.prev ? month(range.prev.start) : "");
      case "last-3-months":
        return named("in the last 3 full months", "the 3 months before", "3 mo before");
      case "year":
        return named("this year", "the same dates last year", "last year");
      case "last-year":
        return named(`in ${range.start.getFullYear()}`, String(range.start.getFullYear() - 1));
      default:
        return PERIOD_NAMES[period]
          ? { ...words, inWords: `in the ${PERIOD_NAMES[period].toLowerCase()}` }
          : words;
    }
  }

  const REGION_NAMES = { push: "Push", pull: "Pull", legs: "Leg", core: "Core", other: "Other" };
  const REGION_WORK = { push: "pushing", pull: "pulling", legs: "leg", core: "core" };
  const METRIC_PHRASE = { e1rm: ["Estimated 1RM", "kg"], maxReps: ["Best set", "reps"] };

  // Turns the connector's findings into { tone, title, detail }.
  function describeHighlight(item, range, words) {
    if (item.kind === "quiet") {
      return {
        tone: "down",
        title: `No ${REGION_WORK[item.region]} work for ${range.running ? "" : "the last "}${item.days} days${range.running ? "" : " of the period"}`,
        detail: `Last trained ${fmtDate(item.lastTs, { weekday: true })}. It made up ${Math.round(item.share * 100)}% of your sets in this period.`,
      };
    }
    if (item.kind === "shift") {
      const up = item.change > 0;
      return {
        tone: up ? "up" : "down",
        title: `${REGION_NAMES[item.region]} work is ${up ? "up" : "down"} ${Math.abs(Math.round(item.change * 100))}%`,
        detail: `${plural(item.sets, "set")}, against ${fmtInt(item.prevSets)} in ${words.prior}.`,
      };
    }
    if (item.kind === "improved") {
      const [what, unit] = METRIC_PHRASE[item.metric];
      return {
        tone: "up",
        title: `${item.name} is up ${Math.round(item.change * 100)}%`,
        detail: `${what} went from ${fmtNum(item.from)} to ${fmtNum(item.to)} ${unit} over ${item.sessions} sessions.`,
      };
    }
    if (item.kind === "plateau") {
      const [what, unit] = METRIC_PHRASE[item.metric];
      return {
        tone: "flat",
        title: `${item.name} has levelled off`,
        detail: `No new best in the last ${item.since} sessions. ${what} peaked at ${fmtNum(item.best)} ${unit} on ${fmtDate(item.bestTs)}.`,
      };
    }
    const names = item.exercises.slice(0, 3).map((exercise) => exercise.name);
    const rest = item.count - names.length;
    return {
      tone: "flat",
      title: item.count === 1 ? `${names[0]} dropped out` : `${item.count} exercises dropped out`,
      detail: `Trained in ${words.prior} but not in this period${item.count === 1 ? "" : `: ${names.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`}.`,
    };
  }

  return {
    PERIOD_NAMES, rangeText, periodWords, describeHighlight,
    esc, fmtInt, fmtNum, fmtCompact, fmtBig, plural, fmtDate,
  };
})();
