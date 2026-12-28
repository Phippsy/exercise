/*
 * One key per exercise, however its name was typed.
 *
 * "Pull-Ups", "Pull Ups", "pullup" and "Pull‑up" are the same exercise, so
 * case, spaces, hyphens, punctuation and plurals don't count. Different words
 * do: "Leg Press (quad bias)" and "Weighted Pull-Ups" stay on their own.
 *
 * No DOM access: `window.ExerciseNames` in the browser, `require()` in Node.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ExerciseNames = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const singular = (word) =>
    /(?:ch|sh|x|ss)es$/.test(word) ? word.slice(0, -2) : word.replace(/([^s])s$/, "$1");

  // A key put through again comes out the same.
  function key(name) {
    const text = String(name || "").normalize("NFKC").trim().toLowerCase();
    const words = text.replace(/['’]/g, "").match(/[\p{L}\p{N}]+/gu);
    return words ? words.map(singular).join("") : text;
  }

  return { key };
});
