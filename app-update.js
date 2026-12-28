/*
 * Keeps an open copy of the app up to date. Loaded by both pages.
 *
 * On an iPhone the home-screen app can sit in memory for days, and the page
 * itself may come from the cache, so a new version could go unnoticed. When
 * the app opens or comes back into view this reads the page from the server
 * and compares the `?v=` on this script. If the server's is newer:
 *   - nothing touched since opening: reload straight away
 *   - otherwise: offer it, because a reload would lose a half-entered set
 *
 * Elements with `data-app-version` show the running version; tapping one checks.
 */
(function () {
  "use strict";

  const RUNNING = new URL(document.currentScript.src).searchParams.get("v") || "";
  const PAGES = ["index.html", "insights.html"];
  const PATTERN = /app-update\.js\?v=([\d.]+)/;
  const CHECK_EVERY = 60000;
  const TRIED_KEY = "appUpdateTried";

  let lastCheck = 0;
  let touched = false;
  let dismissed = null;
  let banner = null;

  const isNewer = (a, b) => {
    const [x, y] = [a, b].map((v) => v.split(".").map(Number));
    for (let i = 0; i < 3; i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    return false;
  };

  // `reload` skips the cached copy and replaces it, so the next load of either
  // page, and of the address the home-screen icon opens, is the new one.
  const fresh = (path) => fetch(path, { cache: "reload" }).then((resp) => (resp.ok ? resp.text() : ""));

  async function latest() {
    const here = location.pathname + location.search;
    const [text] = await Promise.all([
      fresh(here),
      ...PAGES.filter((page) => !location.pathname.endsWith(page)).map((page) => fresh(page).catch(() => "")),
    ]);
    return (text.match(PATTERN) || [])[1] || "";
  }

  function offer(version) {
    if (banner || dismissed === version) return;
    banner = document.createElement("div");
    banner.className = "drive-reminder app-update";
    banner.setAttribute("role", "status");
    banner.innerHTML =
      '<p class="drive-reminder-text">A new version is ready. Save any set you’re entering first.</p>' +
      '<button type="button" class="drive-reminder-action">Update</button>' +
      '<button type="button" class="drive-reminder-dismiss" aria-label="Not now">&times;</button>';
    const [update, later] = banner.querySelectorAll("button");
    update.addEventListener("click", () => location.reload());
    later.addEventListener("click", () => {
      dismissed = version;
      banner.remove();
      banner = null;
    });
    document.body.appendChild(banner);
  }

  // Resolves to "new", "current" or "offline".
  async function check() {
    lastCheck = Date.now();
    let version;
    try {
      version = await latest();
    } catch (_) {
      return "offline";
    }
    if (!version || !isNewer(version, RUNNING)) return "current";
    // One automatic reload per version, so a stale server copy can't loop.
    if (!touched && sessionStorage.getItem(TRIED_KEY) !== version) {
      sessionStorage.setItem(TRIED_KEY, version);
      location.reload();
    } else offer(version);
    return "new";
  }

  ["pointerdown", "keydown"].forEach((type) =>
    window.addEventListener(type, () => { touched = true; }, { capture: true, passive: true }));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && Date.now() - lastCheck > CHECK_EVERY) check();
  });

  document.querySelectorAll("[data-app-version]").forEach((button) => {
    const label = (text) => { button.textContent = `Version ${RUNNING} · ${text}`; };
    label("Check for updates");
    button.addEventListener("click", async () => {
      label("Checking…");
      dismissed = null;
      const result = await check();
      label({ new: "Update ready", current: "Up to date", offline: "Couldn’t check" }[result]);
    });
  });

  check();
})();
