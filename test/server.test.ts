// server/db.ts and config.ts open the database at import time: point them at a temp dir first.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spotdrop-test-"));
process.env.SPOTDROP_DATA = dir;
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const { findDates } = await import("../server/local-classify.ts");
const { cleanHours } = await import("../server/official.ts");
const { createSpot, getSpot, insertImage, updateSpot, newId } = await import("../server/db.ts");
const { mergeSpots } = await import("../server/dedupe.ts");
const v = await import("../server/validate.ts");
const { icsEscape, icsFold, nextDay } = await import("../server/ics.ts");
const { backupDb } = await import("../server/backup.ts");

const anchor = new Date(2026, 9, 1);

test("findDates: time after a date is not swallowed by the date", () => {
  assert.equal(findDates("Sa 12.12. 19:00 Uhr", anchor)?.time, "19:00");
  assert.equal(findDates("Sa 12.12. 19:00 Uhr", anchor)?.start, "2026-12-12");
  assert.match(findDates("Sa 12.12. 19:00-23:00", anchor)?.time ?? "", /^19:00[–-]23:00$/);
  assert.equal(findDates("12.–14. Oktober 11–18 Uhr", anchor)?.time, "11–18 Uhr");
});

test("findDates: lone status-bar clock is ignored", () => {
  assert.equal(findDates("Sa 12.12. 21:46", anchor)?.time, null);
  assert.equal(findDates("nothing here", anchor), null);
});

test("cleanHours", () => {
  assert.deepEqual(cleanHours(["11:30–14:30, 17:30-22:00", "closed", "Ruhetag", "9.30-18.00", "", "", ""]),
    ["11:30-14:30, 17:30-22:00", "closed", "closed", "09:30-18:00", "", "", ""]);
  assert.deepEqual(cleanHours(["closed", "closed", "closed", "closed", "closed", "closed", "closed"]), []);
  assert.deepEqual(cleanHours(["12:00-22:00"]), []);
  assert.deepEqual(cleanHours("nope"), []);
});

test("mergeSpots: self-merge throws", () => {
  const id = createSpot({ name: "Solo" });
  assert.throws(() => mergeSpots(id, id), /itself/);
  assert.ok(getSpot(id));
});

test("mergeSpots: flags and event data carry over", () => {
  const src = createSpot({
    name: "Cafe A", favorite: true, visited: true, date_start: "2026-12-12", date_end: "2026-12-13", event_time: "19:00",
    neighborhood: "Schwabing", official_description: "Hello", official_source: "Website", opening_hours: ["12:00-22:00", "", "", "", "", "", ""],
  });
  const dst = createSpot({ name: "Cafe A" });
  insertImage({ id: newId(), spot_id: src, file: "a.webp", thumb: "a-t.webp", width: 1, height: 1, dhash: null, ocr_text: null, ocr_lines: null, original_name: null });
  mergeSpots(src, dst);
  const m = getSpot(dst)!;
  assert.equal(m.favorite, true);
  assert.equal(m.visited, true);
  assert.equal(m.date_start, "2026-12-12");
  assert.equal(m.date_end, "2026-12-13");
  assert.equal(m.event_time, "19:00");
  assert.equal(m.neighborhood, "Schwabing");
  assert.equal(m.official_description, "Hello");
  assert.equal(m.official_source, "Website");
  assert.deepEqual((m.opening_hours as string[])[0], "12:00-22:00");
  assert.equal(m.images.length, 1);
  assert.equal(getSpot(src), null);
});

test("mergeSpots: the target's own values win", () => {
  const src = createSpot({ name: "B", date_start: "2026-01-01", favorite: false });
  const dst = createSpot({ name: "B", date_start: "2026-02-02", favorite: true });
  mergeSpots(src, dst);
  assert.equal(getSpot(dst)!.date_start, "2026-02-02");
  assert.equal(getSpot(dst)!.favorite, true);
});

test("field validation: numbers", () => {
  const c = v.cleanSpotFields({ price: 9, specialness: 0, lat: 123, lng: 11.5 });
  assert.equal(c.price, 4);
  assert.equal(c.specialness, 1);
  assert.equal(c.lat, null);
  assert.equal(c.lng, null); // a pin needs both halves
  assert.equal(v.cleanSpotFields({ price: -3 }).price, 0);
  assert.equal(v.cleanSpotFields({ price: "2" }).price, 2);
  assert.equal(v.cleanSpotFields({ price: "abc" }).price, null);
  assert.equal(v.cleanSpotFields({ price: null }).price, null);
  assert.equal(v.cleanSpotFields({ specialness: 3.6 }).specialness, 4);
  assert.deepEqual(v.cleanSpotFields({ lat: 48.1, lng: 11.5 }), { lat: 48.1, lng: 11.5 });
  assert.equal(v.cleanSpotFields({ lat: Infinity }).lat, null);
  assert.equal(v.cleanSpotFields({ lat: "" }).lat, null);
});

test("field validation: dates and time", () => {
  assert.equal(v.cleanSpotFields({ date_start: "2026-02-30" }).date_start, null);
  assert.equal(v.cleanSpotFields({ date_start: "12.12.2026" }).date_start, null);
  assert.equal(v.cleanSpotFields({ date_start: "2026-12-12" }).date_start, "2026-12-12");
  assert.equal(v.cleanSpotFields({ event_time: `  ${"x".repeat(100)}  ` }).event_time?.toString().length, 60);
  assert.equal(v.cleanSpotFields({ event_time: "   " }).event_time, null);
  assert.equal(v.cleanSpotFields({ event_time: 5 }).event_time, null);
});

test("field validation: lists and hours throw 400", () => {
  assert.deepEqual(v.cleanSpotFields({ tags: ["a", "b"] }).tags, ["a", "b"]);
  for (const bad of [{ tags: "a" }, { tags: [1] }, { opening_hours: ["x"] }, { opening_hours: "x" }]) {
    assert.throws(() => v.cleanSpotFields(bad), (e: unknown) => e instanceof v.HttpError && e.status === 400);
  }
  assert.equal(v.cleanSpotFields({ opening_hours: null }).opening_hours, null);
  assert.deepEqual(v.cleanSpotFields({ opening_hours: [] }).opening_hours, []);
  assert.equal((v.cleanSpotFields({ opening_hours: ["", "", "", "", "", "", ""] }).opening_hours as string[]).length, 7);
});

test("field validation: urls", () => {
  assert.equal(v.cleanSpotFields({ website: "javascript:alert(1)" }).website, null);
  assert.equal(v.cleanSpotFields({ website: "https://example.com/a" }).website, "https://example.com/a");
  assert.equal(v.cleanSpotFields({ website: "example.com/menu" }).website, "example.com/menu");
  assert.equal(v.cleanSpotFields({ website: "not a url" }).website, null);
  assert.equal(v.cleanSpotFields({ website: "" }).website, null);
  assert.equal(v.cleanSpotFields({ maps_url: "example.com" }).maps_url, null);
  assert.equal(v.cleanSpotFields({ maps_url: "https://maps.google.com/?q=x" }).maps_url, "https://maps.google.com/?q=x");
});

test("updateSpot clamps scalars from any writer", () => {
  const id = createSpot({ name: "Clamp" });
  updateSpot(id, { price: 99, specialness: 77, date_start: "garbage", website: "ftp://x" });
  const s = getSpot(id)!;
  assert.equal(s.price, 4);
  assert.equal(s.specialness, 5);
  assert.equal(s.date_start, null);
  assert.equal(s.website, null);
});

test("priceLabel and nextDay survive bad stored values", () => {
  assert.equal(v.priceLabel(2), "$$");
  assert.equal(v.priceLabel(0), "free");
  assert.equal(v.priceLabel(null), "");
  assert.equal(v.priceLabel(-5), "free");
  assert.equal(v.priceLabel("junk"), "");
  assert.equal(v.priceLabel(1e9), "$$$$");
  assert.equal(nextDay("2026-12-31"), "2027-01-01");
  assert.equal(nextDay("garbage"), null);
  assert.equal(nextDay(undefined), null);
});

test("ICS escape and folding", () => {
  assert.equal(icsEscape("a\r\nb,c;d\\e"), "a\\nb\\,c\\;d\\\\e");
  const long = `DESCRIPTION:${"ü".repeat(100)}`;
  const folded = icsFold(long);
  const lines = folded.split("\r\n");
  assert.ok(lines.length > 1);
  for (const l of lines) assert.ok(Buffer.byteLength(l) <= 75, `${Buffer.byteLength(l)} octets`);
  assert.ok(lines.slice(1).every((l) => l.startsWith(" ")));
  assert.equal(lines.map((l, i) => (i ? l.slice(1) : l)).join(""), long); // unfolding restores it
  assert.equal(icsFold("short"), "short");
});

test("Host / Origin check", () => {
  const cfg = { port: 5280, bindHost: "127.0.0.1", extraPorts: [5173] };
  const ok = (r: { host?: string; origin?: string; method?: string }, c = cfg) => v.checkRequest({ method: "GET", ...r }, c) === null;
  assert.ok(ok({ host: "localhost:5280" }));
  assert.ok(ok({ host: "127.0.0.1:5280" }));
  assert.ok(ok({ host: "[::1]:5280" }));
  assert.ok(ok({ host: "LocalHost:5280" }));
  assert.ok(ok({ host: "localhost:5173" })); // Vite dev proxy
  assert.ok(!ok({ host: "evil.example:5280" })); // DNS rebinding
  assert.ok(!ok({ host: "localhost:9999" }));
  assert.ok(!ok({ host: undefined }));
  assert.ok(!ok({ host: "localhost.evil.com:5280" }));
  // remote mode (password set) skips the Host check
  assert.ok(ok({ host: "spot.example.com" }, { ...cfg, remote: true }));
  // bound to a concrete LAN address: that name is allowed too
  assert.ok(ok({ host: "192.168.1.5:5280" }, { port: 5280, bindHost: "192.168.1.5" }));
  assert.ok(!ok({ host: "192.168.1.5:5280" }, { port: 5280, bindHost: "0.0.0.0" }));
  // writes: same-origin and no Origin (curl) work, cross-origin does not
  const post = { method: "POST", host: "localhost:5280" };
  assert.equal(v.checkRequest(post, cfg), null);
  assert.equal(v.checkRequest({ ...post, origin: "http://localhost:5280" }, cfg), null);
  assert.ok(v.checkRequest({ ...post, origin: "https://evil.example" }, cfg));
  assert.ok(v.checkRequest({ ...post, origin: "http://localhost:5173" }, cfg)); // different port = different origin
  assert.ok(v.checkRequest({ ...post, origin: "null" }, cfg));
  assert.ok(v.checkRequest({ ...post, method: "DELETE", origin: "http://evil.example" }, cfg));
  // reads with a foreign Origin are not blocked (the Host check is what protects those)
  assert.equal(v.checkRequest({ method: "GET", host: "localhost:5280", origin: "https://evil.example" }, cfg), null);
  // origin check also applies in remote mode
  assert.ok(v.checkRequest({ ...post, origin: "https://evil.example" }, { ...cfg, remote: true }));
});

test("backupDb writes a restorable copy", () => {
  createSpot({ name: "Backed up" });
  const file = backupDb();
  assert.ok(file && fs.existsSync(file));
  assert.match(path.basename(file!), /^spotdrop-\d{8}-\d{4}\.db$/);
  assert.equal(backupDb({ minAgeMs: 3600_000 }), null); // a fresh copy exists
});
