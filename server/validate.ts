// Pure helpers (no DB, no network): request guards and field validation, shared by the routes and the AI writers.

/** An error that carries the HTTP status the error handler should answer with. */
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export const badRequest = (message: string) => new HttpError(400, message);

// ---- Host / Origin guard (DNS rebinding + cross-site POSTs against a local-only server) --------

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

function splitHost(h: string): { name: string; port: string } {
  const m = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(h.trim().toLowerCase());
  return m ? { name: m[1], port: m[2] ?? "" } : { name: "", port: "" };
}

export interface GuardConfig {
  port: number;
  /** The address the server binds to (HOST); allowed as a Host name when it is a concrete address. */
  bindHost?: string;
  /** Extra ports allowed on loopback names (the Vite dev server proxies with its own Host). */
  extraPorts?: number[];
  /** Remote mode (SPOTDROP_PASSWORD set): the password protects the server, so the Host check is skipped. */
  remote?: boolean;
}

/** Returns an error message when the request must be rejected, else null. */
export function checkRequest(req: { host?: string; origin?: string; method: string }, cfg: GuardConfig): string | null {
  if (!cfg.remote) {
    const { name, port } = splitHost(req.host ?? "");
    const ports = new Set([cfg.port, ...(cfg.extraPorts ?? [])].map(String));
    const bind = cfg.bindHost && !["0.0.0.0", "::", "[::]"].includes(cfg.bindHost) ? cfg.bindHost.toLowerCase() : null;
    const okName = LOOPBACK.has(name) || (bind !== null && (name === bind || name === `[${bind}]`));
    if (!okName || !ports.has(port || "80")) return "Host not allowed";
  }
  const method = req.method.toUpperCase();
  if (req.origin !== undefined && method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    let originHost = "";
    try { originHost = new URL(req.origin).host.toLowerCase(); } catch { /* "null" or garbage */ }
    if (!originHost || originHost !== (req.host ?? "").trim().toLowerCase()) return "Cross-origin request not allowed";
  }
  return null;
}

// ---- field clamps -----------------------------------------------------------------------------

const num = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim()) { const n = Number(v); return Number.isFinite(n) ? n : null; }
  return null;
};

export const cleanInt = (v: unknown, min: number, max: number): number | null => {
  const n = num(v);
  return n === null ? null : Math.max(min, Math.min(max, Math.round(n)));
};
export const cleanPrice = (v: unknown) => cleanInt(v, 0, 4);
export const cleanSpecialness = (v: unknown) => cleanInt(v, 1, 5);

/** "$$", "free", or "" for a missing / unusable stored value. */
export const priceLabel = (v: unknown): string => {
  const p = cleanPrice(v);
  return p === null ? "" : "$".repeat(p) || "free";
};

export const cleanCoord = (v: unknown, limit: number): number | null => {
  const n = num(v);
  return n !== null && Math.abs(n) <= limit ? n : null;
};

/** YYYY-MM-DD that is a real calendar day, else null. */
export function cleanDate(v: unknown): string | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
}

export function cleanTime(v: unknown): string | null {
  if (typeof v !== "string") return null;
  return v.trim().slice(0, 60) || null;
}

/** http(s) URL or null. */
export function cleanHttpUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!/^https?:\/\//i.test(t)) return null;
  try { new URL(t); return t; } catch { return null; }
}

/** Website: http(s) URL, or a bare domain ("example.com/menu") kept as written, else null. */
export function cleanWebsite(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!t) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(t)) return cleanHttpUrl(t);
  return /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#]\S*)?$/i.test(t) ? t : null;
}

const LIST_FIELDS = ["meals", "venue_types", "cuisines", "dishes", "drinks", "service", "tags", "key_points", "collections"];

/** Validate the editable fields that are present in `fields`; absent keys stay absent. Throws a 400 for wrong shapes. */
export function cleanSpotFields(fields: Record<string, unknown>): Record<string, unknown> {
  const out = { ...fields };
  const has = (k: string) => k in out;
  if (has("price")) out.price = cleanPrice(out.price);
  if (has("specialness")) out.specialness = cleanSpecialness(out.specialness);
  if (has("lat")) out.lat = cleanCoord(out.lat, 90);
  if (has("lng")) out.lng = cleanCoord(out.lng, 180);
  // A pin needs both halves.
  if (has("lat") && has("lng") && (out.lat == null) !== (out.lng == null)) { out.lat = null; out.lng = null; }
  for (const k of ["date_start", "date_end"]) if (has(k)) out[k] = cleanDate(out[k]);
  if (has("event_time")) out.event_time = cleanTime(out.event_time);
  for (const k of LIST_FIELDS) {
    if (!has(k)) continue;
    if (!Array.isArray(out[k]) || !(out[k] as unknown[]).every((x) => typeof x === "string")) throw badRequest(`${k} must be a list of strings`);
  }
  if (has("website")) out.website = cleanWebsite(out.website);
  if (has("maps_url")) out.maps_url = cleanHttpUrl(out.maps_url);
  if (has("opening_hours") && out.opening_hours !== null) {
    const h = out.opening_hours;
    if (!Array.isArray(h) || (h.length !== 0 && h.length !== 7) || !h.every((x) => typeof x === "string")) throw badRequest("opening_hours must be empty or 7 strings");
  }
  return out;
}
