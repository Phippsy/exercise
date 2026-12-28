/*
 * The trainer's page (report.html): the report from a shared link, with dates
 * that can be changed and a history behind every exercise.
 *
 * The part of the address after "#" is <Drive file id>.<API key>; the file is
 * written by share-drive.js. Read-only: it never looks at this browser's own
 * workout data and has no way into the tracker. The file could have been
 * written by anyone, so every string is escaped.
 */
(function () {
  "use strict";

  const WD = window.WorkoutData;
  const RD = window.ReportData;
  const { esc, fmtDate, fmtNum, fmtInt, plural, rangeText, periodWords, PERIOD_NAMES } = window.Format;
  const $ = (selector, root = document) => root.querySelector(selector);
  const app = $("#trApp");
  const sheet = $("#trSheet");

  const CHIPS = [
    ["30", "30 days"], ["90", "90 days"], ["182", "6 months"], ["365", "12 months"], ["all", "All time"],
  ];
  const METRICS = {
    weighted: [["e1rm", "Est. 1RM", "kg"], ["topWeight", "Top weight", "kg"], ["volume", "Volume", "kg"], ["reps", "Reps", "reps"]],
    bodyweight: [["maxReps", "Best set", "reps"], ["reps", "Total reps", "reps"], ["setCount", "Sets", "sets"]],
  };
  const SESSIONS_SHOWN = 12;

  let share = null;
  let ds = null;
  let log = null;
  let now = null;
  let period = "30";
  let picking = false;

  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  const setTheme = () => document.body.classList.toggle("light-mode", !dark.matches);
  setTheme();
  dark.addEventListener("change", setTheme);

  // ---------- the report ----------

  const rangeNow = () => WD.periodRange(period, now, ds.firstTs);

  function datesBar(range) {
    const chips = CHIPS.slice();
    // The dates it was shared for, when they aren't one of the usual ones.
    if (!chips.some(([id]) => id === share.period)) {
      const shared = WD.periodRange(share.period, now, ds.firstTs);
      chips.unshift([share.period, PERIOD_NAMES[share.period] || rangeText(shared)]);
    }
    const known = chips.some(([id]) => id === period);
    const first = WD.dayKey(ds.firstTs);
    const field = (name, label, value) =>
      `<label class="bm-field"><span>${label}</span><input type="date" name="${name}" value="${value}" min="${first}" max="${WD.dayKey(now)}" required /></label>`;
    return `
      <div class="tr-chips" role="group" aria-label="Dates">
        ${chips.map(([id, label]) => `<button type="button" data-period="${esc(id)}" aria-pressed="${id === period}">${esc(label)}</button>`).join("")}
        <button type="button" data-pick aria-expanded="${picking}" aria-pressed="${!known}">${known ? "Pick dates" : esc(rangeText(range))}</button>
      </div>
      <form class="tr-pick" novalidate${picking ? "" : " hidden"}>
        ${field("from", "From", WD.dayKey(range.start))}
        ${field("to", "To", WD.dayKey(range.end))}
        <button type="submit" class="btn-primary">Show</button>
        <p class="bm-notice is-error" role="alert"></p>
      </form>`;
  }

  function render() {
    const range = rangeNow();
    const data = RD.build(ds, log, range);
    const scrolled = $(".tr-chips") ? $(".tr-chips").scrollLeft : 0;
    document.title = `${window.ReportView.title(share.name)} · ${rangeText(range)}`;
    app.innerHTML = `
      <nav class="tr-dates">${datesBar(range)}</nav>
      ${
        data.current.workouts
          ? `<p class="tr-hint">Tap any exercise to see every session.</p>
             <article class="ins-card rp-page tr-report">${window.ReportView.page(data, range, periodWords(range, period), { name: share.name, note: share.note, body: true, open: true })}</article>`
          : `<section class="ins-card tr-empty"><h2>No training in these dates</h2><p>Nothing was logged from ${rangeText(range)}. Try a longer period.</p></section>`
      }
      <p class="tr-foot">Updated ${fmtDate(WD.parseDayKey(share.day), { year: true })}. Training from ${fmtDate(ds.firstTs, { year: true })} onwards. This page is read-only.</p>`;
    window.ReportView.fold(app);
    const chips = $(".tr-chips");
    chips.scrollLeft = scrolled;
    const on = $('[aria-pressed="true"]', chips);
    if (on && (on.offsetLeft < chips.scrollLeft || on.offsetLeft + on.offsetWidth > chips.scrollLeft + chips.clientWidth)) {
      chips.scrollLeft = on.offsetLeft - 16;
    }
  }

  // A soft cross-fade between periods, where the browser has one to offer.
  function show(change) {
    change();
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (document.startViewTransition && !calm) document.startViewTransition(render);
    else render();
  }

  app.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-period]");
    const name = event.target.closest("[data-exercise]");
    if (chip) show(() => { period = chip.dataset.period; picking = false; });
    else if (event.target.closest("[data-pick]")) {
      picking = !picking;
      render();
      if (picking) $('.tr-pick [name="from"]').focus({ preventScroll: true });
    } else if (name) openExercise(name.dataset.exercise);
  });

  app.addEventListener("submit", (event) => {
    event.preventDefault();
    const { from, to } = event.target.elements;
    const problem =
      !from.value || !to.value ? "Choose both dates."
      : from.value > to.value ? "The first date needs to be before the second."
      : from.value > WD.dayKey(now) ? "Those dates are in the future."
      : "";
    $(".bm-notice", event.target).textContent = problem;
    if (!problem) show(() => { period = `custom:${from.value}:${to.value}`; picking = false; });
  });

  // ---------- one exercise ----------

  let open = null;

  const setText = (set) => (set.weight ? `${fmtNum(set.weight)} kg × ${set.reps}` : `${set.reps} reps`);
  const metricsOf = (exercise) => (exercise.weighted ? METRICS.weighted : METRICS.bodyweight);

  // Volume and rep records are easy to pass by adding sets; only a heavier or
  // longer best set is called a best.
  const isBest = (session) => session.prs.some((pr) => pr.type === "weight" || pr.type === "reps");

  function openExercise(key) {
    const detail = WD.exerciseDetail(ds, key, 0, Infinity);
    if (!detail) return;
    open = { key, detail, metric: metricsOf(detail.exercise)[0][0], scope: "all", at: null, shown: SESSIONS_SHOWN };
    drawSheet();
    sheet.showModal();
    sheet.scrollTop = 0;
    document.body.classList.add("tr-locked");
    // The phone's back gesture closes the history instead of leaving.
    window.history.pushState({ exercise: true }, "");
    drawChart(true);
  }

  function closeExercise() {
    if (window.history.state && window.history.state.exercise) window.history.back();
    else sheet.close();
  }
  window.addEventListener("popstate", () => { if (sheet.open) sheet.close(); });
  sheet.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeExercise();
  });
  sheet.addEventListener("close", () => {
    document.body.classList.remove("tr-locked");
    const back = open && app.querySelector(`[data-exercise="${CSS.escape(open.key)}"]`);
    open = null;
    if (back) back.focus({ preventScroll: true });
  });

  function sessionRow(session) {
    // The same set done several times over reads better as one pill.
    const groups = [];
    session.sets.forEach((set) => {
      const last = groups[groups.length - 1];
      if (last && last.reps === set.reps && last.weight === set.weight) last.count += 1;
      else groups.push({ ...set, count: 1 });
    });
    const top = session.topSet;
    const pills = groups
      .map((set) => {
        const isTop = set.weight === top.weight && set.reps === top.reps;
        return `<span class="tr-set${isTop ? " is-top" : ""}">${set.count > 1 ? `<i>${set.count} ×</i> ` : ""}${setText(set)}</span>`;
      })
      .join("");
    const facts = [plural(session.setCount, "set"), plural(session.reps, "rep")];
    if (session.volume) facts.push(`${fmtInt(session.volume)} kg`);
    return `<li><button type="button" class="tr-session" data-ts="${session.ts}">
      <span class="tr-session-top"><b>${fmtDate(session.ts, { weekday: true })}</b>${isBest(session) ? '<em class="tr-best">New best</em>' : ""}<span>${facts.join(" · ")}</span></span>
      <span class="tr-sets">${pills}</span>
    </button></li>`;
  }

  function sessionList() {
    const sessions = scoped().slice().reverse();
    let month = "";
    const rows = sessions
      .slice(0, open.shown)
      .map((session) => {
        const label = new Date(session.ts).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
        const heading = label === month ? "" : `<li class="tr-month"><h4>${label}</h4></li>`;
        month = label;
        return heading + sessionRow(session);
      })
      .join("");
    const more = sessions.length - open.shown;
    return `<ul class="tr-sessions">${rows}</ul>${more > 0 ? `<button type="button" class="btn-secondary tr-more" data-more>Show ${more} earlier ${more === 1 ? "session" : "sessions"}</button>` : ""}`;
  }

  const scoped = () => {
    const { sessions } = open.detail.exercise;
    if (open.scope === "all") return sessions;
    const { start, end } = rangeNow();
    return sessions.filter((s) => s.ts >= +start && s.ts <= +end);
  };

  function drawSheet() {
    const { exercise, totalSessions, firstTs, lastTs, bestE1rm, heaviest, mostReps, repBests } = open.detail;
    const inPeriod = exercise.sessions.some((s) => s.ts >= +rangeNow().start && s.ts <= +rangeNow().end);
    const region = WD.REGIONS.find((r) => r.key === exercise.region);
    const tile = (label, value, sub) =>
      `<div class="rp-kpi"><span class="rp-kpi-label">${label}</span><span class="rp-kpi-value">${value}</span><span class="rp-kpi-sub">${sub}</span></div>`;
    const best = exercise.weighted ? heaviest : mostReps;
    const tiles = [
      tile("Best set", exercise.weighted ? setText(best.topSet) : `${best.maxReps} reps`, fmtDate(best.ts)),
      exercise.weighted && bestE1rm.e1rm
        ? tile("Best est. 1RM", `${fmtNum(bestE1rm.e1rm)} kg`, fmtDate(bestE1rm.ts))
        : tile("Total reps", fmtInt(exercise.sessions.reduce((n, s) => n + s.reps, 0)), "all sessions"),
      tile("Last trained", fmtDate(lastTs, { year: false }), plural(totalSessions, "session")),
    ];
    const seg = (name, items, current) =>
      `<div class="tr-seg" role="group" aria-label="${name}">${items.map(([id, label]) => `<button type="button" data-${name}="${id}" aria-pressed="${id === current}">${label}</button>`).join("")}</div>`;
    sheet.innerHTML = `
      <header class="tr-sheet-head ins-c-${exercise.region}">
        <div><h2 id="trSheetTitle">${esc(exercise.name)}</h2><p><i></i>${region.label} · since ${fmtDate(firstTs, { year: true })}</p></div>
        <button type="button" class="tr-close" data-close aria-label="Close">&times;</button>
      </header>
      <div class="tr-tiles">${tiles.join("")}</div>
      ${seg("metric", metricsOf(exercise), open.metric)}
      <div class="tr-readout" id="trReadout" aria-live="polite"></div>
      <div class="tr-chart" id="trChart"></div>
      ${inPeriod ? seg("scope", [["all", "Whole history"], ["period", "Report dates"]], open.scope) : ""}
      ${
        repBests.length > 1
          ? `<section class="tr-block"><h3>Best at each rep count</h3><div class="tr-reps">${repBests
              .map((b) => `<div><b>${fmtNum(b.weight)}<small> kg</small></b><span>${plural(b.reps, "rep")}</span></div>`)
              .join("")}</div></section>`
          : ""
      }
      <section class="tr-block"><h3>Every session</h3><div id="trSessions">${sessionList()}</div></section>`;
  }

  // ---------- chart ----------

  function niceStep(rough) {
    const power = 10 ** Math.floor(Math.log10(rough));
    return [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= rough);
  }

  let points = [];
  let place = null;

  function drawChart(animate = false) {
    const el = $("#trChart", sheet);
    const metric = metricsOf(open.detail.exercise).find(([id]) => id === open.metric);
    const unit = metric[2];
    points = scoped().filter((s) => s[open.metric] > 0).map((s) => ({ ts: s.ts, value: s[open.metric], session: s }));
    if (!points.length) {
      place = null;
      el.innerHTML = '<p class="ins-note">Nothing to plot for this measure.</p>';
      $("#trReadout", sheet).innerHTML = "";
      return;
    }
    const width = el.clientWidth;
    const height = width < 520 ? 210 : 270;
    const m = { top: 14, right: 12, bottom: 24, left: 42 };
    const innerW = width - m.left - m.right;
    const innerH = height - m.top - m.bottom;
    let lo = Math.min(...points.map((p) => p.value));
    let hi = Math.max(...points.map((p) => p.value));
    if (lo === hi) {
      lo -= Math.max(1, lo * 0.1);
      hi += Math.max(1, hi * 0.1);
    }
    const step = Math.max(unit === "kg" ? 0 : 1, niceStep((hi - lo) / 4));
    lo = Math.max(0, Math.floor(lo / step) * step);
    hi = Math.ceil(hi / step) * step;
    const t0 = points[0].ts;
    const t1 = points[points.length - 1].ts;
    const x = (ts) => (t1 === t0 ? m.left + innerW / 2 : m.left + ((ts - t0) / (t1 - t0)) * innerW);
    const y = (v) => m.top + innerH - ((v - lo) / (hi - lo)) * innerH;
    const base = m.top + innerH;

    let grid = "";
    for (let v = lo; v <= hi + step / 2; v += step) {
      grid += `<line class="tr-grid" x1="${m.left}" x2="${width - m.right}" y1="${y(v)}" y2="${y(v)}"/><text class="tr-tick" x="${m.left - 8}" y="${y(v) + 4}" text-anchor="end">${v >= 10000 ? `${fmtNum(v / 1000)}k` : fmtNum(v)}</text>`;
    }
    const range = rangeNow();
    const from = Math.max(m.left, x(Math.max(+range.start, t0)));
    const to = Math.min(width - m.right, x(Math.min(+range.end, t1)));
    const band =
      open.scope === "all" && t1 > t0 && to > from && from > m.left + 1
        ? `<rect class="tr-band" x="${from}" y="${m.top}" width="${to - from}" height="${innerH}"/>`
        : "";
    const line = points.map((p, i) => `${i ? "L" : "M"}${x(p.ts).toFixed(1)},${y(p.value).toFixed(1)}`).join("");
    let top = -Infinity;
    // With a long history only the records get a dot, so the line stays clear.
    const crowded = points.length > innerW / 9;
    const dots = points
      .map((p, i) => {
        const record = i > 0 && p.value > top;
        top = Math.max(top, p.value);
        return record || !crowded ? `<circle class="tr-dot${record ? " is-best" : ""}" cx="${x(p.ts).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="${record ? 4.5 : 3}"/>` : "";
      })
      .join("");
    const dates =
      t1 === t0
        ? `<text class="tr-tick" x="${x(t0)}" y="${height - 6}" text-anchor="middle">${fmtDate(t0)}</text>`
        : [0, 0.5, 1]
            .map((r, i) => `<text class="tr-tick" x="${m.left + innerW * r}" y="${height - 6}" text-anchor="${["start", "middle", "end"][i]}">${fmtDate(t0 + (t1 - t0) * r)}</text>`)
            .join("");
    el.innerHTML = `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${metric[1]}, ${fmtNum(points[0].value)} to ${fmtNum(points[points.length - 1].value)} ${unit}">
      <defs><linearGradient id="trFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" class="tr-fill-top"/><stop offset="1" class="tr-fill-end"/></linearGradient></defs>
      ${band}${grid}
      ${points.length > 1 ? `<path class="tr-area" d="${line}L${x(t1)},${base}L${x(t0)},${base}Z"/><path class="tr-line${animate ? " is-new" : ""}" pathLength="1" d="${line}"/>` : ""}
      ${dots}${dates}
      <g class="tr-cursor"><line y1="${m.top}" y2="${base}"/><circle r="6"/></g></svg>`;
    place = { x, y, unit };
    point(open.at == null ? points.length - 1 : Math.max(0, points.findIndex((p) => p.ts === open.at)));
  }

  // Puts the marker on one session and says what it was.
  function point(i) {
    const p = points[i];
    open.at = p.ts;
    const cursor = $(".tr-cursor", sheet);
    cursor.setAttribute("transform", `translate(${place.x(p.ts)} 0)`);
    $("circle", cursor).setAttribute("cy", place.y(p.value));
    const change = i > 0 ? (p.value - points[0].value) / points[0].value : null;
    const pct = change == null ? 0 : Math.round(change * 1000) / 10;
    $("#trReadout", sheet).innerHTML = `
      <strong>${fmtNum(p.value)}<small> ${place.unit}</small></strong>
      ${change == null ? "" : `<span class="tr-change ${pct > 0 ? "is-up" : pct < 0 ? "is-down" : ""}">${pct > 0 ? "+" : pct < 0 ? "−" : ""}${fmtNum(Math.abs(pct))}% since ${fmtDate(points[0].ts)}</span>`}
      <span class="tr-when">${fmtDate(p.ts, { weekday: true })} · ${p.session.sets.map(setText).slice(0, 5).join(", ")}</span>`;
    sheet.querySelectorAll(".tr-session").forEach((row) => row.classList.toggle("is-on", Number(row.dataset.ts) === p.ts));
  }

  function scrub(event) {
    if (!place || !event.target.closest("#trChart")) return;
    const px = event.clientX - $("#trChart svg", sheet).getBoundingClientRect().left;
    let nearest = 0;
    points.forEach((p, i) => {
      if (Math.abs(place.x(p.ts) - px) < Math.abs(place.x(points[nearest].ts) - px)) nearest = i;
    });
    if (points[nearest].ts !== open.at) point(nearest);
  }
  sheet.addEventListener("pointerdown", scrub);
  sheet.addEventListener("pointermove", scrub);

  // Left and right step through the sessions, for a keyboard.
  sheet.addEventListener("keydown", (event) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!by || !place) return;
    const next = points.findIndex((p) => p.ts === open.at) + by;
    if (points[next]) point(next);
  });

  sheet.addEventListener("click", (event) => {
    const { target } = event;
    const button = target.closest("button");
    // A click on the dialog itself is a click on the backdrop.
    if (target === sheet || (button && "close" in button.dataset)) {
      const box = sheet.getBoundingClientRect();
      const inside = event.clientY >= box.top && event.clientY <= box.bottom && event.clientX >= box.left && event.clientX <= box.right;
      if (button || !inside) closeExercise();
      return;
    }
    if (!button) return;
    if (button.dataset.metric || button.dataset.scope) {
      const name = button.dataset.metric ? "metric" : "scope";
      open[name] = button.dataset[name];
      sheet.querySelectorAll(`[data-${name}]`).forEach((b) => b.setAttribute("aria-pressed", b === button));
      if (name === "scope") {
        open.at = null;
        open.shown = SESSIONS_SHOWN;
        $("#trSessions", sheet).innerHTML = sessionList();
      }
      drawChart(true);
    } else if ("more" in button.dataset) {
      open.shown += 30;
      $("#trSessions", sheet).innerHTML = sessionList();
      if (place) point(points.findIndex((p) => p.ts === open.at));
    } else if (button.dataset.ts) {
      const i = points.findIndex((p) => p.ts === Number(button.dataset.ts));
      if (i < 0) return;
      point(i);
      $("#trReadout", sheet).scrollIntoView({ block: "center", behavior: "smooth" });
    }
  });

  let width = window.innerWidth;
  window.addEventListener("resize", () => {
    if (window.innerWidth === width) return;
    width = window.innerWidth;
    if (open) drawChart();
  });

  // ---------- start ----------

  async function start() {
    try {
      const [, fileId, key] = window.location.hash.match(/^#([\w-]+)\.([\w.-]+)$/) || [];
      if (!fileId || !key) throw new Error("Part of this link is missing. Ask for it to be sent again.");
      share = await window.ShareData.decode(await window.ShareDrive.read(fileId, key));
      const raw = window.ShareData.toRaw(share);
      ds = WD.build(raw);
      if (ds.firstTs == null) throw new Error("There is no training in this report yet.");
      log = raw.maintenanceLog;
      now = new Date(Math.max(Date.now(), WD.parseDayKey(share.day)));
      now.setHours(23, 59, 59);
      period = share.period;
      render();
    } catch (error) {
      app.innerHTML = `<section class="ins-card tr-empty"><h2>Can’t open this report</h2><p>${esc(error.message)}</p></section>`;
    }
  }
  // Opening a second link in the same tab changes only the part after the #.
  window.addEventListener("hashchange", () => window.location.reload());
  start();
})();
