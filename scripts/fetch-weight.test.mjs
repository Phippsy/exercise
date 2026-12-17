import assert from "node:assert/strict";
import test from "node:test";

import { buildFeed, fetchSheetRows, serialize } from "./fetch-weight.mjs";

const header = ["Time", "Family Members", "WEIGHT (lbs)", "BMI"];

test("the sheet is read with the key in a header and unformatted values", async () => {
  const calls = [];
  const sheet = (status, body) => async (url, options) => {
    calls.push({ url, headers: options.headers });
    return { ok: status === 200, status, json: async () => body };
  };
  const rows = await fetchSheetRows({
    key: "secret-key", sheetId: "sheet/1", range: "Weights!A:U",
    fetchImpl: sheet(200, { values: [header, ["2026-03-12 07:00:00", "sam", 165.35]] }),
  });
  assert.equal(rows.length, 2);
  assert.equal(
    calls[0].url,
    "https://sheets.googleapis.com/v4/spreadsheets/sheet%2F1/values/Weights!A%3AU" +
      "?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER",
  );
  assert.deepEqual(calls[0].headers, { "X-Goog-Api-Key": "secret-key" });
  assert.equal(calls[0].url.includes("secret-key"), false);
  // An empty tab has no `values` at all.
  assert.deepEqual(await fetchSheetRows({ key: "k", sheetId: "s", range: "r", fetchImpl: sheet(200, {}) }), []);

  const args = { key: "secret-key", sheetId: "s", range: "r" };
  await assert.rejects(fetchSheetRows({ ...args, fetchImpl: sheet(403, {}) }), (error) =>
    /answered 403\. Check that the sheet is viewable/.test(error.message) && !error.message.includes("secret-key"));
  await assert.rejects(fetchSheetRows({ ...args, fetchImpl: sheet(404, {}) }), /WEIGHT_SHEET_ID/);
  await assert.rejects(fetchSheetRows({ ...args, fetchImpl: sheet(500, {}) }), /answered 500\.$/);
});

test("the feed holds one person's readings, chosen by WEIGHT_MEMBER", () => {
  const rows = [
    header,
    ["2026-03-14 06:17:25", "sam.jones", 164.46, 24],
    ["2026-03-14 06:20:00", "alex.jones", 132.28, 21],
    ["2026-03-12 07:31:39", "sam.jones", 165.35, 24],
    ["2026-03-11 07:00:00", "alex.jones", 132.28, 21],
  ];
  const { feed, skipped } = buildFeed(rows, "SAM");
  assert.deepEqual([feed, skipped], [
    { unit: "kg", readings: [{ date: "2026-03-12", kg: 75 }, { date: "2026-03-14", kg: 74.6 }] },
    0,
  ]);
  assert.equal(
    serialize(feed),
    '{\n  "unit": "kg",\n  "readings": [\n    {"date":"2026-03-12","kg":75},\n    {"date":"2026-03-14","kg":74.6}\n  ]\n}\n',
  );
  assert.deepEqual(JSON.parse(serialize(feed)), feed);

  // Never guess between people, and never name them in the (public) log.
  for (const hint of ["", "jones", "pat"]) {
    assert.throws(() => buildFeed(rows, hint), (error) =>
      /readings for 2 people and [02] of them match WEIGHT_MEMBER/.test(error.message) &&
      !/sam\.|alex/.test(error.message));
  }
  // A sheet with one person needs no hint.
  assert.equal(buildFeed(rows.filter((row) => row[1] !== "alex.jones")).feed.readings.length, 2);
});

test("an unreadable date format fails loudly instead of writing an empty feed", () => {
  const rows = [header, ["14/03/2026 06:17", "sam", 164.46], ["12/03/2026 07:31", "sam", 165.35]];
  assert.throws(() => buildFeed(rows), (error) =>
    error.message.startsWith('No usable readings: 2 rows were skipped. The time column holds text like "99/99/9999 99:99"'));
});
