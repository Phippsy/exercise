/*
 * drive-auth.js: Google sign-in state shared by the tracker and the insights page.
 *
 * Google only gives a browser-only app a one-hour access token and no refresh
 * token, so "staying signed in" comes down to three things done here:
 *   - keep the token and its expiry in localStorage, so every tab and every
 *     reopening of the installed app within the hour reuses it;
 *   - remember which Google account was used and pass it as login_hint, so
 *     renewing skips the account chooser;
 *   - try a silent renewal, and report clearly when it needs a tap instead.
 */
(function (root) {
  "use strict";

  const SCOPE = "https://www.googleapis.com/auth/drive.file";
  const TOKEN_KEY = "driveAccessToken";
  const EXPIRY_KEY = "driveTokenExpiry";
  const HINT_KEY = "driveAccountHint";
  const SIGNED_OUT_KEY = "driveSignedOut";
  // Treat a token as expired a minute early so a request never starts with one about to lapse.
  const EXPIRY_MARGIN_MS = 60 * 1000;
  const SILENT_TIMEOUT_MS = 8000;

  const clients = new Map();

  function expiresAt() {
    return Number(localStorage.getItem(EXPIRY_KEY)) || 0;
  }

  function token() {
    const value = localStorage.getItem(TOKEN_KEY);
    if (!value) return null;
    if (expiresAt() - EXPIRY_MARGIN_MS <= Date.now()) {
      clear();
      return null;
    }
    return value;
  }

  function store(value, expiresInSeconds) {
    const lifetime = Number(expiresInSeconds) > 0 ? Number(expiresInSeconds) : 3600;
    localStorage.setItem(TOKEN_KEY, value);
    localStorage.setItem(EXPIRY_KEY, String(Date.now() + lifetime * 1000));
    localStorage.removeItem(SIGNED_OUT_KEY);
    // Tokens used to live in sessionStorage with no expiry.
    sessionStorage.removeItem(TOKEN_KEY);
  }

  function clear() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(EXPIRY_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
  }

  // The user chose to sign out: stop renewing and stop reminding.
  function signOut() {
    const current = localStorage.getItem(TOKEN_KEY);
    const oauth = root.google && root.google.accounts && root.google.accounts.oauth2;
    if (current && oauth && oauth.revoke) {
      try {
        oauth.revoke(current, () => {});
      } catch (_) {}
    }
    clear();
    localStorage.removeItem(HINT_KEY);
    localStorage.setItem(SIGNED_OUT_KEY, "1");
  }

  function signedOutByUser() {
    return localStorage.getItem(SIGNED_OUT_KEY) === "1";
  }

  function gisReady() {
    return Boolean(root.google && root.google.accounts && root.google.accounts.oauth2);
  }

  function waitForGis(timeoutMs = 8000) {
    if (gisReady()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const start = Date.now();
      const timer = setInterval(() => {
        if (gisReady()) {
          clearInterval(timer);
          resolve(true);
        } else if (Date.now() - start > timeoutMs) {
          clearInterval(timer);
          resolve(false);
        }
      }, 200);
    });
  }

  function fail(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  // Resolves with an access token. interactive: true must be called from a tap
  // (it opens Google's window); interactive: false never shows anything and
  // rejects if Google needs the user.
  function request(clientId, { interactive = false } = {}) {
    return new Promise((resolve, reject) => {
      if (!clientId) return reject(fail("config", "No Google Client ID set."));
      if (!gisReady()) {
        return reject(fail("offline", "Google Sign-In hasn't loaded. Check your connection and try again."));
      }
      let client = clients.get(clientId);
      try {
        if (!client) {
          client = root.google.accounts.oauth2.initTokenClient({
            client_id: clientId,
            scope: SCOPE,
            callback: () => {},
          });
          clients.set(clientId, client);
        }
      } catch (error) {
        return reject(fail("config", "Google rejected the Client ID."));
      }

      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(value);
      };
      const timer = interactive
        ? null
        : setTimeout(
            () => finish(reject, fail("silent", "Google needs you to sign in again.")),
            SILENT_TIMEOUT_MS,
          );

      client.callback = (response) => {
        if (!response || response.error || !response.access_token) {
          const reason = (response && response.error) || "no token";
          return finish(reject, fail(interactive ? "denied" : "silent", `Google sign-in failed: ${reason}`));
        }
        store(response.access_token, response.expires_in);
        rememberAccount(response.access_token);
        finish(resolve, response.access_token);
      };
      client.error_callback = () =>
        finish(reject, fail(interactive ? "cancelled" : "silent", "Google sign-in was cancelled."));

      const options = { prompt: interactive ? "" : "none" };
      const hint = localStorage.getItem(HINT_KEY);
      if (hint) options.login_hint = hint;
      try {
        client.requestAccessToken(options);
      } catch (error) {
        finish(reject, fail("config", "Google sign-in could not start."));
      }
    });
  }

  function rememberAccount(accessToken) {
    if (localStorage.getItem(HINT_KEY) || typeof fetch !== "function") return;
    fetch("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)", {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((about) => {
        const email = about && about.user && about.user.emailAddress;
        if (email) localStorage.setItem(HINT_KEY, email);
      })
      .catch(() => {});
  }

  root.DriveAuth = {
    SCOPE,
    TOKEN_KEY,
    token,
    expiresAt,
    store,
    clear,
    signOut,
    signedOutByUser,
    waitForGis,
    request,
  };
})(window);
