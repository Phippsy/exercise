#!/usr/bin/env node
// Reads body-weight readings from the smart-scale Google Sheet and writes
// them to data/weight.json, which the Benchmarks tab loads.
//
// Run by .github/workflows/update-weight.yml. To run it by hand:
//   GOOGLE_SHEETS_KEY=... WEIGHT_SHEET_ID=... WEIGHT_MEMBER=donal node scripts/fetch-weight.mjs
//   WEIGHT_MEMBER=donal node scripts/fetch-weight.mjs --csv scale-export.csv
//
// Environment:
//   GOOGLE_SHEETS_KEY  read-only Google Sheets API key
//   WEIGHT_SHEET_ID    spreadsheet ID (the sheet must be viewable by link)
//   WEIGHT_RANGE       optional, default "Weights!A:U"
//   WEIGHT_MEMBER      whose readings to use when the sheet holds several
//                      people's; matched against the "Family Members" column
//
// Only date and weight (kg) are written. Nothing else from the sheet, and no
// reading values, are printed to the log.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const BD = createRequire(import.meta.url)("../benchmark-data.js");
const OUTPUT = new URL("../data/weight.json", import.meta.url);

const HINTS = {
  400: "Check WEIGHT_RANGE: the tab name or range wasn't recognised.",
  403: "Check that the sheet is viewable by anyone with the link and that the key is allowed to use the Google Sheets API.",
  404: "Check WEIGHT_SHEET_ID: no spreadsheet has that ID.",
};

// Numbers and dates come back unformatted, so the result doesn't depend on
// the sheet's locale: a date cell is a serial number, a text cell is text.
export async function fetchSheetRows({ key, sheetId, range, fetchImpl = fetch }) {
  const url =
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}` +
    `/values/${encodeURIComponent(range)}` +
    "?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER";
  // The key goes in a header so it can never appear in a logged URL.
  const response = await fetchImpl(url, { headers: { "X-Goog-Api-Key": key } });
  if (!response.ok) {
    throw new Error(
      `Google Sheets answered ${response.status}. ${HINTS[response.status] || ""}`.trim(),
    );
  }
  return (await response.json()).values || [];
}

// "2026-03-14 06:17" -> "9999-99-99 99:99": shows the format, not the value.
const shapeOf = (cell) =>
  typeof cell === "string" ? `text like "${cell.replace(/\d/g, "9")}"` : typeof cell;

export function buildFeed(rows, memberHint = "") {
  const members = BD.scaleMembers(rows);
  let member;
  if (members.length > 1) {
    const hint = memberHint.trim().toLowerCase();
    const matches = hint ? members.filter((m) => m.name.toLowerCase().includes(hint)) : [];
    if (matches.length !== 1) {
      throw new Error(
        `The data has readings for ${members.length} people and ${matches.length} of them match ` +
          `WEIGHT_MEMBER ("${memberHint}"). Set it to part of one person's name in the Family Members column.`,
      );
    }
    member = matches[0].name;
  }
  const { readings, skipped } = BD.parseScaleRows(rows, member);
  if (!readings.length) {
    const header = rows[0].map((h) => String(h).trim());
    const timeCol = header.findIndex((h) => /^(time|date|timestamp)\b/i.test(h));
    throw new Error(
      `No usable readings: ${skipped} rows were skipped. The time column holds ${shapeOf(rows[1][timeCol])}; ` +
        'this script reads "YYYY-MM-DD HH:MM:SS" text or spreadsheet date cells.',
    );
  }
  return { feed: { unit: "kg", readings }, skipped };
}

// One reading per line, so each day's commit is a one-line diff.
export const serialize = (feed) =>
  `{\n  "unit": "${feed.unit}",\n  "readings": [\n` +
  feed.readings.map((r) => `    ${JSON.stringify(r)}`).join(",\n") +
  "\n  ]\n}\n";

async function main() {
  const csvFlag = process.argv.indexOf("--csv");
  let rows;
  if (csvFlag !== -1) {
    rows = BD.parseCsv(readFileSync(process.argv[csvFlag + 1], "utf8"));
  } else {
    const { GOOGLE_SHEETS_KEY: key, WEIGHT_SHEET_ID: sheetId } = process.env;
    const missing = [!key && "GOOGLE_SHEETS_KEY", !sheetId && "WEIGHT_SHEET_ID"].filter(Boolean);
    if (missing.length) {
      throw new Error(
        `Missing ${missing.join(" and ")}. Add ${missing.length > 1 ? "them" : "it"} under ` +
          "Settings > Secrets and variables > Actions as a repository secret.",
      );
    }
    rows = await fetchSheetRows({ key, sheetId, range: process.env.WEIGHT_RANGE || "Weights!A:U" });
  }

  const { feed, skipped } = buildFeed(rows, process.env.WEIGHT_MEMBER);
  const next = serialize(feed);
  const previous = existsSync(OUTPUT) ? readFileSync(OUTPUT, "utf8") : "";
  const { readings } = feed;
  console.log(
    `${readings.length} readings, ${readings[0].date} to ${readings[readings.length - 1].date}` +
      (skipped ? ` (${skipped} rows skipped)` : ""),
  );
  if (next === previous) {
    console.log("No change.");
    return;
  }
  writeFileSync(OUTPUT, next);
  console.log("Updated data/weight.json.");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
