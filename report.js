/*
 * Report tab of the insights page: one page to hand to a personal trainer.
 * The figures come from report-data.js and the page from report-view.js; this
 * file turns it into a link, a picture or a printout. The only things it
 * stores are the name, the note and the body-figures choice, on this device.
 */
window.ReportTab = function (ui) {
  "use strict";

  const RD = window.ReportData;
  const View = window.ReportView;
  const Drive = window.ShareDrive;
  const { state, main, esc, fmtDate } = ui;

  // A4 at 96 dpi inside the 10 mm margins set in insights.css.
  const PAGE_WIDTH = 718;
  const PAGE_HEIGHT = 1040;
  const IMAGE_SCALE = 2;
  // On a phone the picture keeps the stacked layout: a phone's width and as
  // tall as it needs, so it reads without zooming.
  const PHONE_WIDTH = 360;
  const PHONE_IMAGE_SCALE = 3;

  const options = Drive.reportOptions();
  const save = () => Drive.saveReportOptions(options);

  let range = null;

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
    host.querySelectorAll("details").forEach((el) => { el.open = true; });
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

  // ---------- link ----------

  const DA = window.DriveAuth;
  let linkOpen = false;
  let linkBusy = false;

  function linkPanel() {
    if (!linkOpen && !Drive.isOn()) return "";
    if (Drive.isOn()) {
      const at = new Date(Drive.state().at);
      const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
      return `
        <p><b>Your trainer’s link is on.</b> Updated ${fmtDate(at)} at ${time}. It follows your workouts whenever the app syncs, and anyone who has the link can open it.</p>
        <p class="rp-link-actions">
          <a class="btn-secondary" href="${esc(Drive.link())}" target="_blank" rel="noopener">See what they see</a>
          <button type="button" class="btn-secondary" data-rp-action="copy">Copy link</button>
          <button type="button" class="btn-secondary" data-rp-action="stop">Turn off</button>
        </p>`;
    }
    if (!localStorage.getItem("driveClientId")) {
      return `<p><b>Set up Google Drive first.</b> In the tracker, open Manage, then Sync.</p>`;
    }
    return `
      <form id="rpKeyForm" novalidate>
        <p><b>One-time setup.</b> Your trainer won’t sign in, so Google needs a key to let their page read the report. Do this on the device you log workouts with, because that is the one that keeps the report up to date.</p>
        <ol>
          <li>Open <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener">Google Cloud credentials</a>, in the project you made for Drive sync.</li>
          <li>Choose <b>Create credentials</b>, then <b>API key</b>.</li>
          <li>Under application restrictions pick <b>Websites</b> and add <code>${esc(window.location.origin)}/*</code></li>
          <li>Under API restrictions pick <b>Google Drive API</b> only, then create the key and copy it.</li>
        </ol>
        <label class="bm-field"><span>API key</span>
          <input type="text" name="key" value="${esc(Drive.state().key || "")}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" required /></label>
        <button type="submit" class="btn-primary"${linkBusy ? " disabled" : ""}>${linkBusy ? "Creating…" : "Create link"}</button>
      </form>`;
  }

  function drawLink() {
    const el = main.querySelector("#rpLink");
    if (!el) return;
    el.innerHTML = linkPanel();
    el.hidden = !el.innerHTML;
  }

  const driveToken = async () =>
    DA.token() || DA.request(localStorage.getItem("driveClientId"), { interactive: true });

  // Quietly, and only with a sign-in that is already there.
  async function refreshLink(options) {
    if (!Drive.isOn() || !DA.token() || state.source.type !== "local") return;
    try {
      if (await Drive.publish(DA.token(), options)) drawLink();
    } catch (error) {
      drawLink();
      if (error.code === "gone") setNotice("The link is off: its file was deleted from Google Drive. Share again to make a new one.", true);
    }
  }
  let refreshTimer = null;
  const refreshSoon = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => refreshLink(), 1500);
  };

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(Drive.link());
      setNotice("Link copied.");
    } catch (_) {
      setNotice(`Copy this link: ${Drive.link()}`);
    }
  }

  function shareLink() {
    setNotice("");
    if (!Drive.isOn()) {
      if (state.source.type !== "local") return setNotice("Switch back to this device’s data in the Data menu first.", true);
      linkOpen = !linkOpen;
      drawLink();
      return;
    }
    // Straight away: iOS only opens the share sheet right after a tap.
    if (navigator.share && window.matchMedia("(pointer: coarse)").matches) {
      navigator.share({ title: View.title(options.name), url: Drive.link() }).catch((error) => {
        if (error.name !== "AbortError") copyLink();
      });
    } else copyLink();
    refreshLink({ period: state.period });
  }

  async function createLink(key) {
    if (linkBusy) return;
    if (!Drive.isKey(key)) return setNotice("That doesn’t look like an API key. It usually starts with AIza.", true);
    linkBusy = true;
    setNotice("");
    try {
      // Before anything slow, so the sign-in window counts as opened by the tap.
      const signIn = driveToken();
      main.querySelector("#rpKeyForm .btn-primary").textContent = "Creating…";
      await Drive.create(await signIn, { key, period: state.period });
      setNotice("The link is ready. Tap Share link to send it.");
    } catch (error) {
      setNotice(
        error.code === "key"
          ? "Google didn’t accept that key. Check the website restriction matches the address above and that the Google Drive API is allowed. A new key can take a few minutes to start working."
          : `Couldn’t create the link: ${error.message}`,
        true,
      );
    } finally {
      linkBusy = false;
      const typed = main.querySelector("#rpKeyForm") && key;
      drawLink();
      const input = main.querySelector('#rpKeyForm [name="key"]');
      if (input && typed) input.value = typed;
    }
  }

  async function stopLink() {
    if (!window.confirm("Turn off this link? Your trainer won’t be able to open it any more. If you share again later, it will be a new link.")) return;
    try {
      await Drive.stop(await driveToken());
      linkOpen = false;
      setNotice("The link is off.");
    } catch (error) {
      setNotice(`Couldn’t turn the link off: ${error.message}`, true);
    }
    drawLink();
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
    const data = RD.build(state.ds, state.maintenanceLog, range, state.weight);
    main.innerHTML = `
      <section class="ins-card rp-tools">
        <div class="ins-card-head">
          <div><h2>Report for your trainer</h2><p>A live page they can explore for themselves.</p></div>
          <div class="rp-actions">
            <button type="button" class="btn-primary" data-rp-action="link">Share link</button>
            <button type="button" class="btn-secondary" data-rp-action="image">${canShareImage() ? "Share picture" : "Save picture"}</button>
            <button type="button" class="btn-secondary" data-rp-action="print">Print or PDF</button>
          </div>
        </div>
        <p id="rpNotice" class="bm-notice" role="status"></p>
        <div id="rpLink" class="rp-link" hidden></div>
        <div class="rp-fields">
          <label class="bm-field"><span>Name</span>
            <input type="text" id="rpNameInput" maxlength="${Drive.NAME_LIMIT}" autocomplete="off" value="${esc(options.name)}" /></label>
          <label class="bm-field"><span>Note (optional)</span>
            <textarea id="rpNoteInput" rows="1" maxlength="${Drive.NOTE_LIMIT}" placeholder="Goals, questions">${esc(options.note)}</textarea></label>
        </div>
        ${
          data.body.length
            ? `<label class="rp-check"><input type="checkbox" id="rpBody"${options.body ? " checked" : ""} /> Include body and recovery figures</label>`
            : ""
        }
      </section>
      <article class="ins-card rp-page" aria-label="Training report">${View.page(data, range, ui.periodWords(range), options)}</article>`;
    View.fold(main);
    drawLink();
    refreshSoon();
  }

  main.addEventListener("click", (event) => {
    const button = event.target.closest("[data-rp-action]");
    if (!button) return;
    ({ link: shareLink, copy: copyLink, stop: stopLink, image: shareImage, print: () => window.print() })[button.dataset.rpAction]();
  });
  main.addEventListener("submit", (event) => {
    if (event.target.id !== "rpKeyForm") return;
    event.preventDefault();
    createLink(event.target.elements.key.value.trim());
  });
  main.addEventListener("input", (event) => {
    if (event.target.id === "rpNameInput") {
      options.name = event.target.value;
      save();
      refreshSoon();
      main.querySelector("#rpTitle").textContent = View.title(options.name);
    }
    if (event.target.id !== "rpNoteInput") return;
    options.note = event.target.value;
    save();
    refreshSoon();
    const note = main.querySelector("#rpNote");
    note.innerHTML = View.note(options.note);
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
