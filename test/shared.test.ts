import test from "node:test";
import assert from "node:assert/strict";
import { openState, weekLines } from "../shared/hours.ts";
import { inDateFilter, rangeFor } from "../shared/dates.ts";

// Mon..Sun; local-time Dates so getDay()/getHours() match what the code reads.
const BAR = ["", "", "", "", "18:00-02:00", "18:00-02:00", "closed"];
const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min);

test("test dates are the weekdays we think they are", () => {
  assert.equal(at(2026, 12, 7).getDay(), 1); // Monday
  assert.equal(at(2026, 12, 11).getDay(), 5);
});

test("openState: open before midnight, close time shown after midnight", () => {
  assert.deepEqual(openState(BAR, at(2026, 12, 11, 23, 0)), { open: true, text: "Open · until 02:00" });
});

test("openState: yesterday's late range keeps the bar open after midnight", () => {
  assert.deepEqual(openState(BAR, at(2026, 12, 12, 1, 0)), { open: true, text: "Open · until 02:00" });
  // ...but not once it is over
  assert.equal(openState(BAR, at(2026, 12, 12, 3, 0))?.open, false);
});

test("openState: closed day points to the next opening", () => {
  const hours = ["12:00-22:00", "12:00-22:00", "12:00-22:00", "12:00-22:00", "12:00-22:00", "12:00-22:00", "closed"];
  assert.deepEqual(openState(hours, at(2026, 12, 13, 12, 0)), { open: false, text: "Closed · opens tomorrow 12:00" });
  assert.deepEqual(openState(hours, at(2026, 12, 7, 9, 0)), { open: false, text: "Closed · opens 12:00" });
});

test("openState: unknown hours give null", () => {
  assert.equal(openState(null), null);
  assert.equal(openState([]), null);
  assert.equal(openState(["", "", "", "", "", "", ""], at(2026, 12, 7, 12)), null);
  assert.equal(openState(["closed", "closed", "closed", "closed", "closed", "closed", "closed"], at(2026, 12, 7, 12)), null);
});

test("weekLines groups equal neighbours and formats closed/unknown", () => {
  const h = ["12:00-22:00", "12:00-22:00", "12:00-22:00", "12:00-22:00", "12:00-22:00", "10:00-23:00", "closed"];
  assert.deepEqual(weekLines(h), [
    { days: "Mon–Fri", hours: "12:00–22:00" },
    { days: "Sat", hours: "10:00–23:00" },
    { days: "Sun", hours: "closed" },
  ]);
  assert.deepEqual(weekLines(["", "", "", "", "", "", ""]), [{ days: "Mon–Sun", hours: "?" }]);
  assert.deepEqual(weekLines(null), []);
  assert.deepEqual(weekLines(["12:00-22:00"]), []);
});

test("rangeFor weekend on Mon, Fri, Sat, Sun", () => {
  const w = { preset: "weekend" } as const;
  assert.deepEqual(rangeFor(w, at(2026, 12, 7, 10)), ["2026-12-11", "2026-12-13"]); // Mon
  assert.deepEqual(rangeFor(w, at(2026, 12, 11, 10)), ["2026-12-11", "2026-12-13"]); // Fri
  assert.deepEqual(rangeFor(w, at(2026, 12, 12, 10)), ["2026-12-12", "2026-12-13"]); // Sat
  assert.deepEqual(rangeFor(w, at(2026, 12, 13, 10)), ["2026-12-13", "2026-12-13"]); // Sun
  assert.equal(rangeFor({ preset: "any" }), null);
});

test("inDateFilter", () => {
  const mon = at(2026, 12, 7, 10);
  const weekend = { preset: "weekend" } as const;
  assert.equal(inDateFilter({ date_start: "2026-12-12" }, weekend, mon), true);
  assert.equal(inDateFilter({ date_start: "2026-12-05" }, weekend, mon), false);
  assert.equal(inDateFilter({ date_start: "2026-12-05", date_end: "2026-12-11" }, weekend, mon), true); // multi-day reaches in
  assert.equal(inDateFilter({ date_start: null }, weekend, mon), false); // undated never matches a set filter
  assert.equal(inDateFilter({ date_start: null }, { preset: "any" }, mon), true);
  assert.equal(inDateFilter({ date_start: "2026-12-14" }, weekend, mon), false);
});
