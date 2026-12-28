/*
 * Report tab of the insights page: one page to hand to a personal trainer.
 * The figures come from report-data.js; this file words and lays them out, and
 * turns the page into a picture or a printout. The only things it stores are
 * the note and the body-figures choice, on this device.
 */
window.ReportTab = function (ui) {
  "use strict";

  const RD = window.ReportData;
  const BD = window.BenchmarkData;
  const { state, main, esc, fmtDate, fmtNum, fmtInt, fmtBig, plural } = ui;

  const STORAGE_KEY = "insightsReport";
  const NOTE_LIMIT = 400;
  // A4 at 96 dpi inside the 10 mm margins set in insights.css.
  const PAGE_WIDTH = 718;
  const PAGE_HEIGHT = 1040;
  const IMAGE_SCALE = 2;
  // On a phone the picture keeps the stacked layout: a phone's width and as
  // tall as it needs, so it reads without zooming.
  const PHONE_WIDTH = 360;
  const PHONE_IMAGE_SCALE = 3;
  const MAX_BESTS = 4;
  const MAX_POINTS = 3;

  const options = { note: "", body: true };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved && typeof saved.note === "string") options.note = saved.note.slice(0, NOTE_LIMIT);
    if (saved && saved.body === false) options.body = false;
  } catch (_) {
    // Unreadable: start with the defaults.
  }
  const save = () => localStorage.setItem(STORAGE_KEY, JSON.stringify(options));

  let range = null;
  let words = null;

  // ---------- wording ----------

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

  function headline(data) {
    const { current, previous, benchmarks, bests } = data;
    const lines = [];
    let first = `${plural(current.workouts, "workout")} in ${plural(range.days, "day")}`;
    if (range.days >= 14) first += `, ${fmtNum(current.workouts / range.weeks)} a week`;
    if (previous) first += `. That compares with ${fmtInt(previous.workouts)} in ${words.prior}`;
    lines.push(`${first}.`);

    const named = (tone) => benchmarks.filter((b) => b.tone === tone).map((b) => b.name);
    const [up, level, down] = ["up", "level", "down"].map(named);
    if (up.length + level.length + down.length) {
      const parts = [];
      if (up.length) parts.push(`${up.length} up`);
      if (level.length) parts.push(`${level.length} holding`);
      if (down.length) parts.push(`${down.length} down (${joinNames(down)})`);
      lines.push(`Benchmark lifts: ${parts.join(", ")}.`);
    }
    if (bests.length) {
      const top = bests[0];
      const unit = top.type === "weight" ? " kg" : " reps";
      lines.push(
        `New bests on ${plural(bests.length, "exercise")}, the biggest on ${top.name}: ${fmtNum(top.to)}${unit}, from ${fmtNum(top.from)}.`,
      );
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
        const diff = Math.round(current[key] - previous[key]);
        sub = diff ? `${diff > 0 ? "+" : "−"}${format(Math.abs(diff))}` : "same";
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
    const body = rows
      .map((r) => {
        const [text, tone] = TONES[r.tone];
        return `<li class="rp-row">
          <span class="rp-name">${esc(r.name)}<small>${r.slot} · ${unitOf(r)}${r.insteadOf ? ` · in place of ${esc(r.insteadOf)}, not trained` : ""}<span class="rp-narrow">${plural(r.sessions, "session")}</span></small></span>
          ${cell("Sessions", fmtInt(r.sessions), "rp-wide")}
          ${cell("Going in", r.from == null ? "—" : `${fmtNum(r.from)}${r.fromInside ? "*" : ""}`)}
          ${cell("Now", r.now == null ? "—" : fmtNum(r.now), "is-strong")}
          <span class="rp-cell rp-cell-spark">${r.sessions ? spark(r.series.slice(-12), r.from) : ""}</span>
          ${cell("Change", r.change == null ? "—" : fmtPct(r.change), `is-${tone}`)}
          ${since ? cell(sinceLabel, r.sinceBaseline == null ? "—" : fmtPct(r.sinceBaseline)) : ""}
          <span class="rp-pill is-${tone}">${text}</span>
        </li>`;
      })
      .join("");
    return section(
      "Strength benchmarks",
      `First working set of each lift. Going in: middle of the last three sessions before the period. Now: middle of the last three in it.${rows.some((r) => r.fromInside) ? " * No earlier sessions, so its first ones here are the start point." : ""}`,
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
          <span class="rp-name">${esc(r.name)}<small class="rp-narrow">${plural(r.sessions, "session")} · ${plural(r.sets, "set")} · ${plural(r.reps, "rep")}</small></span>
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
        ? `The ${data.lifts.length} trained most often, of ${data.liftCount}`
        : "Every exercise in the period";
    return section(
      "Sets, reps and loads",
      `${shown}. Trend is estimated 1RM on weighted lifts, best set on bodyweight moves.`,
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
        const parts = ui.REGIONS.filter((r) => bucket.regions[r.key].sets > 0)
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
        return `<li><span>${esc(r.name)}<small>from ${fmtNum(r.from)}${r.type === "weight" ? " kg" : " reps"}</small></span><b>${value}</b></li>`;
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
              : `from ${fmtNum(f.from)}${f.key === "bodyWeight" ? ", weekly average" : ""}`;
        return `<div class="rp-kpi"><span class="rp-kpi-label">${BODY_LABELS[f.key]}</span><span class="rp-kpi-value">${fmtNum(f.to)}<small>${unit}</small></span><span class="rp-kpi-sub">${sub}</span></div>`;
      })
      .join("");
    return section("Body and recovery", "", `<div class="rp-body">${rows}</div>`);
  }

  function pointsSection(data) {
    const items = data.highlights
      .filter((item) => item.kind !== "improved")
      .map((item) => ui.describeHighlight(item, range))
      .slice(0, MAX_POINTS);
    if (!items.length) return "";
    return section(
      "Worth talking about",
      "",
      `<ul class="rp-points">${items
        .map((item) => `<li><strong>${esc(item.title)}.</strong> ${esc(item.detail)}</li>`)
        .join("")}</ul>`,
    );
  }

  // The full log for the period, by movement, after the highlights.
  function everySection(data) {
    if (!data.allLifts.length) return "";
    const groups = ui.REGIONS.map((region) => ({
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
              <span class="rp-name">${esc(r.name)}<small class="rp-narrow">${plural(r.sessions, "session")} · ${plural(r.sets, "set")}${volume ? ` · ${plural(r.reps, "rep")}` : ""}</small></span>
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
        return `<h4 class="ins-c-${group.key}"><i></i>${group.label}<span>${plural(group.rows.length, "exercise")} · ${plural(sets, "set")}</span></h4><ul class="rp-rows">${rows}</ul>`;
      })
      .join("");
    return section(
      "Every exercise",
      `All ${data.allLifts.length} in the period. Averages are reps a set, and weight per rep.`,
      `<div class="rp-head" aria-hidden="true"><span>Exercise</span><span>Sessions</span><span>Sets</span><span>Total reps</span><span>Avg reps</span><span>Avg weight</span><span>Volume</span></div>${body}`,
      "rp-every",
    );
  }

  const noteHtml = () =>
    options.note.trim()
      ? `<h3>Note</h3><p>${esc(options.note.trim()).replace(/\n+/g, "<br>")}</p>`
      : "";

  function pageHtml(data) {
    const comparison = range.prev ? `Compared with ${ui.rangeText(range.prev)}` : "";
    return `
      <header class="rp-top">
        <div><h2>Training report</h2><p class="rp-dates" id="rpDates">${ui.rangeText(range)}</p></div>
        <p class="rp-compare">${plural(range.days, "day")}${comparison ? `<br>${comparison}` : ""}</p>
      </header>
      <p class="rp-headline">${headline(data).map(esc).join(" ")}</p>
      ${kpis(data)}
      ${benchmarkSection(data)}
      ${liftSection(data)}
      <div class="rp-trio">${loadSection(data)}${mixSection(data)}${bestSection(data)}</div>
      ${bodySection(data)}
      <div class="rp-duo">${pointsSection(data)}<section class="rp-section rp-note" id="rpNote"${noteHtml() ? "" : " hidden"}>${noteHtml()}</section></div>
      ${everySection(data)}
      <p class="rp-foot">From my workout log. Volume is weight × reps. Estimated 1RM (Epley) is a trend, not a tested max. Up or down means 5% or more.</p>`;
  }

  // ---------- picture and printout ----------

  // Either way up, but not a tablet.
  const isPhone = () =>
    window.matchMedia("(max-width: 639px), (pointer: coarse) and (max-height: 500px)").matches;

  // The report laid out at a fixed width whatever the screen, off to one side.
  function withLayout(width, use) {
    const host = document.createElement("div");
    host.className = "rp-offscreen";
    host.style.width = `${width}px`;
    host.appendChild(main.querySelector(".rp-page").cloneNode(true));
    document.body.appendChild(host);
    try {
      return use(host.firstChild);
    } finally {
      host.remove();
    }
  }

  function setNotice(text, error = false) {
    const el = main.querySelector("#rpNotice");
    if (!el) return;
    el.textContent = text;
    el.classList.toggle("is-error", error);
  }

  const canShareImage = () => {
    // A desktop share sheet is a detour; there, a file is what's wanted.
    if (!navigator.canShare || !window.matchMedia("(pointer: coarse)").matches) return false;
    return navigator.canShare({ files: [new File([""], "report.png", { type: "image/png" })] });
  };

  async function shareImage() {
    setNotice("");
    try {
      const canvas = isPhone()
        ? withLayout(PHONE_WIDTH, (page) => window.paintElement(page, PHONE_IMAGE_SCALE))
        : withLayout(PAGE_WIDTH, (page) => window.paintElement(page, IMAGE_SCALE));
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("the browser couldn't make the picture");
      const name = `training-report-${ui.dayKey(range.start)}-to-${ui.dayKey(range.end)}.png`;
      if (canShareImage()) {
        await navigator.share({ files: [new File([blob], name, { type: "image/png" })] });
        return;
      }
      ui.download(blob, name);
      setNotice("Picture saved to your downloads.");
    } catch (error) {
      // Closing the share sheet is not a failure.
      if (error.name !== "AbortError") setNotice(`Couldn't create the picture: ${error.message}`, true);
    }
  }

  // Paper is always light. The highlights get the first sheet, shrunk to fit
  // if the note is long, and the list of every exercise starts the next.
  let wasDark = false;
  window.addEventListener("beforeprint", () => {
    if (!main.querySelector(".rp-page")) return;
    // Some browsers fire this twice for one print.
    wasDark = wasDark || !document.body.classList.contains("light-mode");
    document.body.classList.add("light-mode");
    const height = withLayout(PAGE_WIDTH, (page) => {
      const box = page.getBoundingClientRect();
      const every = page.querySelector(".rp-every");
      return every ? every.getBoundingClientRect().top - box.top : box.height;
    });
    main.querySelector(".rp-page").style.setProperty("--rp-zoom", Math.min(1, PAGE_HEIGHT / height).toFixed(3));
  });
  window.addEventListener("afterprint", () => {
    if (wasDark) document.body.classList.remove("light-mode");
    wasDark = false;
  });

  // ---------- render ----------

  function render(nextRange) {
    range = nextRange;
    words = ui.periodWords(range);
    const data = RD.build(state.ds, state.maintenanceLog, range, state.weight);
    main.innerHTML = `
      <section class="ins-card rp-tools">
        <div class="ins-card-head">
          <div><h2>Report for your trainer</h2><p>For the dates above. Print or PDF puts the highlights on one A4 page and every exercise on the next.</p></div>
          <div class="rp-actions">
            <button type="button" class="btn-primary" data-rp-action="image">${canShareImage() ? "Share picture" : "Save picture"}</button>
            <button type="button" class="btn-secondary" data-rp-action="print">Print or PDF</button>
          </div>
        </div>
        <p id="rpNotice" class="bm-notice" role="status"></p>
        <label class="bm-field"><span>Note for your trainer (optional)</span>
          <textarea id="rpNoteInput" rows="1" maxlength="${NOTE_LIMIT}" placeholder="Goals, niggles, questions">${esc(options.note)}</textarea></label>
        ${
          data.body.length
            ? `<label class="rp-check"><input type="checkbox" id="rpBody"${options.body ? " checked" : ""} /> Include body and recovery figures</label>`
            : ""
        }
      </section>
      <article class="ins-card rp-page" aria-label="Training report">${pageHtml(data)}</article>`;
  }

  main.addEventListener("click", (event) => {
    const button = event.target.closest("[data-rp-action]");
    if (!button) return;
    if (button.dataset.rpAction === "image") shareImage();
    else window.print();
  });
  main.addEventListener("input", (event) => {
    if (event.target.id !== "rpNoteInput") return;
    options.note = event.target.value;
    save();
    const note = main.querySelector("#rpNote");
    note.innerHTML = noteHtml();
    note.hidden = !note.innerHTML;
  });
  main.addEventListener("change", (event) => {
    if (event.target.id !== "rpBody") return;
    options.body = event.target.checked;
    save();
    render(range);
    main.querySelector("#rpBody").focus();
  });

  return { render };
};
