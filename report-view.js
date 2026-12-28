/*
 * Words and lays out the trainer report from ReportData.build(). The Report
 * tab and the trainer's own page (report.html) both draw with this.
 *
 * On report.html the data comes from a link anyone could have written, so
 * escape every string.
 */
window.ReportView = (function () {
  "use strict";

  const RD = window.ReportData;
  const BD = window.BenchmarkData;
  const { esc, fmtDate, fmtNum, fmtInt, fmtBig, plural, rangeText, describeHighlight } = window.Format;
  const MAX_BESTS = 4;
  const MAX_POINTS = 3;

  // Set for each page drawn.
  let range = null;
  let words = null;
  let options = null;

  // ---------- wording ----------

  // On the trainer's page a name opens that exercise's history.
  const nameOf = (r) =>
    options.open
      ? `<button type="button" class="rp-open" data-exercise="${esc(r.key)}">${esc(r.name)}<span class="rp-chevron" aria-hidden="true">›</span></button>`
      : esc(r.name);

  const joinNames = (names) =>
    names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

  const fmtPct = (change) => {
    const pct = Math.round(change * 1000) / 10;
    return `${pct > 0 ? "+" : pct < 0 ? "−" : ""}${fmtNum(Math.abs(pct))}%`;
  };

  const TONES = {
    up: ["Up", "up"],
    level: ["Holding", "level"],
    down: ["Down", "down"],
    new: ["New", "level"],
    untrained: ["Not trained", "level"],
  };

  // [what, how it went], one line each.
  function headline(data) {
    const { current, benchmarks, bests } = data;
    const lines = [];
    const rate = range.days >= 14 ? `, ${fmtNum(current.workouts / range.weeks)} a week` : ` in ${plural(range.days, "day")}`;
    lines.push([
      plural(current.workouts, "workout"),
      `${rate}.`,
    ]);

    const named = (tone) => benchmarks.filter((b) => b.tone === tone).map((b) => b.name);
    const [up, level, down] = ["up", "level", "down"].map(named);
    if (up.length + level.length + down.length) {
      const parts = [];
      if (up.length) parts.push(`${up.length} up`);
      if (level.length) parts.push(`${level.length} holding`);
      if (down.length) parts.push(`${down.length} down (${joinNames(down)})`);
      lines.push(["Benchmark lifts", `: ${parts.join(", ")}.`]);
    }
    if (bests.length) {
      const top = bests[0];
      const unit = top.type === "weight" ? " kg" : " reps";
      lines.push([
        "New bests",
        ` on ${plural(bests.length, "exercise")}. Biggest: ${top.name}, ${fmtNum(top.to)}${unit} from ${fmtNum(top.from)}.`,
      ]);
    }
    return lines;
  }

  // ---------- sections ----------

  const section = (title, sub, body, cls = "") =>
    `<section class="rp-section ${cls}"><h3>${title}</h3>${sub ? `<p class="rp-sub">${sub}</p>` : ""}${body}</section>`;

  function kpis(data) {
    const { current, previous } = data;
    const tile = (label, key, format = fmtInt) => {
      let sub = "";
      if (previous) {
        const [now, before] = [format(current[key]), format(previous[key])];
        sub = now === before ? "same" : `was ${before}`;
      }
      return `<div class="rp-kpi"><span class="rp-kpi-label">${label}</span><span class="rp-kpi-value">${format(current[key])}</span>${sub ? `<span class="rp-kpi-sub">${sub}</span>` : ""}</div>`;
    };
    return `<div class="rp-kpis">
      ${tile("Workouts", "workouts")}
      ${tile("Training days", "trainingDays")}
      ${tile("Sets", "sets")}
      ${tile("Reps", "reps")}
      ${tile("Volume (kg)", "volume", (n) => fmtBig(Math.round(n)))}
      ${tile("New bests", "prs")}
    </div>`;
  }

  function spark(values, base) {
    if (values.length < 2) return "";
    const lo = Math.min(...values, base ?? Infinity);
    const span = Math.max(...values, base ?? -Infinity) - lo || 1;
    const y = (v) => (18 - ((v - lo) / span) * 15).toFixed(1);
    const x = (i) => (3 + (i / (values.length - 1)) * 58).toFixed(1);
    return (
      `<svg class="rp-spark" viewBox="0 0 64 21" width="64" height="21" aria-hidden="true">` +
      (base == null ? "" : `<line x1="0" x2="64" y1="${y(base)}" y2="${y(base)}"/>`) +
      `<polyline points="${values.map((v, i) => `${x(i)},${y(v)}`).join(" ")}"/>` +
      `<circle cx="${x(values.length - 1)}" cy="${y(values[values.length - 1])}" r="2.2"/></svg>`
    );
  }

  const cell = (label, value, cls = "") =>
    `<span class="rp-cell ${cls}"><span class="rp-cell-label">${label}</span>${value}</span>`;

  function benchmarkSection(data) {
    const rows = data.benchmarks;
    if (!rows.length) return "";
    const since = rows.some((r) => r.sinceBaseline != null);
    const sinceLabel = since
      ? `Since ${fmtDate(BD.parseDayKey(data.baselineDate), { year: false })}`
      : "";
    const unitOf = (r) =>
      r.unit === "kg" ? "est. 1RM, kg" : r.basis === "rir" ? "reps to failure" : "reps in a set";
    // "33.3 → 34.8 kg est. 1RM"
    const story = (r) => {
      const unit = r.unit === "kg" ? "kg est. 1RM" : unitOf(r);
      const from = r.from == null ? "" : `${fmtNum(r.from)}${r.fromInside ? "*" : ""}`;
      if (r.now == null) return from ? `was ${from} ${unit}` : "";
      return `${from ? `${from} → ` : ""}<strong>${fmtNum(r.now)}</strong> ${unit}`;
    };
    const body = rows
      .map((r) => {
        const [text, tone] = TONES[r.tone];
        return `<li class="rp-row">
          <span class="rp-name">${nameOf(r)}<small><span class="rp-wide">${r.slot} · ${unitOf(r)}</span><span class="rp-narrow rp-story">${story(r)}</span>${r.insteadOf ? `<span class="rp-wide"> · </span><span>in place of ${esc(r.insteadOf)}, not trained</span>` : ""}${r.sinceBaseline == null ? "" : `<span class="rp-narrow">${fmtPct(r.sinceBaseline)} ${sinceLabel.replace("Since", "since")}</span>`}</small></span>
          ${cell("Sessions", fmtInt(r.sessions))}
          ${cell("Going in", r.from == null ? "—" : `${fmtNum(r.from)}${r.fromInside ? "*" : ""}`)}
          ${cell("Now", r.now == null ? "—" : fmtNum(r.now), "is-strong")}
          <span class="rp-cell rp-cell-spark">${r.sessions ? spark(r.series.slice(-12), r.from) : ""}</span>
          ${cell("Change", r.change == null ? "—" : fmtPct(r.change), `is-${tone}`)}
          ${since ? cell(sinceLabel, r.sinceBaseline == null ? "—" : fmtPct(r.sinceBaseline)) : ""}
          <span class="rp-verdict"><span class="rp-pill is-${tone}">${text}</span>${r.change == null ? "" : `<span class="rp-narrow is-${tone}">${fmtPct(r.change)}</span>`}</span>
        </li>`;
      })
      .join("");
    return section(
      "Strength benchmarks",
      `Going into the period, and now.${rows.some((r) => r.fromInside) ? " * Not trained before it, so this is its first sessions here." : ""}`,
      `<div class="rp-head" aria-hidden="true"><span>Lift</span><span>Sessions</span><span>Going in</span><span>Now</span><span></span><span>Change</span>${since ? `<span>${sinceLabel}</span>` : ""}<span></span></div><ul class="rp-rows">${body}</ul>`,
      `rp-benchmarks${since ? " has-since" : ""}`,
    );
  }

  function liftSection(data) {
    if (!data.lifts.length) return "";
    const body = data.lifts
      .map((r) => {
        const reps = r.repsLow === r.repsHigh ? `${r.repsLow}` : `${r.repsLow} to ${r.repsHigh}`;
        const best = r.weighted ? `${fmtNum(r.best.weight)} kg × ${r.best.reps}` : `${fmtInt(r.best.reps)} reps`;
        const tone = RD.toneOf(r.change);
        return `<li class="rp-row">
          <span class="rp-name">${nameOf(r)}<small class="rp-narrow">${plural(r.sessions, "session")} · ${plural(r.sets, "set")} · ${plural(r.reps, "rep")}</small></span>
          <span class="rp-lift-side rp-narrow"><b>${best}</b><small>${reps} a set${r.change == null ? "" : ` · <span class="is-${tone}">${fmtPct(r.change)}</span>`}</small></span>
          ${cell("Sessions", fmtInt(r.sessions))}
          ${cell("Sets", fmtInt(r.sets))}
          ${cell("Total reps", fmtInt(r.reps))}
          ${cell("Reps a set", reps)}
          ${cell("Best set", best, "is-strong")}
          <span class="rp-cell rp-cell-spark">${spark(r.series.slice(-12))}</span>
          ${cell("Trend", r.change == null ? "—" : fmtPct(r.change), `is-${tone}`)}
        </li>`;
      })
      .join("");
    const shown =
      data.liftCount > data.lifts.length
        ? `Top ${data.lifts.length} of ${data.liftCount}, with best set and trend`
        : "Every exercise in the period, with best set and trend";
    return section(
      "Most trained",
      shown,
      `<div class="rp-head" aria-hidden="true"><span>Exercise</span><span>Sessions</span><span>Sets</span><span>Total reps</span><span>Reps a set</span><span>Best set</span><span></span><span>Trend</span></div><ul class="rp-rows">${body}</ul>`,
      "rp-lifts",
    );
  }

  const UNIT_WORDS = { day: "day", week: "week", month: "month" };

  function loadSection(data) {
    const buckets = data.timeline;
    const peak = Math.max(1, ...buckets.map((b) => b.sets));
    const unit = UNIT_WORDS[data.granularity];
    const step = Math.max(1, Math.ceil(buckets.length / 5));
    const label = (bucket) =>
      data.granularity === "month"
        ? bucket.start.toLocaleDateString("en-GB", { month: "short" })
        : fmtDate(Math.max(bucket.start, range.start), { year: false });
    const bars = buckets
      .map((bucket) => {
        const parts = window.WorkoutData.REGIONS.filter((r) => bucket.regions[r.key].sets > 0)
          .map(
            (r) =>
              `<i class="ins-c-${r.key}" style="height:${((bucket.regions[r.key].sets / peak) * 100).toFixed(2)}%"></i>`,
          )
          .reverse()
          .join("");
        return `<span class="rp-bar">${buckets.length <= 14 && bucket.sets ? `<b>${bucket.sets}</b>` : ""}${parts}</span>`;
      })
      .join("");
    const labels = buckets
      .map((bucket, i) => `<span>${i % step === 0 && (i === 0 || i <= buckets.length - step * 0.6) ? label(bucket) : ""}</span>`)
      .join("");
    const idle = buckets.filter((b) => !b.sets && !b.partial).length;
    const average =
      data.granularity === "day"
        ? ""
        : `${fmtInt(data.current.sets / (data.granularity === "week" ? range.weeks : Math.max(1, range.days / 30.44)))} a ${unit} on average`;
    const idleText =
      data.granularity !== "day" && idle ? `${plural(idle, `${unit}`)} with no training` : "";
    return section(
      `Sets per ${unit}`,
      [average, idleText].filter(Boolean).join(" · "),
      `<div class="rp-bars" role="img" aria-label="Sets per ${unit}: ${buckets.map((b) => b.sets).join(", ")}">${bars}</div><div class="rp-bar-labels" aria-hidden="true">${labels}</div>`,
    );
  }

  function mixSection(data) {
    const rows = data.mix
      .map(
        (r) => `<li class="ins-c-${r.key}">
          <span class="rp-mix-label">${r.label}</span>
          <span class="rp-track"><i style="width:${(r.share * 100).toFixed(1)}%"></i></span>
          <b>${Math.round(r.share * 100)}%</b>
          ${r.prevShare == null ? "" : `<small>was ${Math.round(r.prevShare * 100)}%</small>`}
        </li>`,
      )
      .join("");
    const reps = data.repRanges.total
      ? `<h4>Reps per set, weighted lifts</h4><p class="rp-ranges">${data.repRanges.rows
          .map((r) => `<span><b>${Math.round(r.share * 100)}%</b> ${r.label}</span>`)
          .join("")}</p>`
      : "";
    return section("Training mix", "Share of sets by movement", `<ul class="rp-mix">${rows}</ul>${reps}`);
  }

  function bestSection(data) {
    const { bests } = data;
    const rows = bests
      .slice(0, MAX_BESTS)
      .map((r) => {
        const value = r.type === "weight" ? `${fmtNum(r.to)} kg × ${r.reps}` : `${fmtInt(r.to)} reps`;
        return `<li><span>${nameOf(r)}<small>from ${fmtNum(r.from)}${r.type === "weight" ? " kg" : " reps"}</small></span><b>${value}</b></li>`;
      })
      .join("");
    const more = bests.length - MAX_BESTS;
    return section(
      "New personal bests",
      more > 0 ? `The biggest ${MAX_BESTS} of ${bests.length}` : "Heaviest set, or most reps",
      bests.length ? `<ul class="rp-list">${rows}</ul>` : `<p class="rp-none">None in this period.</p>`,
    );
  }

  const BODY_LABELS = { bodyWeight: "Body weight", restingHr: "Resting heart rate", vo2max: "Est. VO₂ max", checkin: "Weekly check-in" };

  function bodySection(data) {
    if (!options.body || !data.body.length) return "";
    const rows = data.body
      .map((f) => {
        const unit = f.key === "checkin" ? "/10" : ` ${BD.METRIC_BY_KEY[f.key].unit}`;
        const sub =
          f.key === "checkin"
            ? `lowest: ${f.lowest.label.toLowerCase()} ${fmtNum(f.lowest.score)}`
            : f.from == null
              ? plural(f.count, "reading")
              : `from ${fmtNum(f.from)}${f.key === "bodyWeight" ? ", weekly avg" : ""}`;
        return `<div class="rp-kpi"><span class="rp-kpi-label">${BODY_LABELS[f.key]}</span><span class="rp-kpi-value">${fmtNum(f.to)}<small>${unit}</small></span><span class="rp-kpi-sub">${sub}</span></div>`;
      })
      .join("");
    return section("Body and recovery", "", `<div class="rp-body">${rows}</div>`);
  }

  function pointsSection(data) {
    const items = data.highlights
      .filter((item) => item.kind !== "improved")
      .map((item) => describeHighlight(item, range, words))
      .slice(0, MAX_POINTS);
    if (!items.length) return "";
    return section(
      "Worth talking about",
      "",
      `<ul class="rp-points">${items
        .map((item) => `<li class="is-${item.tone}"><strong>${esc(item.title)}.</strong> ${esc(item.detail)}</li>`)
        .join("")}</ul>`,
    );
  }

  // The full log for the period, by movement, after the highlights.
  function everySection(data) {
    if (!data.allLifts.length) return "";
    const groups = window.WorkoutData.REGIONS.map((region) => ({
      ...region,
      rows: data.allLifts.filter((r) => r.region === region.key),
    })).filter((group) => group.rows.length);
    const body = groups
      .map((group) => {
        const sets = group.rows.reduce((n, r) => n + r.sets, 0);
        const rows = group.rows
          .map((r) => {
            const weight = r.weightAverage == null ? "" : `${fmtNum(r.weightAverage)} kg`;
            const volume = r.volume ? `${fmtInt(r.volume)} kg` : "";
            return `<li class="rp-row">
              <span class="rp-name">${nameOf(r)}<small class="rp-narrow">${plural(r.sessions, "session")} · ${plural(r.sets, "set")}${volume ? ` · ${plural(r.reps, "rep")}` : ""}</small></span>
              <span class="rp-lift-side rp-narrow"><b>${volume || plural(r.reps, "rep")}</b><small>avg ${fmtNum(r.repsAverage)}${weight ? ` × ${weight}` : " a set"}</small></span>
              ${cell("Sessions", fmtInt(r.sessions))}
              ${cell("Sets", fmtInt(r.sets))}
              ${cell("Total reps", fmtInt(r.reps))}
              ${cell("Reps a set", fmtNum(r.repsAverage))}
              ${cell("Weight", weight || "—")}
              ${cell("Volume", volume || "—", "is-strong")}
            </li>`;
          })
          .join("");
        return `<details open data-group="${group.key}"><summary class="ins-c-${group.key}"><i></i><b>${group.label}</b><span>${plural(group.rows.length, "exercise")} · ${plural(sets, "set")}</span><svg class="rp-fold" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><polyline points="2,4 6,8 10,4"/></svg></summary><ul class="rp-rows">${rows}</ul></details>`;
      })
      .join("");
    return section(
      "Every exercise",
      `All ${data.allLifts.length} in the period, by movement`,
      `<div class="rp-head" aria-hidden="true"><span>Exercise</span><span>Sessions</span><span>Sets</span><span>Total reps</span><span>Avg reps</span><span>Avg weight</span><span>Volume</span></div>${body}`,
      "rp-every",
    );
  }

  const title = (name) => (name && name.trim() ? `${name.trim()}’s training report` : "Training report");

  const note = (text) =>
    text.trim()
      ? `<h3>Note</h3><p>${esc(text.trim()).replace(/\n+/g, "<br>")}</p>`
      : "";

  // On a phone the full list starts folded, a line for each movement. The
  // ones opened stay open when the dates change.
  const unfolded = new Set();
  function fold(root) {
    const head = root.querySelector(".rp-every .rp-head");
    if (!head || getComputedStyle(head).display !== "none") return;
    root.querySelectorAll("details").forEach((el) => { el.open = unfolded.has(el.dataset.group); });
  }
  document.addEventListener("click", (event) => {
    const summary = event.target.closest(".rp-every summary");
    if (!summary) return;
    const { open, dataset } = summary.parentElement;
    if (open) unfolded.delete(dataset.group);
    else unfolded.add(dataset.group);
  });

  // Paper can't be tapped, so everything is printed open.
  let folded = [];
  window.addEventListener("beforeprint", () => {
    const closed = [...document.querySelectorAll(".rp-page details:not([open])")];
    folded.push(...closed);
    closed.forEach((el) => { el.open = true; });
  });
  window.addEventListener("afterprint", () => {
    folded.forEach((el) => { el.open = false; });
    folded = [];
  });

  /**
   * `data` is ReportData.build(). `settings`: { name, note, body, open }:
   * whose report it is, the note, whether to show body figures, and whether
   * names are buttons. The order is what a trainer needs first, then detail.
   * Call fold() once it is on the page.
   */
  function page(data, nextRange, nextWords, settings) {
    range = nextRange;
    words = nextWords;
    options = settings;
    const comparison = range.prev ? `Compared with ${rangeText(range.prev)}` : "";
    return `
      <header class="rp-top">
        <div><h2 id="rpTitle">${esc(title(options.name))}</h2><p class="rp-dates" id="rpDates">${rangeText(range)}</p></div>
        <p class="rp-compare">${plural(range.days, "day")}${comparison ? `<br>${comparison}` : ""}</p>
      </header>
      <ul class="rp-headline">${headline(data).map(([what, how]) => `<li><b>${esc(what)}</b>${esc(how)}</li>`).join("")}</ul>
      ${kpis(data)}
      <div class="rp-duo"><section class="rp-section rp-note" id="rpNote"${note(options.note) ? "" : " hidden"}>${note(options.note)}</section>${pointsSection(data)}</div>
      ${benchmarkSection(data)}
      <div class="rp-trio">${bestSection(data)}${loadSection(data)}${mixSection(data)}</div>
      ${bodySection(data)}
      ${liftSection(data)}
      ${everySection(data)}
      <p class="rp-foot">From my workout log. Volume is weight × reps. Estimated 1RM (Epley) is a trend, not a tested max. Benchmarks use the first working set: the middle of the last three sessions before the period, then of the last three in it. Trend is estimated 1RM on weighted lifts, best set on bodyweight moves. Up or down means 5% or more.</p>`;
  }

  return { page, fold, note, title };
})();
