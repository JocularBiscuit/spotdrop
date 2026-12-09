// Saved plans: made on the Mac, synced to the phone with the encrypted snapshot.
import { db, newId, now } from "./db.ts";

db.exec(`CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  title TEXT NOT NULL, summary TEXT, mode TEXT NOT NULL DEFAULT 'foot',
  stops TEXT NOT NULL DEFAULT '[]',      -- [{ ref, time, reason, name, lat, lng, emoji, color, sub }]
  route TEXT,                            -- { coordinates: [[lng, lat], …], distance, duration, legs }
  history TEXT NOT NULL DEFAULT '[]'     -- the requests that shaped it
)`);

export interface SavedStop { ref: string; time: string | null; reason: string; name: string; lat: number; lng: number; emoji: string; color: string; sub: string }
export interface SavedPlan {
  id: string; created_at: string; updated_at: string; title: string; summary: string | null; mode: "foot" | "bike";
  stops: SavedStop[]; route: { coordinates: [number, number][]; distance: number; duration: number; legs: { distance: number; duration: number }[] } | null; history: string[];
}

const parse = <T>(v: unknown, fallback: T): T => {
  try { return v == null ? fallback : JSON.parse(String(v)); } catch { return fallback; }
};
const hydrate = (r: Record<string, unknown>): SavedPlan => ({
  ...(r as unknown as SavedPlan),
  stops: parse(r.stops, []), route: parse(r.route, null), history: parse(r.history, []),
});

export function listPlans(): SavedPlan[] {
  return (db.prepare("SELECT * FROM plans ORDER BY updated_at DESC").all() as Record<string, unknown>[]).map(hydrate);
}

/** Thin out a long route line (every n-th point, coordinates to 5 decimals ≈ 1 m) so the phone snapshot stays small. */
function slim(coords: unknown): [number, number][] {
  const pts = (Array.isArray(coords) ? coords : []).filter((p) => Array.isArray(p) && p.length === 2 && p.every((n) => Number.isFinite(n))) as [number, number][];
  const step = Math.max(1, Math.ceil(pts.length / 600));
  const out = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
  return out.map(([x, y]) => [Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5]);
}

export function savePlan(b: Record<string, unknown>): SavedPlan {
  const stops = (Array.isArray(b.stops) ? b.stops : []).slice(0, 12).map((x: Record<string, unknown>) => ({
    ref: String(x.ref ?? ""), time: x.time ? String(x.time).slice(0, 20) : null, reason: String(x.reason ?? "").slice(0, 200),
    name: String(x.name ?? "").slice(0, 160), lat: Number(x.lat), lng: Number(x.lng), emoji: String(x.emoji ?? "📍").slice(0, 8),
    color: /^#[0-9a-f]{6}$/i.test(String(x.color)) ? String(x.color) : "#ff5a36", sub: String(x.sub ?? "").slice(0, 160),
  })).filter((x) => x.ref && Number.isFinite(x.lat) && Number.isFinite(x.lng));
  if (stops.length < 1) throw new Error("A plan needs at least one stop with a map position.");
  const r = b.route as Record<string, unknown> | null | undefined;
  const route = r ? { coordinates: slim(r.coordinates), distance: Number(r.distance) || 0, duration: Number(r.duration) || 0, legs: Array.isArray(r.legs) ? (r.legs as { distance: number; duration: number }[]).slice(0, 12).map((l) => ({ distance: Number(l.distance) || 0, duration: Number(l.duration) || 0 })) : [] } : null;
  const history = (Array.isArray(b.history) ? b.history : []).map((h) => String(h).slice(0, 300)).slice(-12);
  const ts = now();
  const id = typeof b.id === "string" && db.prepare("SELECT 1 FROM plans WHERE id = ?").get(b.id) ? b.id : newId();
  const fields = [String(b.title ?? "Plan").slice(0, 160), b.summary ? String(b.summary).slice(0, 600) : null, b.mode === "bike" ? "bike" : "foot", JSON.stringify(stops), route ? JSON.stringify(route) : null, JSON.stringify(history)];
  if (id === b.id) db.prepare("UPDATE plans SET updated_at = ?, title = ?, summary = ?, mode = ?, stops = ?, route = ?, history = ? WHERE id = ?").run(ts, ...fields, id);
  else db.prepare("INSERT INTO plans (id, created_at, updated_at, title, summary, mode, stops, route, history) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, ts, ts, ...fields);
  return hydrate(db.prepare("SELECT * FROM plans WHERE id = ?").get(id) as Record<string, unknown>);
}

export function deletePlan(id: string) {
  db.prepare("DELETE FROM plans WHERE id = ?").run(id);
}
