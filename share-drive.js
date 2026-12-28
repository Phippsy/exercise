/*
 * Keeps the trainer's link alive. The page at report.html reads one small file
 * in the user's own Google Drive: a packed copy of the sets (see share-data.js),
 * separate from the sync file, readable by anyone who has the link.
 *
 * Writing uses the sign-in Drive sync already has. The trainer isn't signed
 * in, so reading needs a Google API key. The user pastes theirs in once; it is
 * kept on this device and travels in the link, never in this repository, and
 * should be restricted to this site and the Drive API.
 *
 * Loaded by the tracker (which refreshes the file after each sync), the
 * insights page (which makes the link) and report.html (which only uses
 * read()). State lives in localStorage under STORAGE_KEY, on this device only.
 */
window.ShareDrive = (function () {
  "use strict";

  const STORAGE_KEY = "trainerShare";
  const REPORT_KEY = "insightsReport";
  const DEFAULT_NAME = "Donal";
  const NAME_LIMIT = 40;
  const NOTE_LIMIT = 400;
  const FILE_NAME = "Training report for my trainer.txt";
  const FILES = "https://www.googleapis.com/drive/v3/files";
  const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";

  const fail = (code, message) => Object.assign(new Error(message), { code });

  function state() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || "null") || {};
    } catch (_) {
      return {};
    }
  }
  const update = (changes) => localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...state(), ...changes }));
  const isOn = () => Boolean(state().fileId && state().key);

  const isKey = (value) => /^[\w.-]{30,120}$/.test(value);

  function link() {
    const { fileId, key } = state();
    if (!fileId || !key) return null;
    const url = new URL("report.html", window.location.href);
    url.search = "";
    url.hash = `${fileId}.${key}`;
    return url.href;
  }

  async function call(token, url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: { Authorization: `Bearer ${token}`, ...(options.headers || {}) },
    });
    if (response.status === 401) throw fail("auth", "Google sign-in has expired. Try again.");
    if (response.status === 404) throw fail("gone", "The shared file is no longer in Google Drive.");
    if (!response.ok) throw fail("drive", `Google Drive said no (error ${response.status}).`);
    return response.status === 204 ? null : response.json();
  }

  // What the Report tab remembers: whose report it is, the note, and whether
  // body figures are included. A name cleared on purpose stays cleared.
  function reportOptions() {
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(REPORT_KEY) || "null");
    } catch (_) {
      // Unreadable: use the defaults.
    }
    const { name, note, body } = saved || {};
    return {
      name: typeof name === "string" ? name.slice(0, NAME_LIMIT) : DEFAULT_NAME,
      note: typeof note === "string" ? note.slice(0, NOTE_LIMIT) : "",
      body: body !== false,
    };
  }
  const saveReportOptions = (options) => localStorage.setItem(REPORT_KEY, JSON.stringify(options));

  async function currentText() {
    // A failed request stops here, rather than sharing a copy without weights.
    const response = await fetch("data/weight.json", { cache: "no-cache" });
    const feed = response.ok ? await response.json() : null;
    const raw = window.WorkoutData.readLocal(localStorage);
    return window.ShareData.encode(
      window.ShareData.collect(raw, raw.maintenanceLog, feed && feed.readings, {
        now: new Date(),
        period: state().period || "30",
        ...reportOptions(),
      }),
    );
  }

  let running = Promise.resolve();
  // One at a time, so two saves close together can't make two files.
  const inTurn = (work) => {
    const result = running.then(work);
    running = result.catch(() => {});
    return result;
  };

  // Makes the file and opens it to anyone with the link.
  const create = (token, { key, period }) =>
    inTurn(async () => {
      update({ key, period });
      const text = await currentText();
      const boundary = `share-${Date.now()}`;
      const part = (type, body) => `--${boundary}\r\nContent-Type: ${type}\r\n\r\n${body}\r\n`;
      const file = await call(token, `${UPLOAD}?uploadType=multipart&fields=id`, {
        method: "POST",
        headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
        body: `${part("application/json; charset=UTF-8", JSON.stringify({ name: FILE_NAME, mimeType: "text/plain" }))}${part("text/plain", text)}--${boundary}--`,
      });
      try {
        await call(token, `${FILES}/${file.id}/permissions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "anyone", role: "reader", allowFileDiscovery: false }),
        });
        await read(file.id, key);
      } catch (error) {
        // Don't leave a shared file behind that nothing points to.
        await call(token, `${FILES}/${file.id}`, { method: "DELETE" }).catch(() => {});
        throw error;
      }
      update({ fileId: file.id, sent: text, at: new Date().toISOString() });
      return link();
    });

  // Brings the file up to date, if sharing is on and anything has changed.
  const publish = (token, { period } = {}) =>
    inTurn(async () => {
      if (period) update({ period });
      const { fileId, sent } = state();
      if (!isOn() || !token) return false;
      const text = await currentText();
      if (text === sent) return false;
      try {
        await call(token, `${UPLOAD}/${fileId}?uploadType=media&fields=id`, {
          method: "PATCH",
          headers: { "Content-Type": "text/plain" },
          body: text,
        });
      } catch (error) {
        // Deleted in Drive: the link is off, so stop saying it is on.
        if (error.code === "gone") update({ fileId: null, sent: null });
        throw error;
      }
      if (state().fileId === fileId) update({ sent: text, at: new Date().toISOString() });
      return true;
    });

  // Deletes the shared copy. The link stops at once and can't come back.
  const stop = (token) =>
    inTurn(async () => {
      const { fileId } = state();
      if (fileId) {
        await call(token, `${FILES}/${fileId}`, { method: "DELETE" }).catch((error) => {
          if (error.code !== "gone") throw error;
        });
      }
      update({ fileId: null, sent: null });
    });

  // What the trainer's browser does: no sign-in, just the key.
  async function read(fileId, key) {
    let response;
    try {
      response = await fetch(`${FILES}/${encodeURIComponent(fileId)}?alt=media&key=${encodeURIComponent(key)}`, {
        cache: "no-store",
        // The key only works from this site, which Google checks by referrer.
        referrerPolicy: "strict-origin-when-cross-origin",
      });
    } catch (_) {
      throw fail("offline", "The report couldn’t be loaded. Check your connection and try again.");
    }
    if (response.status === 404) throw fail("gone", "This link has been turned off.");
    if (response.status === 400 || response.status === 403) {
      throw fail("key", "Google didn’t accept the API key.");
    }
    if (!response.ok) throw fail("drive", `Google Drive couldn’t send the report (error ${response.status}). Try again in a minute.`);
    return response.text();
  }

  return { state, isOn, isKey, link, create, publish, stop, read, reportOptions, saveReportOptions, NAME_LIMIT, NOTE_LIMIT };
})();
