/*
 * Benchmarks tab of the insights page: is the maintenance programme working?
 * All the sums live in benchmark-data.js; this file words and draws them, and
 * saves measurements and check-ins. It never changes workout sessions.
 */
window.BenchmarksTab = function (ui) {
  "use strict";

  const BD = window.BenchmarkData;
  const { state, main, esc, fmtDate, fmtNum, fmtInt, plural, relDay } = ui;

  const open = new Set(); // expanded rows, kept across re-renders
  let draft = null; // check-in sliders moved but not yet saved
  let notice = null; // { key, text, error } shown beside the control just used
  let pendingScale = null; // { text, members } while choosing whose readings to import
  let view = null; // latest BD.summarize() result
  let log = null;

  // Whose readings to take from a shared scale export. Kept on this device only.
  const SCALE_MEMBER_KEY = "benchmarkScaleMember";
  const editable = () => state.source.type === "local";
  const today = () => BD.dayKey(new Date());
  const dayTs = (key) => BD.parseDayKey(key).getTime();

  // ---------- formatting ----------

  const fmtPace = (seconds) =>
    `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;

  function fmtValue(metric, value, withUnit = true) {
    if (metric.kind === "pace") return `${fmtPace(value)}${withUnit ? " /km" : ""}`;
    const number = fmtNum(value);
    if (!withUnit) return number;
    return /^[°/]/.test(metric.unit) ? `${number}${metric.unit}` : `${number} ${metric.unit}`;
  }

  // NaN when the text isn't a usable value.
  function parseValue(metric, text) {
    const input = String(text).trim();
    if (metric.kind === "pace") {
      const match = /^(\d{1,2}):([0-5]\d)$/.exec(input);
      return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
    }
    return input === "" ? NaN : Number(input.replace(",", "."));
  }

  const fmtPct = (change) => {
    const pct = Math.round(change * 1000) / 10;
    return `${pct > 0 ? "+" : pct < 0 ? "−" : ""}${fmtNum(Math.abs(pct))}%`;
  };
  const fmtRir = (rir) => (rir >= 4 ? "4+" : String(rir));

  function fmtLift(point) {
    const set = point.weight > 0 ? `${fmtNum(point.weight)} kg × ${point.reps}` : `${point.reps} reps`;
    return point.rir == null ? set : `${set} · ${fmtRir(point.rir)} in reserve`;
  }

  const joinNames = (names) =>
    names.length <= 1
      ? names.join("")
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

  const pill = (text, tone) => `<span class="bm-pill is-${tone}">${esc(text)}</span>`;

  function noticeFor(key) {
    return notice && notice.key === key
      ? `<p class="bm-notice${notice.error ? " is-error" : ""}" role="status">${esc(notice.text)}</p>`
      : "";
  }

  // ---------- charts ----------

  function spark(points, baseline) {
    const values = points.slice(-10).map((p) => p.value);
    if (values.length < 2) return "";
    const lo = Math.min(baseline, ...values);
    const span = Math.max(baseline, ...values) - lo || 1;
    const y = (v) => (19 - ((v - lo) / span) * 16).toFixed(1);
    const x = (i) => (3 + (i / (values.length - 1)) * 58).toFixed(1);
    return (
      `<svg class="bm-spark" viewBox="0 0 64 22" width="64" height="22" aria-hidden="true">` +
      `<line x1="0" x2="64" y1="${y(baseline)}" y2="${y(baseline)}"/>` +
      `<polyline points="${values.map((v, i) => `${x(i)},${y(v)}`).join(" ")}"/>` +
      `<circle cx="${x(values.length - 1)}" cy="${y(values[values.length - 1])}" r="2"/></svg>`
    );
  }

  /**
   * Trend against a baseline. `points`: [{ ts, value, role, tip }].
   * `limit` is the value at which the change counts as a decline.
   */
  function drawTrend(el, points, { baseline, limit, format }) {
    const width = el.clientWidth;
    if (!width || !points.length) return;
    const height = 180;
    const m = { top: 12, right: 12, bottom: 22, left: 44 };
    const innerW = width - m.left - m.right;
    const innerH = height - m.top - m.bottom;
    const values = points.map((p) => p.value).concat(baseline, limit == null ? [] : limit);
    let lo = Math.min(...values);
    let hi = Math.max(...values);
    const pad = (hi - lo || Math.max(1, hi * 0.1)) * 0.15;
    const step = ui.niceStep((hi - lo + 2 * pad) / 3);
    lo = Math.max(0, Math.floor((lo - pad) / step) * step);
    hi = Math.ceil((hi + pad) / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step) ticks.push(v);

    const t0 = points[0].ts;
    const t1 = points[points.length - 1].ts;
    const xs = points.map((p) =>
      t1 === t0 ? m.left + innerW / 2 : m.left + ((p.ts - t0) / (t1 - t0)) * innerW,
    );
    const y = (v) => m.top + innerH - ((v - lo) / (hi - lo)) * innerH;
    const right = width - m.right;

    const grid = ticks
      .map(
        (v, i) =>
          `<line class="ins-grid${i === 0 ? " ins-axis" : ""}" x1="${m.left}" x2="${right}" y1="${y(v)}" y2="${y(v)}"/>` +
          `<text class="ins-tick" x="${m.left - 6}" y="${y(v) + 3.5}" text-anchor="end">${format(v)}</text>`,
      )
      .join("");
    const rule = (value, cls) =>
      `<line class="${cls}" x1="${m.left}" x2="${right}" y1="${y(value)}" y2="${y(value)}"/>`;
    const path = points.map((p, i) => `${i ? "L" : "M"}${xs[i]},${y(p.value)}`).join("");
    const dots = points
      .map(
        (p, i) =>
          `<circle class="ins-dot bm-dot-${p.role}" data-i="${i}" cx="${xs[i]}" cy="${y(p.value)}" r="${p.role === "base" ? 4.5 : 3.5}"/>`,
      )
      .join("");
    const dates =
      t1 === t0
        ? `<text class="ins-tick" x="${m.left + innerW / 2}" y="${height - 6}" text-anchor="middle">${fmtDate(t0)}</text>`
        : `<text class="ins-tick" x="${m.left}" y="${height - 6}">${fmtDate(t0)}</text>` +
          `<text class="ins-tick" x="${right}" y="${height - 6}" text-anchor="end">${fmtDate(t1)}</text>`;

    el.innerHTML =
      `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Trend against baseline">` +
      grid +
      rule(baseline, "bm-baseline") +
      (limit == null ? "" : rule(limit, "bm-limit")) +
      (points.length > 1 ? `<path class="ins-line" d="${path}"/>` : "") +
      `${dots}${dates}</svg>` +
      // A legend, not labels on the lines: those collide with the data.
      `<ul class="bm-legend"><li><i class="bm-key-baseline"></i>Baseline ${format(baseline)}</li>` +
      (limit == null ? "" : `<li><i class="bm-key-limit"></i>Counts as a decline</li>`) +
      (points.some((p) => p.role === "base") ? `<li><i class="bm-key-base"></i>Baseline ${points.filter((p) => p.role === "base").length === 1 ? "reading" : "sessions"}</li>` : "") +
      `</ul>`;

    const svg = el.querySelector("svg");
    ui.bindHover(el, (event) => {
      const px = event.clientX - svg.getBoundingClientRect().left;
      let nearest = 0;
      xs.forEach((value, i) => {
        if (Math.abs(value - px) < Math.abs(xs[nearest] - px)) nearest = i;
      });
      return { el: svg.querySelector(`[data-i="${nearest}"]`), html: points[nearest].tip };
    });
  }

  function drawCharts(root) {
    root.querySelectorAll("[data-bm-chart]").forEach((el) => {
      if (!el.clientWidth) return;
      const [kind, key] = el.dataset.bmChart.split(":");
      if (kind === "lift") {
        const slot = view.strength.find((s) => s.slot.key === key);
        const r = slot.result;
        // History before the baseline is context; keep the last few sessions of it.
        const firstBase = r.points.findIndex((p) => p.role !== "before");
        const points = r.points.slice(Math.max(0, firstBase - 4)).map((p) => ({
          ts: p.ts,
          value: p.value,
          role: p.role,
          tip:
            `<strong>${fmtDate(p.ts, { weekday: true })}</strong><span>${esc(fmtLift(p))}</span>` +
            `<span>${fmtNum(p.value)} ${liftUnit(r)}${p.role === "after" ? ` · ${fmtPct(p.change)}` : ""}</span>` +
            (p.role === "base" ? `<span>Baseline session</span>` : ""),
        }));
        drawTrend(el, points, {
          baseline: r.baseline,
          limit: r.baseline * (1 - BD.STRENGTH_THRESHOLD),
          format: fmtNum,
        });
      } else if (kind === "metric") {
        const summary = view.metrics[key];
        const metric = summary.metric;
        const threshold = metric.threshold || 0.05;
        drawTrend(
          el,
          summary.points.map((p) => ({
            ts: p.ts,
            value: p.value,
            role: p.role,
            tip:
              `<strong>${metric.weekly ? `Week of ${fmtDate(p.ts)}` : fmtDate(p.ts, { weekday: true })}</strong>` +
              `<span>${fmtValue(metric, p.value)}${p.count ? ` average of ${plural(p.count, "weigh-in")}` : ""}</span>` +
              (p.note ? `<span>${esc(p.note)}</span>` : "") +
              (p.role === "base" ? `<span>Baseline</span>` : ""),
          })),
          {
            baseline: summary.baseline.value,
            limit: metric.better
              ? summary.baseline.value * (metric.better === "lower" ? 1 + threshold : 1 - threshold)
              : null,
            format: (v) => fmtValue(metric, v, false),
          },
        );
      } else {
        const checkins = view.checkin.all;
        drawTrend(
          el,
          checkins.map((c) => ({
            ts: c.ts,
            value: Math.round(c.overall * 10) / 10,
            role: "after",
            tip:
              `<strong>Week of ${fmtDate(c.ts)}</strong><span>Overall ${c.overall.toFixed(1)}/10</span>` +
              BD.CHECKIN_ITEMS.map((item) => `<span>${item.label}: ${c.scores[item.key]}</span>`).join(""),
          })),
          {
            baseline: view.checkin.baseline == null ? checkins[0].overall : view.checkin.baseline,
            limit: null,
            format: fmtNum,
          },
        );
      }
    });
  }

  // ---------- header ----------

  const VERDICTS = {
    collecting: ["flat", "Building your baseline"],
    steady: ["up", "Holding steady"],
    working: ["up", "Maintenance is working"],
    investigate: ["down", "Strength is slipping"],
    review: ["down", "Muscle measurements are down"],
  };

  function verdictDetail(v) {
    const lines = [];
    if (v.level === "investigate") {
      lines.push(
        `${joinNames(v.down)} ${v.down.length === 1 ? "is" : "are"} down 5% or more on three sessions running. Look at recovery, nutrition and training dose.`,
      );
    } else if (v.level === "review") {
      lines.push(
        `${joinNames(v.muscleDown)} ${v.muscleDown.length === 1 ? "is" : "are"} below baseline on the last two measurements. Review training and nutrition.`,
      );
    } else if (v.level === "collecting") {
      lines.push(
        v.assigned
          ? "Each benchmark needs a session after its baseline before there is anything to compare."
          : "No benchmark exercises have been logged yet. Choose them under Baseline and benchmark exercises.",
      );
    } else {
      const holding = `Strength is holding on ${v.tracked} of ${plural(v.assigned, "benchmark")}`;
      if (v.level === "working") {
        const gains = [v.wellbeing === "up" ? "your check-in scores are up" : "", v.mobilityUp.length ? `${joinNames(v.mobilityUp).toLowerCase()} has improved` : ""].filter(Boolean);
        lines.push(`${holding}, and ${gains.join(" and ")}.`);
      } else lines.push(`${holding}. Carry on as you are.`);
    }
    if (v.level === "investigate" && v.muscleDown.length) {
      lines.push(`${joinNames(v.muscleDown)} ${v.muscleDown.length === 1 ? "is" : "are"} also below baseline on the last two measurements.`);
    }
    if (v.weak.length) {
      lines.push(`${joinNames(v.weak)} had a low session recently. Ignore it unless it repeats.`);
    }
    if (v.wellbeing === "down") lines.push("Your check-in scores are lower than when you started.");
    return lines;
  }

  function todoChips() {
    const due = view.due;
    const chips = [];
    const chip = (text, target) =>
      `<button type="button" class="bm-chip" data-bm-action="goto" data-target="${target}">${esc(text)}</button>`;
    if (due.reviewDue) chips.push(chip("8-week review due this week", "rules"));
    if (due.checkin) chips.push(chip("Weekly check-in", "checkin"));
    if (due.weighIns.done < due.weighIns.target) {
      chips.push(chip(`${due.weighIns.done} of ${due.weighIns.target} weigh-ins this week`, "body:bodyWeight"));
    }
    due.groups.forEach((group) => {
      if (group.state === "new") chips.push(chip(`Set a baseline: ${group.label.toLowerCase()}`, group.key));
      else if (group.state === "due") {
        const names = group.due.map((key) => BD.METRIC_BY_KEY[key].label);
        chips.push(chip(`Due: ${joinNames(names).toLowerCase()}`, `${group.key}:${group.due[0]}`));
      }
    });
    return chips;
  }

  function settingsForm() {
    const exercises = BD.candidatesFromDataset(state.ds).sort((a, b) => a.name.localeCompare(b.name));
    const chosen = log.settings.strength;
    const slots = view.strength
      .map((entry) => {
        const auto = BD.resolveStrength({ settings: { strength: {} } }, exercises).find(
          (s) => s.slot.key === entry.slot.key,
        );
        const current = chosen[entry.slot.key] || "";
        const option = (value, label) =>
          `<option value="${esc(value)}"${value === current ? " selected" : ""}>${esc(label)}</option>`;
        return `<label class="bm-field"><span>${entry.slot.label}</span>
          <select name="slot-${entry.slot.key}">
            ${option("", auto.name ? `Suggested: ${auto.name}` : "No match logged yet")}
            ${option("none", "Not tracked")}
            ${exercises.map((exercise) => option(exercise.key, exercise.name)).join("")}
          </select></label>`;
      })
      .join("");
    return `
      <details class="bm-settings" data-bm-open="settings"${open.has("settings") ? " open" : ""}>
        <summary>Baseline and benchmark exercises</summary>
        <form class="bm-settings-form" data-bm-form="settings">
          <label class="bm-field"><span>Baseline date</span>
            <input type="date" name="baselineDate" value="${view.baselineDate}" max="${today()}" required /></label>
          <p class="ins-note">Everything is compared with where you were on this date. Set it to the day the maintenance phase started.</p>
          ${slots}
          <button type="submit" class="btn-primary">Save</button>
          ${noticeFor("settings")}
        </form>
      </details>`;
  }

  function headerCard() {
    const v = view.verdict;
    const [tone, title] = VERDICTS[v.level];
    const chips = todoChips();
    const due = view.due;
    return `
      <section class="ins-card bm-verdict is-${tone}">
        <p class="bm-kicker">Maintenance check</p>
        <h2 id="bmVerdict">${title}</h2>
        ${verdictDetail(v).map((line) => `<p class="bm-verdict-line">${esc(line)}</p>`).join("")}
        <p class="bm-meta">Baseline ${fmtDate(dayTs(view.baselineDate), { year: true })} · week ${due.weeksIn} · ${
          due.reviewDue ? "8-week review due this week" : `next 8-week review ${fmtDate(dayTs(due.nextReview))}`
        }</p>
        <div class="bm-todo">
          <span class="bm-todo-label">${chips.length ? "To do" : "Nothing due this week"}</span>
          ${chips.join("")}
        </div>
        ${editable() ? settingsForm() : `<p class="bm-readonly">Viewing ${esc(ui.sourceLabel())}. Switch to This device in the Data menu to add readings.</p>`}
      </section>`;
  }

  // ---------- strength ----------

  const liftUnit = (r) =>
    r.weighted ? "kg est. 1RM" : r.basis === "rir" ? "reps to failure" : "reps";

  function liftStatus(r) {
    if (r.status === "none") return ["No sessions", "flat"];
    if (r.status === "baseline") return ["Baseline set", "flat"];
    if (r.status === "down") return [`Down ${r.lowStreak} sessions running`, "down"];
    if (r.status === "weak") return [r.lowStreak === 1 ? "One low session" : "Two low sessions", "warn"];
    return r.status === "up" ? ["Up", "up"] : ["Stable", "up"];
  }

  function liftRow(entry) {
    const { slot, result: r } = entry;
    const id = `lift-${slot.key}`;
    if (!entry.key) {
      return `<div class="bm-row bm-row-empty"><div class="bm-row-main">
        <span class="bm-row-kicker">${slot.label}</span>
        <span class="bm-row-name">${entry.auto ? "No matching exercise logged" : "Not tracked"}</span>
        <span class="bm-row-meta">Choose one under Baseline and benchmark exercises.</span></div></div>`;
    }
    if (r.status === "none") {
      return `<div class="bm-row bm-row-empty"><div class="bm-row-main">
        <span class="bm-row-kicker">${slot.label}</span>
        <span class="bm-row-name">${esc(entry.name)}</span>
        <span class="bm-row-meta">No weighted sets logged yet.</span></div></div>`;
    }
    const [text, tone] = liftStatus(r);
    const after = r.points.filter((p) => p.role === "after");
    const baselineRange =
      r.baselineSessions === 1
        ? `one session on ${fmtDate(r.baselineToTs)}`
        : `the middle of ${r.baselineSessions} sessions, ${fmtDate(r.baselineFromTs)} to ${fmtDate(r.baselineToTs)}`;
    const basis =
      r.basis === "rir"
        ? "Reps in reserve are added to the reps, so a hard set and an easy one are not treated as equal."
        : `Compared on weight and reps only. ${
            r.rirLogged
              ? r.rirLate
                ? "Reps in reserve were first logged too long after the baseline to compare. Move the baseline date forward to count them."
                : `Reps in reserve are logged on ${plural(r.rirLogged, "session")}; with four, and one of the last two, they are counted too.`
              : "Log reps in reserve in the tracker and effort is counted too."
          }`;
    const recent = r.points.slice(-6).reverse();
    return `
      <details class="bm-row" data-bm-open="${id}"${open.has(id) ? " open" : ""}>
        <summary>
          <span class="bm-row-main">
            <span class="bm-row-kicker">${slot.label}</span>
            <span class="bm-row-name">${esc(entry.name)}</span>
            <span class="bm-row-meta">${esc(fmtLift(r.latest))} · ${relDay(r.latest.ts)}</span>
          </span>
          <span class="bm-row-side">
            ${pill(text, tone)}
            <span class="bm-row-trend">${spark(r.points, r.baseline)}${
              r.latestChange == null ? "" : `<span class="bm-delta">${fmtPct(r.latestChange)}</span>`
            }</span>
          </span>
        </summary>
        <div class="bm-row-body">
          <div class="ins-chart" data-bm-chart="lift:${slot.key}"></div>
          <p class="ins-note">Baseline ${fmtNum(r.baseline)} ${liftUnit(r)}: ${baselineRange}. ${after.length ? `${plural(after.length, "session")} since.` : "No session since."} ${basis}</p>
          <ul class="bm-list">
            ${recent
              .map(
                (p) => `<li>
                  <span class="bm-list-date">${fmtDate(p.ts, { weekday: true })}</span>
                  <span class="bm-list-value">${esc(fmtLift(p))}</span>
                  <span class="bm-list-side">${p.role === "after" ? fmtPct(p.change) : p.role === "base" ? "baseline" : ""}</span>
                </li>`,
              )
              .join("")}
          </ul>
          <a class="bm-link" href="${ui.exerciseHref(entry.key)}">Full progress for this exercise ›</a>
        </div>
      </details>`;
  }

  function strengthCard() {
    const hasExercises = state.ds.exercises.size > 0;
    return `
      <section class="ins-card" id="bm-strength">
        <div class="ins-card-head"><div>
          <h2>Strength</h2>
          <p>The first working set of each benchmark, against your baseline</p>
        </div></div>
        ${
          hasExercises
            ? view.strength.map(liftRow).join("")
            : `<p class="ins-note">No workouts in this data yet. Strength benchmarks come from the sets you log in the tracker.</p>`
        }
      </section>`;
  }

  // ---------- measurements ----------

  function metricStatus(summary) {
    if (!summary.entries.length) return summary.metric.optional ? ["Optional", "flat"] : ["Not started", "flat"];
    if (summary.due) return ["Due", "warn"];
    if (summary.metric.kind === "done") return ["Up to date", "up"];
    if (summary.status === "down") return ["Down twice running", "down"];
    if (summary.status === "dip") return ["Dipped", "warn"];
    if (summary.status === "up") return ["Improved", "up"];
    if (summary.status === "steady") return ["Steady", "up"];
    return summary.status === "baseline" ? ["Baseline set", "flat"] : null;
  }

  function metricDelta(summary) {
    if (summary.change == null) return "";
    const metric = summary.metric;
    const diff = summary.latest.value - summary.baseline.value;
    const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
    // "+1" reads better than "+1/5" for a score.
    const amount = fmtValue(metric, Math.abs(diff), metric.kind !== "score");
    return `<span class="bm-delta">${sign}${amount}</span>`;
  }

  function entryForm(metric) {
    const key = `m-${metric.key}`;
    if (metric.kind === "done") {
      return `<form class="bm-form" data-bm-form="entry" data-metric="${metric.key}">
        <input type="hidden" name="date" value="${today()}" />
        <button type="submit" class="btn-secondary">Mark as taken today</button>
        ${noticeFor(key)}
      </form>`;
    }
    const placeholder = metric.kind === "pace" ? "5:45" : metric.kind === "score" ? "1 to 5" : metric.unit;
    return `
      <form class="bm-form" data-bm-form="entry" data-metric="${metric.key}" novalidate>
        <label class="bm-field"><span>Date</span>
          <input type="date" name="date" value="${today()}" max="${today()}" required /></label>
        <label class="bm-field"><span>${metric.kind === "pace" ? "Pace (min:sec per km)" : `${metric.label} (${metric.unit.replace(/^\//, "out of ")})`}</span>
          <input type="text" name="value" inputmode="${metric.kind === "pace" ? "text" : "decimal"}" autocomplete="off" placeholder="${placeholder}" required /></label>
        <label class="bm-field bm-field-wide"><span>Note (optional)</span>
          <input type="text" name="note" maxlength="140" autocomplete="off" /></label>
        <button type="submit" class="btn-primary">Add</button>
        ${noticeFor(key)}
      </form>`;
  }

  function metricRow(summary) {
    const metric = summary.metric;
    const id = `m-${metric.key}`;
    const status = metricStatus(summary);
    const last = summary.entries[summary.entries.length - 1];
    let meta = metric.cadence;
    if (metric.kind === "done" && last) {
      meta = `Last taken ${fmtDate(dayTs(last.date))} · ${relDay(dayTs(last.date))}`;
    } else if (summary.latest) {
      meta = metric.weekly
        ? `${fmtValue(metric, summary.latest.value)} average · week of ${fmtDate(summary.latest.ts)} · ${plural(summary.latest.count, "weigh-in")}`
        : `${fmtValue(metric, summary.latest.value)} · ${relDay(dayTs(last.date))}`;
    }
    const entries = summary.entries.slice(-8).reverse();
    return `
      <details class="bm-row" data-bm-open="${id}" id="bm-${id}"${open.has(id) ? " open" : ""}>
        <summary>
          <span class="bm-row-main">
            <span class="bm-row-name">${metric.label}</span>
            <span class="bm-row-meta">${esc(meta)}</span>
          </span>
          <span class="bm-row-side">
            ${status ? pill(status[0], status[1]) : ""}
            <span class="bm-row-trend">${summary.points.length > 1 ? spark(summary.points, summary.baseline.value) : ""}${metricDelta(summary)}</span>
          </span>
        </summary>
        <div class="bm-row-body">
          <p class="ins-note">${esc(metric.hint)}</p>
          ${summary.points.length > 1 ? `<div class="ins-chart" data-bm-chart="metric:${metric.key}"></div>` : ""}
          ${
            summary.baseline && summary.change != null
              ? `<p class="ins-note">Baseline ${fmtValue(metric, summary.baseline.value)}, ${metric.weekly ? `week of ${fmtDate(summary.baseline.ts)}` : fmtDate(summary.baseline.ts)}.</p>`
              : ""
          }
          ${editable() ? entryForm(metric) : ""}
          ${
            entries.length
              ? `<ul class="bm-list">${entries
                  .map(
                    (e) => `<li>
                      <span class="bm-list-date">${fmtDate(dayTs(e.date), { weekday: true })}</span>
                      <span class="bm-list-value">${metric.kind === "done" ? "Taken" : fmtValue(metric, e.value)}${e.note ? `<small>${esc(e.note)}</small>` : ""}</span>
                      ${editable() ? `<button type="button" class="bm-remove" data-bm-action="remove" data-id="${esc(e.id)}" data-metric="${metric.key}" aria-label="Remove the ${fmtDate(dayTs(e.date))} reading">Remove</button>` : ""}
                    </li>`,
                  )
                  .join("")}</ul>${summary.entries.length > 8 ? `<p class="ins-note">Showing the latest 8 of ${fmtInt(summary.entries.length)} readings.</p>` : ""}`
              : ""
          }
        </div>
      </details>`;
  }

  const GROUP_INTROS = {
    body: "Strength can hold while size slips, so measure both. Read these together, not one at a time.",
    cardio: "From your watch and one familiar, comfortable run. No racing needed.",
    mobility: "Every four weeks. Add a note on quality; photos and video show what numbers miss.",
  };

  function groupCard(group) {
    const rows = BD.METRICS.filter((metric) => metric.group === group.key)
      .map((metric) => metricRow(view.metrics[metric.key]))
      .join("");
    const scaleImport =
      group.key === "body" && editable()
        ? `<div class="bm-import">
            <button type="button" class="btn-secondary" data-bm-action="import-scale">Import smart-scale CSV</button>
            <input type="file" id="bmScaleFile" accept=".csv,text/csv" hidden />
            <span class="ins-note">Adds body weight and muscle mass from a scale app's export.</span>
            ${
              pendingScale
                ? `<div class="bm-members"><p>That file has readings for ${pendingScale.members.length} people. Whose are yours?</p>
                    ${pendingScale.members
                      .map(
                        (member, index) =>
                          `<button type="button" class="btn-secondary" data-bm-action="scale-member" data-index="${index}">${esc(member.name)} <small>${plural(member.readings, "reading")}</small></button>`,
                      )
                      .join("")}</div>`
                : ""
            }
            ${noticeFor("import")}
          </div>`
        : "";
    return `
      <section class="ins-card" id="bm-${group.key}">
        <div class="ins-card-head"><div><h2>${group.label}</h2><p>${GROUP_INTROS[group.key]}</p></div></div>
        ${rows}
        ${scaleImport}
      </section>`;
  }

  // ---------- check-in ----------

  function checkinCard() {
    const c = view.checkin;
    // Read-only sources show their latest check-in, never unsaved defaults.
    const shown = editable() ? c.current : c.latest;
    const saved = shown ? shown.scores : null;
    if (!editable() && !saved) {
      return `<section class="ins-card" id="bm-checkin">
        <div class="ins-card-head"><div><h2>Weekly check-in</h2><p>No check-ins in this data</p></div></div>
      </section>`;
    }
    const scores =
      (editable() && draft) || saved || Object.fromEntries(BD.CHECKIN_ITEMS.map((item) => [item.key, 7]));
    const weekLabel = `Week of ${fmtDate(shown ? shown.ts : dayTs(BD.weekKey(new Date())))}`;
    const sliders = BD.CHECKIN_ITEMS.map(
      (item) => `
        <label class="bm-slider">
          <span>${item.label}</span>
          <output>${scores[item.key]}</output>
          <input type="range" name="${item.key}" min="1" max="10" step="1" value="${scores[item.key]}"${editable() ? "" : " disabled"} />
        </label>`,
    ).join("");
    let trend = "";
    if (c.status === "none") trend = "";
    else if (c.change == null) {
      trend = `<p class="ins-note">${plural(c.all.length, "check-in")} so far. The trend starts after three.</p>`;
    } else {
      const direction = c.status === "up" ? "up" : c.status === "down" ? "down" : "level";
      trend = `<p class="ins-note">Overall wellbeing is ${direction}: ${c.recent.toFixed(1)} lately against ${c.baseline.toFixed(1)} over your first two check-ins.</p>`;
    }
    return `
      <section class="ins-card" id="bm-checkin">
        <div class="ins-card-head"><div>
          <h2>Weekly check-in</h2>
          <p>${weekLabel} · 1 is very poor, 10 is excellent${saved && !draft ? " · saved" : ""}</p>
        </div></div>
        <form class="bm-checkin" data-bm-form="checkin">
          ${sliders}
          <p class="bm-overall"><span>Overall wellbeing</span><strong id="bmOverall">${BD.overallOf(scores).toFixed(1)}</strong><small>/10</small></p>
          ${
            editable()
              ? `<div class="bm-actions">
                  <button type="submit" class="btn-primary">${saved ? "Update check-in" : "Save check-in"}</button>
                  <button type="button" class="btn-secondary" data-bm-action="copy-checkin">Copy results</button>
                </div>${noticeFor("checkin")}`
              : ""
          }
        </form>
        ${c.all.length > 1 ? `<div class="ins-chart" data-bm-chart="checkin:overall"></div>` : ""}
        ${trend}
      </section>`;
  }

  // ---------- rules ----------

  function rulesCard() {
    const v = view.verdict;
    const holding = v.level === "steady" || v.level === "working";
    const rules = [
      ["Strength broadly stable", "Continue", holding],
      ["One unusually weak session", "Ignore in isolation", v.weak.length > 0],
      ["Strength down by around 5 to 10% across three comparable sessions", "Investigate recovery, nutrition and training dose", v.down.length > 0],
      ["Persistent decline in muscle measurements", "Review training and nutrition", v.muscleDown.length > 0],
      ["Stable strength with improved energy and mobility", "A successful maintenance phase", v.level === "working"],
    ];
    return `
      <section class="ins-card" id="bm-rules">
        <div class="ins-card-head"><div>
          <h2>When to act</h2>
          <p>Decided in advance, so one bad day doesn't decide it for you</p>
        </div></div>
        <ul class="bm-rules">
          ${rules
            .map(
              ([seen, response, current]) => `<li class="${current ? "is-current" : ""}">
                <span class="bm-rule-seen">${seen}${current ? `<em>Now</em>` : ""}</span>
                <span class="bm-rule-response">${response}</span>
              </li>`,
            )
            .join("")}
        </ul>
        <p class="ins-note">These thresholds are practical guidelines, not established cut-offs. Nothing here needs a maximal test: stop your sets with reps in reserve. If you have symptoms such as chest discomfort or unusual breathlessness, get medical advice before strenuous tests or inversions.</p>
      </section>`;
  }

  // ---------- render ----------

  function render() {
    log = BD.normalizeLog(state.maintenanceLog);
    if (editable()) {
      const changes = {};
      // The baseline has to be fixed, or "now" would always be the baseline.
      if (!log.settings.baselineDate) changes.baselineDate = today();
      // So do the exercises: a benchmark that switched to a closer-named
      // exercise once that was logged would lose its baseline without saying so.
      const picked = BD.resolveStrength(log, BD.candidatesFromDataset(state.ds)).filter(
        (slot) => slot.auto && slot.key,
      );
      if (picked.length) {
        changes.strength = Object.fromEntries(picked.map((slot) => [slot.slot.key, slot.key]));
      }
      if (Object.keys(changes).length) {
        BD.updateSettings(log, changes);
        persist();
      }
    }
    view = BD.summarize(state.ds, log, new Date());
    main.innerHTML =
      headerCard() +
      strengthCard() +
      BD.GROUPS.map(groupCard).join("") +
      checkinCard() +
      rulesCard();
    drawCharts(main);
  }

  function persist() {
    BD.writeLog(localStorage, log);
    state.maintenanceLog = log;
    // Same flag the tracker sets, so its Drive sync knows there is something to push.
    localStorage.setItem("driveLastLocalChange", new Date().toISOString());
  }

  function finish(key, text, error = false) {
    notice = text ? { key, text, error } : null;
    ui.render();
  }

  // ---------- actions ----------

  function submitEntry(form) {
    const metric = BD.METRIC_BY_KEY[form.dataset.metric];
    const key = `m-${metric.key}`;
    const data = new FormData(form);
    const value = metric.kind === "done" ? 1 : parseValue(metric, data.get("value"));
    if (metric.kind === "pace" && Number.isNaN(value)) {
      return finish(key, "Enter the pace as minutes:seconds, for example 5:45.", true);
    }
    const problem = BD.addEntry(log, {
      metric: metric.key,
      date: data.get("date"),
      value,
      note: data.get("note"),
    });
    if (problem) return finish(key, problem, true);
    persist();
    open.add(key);
    return finish(key, metric.kind === "done" ? "Marked as taken." : `Added ${fmtValue(metric, value)}.`);
  }

  function submitCheckin(form) {
    const data = new FormData(form);
    const scores = Object.fromEntries(BD.CHECKIN_ITEMS.map((item) => [item.key, Number(data.get(item.key))]));
    const problem = BD.saveCheckin(log, new Date(), scores);
    if (problem) return finish("checkin", problem, true);
    persist();
    draft = null;
    return finish("checkin", "Check-in saved for this week.");
  }

  function submitSettings(form) {
    const data = new FormData(form);
    const strength = Object.fromEntries(
      BD.STRENGTH_SLOTS.map((slot) => [slot.key, data.get(`slot-${slot.key}`) || ""]),
    );
    const problem = BD.updateSettings(log, { baselineDate: data.get("baselineDate"), strength });
    if (problem) return finish("settings", problem, true);
    persist();
    return finish("settings", "Saved.");
  }

  function currentScores(form) {
    return Object.fromEntries(
      BD.CHECKIN_ITEMS.map((item) => [item.key, Number(form.elements[item.key].value)]),
    );
  }

  async function copyCheckin() {
    const form = main.querySelector('[data-bm-form="checkin"]');
    const label = `week of ${fmtDate(dayTs(BD.weekKey(new Date())), { year: true })}`;
    const text = BD.checkinText(currentScores(form), label);
    draft = currentScores(form);
    try {
      await navigator.clipboard.writeText(text);
      finish("checkin", "Copied to the clipboard.");
    } catch (_) {
      finish("checkin", "Couldn't reach the clipboard on this device.", true);
    }
  }

  // `member` is only needed when the file holds several people's readings.
  function importScale(text, member) {
    try {
      const remembered = localStorage.getItem(SCALE_MEMBER_KEY) || undefined;
      const added = BD.importReadings(log, BD.parseScaleCsv(text, member || remembered));
      pendingScale = null;
      if (member) localStorage.setItem(SCALE_MEMBER_KEY, member);
      const weights = added.bodyWeight || 0;
      const muscle = added.muscleMass || 0;
      if (!weights && !muscle) return finish("import", "No new readings in that file.");
      persist();
      return finish(
        "import",
        `Added ${plural(weights, "weight reading")}${muscle ? ` and ${plural(muscle, "muscle-mass reading")}` : ""}.`,
      );
    } catch (error) {
      pendingScale = error.members ? { text, members: error.members } : null;
      return finish("import", error.members ? "" : error.message, true);
    }
  }

  function goTo(target) {
    const [section, metricKey] = target.split(":");
    if (metricKey) open.add(`m-${metricKey}`);
    notice = null;
    ui.render();
    const el = document.getElementById(metricKey ? `bm-m-${metricKey}` : `bm-${section}`);
    if (el) el.scrollIntoView({ block: "start" });
  }

  const onTab = () => state.tab === "benchmarks";

  main.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-bm-form]");
    if (!form || !onTab()) return;
    event.preventDefault();
    if (!editable()) return;
    const kind = form.dataset.bmForm;
    if (kind === "entry") submitEntry(form);
    else if (kind === "checkin") submitCheckin(form);
    else submitSettings(form);
  });

  main.addEventListener("click", (event) => {
    const button = event.target.closest("[data-bm-action]");
    if (!button || !onTab()) return;
    const action = button.dataset.bmAction;
    if (action === "goto") goTo(button.dataset.target);
    else if (action === "copy-checkin") copyCheckin();
    else if (action === "import-scale") main.querySelector("#bmScaleFile").click();
    else if (action === "scale-member") {
      importScale(pendingScale.text, pendingScale.members[Number(button.dataset.index)].name);
    }
    else if (action === "remove" && window.confirm("Remove this reading?")) {
      BD.removeEntry(log, button.dataset.id);
      persist();
      finish(`m-${button.dataset.metric}`, "Reading removed.");
    }
  });

  main.addEventListener("input", (event) => {
    const slider = event.target.closest(".bm-slider input");
    if (!slider) return;
    slider.parentElement.querySelector("output").textContent = slider.value;
    draft = currentScores(slider.form);
    main.querySelector("#bmOverall").textContent = BD.overallOf(draft).toFixed(1);
  });

  main.addEventListener("change", (event) => {
    if (event.target.id !== "bmScaleFile") return;
    const [file] = event.target.files;
    event.target.value = "";
    if (file) file.text().then((text) => importScale(text));
  });

  // `toggle` doesn't bubble, so listen in the capture phase.
  main.addEventListener(
    "toggle",
    (event) => {
      const row = event.target;
      if (!row.dataset || !row.dataset.bmOpen) return;
      if (row.open) {
        open.add(row.dataset.bmOpen);
        drawCharts(row);
      } else open.delete(row.dataset.bmOpen);
    },
    true,
  );

  return { render };
};
