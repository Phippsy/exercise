/* Training insights page. Reads through workout-data.js; never writes workout data. */
(function () {
  "use strict";

  const WD = window.WorkoutData;
  const BD = window.BenchmarkData;
  const DA = window.DriveAuth;
  const $ = (selector, root = document) => root.querySelector(selector);
  const main = $("#insMain");
  const tooltip = $("#insTooltip");

  // One tap in the toolbar; every period is also in the dates panel.
  const QUICK_PERIODS = [
    ["30", "30 d"],
    ["90", "90 d"],
    ["182", "6 mo"],
    ["365", "1 yr"],
    ["all", "All"],
  ];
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
  const DEFAULT_PERIOD = "90";
  // What the week-based periods saved before 1.35.0 are called now.
  const OLD_PERIODS = { 4: "30", 12: "90", 26: "182", 52: "365" };
  const TABS = ["overview", "exercises", "log", "benchmarks", "report"];
  const SORTS = {
    sessions: ["Most trained", (a, b) => b.sessions - a.sessions || b.lastTs - a.lastTs],
    recent: ["Recently trained", (a, b) => b.lastTs - a.lastTs],
    gain: ["Biggest gain", (a, b) => (b.change ?? -Infinity) - (a.change ?? -Infinity)],
    name: ["A to Z", (a, b) => a.name.localeCompare(b.name)],
  };
  const WEIGHTED_METRICS = [
    ["e1rm", "Est. 1RM", "kg"],
    ["topWeight", "Top set", "kg"],
    ["volume", "Volume", "kg"],
    ["reps", "Total reps", "reps"],
  ];
  const BODYWEIGHT_METRICS = [
    ["maxReps", "Best set", "reps"],
    ["reps", "Total reps", "reps"],
  ];

  const initialRaw = WD.readLocal(localStorage);
  const state = {
    ds: WD.build(initialRaw),
    // Benchmark measurements and check-ins from the same source as `ds`.
    maintenanceLog: initialRaw.maintenanceLog,
    // Body-weight readings [{ date, kg }] from data/weight.json.
    weight: null,
    source: { type: "local" },
    status: null,
    period: DEFAULT_PERIOD,
    tab: "overview",
    exercise: null,
    loadMetric: "sets",
    exMetric: "",
    search: "",
    muscle: "all",
    sort: "sessions",
    listScroll: 0,
  };

  // ---------- formatting ----------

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
  const fmtBig = (n) => (Math.abs(n) >= 100000 ? compactFormat.format(n) : fmtInt(n));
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

  function relDay(ts) {
    const days = Math.round((WD.startOfDay(new Date()) - WD.startOfDay(ts)) / 86400000);
    if (days <= 0) return "Today";
    if (days === 1) return "Yesterday";
    if (days < 14) return `${days}d ago`;
    if (days < 70) return `${Math.round(days / 7)}w ago`;
    return `${Math.round(days / 30)}mo ago`;
  }

  // [{reps, weight}] -> "4×8 @ 35kg" / "12 @ 50kg, 2×10 @ 55kg" / "3×12"
  function fmtSets(sets) {
    const groups = [];
    sets.forEach((set) => {
      const last = groups[groups.length - 1];
      if (last && last.reps === set.reps && last.weight === set.weight) last.count += 1;
      else groups.push({ ...set, count: 1 });
    });
    return groups
      .map(
        (g) =>
          `${g.count > 1 ? `${g.count}×` : ""}${g.reps}${g.weight ? ` @ ${fmtNum(g.weight)}kg` : ""}`,
      )
      .join(", ");
  }

  const exerciseHref = (key) => `#exercises/${encodeURIComponent(key)}`;
  const isWide = () => window.innerWidth >= 900;

  function currentRange() {
    return WD.periodRange(state.period, new Date(), state.ds.firstTs);
  }

  // "1 Nov to 30 Nov 2026", with the year on both ends only if they differ.
  function rangeText({ start, end }) {
    if (WD.dayKey(start) === WD.dayKey(end)) return fmtDate(start, { year: true });
    return `${fmtDate(start, { year: start.getFullYear() !== end.getFullYear() })} to ${fmtDate(end, { year: true })}`;
  }

  // The current period in a sentence: "trained <inWords>", "against 40 in
  // <prior>", "vs <priorShort>".
  function periodWords(range) {
    const month = (date) => date.toLocaleDateString("en-GB", { month: "long" });
    const days = `prior ${plural(range.days, "day")}`;
    const words = { inWords: `from ${rangeText(range)}`, prior: `the ${days}`, priorShort: days };
    const named = (inWords, prior, priorShort = prior) => ({ inWords, prior, priorShort });
    switch (state.period) {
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
        return PERIOD_NAMES[state.period]
          ? { ...words, inWords: `in the ${PERIOD_NAMES[state.period].toLowerCase()}` }
          : words;
    }
  }

  // ---------- tooltip ----------

  let clearHover = null;

  function showTooltip(html, x, y) {
    tooltip.innerHTML = html;
    tooltip.hidden = false;
    const { width, height } = tooltip.getBoundingClientRect();
    const left = Math.max(8, Math.min(x + 14, window.innerWidth - width - 8));
    const top = y - height - 14 < 8 ? y + 18 : y - height - 14;
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  }

  function hideTooltip() {
    if (clearHover) clearHover();
    clearHover = null;
    tooltip.hidden = true;
  }

  // `resolve(event)` returns { el, html } for the mark under the pointer.
  function bindHover(el, resolve) {
    let active = null;
    const clear = () => {
      if (active) active.classList.remove("is-active");
      active = null;
    };
    const show = (event) => {
      const hit = resolve(event);
      if (!hit) return hideTooltip();
      if (active !== hit.el) {
        clear();
        active = hit.el;
        active.classList.add("is-active");
      }
      clearHover = clear;
      showTooltip(hit.html, event.clientX, event.clientY);
    };
    el.onpointermove = show;
    el.onpointerdown = show;
    // Touch fires pointerleave on lift; keep the tooltip up until the next tap.
    el.onpointerleave = (event) => {
      if (event.pointerType === "mouse") hideTooltip();
    };
  }

  // ---------- chart helpers ----------

  function niceStep(rough) {
    const power = 10 ** Math.floor(Math.log10(rough));
    const n = rough / power;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * power;
  }

  function fmtTick(value) {
    return Math.abs(value) >= 10000 ? compactFormat.format(value) : fmtNum(value);
  }

  function gridLines(ticks, y, left, right) {
    return ticks
      .map(
        (v, i) =>
          `<line class="ins-grid${i === 0 ? " ins-axis" : ""}" x1="${left}" x2="${right}" y1="${y(v)}" y2="${y(v)}"/>` +
          `<text class="ins-tick" x="${left - 6}" y="${y(v) + 3.5}" text-anchor="end">${fmtTick(v)}</text>`,
      )
      .join("");
  }

  function roundedTop(x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h);
    return `M${x},${y + h}V${y + radius}Q${x},${y} ${x + radius},${y}H${x + w - radius}Q${x + w},${y} ${x + w},${y + radius}V${y + h}Z`;
  }

  function drawLoadChart(el, buckets, metric, monthly) {
    const width = el.clientWidth;
    const height = width < 520 ? 190 : 240;
    const m = { top: 10, right: 4, bottom: 24, left: 36 };
    const innerW = width - m.left - m.right;
    const innerH = height - m.top - m.bottom;
    const peak = Math.max(1, ...buckets.map((b) => b[metric]));
    const step = Math.max(1, niceStep(peak / 4));
    const max = Math.ceil(peak / step) * step;
    const y = (v) => m.top + innerH - (v / max) * innerH;
    const ticks = [];
    for (let v = 0; v <= max + step / 2; v += step) ticks.push(v);
    const band = innerW / buckets.length;
    const barW = Math.max(2, Math.min(30, band * 0.7));
    const unit = metric === "sets" ? "sets" : "kg";

    let bars = "";
    let labels = "";
    let lastLabelX = -Infinity;
    buckets.forEach((bucket, i) => {
      const centre = m.left + band * (i + 0.5);
      const x = centre - barW / 2;
      const present = WD.REGIONS.filter((r) => bucket.regions[r.key][metric] > 0);
      let stacked = 0;
      let segments = "";
      present.forEach((region, j) => {
        const value = bucket.regions[region.key][metric];
        const y0 = y(stacked);
        const y1 = y(stacked + value);
        stacked += value;
        const gap = j > 0 && y0 - y1 > 3 ? 1.5 : 0;
        const h = Math.max(0.5, y0 - y1 - gap);
        segments +=
          j === present.length - 1
            ? `<path class="ins-c-${region.key}" d="${roundedTop(x, y1, barW, h, 3)}"/>`
            : `<rect class="ins-c-${region.key}" x="${x}" y="${y1}" width="${barW}" height="${h}"/>`;
      });
      bars +=
        `<g class="ins-bar${bucket.partial ? " is-partial" : ""}" data-i="${i}">${segments}` +
        `<rect class="ins-hit" x="${m.left + band * i}" y="${m.top}" width="${band}" height="${innerH}"/></g>`;

      const previous = buckets[i - 1];
      let label = "";
      if (monthly) {
        label = bucket.start.toLocaleDateString("en-GB", {
          month: "short",
          year: bucket.start.getMonth() === 0 || i === 0 ? "2-digit" : undefined,
        });
      } else if (buckets.length <= 8) {
        label = fmtDate(bucket.start, { year: false });
      } else if (previous && previous.start.getMonth() !== bucket.start.getMonth()) {
        label = bucket.start.toLocaleDateString("en-GB", { month: "short" });
      }
      if (label && centre - lastLabelX >= 40) {
        labels += `<text class="ins-tick" x="${centre}" y="${height - 6}" text-anchor="middle">${label}</text>`;
        lastLabelX = centre;
      }
    });

    el.innerHTML =
      `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" ` +
      `aria-label="${unit === "sets" ? "Sets" : "Volume"} per ${monthly ? "month" : "week"}, stacked by movement group">` +
      `${gridLines(ticks, y, m.left, width - m.right)}${bars}${labels}</svg>`;

    bindHover(el, (event) => {
      const group = event.target.closest("[data-i]");
      if (!group) return null;
      const bucket = buckets[Number(group.dataset.i)];
      const title = monthly
        ? bucket.start.toLocaleDateString("en-GB", { month: "long", year: "numeric" })
        : `${fmtDate(bucket.start)} to ${fmtDate(bucket.end)}`;
      const rows = WD.REGIONS.filter((r) => bucket.regions[r.key][metric] > 0)
        .reverse()
        .map(
          (r) =>
            `<li class="ins-c-${r.key}"><i class="ins-swatch"></i>${r.label}<b>${fmtInt(bucket.regions[r.key][metric])}</b></li>`,
        )
        .join("");
      return {
        el: group,
        html:
          `<strong>${title}${bucket.partial ? ` (part of the ${monthly ? "month" : "week"})` : ""}</strong>` +
          `<span>${fmtInt(bucket[metric])} ${unit} · ${plural(bucket.workouts, "workout")}</span>` +
          (rows ? `<ul>${rows}</ul>` : ""),
      };
    });
  }

  function drawLineChart(el, points, unit) {
    if (!points.length) {
      el.innerHTML = `<p class="ins-note">No sessions with this measure in the selected period.</p>`;
      el.onpointermove = el.onpointerdown = el.onpointerleave = null;
      return;
    }
    const width = el.clientWidth;
    const height = width < 520 ? 200 : 260;
    const m = { top: 14, right: 14, bottom: 24, left: 40 };
    const innerW = width - m.left - m.right;
    const innerH = height - m.top - m.bottom;
    const values = points.map((p) => p.value);
    let lo = Math.min(...values);
    let hi = Math.max(...values);
    if (lo === hi) {
      lo -= Math.max(1, lo * 0.1);
      hi += Math.max(1, hi * 0.1);
    }
    const step = Math.max(unit === "reps" ? 1 : 0, niceStep((hi - lo) / 4));
    lo = Math.max(0, Math.floor(lo / step) * step);
    hi = Math.ceil(hi / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step) ticks.push(v);
    const t0 = points[0].ts;
    const t1 = points[points.length - 1].ts;
    const x = (ts) => (t1 === t0 ? m.left + innerW / 2 : m.left + ((ts - t0) / (t1 - t0)) * innerW);
    const y = (v) => m.top + innerH - ((v - lo) / (hi - lo)) * innerH;
    const xs = points.map((p) => x(p.ts));

    const path = points.map((p, i) => `${i ? "L" : "M"}${xs[i]},${y(p.value)}`).join("");
    const base = m.top + innerH;
    let best = -Infinity;
    const dots = points
      .map((p, i) => {
        const isBest = i > 0 && p.value > best;
        best = Math.max(best, p.value);
        return `<circle class="ins-dot${isBest ? " is-best" : ""}" data-i="${i}" cx="${xs[i]}" cy="${y(p.value)}" r="${isBest ? 4.5 : 3}"/>`;
      })
      .join("");

    const labelCount = t1 === t0 ? 1 : width < 520 ? 3 : 5;
    let dateLabels = "";
    for (let i = 0; i < labelCount; i += 1) {
      const ratio = labelCount === 1 ? 0.5 : i / (labelCount - 1);
      const anchor = labelCount === 1 || (i > 0 && i < labelCount - 1) ? "middle" : i ? "end" : "start";
      dateLabels += `<text class="ins-tick" x="${m.left + innerW * ratio}" y="${height - 6}" text-anchor="${anchor}">${fmtDate(t0 + (t1 - t0) * ratio)}</text>`;
    }

    el.innerHTML =
      `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Trend over time">` +
      gridLines(ticks, y, m.left, width - m.right) +
      (points.length > 1
        ? `<path class="ins-area" d="${path}L${xs[xs.length - 1]},${base}L${xs[0]},${base}Z"/><path class="ins-line" d="${path}"/>`
        : "") +
      `${dots}${dateLabels}</svg>`;

    const svg = $("svg", el);
    bindHover(el, (event) => {
      const px = event.clientX - svg.getBoundingClientRect().left;
      let nearest = 0;
      xs.forEach((value, i) => {
        if (Math.abs(value - px) < Math.abs(xs[nearest] - px)) nearest = i;
      });
      const point = points[nearest];
      return {
        el: svg.querySelector(`[data-i="${nearest}"]`),
        html:
          `<strong>${fmtDate(point.ts, { weekday: true })}</strong>` +
          `<span>${fmtNum(point.value)} ${unit}</span>` +
          `<span>${esc(fmtSets(point.session.sets))}</span>` +
          `<span>${esc(point.session.workoutName)}</span>`,
      };
    });
  }

  function sparkline(values) {
    if (values.length < 2) return `<svg class="ins-spark" width="64" height="22" aria-hidden="true"></svg>`;
    const lo = Math.min(...values);
    const span = Math.max(...values) - lo || 1;
    const coords = values.map((v, i) => [
      3 + (i / (values.length - 1)) * 58,
      19 - ((v - lo) / span) * 16,
    ]);
    const [endX, endY] = coords[coords.length - 1];
    return (
      `<svg class="ins-spark" viewBox="0 0 64 22" width="64" height="22" aria-hidden="true">` +
      `<polyline points="${coords.map((c) => c.map((n) => n.toFixed(1)).join(",")).join(" ")}"/>` +
      `<circle cx="${endX.toFixed(1)}" cy="${endY.toFixed(1)}" r="2"/></svg>`
    );
  }

  function drawHeatmap(el, summaryEl) {
    const now = new Date();
    const width = el.clientWidth;
    const labelW = 28;
    const gap = 3;
    const weeks = Math.max(8, Math.min(53, Math.floor((width - labelW + gap) / (11 + gap))));
    const cell = Math.max(6, Math.min(15, Math.floor((width - labelW + gap) / weeks) - gap));
    const pitch = cell + gap;
    const gridWidth = labelW + weeks * pitch - gap;
    const top = 18;
    const calendar = WD.calendar(state.ds, now, weeks);
    const counts = Array.from(calendar.days.values(), (d) => d.sets).sort((a, b) => a - b);
    // Scale to the 90th percentile so one huge day doesn't wash out the rest.
    const cap = counts.length ? counts[Math.floor((counts.length - 1) * 0.9)] : 1;
    const level = (sets) => (sets > 0 ? Math.max(1, Math.min(4, Math.ceil((sets / cap) * 4))) : 0);

    const monthMarks = [];
    let cells = "";
    for (let w = 0; w < weeks; w += 1) {
      const monday = WD.addDays(calendar.start, w * 7);
      const before = WD.addDays(monday, -7);
      if (w === 0 || before.getMonth() !== monday.getMonth()) {
        monthMarks.push({ w, text: monday.toLocaleDateString("en-GB", { month: "short" }) });
      }
      for (let d = 0; d < 7; d += 1) {
        const date = WD.addDays(monday, d);
        if (date > now) break;
        const key = WD.dayKey(date);
        const sets = calendar.days.get(key)?.sets || 0;
        cells += `<rect class="ins-heat ins-heat-${level(sets)}" data-day="${key}" x="${labelW + w * pitch}" y="${top + d * pitch}" width="${cell}" height="${cell}" rx="2.5"/>`;
      }
    }
    const months = monthMarks
      .filter((mark, i) => !(i === 0 && monthMarks[1] && monthMarks[1].w - mark.w < 3))
      .map((mark) => {
        const x = labelW + mark.w * pitch;
        return x + 26 > gridWidth
          ? `<text class="ins-tick" x="${gridWidth}" y="10" text-anchor="end">${mark.text}</text>`
          : `<text class="ins-tick" x="${x}" y="10">${mark.text}</text>`;
      })
      .join("");
    const weekdays = [["Mon", 0], ["Wed", 2], ["Fri", 4]]
      .map(([text, d]) => `<text class="ins-tick" x="0" y="${top + d * pitch + cell - 2}">${text}</text>`)
      .join("");
    const svgWidth = gridWidth;
    const svgHeight = top + 7 * pitch - gap;
    el.innerHTML =
      `<svg viewBox="0 0 ${svgWidth} ${svgHeight}" width="${svgWidth}" height="${svgHeight}" role="img" ` +
      `aria-label="Calendar of training days over the last ${weeks} weeks">${months}${weekdays}${cells}</svg>`;
    summaryEl.textContent = `${plural(calendar.days.size, "training day")} in the last ${weeks} weeks`;

    bindHover(el, (event) => {
      const rect = event.target.closest("[data-day]");
      if (!rect) return null;
      const day = calendar.days.get(rect.dataset.day);
      return {
        el: rect,
        html:
          `<strong>${fmtDate(WD.parseDayKey(rect.dataset.day), { weekday: true })}</strong>` +
          (day
            ? `<span>${plural(day.sets, "set")}</span>${day.workouts.map((name) => `<span>${esc(name)}</span>`).join("")}`
            : `<span>No training</span>`),
      };
    });
  }

  // ---------- shared fragments ----------

  function segmented(name, options, value, small) {
    return (
      `<div class="ins-seg${small ? " ins-seg-sm" : ""}" data-seg="${name}" role="group">` +
      options
        .map(
          ([id, label]) =>
            `<button type="button" data-value="${id}" aria-pressed="${id === value}">${label}</button>`,
        )
        .join("") +
      `</div>`
    );
  }

  function emptyCard(title, body, actions) {
    return `<section class="ins-card ins-empty"><h2>${title}</h2><p>${body}</p><div class="ins-empty-actions">${actions}</div></section>`;
  }

  // ---------- highlights ----------

  const REGION_LABELS = Object.fromEntries(WD.REGIONS.map((r) => [r.key, r.label]));
  const REGION_WORK = { push: "pushing", pull: "pulling", legs: "leg", core: "core" };
  const METRIC_PHRASE = { e1rm: ["Estimated 1RM", "kg"], maxReps: ["Best set", "reps"] };

  // Turns the connector's findings into { tone, title, detail, href }.
  function describeHighlight(item, range) {
    const words = periodWords(range);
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
        title: `${REGION_LABELS[item.region]} work is ${up ? "up" : "down"} ${Math.abs(Math.round(item.change * 100))}%`,
        detail: `${plural(item.sets, "set")}, against ${fmtInt(item.prevSets)} in ${words.prior}.`,
      };
    }
    if (item.kind === "improved") {
      const [what, unit] = METRIC_PHRASE[item.metric];
      return {
        tone: "up",
        title: `${item.name} is up ${Math.round(item.change * 100)}%`,
        detail: `${what} went from ${fmtNum(item.from)} to ${fmtNum(item.to)} ${unit} over ${item.sessions} sessions.`,
        href: exerciseHref(item.key),
      };
    }
    if (item.kind === "plateau") {
      const [what, unit] = METRIC_PHRASE[item.metric];
      return {
        tone: "flat",
        title: `${item.name} has levelled off`,
        detail: `No new best in the last ${item.since} sessions. ${what} peaked at ${fmtNum(item.best)} ${unit} on ${fmtDate(item.bestTs)}.`,
        href: exerciseHref(item.key),
      };
    }
    const names = item.exercises.slice(0, 3).map((exercise) => exercise.name);
    const rest = item.count - names.length;
    return {
      tone: "flat",
      title: item.count === 1 ? `${names[0]} dropped out` : `${item.count} exercises dropped out`,
      detail: `Trained in ${words.prior} but not in this period${item.count === 1 ? "" : `: ${names.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`}.`,
      href: item.count === 1 ? exerciseHref(item.exercises[0].key) : null,
    };
  }

  function highlightsCard(range) {
    const items = WD.highlights(state.ds, range.start, range.end, range.prev).map((item) =>
      describeHighlight(item, range),
    );
    if (!items.length) return "";
    const body = (item) =>
      `<i class="ins-hl-mark" aria-hidden="true"></i><span class="ins-hl-text"><strong>${esc(item.title)}</strong><span>${esc(item.detail)}</span></span>`;
    return `
      <section class="ins-card">
        <div class="ins-card-head">
          <div><h2>What stands out</h2><p>Worked out from ${rangeText(range)}${range.prev ? " and the period before it" : ""}</p></div>
        </div>
        <ul class="ins-highlights">
          ${items
            .map((item) =>
              item.href
                ? `<li class="ins-hl is-${item.tone}"><a href="${item.href}">${body(item)}</a></li>`
                : `<li class="ins-hl is-${item.tone}"><div>${body(item)}</div></li>`,
            )
            .join("")}
        </ul>
      </section>`;
  }

  // ---------- overview ----------

  function renderOverview(range) {
    const ds = state.ds;
    const cur = WD.summarize(ds, range.start, range.end);
    const prev = range.prev && WD.summarize(ds, range.prev.start, range.prev.end);
    const streak = WD.weekStreak(ds, new Date());
    const { priorShort } = periodWords(range);
    const delta = (key, fallback) => {
      if (!prev) return fallback;
      const diff = Math.round(cur[key] - prev[key]);
      if (diff === 0) return `Same as ${priorShort}`;
      return `${diff > 0 ? "▲" : "▼"} ${fmtBig(Math.abs(diff))} vs ${priorShort}`;
    };
    const tiles = [
      ["Workouts", fmtInt(cur.workouts), delta("workouts", `Since ${fmtDate(ds.firstTs, { year: true })}`)],
      ["Training days", fmtInt(cur.trainingDays), `${fmtNum(cur.trainingDays / range.weeks)} per week`],
      ["Sets", fmtInt(cur.sets), delta("sets", `${fmtNum(cur.sets / Math.max(1, cur.workouts))} per workout`)],
      ["Volume (kg)", fmtBig(cur.volume), delta("volume", "Weight × reps")],
      ["Personal bests", fmtInt(cur.prs), delta("prs", "Heaviest set or most reps")],
      ["Week streak", `${streak.current}<small> wk</small>`, `Best ${streak.best} wk in a row`],
    ];

    const monthly = range.weeks > 56;
    const buckets = WD.timeline(ds, range.start, range.end, monthly ? "month" : "week");
    const metric = state.loadMetric;
    const metricTotal = buckets.reduce((n, b) => n + b[metric], 0);
    const legend = WD.REGIONS.map((region) => ({
      ...region,
      value: buckets.reduce((n, b) => n + b.regions[region.key][metric], 0),
    })).filter((region) => region.value > 0);

    const muscleRows = WD.muscles(ds, range.start, range.end);
    const maxSets = Math.max(1, ...muscleRows.map((row) => row.sets));

    const prs = [];
    ds.sessions.forEach((session) => {
      if (session.ts < range.start || session.ts > range.end) return;
      session.prs.forEach((pr) => {
        if (pr.type === "weight" || pr.type === "reps") prs.push({ ...pr, session });
      });
    });
    prs.sort((a, b) => b.session.ts - a.session.ts);

    main.innerHTML = `
      <div class="ins-kpis">
        ${tiles
          .map(
            ([label, value, sub]) =>
              `<div class="ins-kpi"><span class="ins-kpi-label">${label}</span><span class="ins-kpi-value">${value}</span><span class="ins-kpi-sub">${sub}</span></div>`,
          )
          .join("")}
      </div>
      ${highlightsCard(range)}

      <section class="ins-card">
        <div class="ins-card-head">
          <div>
            <h2>Training load</h2>
            <p>${metric === "sets" ? "Sets" : "Volume (kg)"} per ${monthly ? "month" : "week"}, by movement group</p>
          </div>
          ${segmented("loadMetric", [["sets", "Sets"], ["volume", "Volume"]], metric, true)}
        </div>
        <ul class="ins-legend">
          ${legend
            .map(
              (region) =>
                `<li class="ins-c-${region.key}"><i class="ins-swatch"></i>${region.label}<b>${Math.round((region.value / metricTotal) * 100)}%</b></li>`,
            )
            .join("")}
        </ul>
        <div class="ins-chart" id="insLoadChart"></div>
        ${
          metric === "volume" && !metricTotal
            ? `<p class="ins-note">No weights logged in this period, so volume is zero. Switch to Sets.</p>`
            : ""
        }
      </section>

      <div class="ins-grid-2">
        <section class="ins-card">
          <div class="ins-card-head">
            <div><h2>Muscle balance</h2><p>Sets by primary muscle, with the weekly average</p></div>
          </div>
          <div class="ins-bars">
            ${muscleRows
              .map(
                (row) => `
              <div class="ins-bar-row ins-c-${row.region}">
                <span class="ins-bar-label">${esc(row.muscle)}</span>
                <span class="ins-bar-track"><span class="ins-bar-fill" style="width:${((row.sets / maxSets) * 100).toFixed(1)}%"></span></span>
                <span class="ins-bar-value">${fmtInt(row.sets)}<small>${fmtNum(row.sets / range.weeks)}/wk</small></span>
              </div>`,
              )
              .join("")}
          </div>
        </section>

        <section class="ins-card">
          <div class="ins-card-head">
            <div><h2>Personal bests</h2><p>Heaviest set on weighted lifts, most reps on bodyweight moves</p></div>
          </div>
          ${
            prs.length
              ? `<ul class="ins-prs">${prs
                  .slice(0, 8)
                  .map((pr) => {
                    const weighted = pr.type === "weight";
                    const value = weighted
                      ? `${fmtNum(pr.value)} kg × ${pr.session.topSet.reps}`
                      : `${fmtInt(pr.value)} reps`;
                    const from = pr.previous > 0 ? `up from ${fmtNum(pr.previous)}${weighted ? " kg" : ""}` : "first weighted set";
                    return `<li><a href="${exerciseHref(pr.session.exerciseKey)}">
                      <span class="ins-pr-name">${esc(pr.session.exercise)}</span>
                      <span class="ins-pr-value">${value}</span>
                      <span class="ins-pr-meta">${from} · ${fmtDate(pr.session.ts)}</span>
                    </a></li>`;
                  })
                  .join("")}</ul>${
                  prs.length > 8 ? `<p class="ins-note">Showing the latest 8 of ${prs.length}.</p>` : ""
                }`
              : `<p class="ins-note">No new bests in this period.</p>`
          }
        </section>
      </div>

      <section class="ins-card">
        <div class="ins-card-head">
          <div><h2>Consistency</h2><p id="insHeatSummary"></p></div>
          <div class="ins-heat-legend" aria-hidden="true">Less
            ${[0, 1, 2, 3, 4].map((n) => `<i class="ins-heat-${n}"></i>`).join("")}
          More</div>
        </div>
        <div class="ins-chart" id="insHeatmap"></div>
      </section>`;

    drawLoadChart($("#insLoadChart"), buckets, metric, monthly);
    drawHeatmap($("#insHeatmap"), $("#insHeatSummary"));
  }

  // ---------- exercises ----------

  function renderExercises(range) {
    const rows = WD.exerciseStats(state.ds, range.start, range.end);
    const muscleNames = Array.from(new Set(rows.map((row) => row.muscle))).sort();
    if (!muscleNames.includes(state.muscle)) state.muscle = "all";
    const option = (value, label, selected) =>
      `<option value="${esc(value)}"${value === selected ? " selected" : ""}>${esc(label)}</option>`;

    main.innerHTML = `
      <div class="ins-ex${state.exercise ? " is-detail" : ""}">
        <section class="ins-card ins-ex-listpane">
          <div class="ins-filters">
            <input type="search" id="insSearch" placeholder="Search exercises" aria-label="Search exercises" value="${esc(state.search)}" enterkeyhint="search" />
            <select id="insMuscle" aria-label="Filter by muscle">
              ${option("all", "All muscles", state.muscle)}
              ${muscleNames.map((name) => option(name, name, state.muscle)).join("")}
            </select>
            <select id="insSort" aria-label="Sort exercises">
              ${Object.entries(SORTS).map(([id, [label]]) => option(id, label, state.sort)).join("")}
            </select>
          </div>
          <p class="ins-count" id="insExCount" aria-live="polite"></p>
          <div class="ins-ex-list" id="insExList"></div>
        </section>
        <section class="ins-card ins-ex-detail" id="insExDetail"></section>
      </div>`;

    const refresh = () => refreshExercisePanes(rows, range);
    $("#insSearch").addEventListener("input", (event) => {
      state.search = event.target.value;
      refresh();
    });
    $("#insMuscle").addEventListener("change", (event) => {
      state.muscle = event.target.value;
      refresh();
    });
    $("#insSort").addEventListener("change", (event) => {
      state.sort = event.target.value;
      refresh();
    });
    refresh();
  }

  function refreshExercisePanes(rows, range) {
    const query = state.search.trim().toLowerCase();
    const visible = rows
      .filter(
        (row) =>
          (state.muscle === "all" || row.muscle === state.muscle) &&
          (!query || row.name.toLowerCase().includes(query)),
      )
      .sort(SORTS[state.sort][1]);
    const explicit = state.exercise && state.ds.exercises.has(state.exercise) ? state.exercise : null;
    const activeKey = explicit || (isWide() && visible[0] ? visible[0].key : null);

    $("#insExCount").textContent =
      visible.length === rows.length
        ? `${plural(rows.length, "exercise")} trained ${periodWords(range).inWords}`
        : `${visible.length} of ${plural(rows.length, "exercise")}`;
    $("#insExList").innerHTML = visible.length
      ? visible
          .map((row) => {
            const change =
              row.change == null
                ? ""
                : `<span class="ins-change ${row.change > 0.005 ? "is-up" : row.change < -0.005 ? "is-down" : ""}">${row.change > 0 ? "+" : ""}${Math.round(row.change * 100)}%</span>`;
            const best = row.weighted
              ? `${fmtNum(row.best.weight)} kg × ${row.best.reps}`
              : `${fmtInt(row.best.reps)} reps`;
            return `<a class="ins-ex-row ins-c-${row.region}${row.key === activeKey ? " is-active" : ""}" href="${exerciseHref(row.key)}">
              <span class="ins-ex-main">
                <span class="ins-ex-name">${esc(row.name)}</span>
                <span class="ins-ex-meta"><i class="ins-swatch"></i>${esc(row.muscle)} · ${plural(row.sessions, "session")} · ${relDay(row.lastTs)}</span>
              </span>
              <span class="ins-ex-side">
                <span class="ins-ex-best">${best}</span>
                <span class="ins-ex-trend">${sparkline(row.series)}${change}</span>
              </span>
            </a>`;
          })
          .join("")
      : `<p class="ins-note">No exercises match. Try a longer period or clear the filters.</p>`;

    renderExerciseDetail(activeKey, range);
  }

  function renderExerciseDetail(key, range) {
    const el = $("#insExDetail");
    const detail = key && WD.exerciseDetail(state.ds, key, range.start, range.end);
    if (!detail) {
      el.innerHTML = `<p class="ins-note">Pick an exercise to see how it has progressed.</p>`;
      return;
    }
    const exercise = detail.exercise;
    const metrics = exercise.weighted ? WEIGHTED_METRICS : BODYWEIGHT_METRICS;
    const [metric, , unit] = metrics.find((m) => m[0] === state.exMetric) || metrics[0];
    const stat = (label, value, sub) =>
      `<div class="ins-kpi"><span class="ins-kpi-label">${label}</span><span class="ins-kpi-value">${value}</span><span class="ins-kpi-sub">${sub}</span></div>`;
    const stats = exercise.weighted
      ? [
          detail.bestE1rm.e1rm > 0
            ? stat("Best est. 1RM", `${fmtNum(detail.bestE1rm.e1rm)}<small> kg</small>`, fmtDate(detail.bestE1rm.ts))
            : "",
          stat(
            "Heaviest set",
            `${fmtNum(detail.heaviest.topWeight)}<small> kg × ${detail.heaviest.topSet.reps}</small>`,
            fmtDate(detail.heaviest.ts),
          ),
        ]
      : [stat("Most reps in a set", fmtInt(detail.mostReps.maxReps), fmtDate(detail.mostReps.ts))];
    stats.push(
      stat("Sessions", fmtInt(detail.totalSessions), `Since ${fmtDate(detail.firstTs)}`),
      stat("Last trained", relDay(detail.lastTs), fmtDate(detail.lastTs, { weekday: true })),
    );

    const points = detail.sessions
      .filter((session) => session[metric] > 0)
      .map((session) => ({ ts: session.ts, value: session[metric], session }));
    const sessions = detail.sessions.slice().reverse();
    const badges = { weight: "Heaviest", reps: "Most reps", volume: "Top volume" };

    el.innerHTML = `
      <a class="ins-detail-back" href="#exercises">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M15 19l-7-7 7-7"/></svg>
        All exercises
      </a>
      <div class="ins-detail-head ins-c-${exercise.region}">
        <h2>${esc(exercise.name)}</h2>
        <p><i class="ins-swatch"></i>${esc(exercise.muscle)}${exercise.weighted ? "" : " · bodyweight"}</p>
      </div>
      <div class="ins-kpis ins-kpis-compact">${stats.join("")}</div>

      <div class="ins-card-head">
        <div>
          <h3>Progress</h3>
          <p>${points.length ? `${plural(points.length, "session")} in this period. Ringed points are new bests.` : ""}</p>
        </div>
        ${segmented("exMetric", metrics, metric, true)}
      </div>
      <div class="ins-chart" id="insExChart"></div>
      ${
        metric === "e1rm"
          ? `<p class="ins-note">Estimated one-rep max (Epley) from the best set of each session, using sets of ${WD.E1RM_MAX_REPS} reps or fewer. Read it as a trend, not a tested max.</p>`
          : ""
      }

      ${
        detail.repBests.length
          ? `<h3>Rep maxes</h3>
             <p class="ins-sub">The heaviest weight lifted for a given number of reps, all time</p>
             <div class="ins-table-wrap"><table class="ins-table">
               <thead><tr><th>Reps</th><th>Weight</th><th>Est. 1RM</th><th>Date</th></tr></thead>
               <tbody>${detail.repBests
                 .map((best) => {
                   const estimate = WD.estimate1rm(best.weight, best.reps);
                   return `<tr><td>${best.reps}</td><td>${fmtNum(best.weight)} kg</td><td>${estimate ? `${fmtNum(estimate)} kg` : "—"}</td><td>${fmtDate(best.ts)}</td></tr>`;
                 })
                 .join("")}</tbody>
             </table></div>`
          : ""
      }

      <h3>Sessions</h3>
      ${
        sessions.length
          ? `<ul class="ins-sessions">${sessions
              .map(
                (session) => `<li>
                  <span class="ins-session-date">${fmtDate(session.ts, { weekday: true })}</span>
                  <span class="ins-session-sets">${esc(fmtSets(session.sets))}${session.prs
                    .filter((pr) => badges[pr.type])
                    .map((pr) => `<em class="ins-badge">${badges[pr.type]}</em>`)
                    .join("")}</span>
                  <span class="ins-session-workout">${esc(session.workoutName)}</span>
                </li>`,
              )
              .join("")}</ul>`
          : `<p class="ins-note">Not trained in this period. Last session was ${fmtDate(detail.lastTs, { weekday: true })}.</p>`
      }`;

    drawLineChart($("#insExChart"), points, unit);
  }

  // ---------- log ----------

  function renderLog(range) {
    const ds = state.ds;
    const stats = WD.workoutStats(ds, range.start, range.end);
    const days = ds.workoutDays
      .filter((day) => day.ts >= range.start && day.ts <= range.end)
      .reverse();

    let list = "";
    let week = null;
    days.forEach((day) => {
      if (day.week !== week) {
        week = day.week;
        const inWeek = days.filter((d) => d.week === week);
        list += `<h3 class="ins-week">Week of ${fmtDate(WD.parseDayKey(week))}<span>${plural(inWeek.length, "workout")} · ${plural(inWeek.reduce((n, d) => n + d.setCount, 0), "set")}</span></h3>`;
      }
      const byExercise = new Map();
      day.sessions.forEach((session) => {
        const entry = byExercise.get(session.exerciseKey) || { session, sets: [] };
        entry.sets.push(...session.sets);
        byExercise.set(session.exerciseKey, entry);
      });
      list += `<details class="ins-day">
        <summary>
          <span class="ins-day-date">${fmtDate(day.ts, { weekday: true })}</span>
          <span class="ins-day-name">${esc(day.workoutName)}</span>
          <span class="ins-day-meta">${plural(day.setCount, "set")}${day.volume ? ` · ${fmtInt(day.volume)} kg` : ""}</span>
        </summary>
        ${
          day.summaryOnly
            ? `<p class="ins-note">Only the workout summary was kept for this day, so there is no set-by-set log.</p>`
            : `<ul>${Array.from(byExercise.values())
                .map(
                  ({ session, sets }) =>
                    `<li class="ins-c-${session.region}"><a href="${exerciseHref(session.exerciseKey)}"><i class="ins-swatch"></i>${esc(session.exercise)}</a><span>${esc(fmtSets(sets))}</span></li>`,
                )
                .join("")}</ul>`
        }
      </details>`;
    });

    main.innerHTML = `
      <section class="ins-card">
        <div class="ins-card-head"><div><h2>Workouts</h2><p>How often each workout was done, and its typical size</p></div></div>
        <div class="ins-table-wrap"><table class="ins-table ins-table-workouts">
          <thead><tr><th>Workout</th><th>Done</th><th>Avg sets</th><th class="ins-col-volume">Avg volume</th><th class="ins-col-last">Last</th></tr></thead>
          <tbody>${stats
            .map(
              (row) =>
                `<tr><td>${esc(row.name)}</td><td>${fmtInt(row.count)}×</td><td>${fmtNum(row.avgSets)}</td><td class="ins-col-volume">${row.avgVolume ? `${fmtBig(Math.round(row.avgVolume))} kg` : "—"}</td><td class="ins-col-last">${relDay(row.lastTs)}</td></tr>`,
            )
            .join("")}</tbody>
        </table></div>
      </section>
      <section class="ins-card">
        <div class="ins-card-head"><div><h2>Sessions</h2><p>${plural(days.length, "workout")}, newest first. Open one for the sets.</p></div></div>
        ${list}
      </section>`;
  }

  // ---------- page chrome ----------

  function sourceLabel() {
    const { type, name } = state.source;
    if (type === "file") return name;
    if (type === "drive") {
      const device = state.ds.meta.deviceName;
      return `Google Drive${device ? ` (last synced from ${device})` : ""}`;
    }
    return "This device";
  }

  function renderChrome(hasData) {
    const sourceEl = $("#insSource");
    sourceEl.classList.toggle("is-error", Boolean(state.status && state.status.error));
    if (state.status) {
      sourceEl.textContent = state.status.text;
    } else if (!hasData) {
      sourceEl.textContent = `${sourceLabel()} · no training logged`;
    } else {
      const totals = WD.summarize(state.ds, 0, Infinity);
      sourceEl.textContent =
        `${sourceLabel()} · ${plural(totals.sets, "set")} in ${plural(totals.workouts, "workout")} · ` +
        `${fmtDate(state.ds.firstTs, { year: true })} to ${fmtDate(state.ds.lastTs, { year: true })}`;
    }

    // Benchmarks has its own baseline instead of the period filter. The tabs
    // stay visible with no workouts logged: Benchmarks is usable without any.
    const showPeriod = hasData && state.tab !== "benchmarks";
    $("#insPeriod").hidden = !showPeriod;
    $("#insDates").hidden = !showPeriod;
    if (!showPeriod) $("#insDates").open = false;
    document.querySelectorAll(".ins-tabs a").forEach((link) => {
      if (link.dataset.tab === state.tab) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
    $("#insPeriod").innerHTML = QUICK_PERIODS.map(
      ([id, label]) =>
        `<button type="button" data-value="${id}" aria-pressed="${id === state.period}" aria-label="${PERIOD_NAMES[id]}">${label}</button>`,
    ).join("");
    $("#insDatesLabel").textContent = rangeText(currentRange());

    const hasDrive = Boolean(localStorage.getItem("driveClientId"));
    $("#insDriveBtn").disabled = !hasDrive;
    $("#insDriveHint").textContent = hasDrive
      ? "Latest synced copy, read-only"
      : "Set up sync in the tracker first (Manage, then Sync)";
    document.querySelectorAll(".ins-menu-item[data-source]").forEach((item) => {
      item.classList.toggle("is-current", item.dataset.source === state.source.type);
    });
  }

  function render() {
    hideTooltip();
    const hasData = state.ds.workoutDays.length > 0;
    renderChrome(hasData);
    if (state.tab === "benchmarks") {
      benchmarksTab.render();
      return;
    }
    if (!hasData) {
      main.innerHTML = emptyCard(
        "No training data here yet",
        "Insights are built from the sets you log in the tracker. If your training lives on another device, load the copy it synced to Google Drive, or open a backup file.",
        `<a class="btn-primary" href="index.html">Open the tracker</a>` +
          `<button type="button" class="btn-secondary" data-source="drive"${localStorage.getItem("driveClientId") ? "" : " disabled"}>Load from Google Drive</button>` +
          `<button type="button" class="btn-secondary" data-source="file">Open a backup file</button>`,
      );
      return;
    }
    const range = currentRange();
    const anyInRange = state.ds.workoutDays.some((d) => d.ts >= range.start && d.ts <= range.end);
    if (!anyInRange) {
      main.innerHTML = emptyCard(
        `Nothing logged ${periodWords(range).inWords}`,
        `The most recent workout in this data was ${fmtDate(state.ds.lastTs, { weekday: true, year: true })}.`,
        `<button type="button" class="btn-primary" data-period="all">Show all time</button>`,
      );
      return;
    }
    if (state.tab === "report") reportTab.render(range);
    else if (state.tab === "exercises") renderExercises(range);
    else if (state.tab === "log") renderLog(range);
    else renderOverview(range);
  }

  // ---------- data sources ----------

  function setStatus(text, error = false) {
    state.status = text ? { text, error } : null;
    renderChrome(state.ds.workoutDays.length > 0);
  }

  function setData(raw, source) {
    state.ds = WD.build(raw);
    state.maintenanceLog = raw.maintenanceLog;
    state.source = source;
    state.status = null;
    render();
    renderDriveReminder();
  }

  async function loadDrive() {
    const clientId = localStorage.getItem("driveClientId");
    if (!clientId) return;
    try {
      // drive-auth.js shares the sign-in with the tracker, so one covers both pages.
      const token = DA.token() || (await DA.request(clientId, { interactive: true }));
      renderDriveReminder();
      setStatus("Loading from Google Drive…");
      setData(await WD.fetchDrive(token), { type: "drive" });
    } catch (error) {
      if (error.code === "auth") {
        DA.clear();
        setStatus("Google session expired. Choose Google Drive again to sign in.", true);
      } else {
        setStatus(error.message, true);
      }
    }
  }

  // ---------- Drive: push benchmark readings, remind when signed out ----------
  //
  // Workout data is only ever written by the tracker. Benchmark readings are
  // entered here, so this page uploads them itself: it adds this device's
  // readings to the copy on Drive and leaves everything else in the file alone.

  const drive = { timer: null, busy: false, dismissed: false, silentTriedAt: 0 };

  function driveSyncWanted() {
    return (
      Boolean(localStorage.getItem("driveClientId")) &&
      !DA.signedOutByUser() &&
      localStorage.getItem("driveAutoSync") !== "false"
    );
  }

  function renderDriveReminder() {
    const show =
      driveSyncWanted() &&
      state.source.type === "local" &&
      Boolean(localStorage.getItem("driveLastLocalChange")) &&
      !DA.token() &&
      !drive.dismissed &&
      navigator.onLine !== false;
    $("#insDriveReminder").classList.toggle("hidden", !show);
    if (show) {
      $("#insDriveReminderText").textContent =
        "Google Drive is signed out. Changes on this device are waiting to sync.";
    }
  }

  async function driveFetch(token, url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: { Authorization: `Bearer ${token}`, ...(options.headers || {}) },
    });
    if (response.status === 401) {
      DA.clear();
      throw new Error("Google session expired");
    }
    if (!response.ok) throw new Error(`Google Drive returned ${response.status}`);
    return response.json();
  }

  // Returns true when the readings are on Drive. Returns false when the
  // tracker has to do it: there is no sync file yet, or another device has
  // pushed changes this one has not pulled, which need the tracker's merge.
  async function pushBenchmarks(token) {
    const files = "https://www.googleapis.com/drive/v3/files";
    const q = encodeURIComponent(`name='${WD.DRIVE_FILE_NAME}' and trashed=false`);
    const list = await driveFetch(
      token,
      `${files}?q=${q}&fields=files(id,modifiedTime,appProperties)&spaces=drive`,
    );
    const file = list.files && list.files[0];
    const deviceId = localStorage.getItem("driveDeviceId");
    if (!file || !deviceId) return false;
    const lastSync = Math.max(
      Date.parse(localStorage.getItem("driveLastPush") || "") || 0,
      Date.parse(localStorage.getItem("driveLastPull") || "") || 0,
    );
    const fromThisDevice = (file.appProperties || {}).deviceId === deviceId;
    if (!fromThisDevice && Date.parse(file.modifiedTime) > lastSync + 2000) return false;

    const payload = await driveFetch(token, `${files}/${file.id}?alt=media`);
    if (!payload || !payload.data) return false;
    payload.data.maintenanceLog = BD.mergeLogs(
      payload.data.maintenanceLog,
      BD.readLog(localStorage),
    );
    await driveFetch(
      token,
      `https://www.googleapis.com/upload/drive/v3/files/${file.id}?uploadType=media`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
    if (!fromThisDevice) {
      // Other devices only pull a file last written by someone else.
      await driveFetch(token, `${files}/${file.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appProperties: { ...file.appProperties, deviceId } }),
      });
    }
    localStorage.setItem("driveLastPush", new Date().toISOString());
    return true;
  }

  async function syncBenchmarks({ interactive = false } = {}) {
    clearTimeout(drive.timer);
    drive.timer = null;
    const changedAt = localStorage.getItem("driveLastLocalChange");
    if (!driveSyncWanted() || state.source.type !== "local" || !changedAt || drive.busy) {
      return renderDriveReminder();
    }
    drive.busy = true;
    try {
      let token = DA.token();
      if (!token) {
        // Without a tap, ask Google quietly, and not over and over.
        if (!interactive && Date.now() - drive.silentTriedAt < 5 * 60 * 1000) return;
        drive.silentTriedAt = Date.now();
        if (!(await DA.waitForGis(6000))) return;
        token = await DA.request(localStorage.getItem("driveClientId"), { interactive });
      }
      const pushed = await pushBenchmarks(token);
      // Only clear the flag if nothing else changed meanwhile and the
      // tracker has no unsynced changes of its own.
      if (
        pushed &&
        localStorage.getItem("driveLocalChangeOwner") === "benchmarks" &&
        localStorage.getItem("driveLastLocalChange") === changedAt
      ) {
        localStorage.setItem("driveLastLocalChange", "");
        localStorage.removeItem("driveLocalChangeOwner");
      }
    } catch (error) {
      if (interactive) setStatus(error.message, true);
    } finally {
      drive.busy = false;
      renderDriveReminder();
      if (localStorage.getItem("driveLastLocalChange") > changedAt) queueBenchmarkSync();
    }
  }

  function queueBenchmarkSync() {
    clearTimeout(drive.timer);
    drive.timer = setTimeout(syncBenchmarks, 2500);
  }

  async function loadFile(file) {
    try {
      setData(WD.parsePayload(JSON.parse(await file.text())), { type: "file", name: file.name });
    } catch (error) {
      setStatus(`Couldn't read ${file.name}: ${error.message}`, true);
    }
  }

  function chooseSource(type) {
    $("#insMenu").open = false;
    if (type === "local") setData(WD.readLocal(localStorage), { type: "local" });
    else if (type === "drive") loadDrive();
    else if (type === "file") $("#insFileInput").click();
  }

  function downloadCsv() {
    $("#insMenu").open = false;
    if (!state.ds.sessions.length) {
      setStatus("There are no logged sets to export yet.", true);
      return;
    }
    download(
      new Blob([WD.toCsv(state.ds)], { type: "text/csv" }),
      `workout-sets-${WD.dayKey(new Date())}.csv`,
    );
  }

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  // ---------- routing and events ----------

  function setPeriod(id) {
    state.period = id;
    localStorage.setItem("insightsPeriod", id);
    $("#insDates").open = false;
    render();
  }

  // Filled in when opened, so the date fields start from the period on screen.
  function renderDatesPanel() {
    const range = currentRange();
    const today = WD.dayKey(new Date());
    const field = (name, label, value) =>
      `<label class="bm-field"><span>${label}</span><input type="date" name="${name}" value="${value}" max="${today}" required /></label>`;
    $("#insDatesPanel").innerHTML = `
      <div class="ins-presets">${Object.entries(PERIOD_NAMES)
        // Object keys that look like numbers come first, which is the order wanted.
        .map(
          ([id, name]) =>
            `<button type="button" data-period="${id}" aria-pressed="${id === state.period}">${name}</button>`,
        )
        .join("")}</div>
      <form class="ins-dates-form" id="insDatesForm" novalidate>
        ${field("from", "From", WD.dayKey(range.start))}
        ${field("to", "To", WD.dayKey(range.end))}
        <button type="submit" class="btn-primary">Show these dates</button>
        <p class="bm-notice is-error" id="insDatesError" role="alert"></p>
      </form>`;
  }

  function submitDates(form) {
    const from = form.elements.from.value;
    const to = form.elements.to.value;
    let problem = "";
    if (!from || !to) problem = "Choose both dates.";
    else if (from > to) problem = "The first date needs to be before the second.";
    else if (from > WD.dayKey(new Date())) problem = "Those dates are in the future.";
    $("#insDatesError").textContent = problem;
    if (!problem) setPeriod(`custom:${from}:${to}`);
  }

  function readRoute() {
    const [tab, ...rest] = location.hash.replace(/^#/, "").split("/");
    const wasDetail = Boolean(state.exercise);
    state.tab = TABS.includes(tab) ? tab : "overview";
    state.exercise = null;
    if (state.tab === "exercises" && rest.length) {
      try {
        state.exercise = window.ExerciseNames.key(decodeURIComponent(rest.join("/")));
      } catch (_) {
        state.exercise = null;
      }
    }
    render();
    // On a phone the list and the detail are separate screens.
    if (!isWide() && state.tab === "exercises") {
      if (state.exercise) window.scrollTo(0, 0);
      else if (wasDetail) window.scrollTo(0, state.listScroll);
    }
  }

  document.addEventListener("click", (event) => {
    const target = event.target;
    const sourceButton = target.closest("[data-source]");
    if (sourceButton) return chooseSource(sourceButton.dataset.source);
    if (target.closest("#insCsvBtn")) return downloadCsv();

    const periodButton = target.closest("#insPeriod button, [data-period]");
    if (periodButton) return setPeriod(periodButton.dataset.value || periodButton.dataset.period);

    const segButton = target.closest("[data-seg] button");
    if (segButton) {
      state[segButton.parentElement.dataset.seg] = segButton.dataset.value;
      return render();
    }
    if (target.closest(".ins-ex-row") && !isWide()) state.listScroll = window.scrollY;
    return undefined;
  });

  $("#insDriveReminderSignIn").addEventListener("click", () => syncBenchmarks({ interactive: true }));
  $("#insDriveReminderDismiss").addEventListener("click", () => {
    drive.dismissed = true;
    renderDriveReminder();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (drive.timer) syncBenchmarks();
    } else {
      queueBenchmarkSync();
    }
  });

  // On click, not `toggle`, which fires late enough to flash the old dates.
  $("#insDates > summary").addEventListener("click", renderDatesPanel);
  $("#insDatesPanel").addEventListener("submit", (event) => {
    event.preventDefault();
    submitDates(event.target);
  });
  document.addEventListener("keydown", (event) => {
    const dates = $("#insDates");
    if (event.key !== "Escape" || !dates.open) return;
    dates.open = false;
    $("summary", dates).focus();
  });

  $("#insFileInput").addEventListener("change", (event) => {
    const [file] = event.target.files;
    event.target.value = "";
    if (file) loadFile(file);
  });

  document.addEventListener("pointerdown", (event) => {
    if (!event.target.closest(".ins-chart")) hideTooltip();
    const menu = $("#insMenu");
    if (menu.open && !event.target.closest("#insMenu")) menu.open = false;
    const dates = $("#insDates");
    if (dates.open && !event.target.closest("#insDates")) dates.open = false;
  });
  window.addEventListener("scroll", hideTooltip, { passive: true });

  let lastWidth = window.innerWidth;
  let resizeTimer = null;
  window.addEventListener("resize", () => {
    if (window.innerWidth === lastWidth) return;
    lastWidth = window.innerWidth;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(render, 120);
  });

  // Pick up sets logged in the tracker in another tab, or before coming back.
  const reloadLocal = () => {
    if (state.source.type === "local") setData(WD.readLocal(localStorage), state.source);
  };
  window.addEventListener("storage", (event) => {
    if (Object.values(WD.STORAGE_KEYS).includes(event.key)) reloadLocal();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) reloadLocal();
  });
  window.addEventListener("hashchange", readRoute);

  // benchmarks.js builds the Benchmarks tab from these shared pieces.
  const benchmarksTab = window.BenchmarksTab({
    state,
    main,
    render,
    esc,
    fmtDate,
    fmtNum,
    fmtInt,
    plural,
    relDay,
    exerciseHref,
    niceStep,
    bindHover,
    sourceLabel,
    onLocalChange: queueBenchmarkSync,
  });

  // report.js builds the Report tab.
  const reportTab = window.ReportTab({
    state,
    main,
    esc,
    fmtDate,
    fmtNum,
    fmtInt,
    fmtBig,
    plural,
    rangeText,
    periodWords,
    describeHighlight,
    download,
    dayKey: WD.dayKey,
    REGIONS: WD.REGIONS,
  });

  // Body weight is published with the site: a scheduled workflow copies it
  // from the smart-scale sheet (see scripts/fetch-weight.mjs).
  fetch("data/weight.json", { cache: "no-cache" })
    .then((response) => (response.ok ? response.json() : null))
    .then((feed) => {
      if (!feed || !Array.isArray(feed.readings)) return;
      state.weight = feed.readings;
      if (state.tab === "benchmarks" || state.tab === "report") render();
    })
    .catch(() => {});

  const storedPeriod = localStorage.getItem("insightsPeriod");
  const savedPeriod = OLD_PERIODS[storedPeriod] || storedPeriod;
  if (WD.isPeriod(savedPeriod)) {
    state.period = savedPeriod;
  } else if (state.ds.lastTs != null && state.ds.lastTs < currentRange().start) {
    // Nothing recent: open on the full history instead of an empty view.
    state.period = "all";
  }
  readRoute();
  // Readings entered earlier that have not reached Drive yet.
  queueBenchmarkSync();
})();
