// Natural-language day/evening plans from the user's own saves + Discover finds, and real routes
// between the stops (OpenStreetMap routing: walking or cycling, free, no key).
import Anthropic from "@anthropic-ai/sdk";
import { recordUsage } from "./usage.ts";
import { apiKey, getSettings } from "./config.ts";
import { db, listCategories, listSpots } from "./db.ts";
import { isApprox } from "../shared/geo.ts";

// Munich, the only home city with a known centre so far (same as web/src/filters.ts).
const HOME_CENTRE: [number, number] = [11.5755, 48.1372];
import { priceLabel } from "./validate.ts";

export interface Candidate {
  ref: string; // "spot:<id>" or "discover:<id>"
  name: string;
  line: string;
}

/** Everything that has a map position: library items and upcoming Discover finds. */
export function planCandidates(): Candidate[] {
  const cats = new Map(listCategories().map((c) => [c.id, c.name]));
  const out: Candidate[] = [];
  for (const s of listSpots()) {
    // City-centre pins (no address) would put a stop in the wrong place.
    if (s.status !== "ready" || s.lat == null || s.lng == null || isApprox(s as unknown as { lat: number; lng: number; address: string | null }, HOME_CENTRE)) continue;
    const facts = [
      cats.get(String(s.category)),
      s.neighborhood ?? s.city,
      [...(s.venue_types as string[]), ...(s.cuisines as string[])].slice(0, 3).join("/"),
      (s.meals as string[]).join("/"),
      (s.drinks as string[]).slice(0, 2).join("/"),
      s.activity_type,
      priceLabel(s.price),
      s.specialness ? `${s.specialness}/5` : "",
      s.date_start ? `on ${s.date_start}${s.date_end ? `–${s.date_end}` : ""}${s.event_time ? ` ${s.event_time}` : ""}` : "",
      s.visited ? "been there" : "",
      s.favorite ? "saved" : "",
    ].filter(Boolean).join(" · ");
    out.push({ ref: `spot:${s.id}`, name: String(s.name), line: `${s.name} — ${facts}` });
  }
  const today = new Date().toISOString().slice(0, 10);
  const finds = db.prepare(`SELECT * FROM discover WHERE status NOT IN ('hidden','disliked','saved') AND lat IS NOT NULL
                            AND (COALESCE(date_end, date_start) IS NULL OR COALESCE(date_end, date_start) >= ?)`).all(today) as Record<string, unknown>[];
  for (const d of finds) {
    const topic = d.topic === "outdoors" ? "park / walking route" : d.topic === "activity" ? "activity" : d.topic === "music" ? "party / club night" : String(d.topic).replace("_", " ");
    const facts = [`Discover: ${topic}`, d.neighborhood ?? d.venue, d.description ? String(d.description).slice(0, 90) : "", d.date_start ? `on ${d.date_start}${d.event_time ? ` ${d.event_time}` : ""}` : "", d.price].filter(Boolean).join(" · ");
    out.push({ ref: `discover:${d.id}`, name: String(d.title), line: `${d.title} — ${facts}` });
  }
  return out;
}

const TOOL: Anthropic.Beta.BetaTool = {
  name: "submit_plan",
  description: "Submit the plan. Call exactly once.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["title", "summary", "mode", "stops"],
    properties: {
      title: { type: "string", description: "Short title, e.g. 'Art & cocktails in Glockenbach'." },
      summary: { type: "string", description: "1-2 sentences: the idea of the plan and anything to know (dates, reservations)." },
      mode: { type: "string", enum: ["foot", "bike"], description: "foot if stops are close (< ~1.5 km apart), else bike." },
      stops: {
        type: "array",
        description: "2-6 stops in visiting order, geographically sensible (no zig-zag).",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["item", "time", "reason"],
          properties: {
            item: { type: "integer", description: "Number from the candidate list." },
            time: { type: ["string", "null"], description: "Suggested time, e.g. '19:00'. null if not time-bound." },
            reason: { type: "string", description: "Why this stop, max ~12 words." },
          },
        },
      },
    },
  } as Anthropic.Beta.BetaTool.InputSchema,
};

/** The follow-up message: what was asked before, the current plan (as candidate numbers) and the change. */
function refineText(when: string, request: string, prev: PlanContext, cands: Candidate[]): string {
  const index = new Map(cands.map((c, i) => [c.ref, i]));
  const stops = prev.plan.stops.map((s, n) => {
    const i = index.get(s.ref);
    return `${n + 1}. ${i != null ? `#${i} ${cands[i].name}` : "(no longer available)"}${s.time ? ` at ${s.time}` : ""} — ${s.reason}`;
  });
  return [
    `Now: ${when}.`,
    prev.history.length ? `Earlier requests in this conversation:\n${prev.history.map((h) => `- ${h}`).join("\n")}` : "",
    `Current plan "${prev.plan.title}" (${prev.plan.mode === "bike" ? "by bike" : "on foot"}):\n${stops.join("\n")}`,
    `Change it as follows: ${request}`,
    "Keep what the user didn't ask to change. Return the complete updated plan with submit_plan (item = number from the candidate list).",
  ].filter(Boolean).join("\n\n");
}

export interface Plan {
  title: string;
  summary: string;
  mode: "foot" | "bike";
  stops: { ref: string; time: string | null; reason: string }[];
}

/** Refining an existing plan: the plan so far and the earlier requests of this conversation. */
export interface PlanContext { plan: Plan; history: string[] }

export async function makePlan(request: string, previous?: PlanContext): Promise<Plan> {
  if (!apiKey()) throw new Error("Add an Anthropic API key in Settings to plan.");
  const settings = getSettings();
  const cands = planCandidates();
  if (cands.length < 2) throw new Error("Not enough places with a map position yet.");
  const when = new Date().toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const client = new Anthropic({ apiKey: apiKey() });
  const r = await client.beta.messages.create({
    model: settings.model,
    max_tokens: 4000,
    system: [{
      type: "text",
      text: `You plan outings in ${settings.homeCity} using ONLY the user's own saved places and their Discover finds listed below. Build a realistic, enjoyable sequence: sensible order and geography, fitting times of day, respect dates of events (only include a dated event if it's on the requested day), prefer highly rated places they haven't been to. Parks, gardens and walking routes are great connectors: for daytime, relaxed, "nice day", date or weekend requests, include a park or a walk between food/café stops when one is nearby (a walking route counts as a stop; mention its length/time in the reason). For activity requests, use the activities (bouldering, sauna, workshops…). Call submit_plan.\n\nCandidates:\n${cands.map((c, i) => `${i}. ${c.line}`).join("\n")}`,
      cache_control: { type: "ephemeral" },
    }],
    tools: [TOOL],
    tool_choice: { type: "auto" },
    messages: [{ role: "user", content: previous ? refineText(when, request, previous, cands) : `Now: ${when}.\nRequest: ${request}` }],
    output_config: { effort: "medium" },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  });
  recordUsage("plan", r);
  if (r.stop_reason === "refusal") throw new Error("Claude declined this request.");
  const call = r.content.find((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use" && b.name === TOOL.name);
  if (!call) throw new Error("Couldn't build a plan. Try rephrasing.");
  const input = call.input as { title: string; summary: string; mode: "foot" | "bike"; stops: { item: number; time: string | null; reason: string }[] };
  return {
    title: input.title,
    summary: input.summary,
    mode: input.mode === "bike" ? "bike" : "foot",
    stops: (input.stops ?? []).filter((s) => cands[s.item]).map((s) => ({ ref: cands[s.item].ref, time: s.time ?? null, reason: s.reason })),
  };
}

// ---- routing -------------------------------------------------------------------------
const ROUTERS = { foot: "routed-foot", bike: "routed-bike" } as const;
const routeCache = new Map<string, unknown>();

/** Route through the given [lng, lat] points (OpenStreetMap / OSRM, free public service, cached). */
export async function route(mode: "foot" | "bike", points: [number, number][]) {
  const coords = points.map(([lng, lat]) => `${lng.toFixed(6)},${lat.toFixed(6)}`).join(";");
  const key = `${mode}:${coords}`;
  if (routeCache.has(key)) return routeCache.get(key);
  const url = `https://routing.openstreetmap.de/${ROUTERS[mode]}/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=false`;
  const res = await fetch(url, { headers: { "User-Agent": "Spotdrop/1.0 (self-hosted personal app)" } });
  if (!res.ok) throw new Error(`Routing service: ${res.status}`);
  const data = (await res.json()) as { code: string; routes?: { distance: number; duration: number; geometry: unknown; legs: { distance: number; duration: number }[] }[] };
  if (data.code !== "Ok" || !data.routes?.[0]) throw new Error("No route found between these stops.");
  const r0 = data.routes[0];
  // OSRM's public bike/foot speeds are optimistic/pessimistic; use common real-world paces instead.
  const speed = mode === "foot" ? 4.8 : 15; // km/h
  const legs = r0.legs.map((l) => ({ distance: l.distance, duration: (l.distance / 1000 / speed) * 3600 }));
  const out = { geometry: r0.geometry, distance: r0.distance, duration: legs.reduce((a, l) => a + l.duration, 0), legs };
  if (routeCache.size > 200) routeCache.clear();
  routeCache.set(key, out);
  return out;
}
