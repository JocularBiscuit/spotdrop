// City-level positions: a place without an address gets geocoded to the middle of its city, which is not where it is.
// mobile/index.html has a copy of isApprox() (standalone page without a build step).

/** Roughly metres between two points (fine at city scale). */
export function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const r = Math.PI / 180;
  const x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  return Math.hypot(x, (b.lat - a.lat) * r) * 6371000;
}

/** True when the pin is just the city centre: no address and within ~80 m of it. Such places stay on the map but are left out of routes and distances. */
export function isApprox(s: { lat?: number | null; lng?: number | null; address?: string | null }, centre: [number, number] | null | undefined): boolean {
  if (s.lat == null || s.lng == null || s.address || !centre) return false;
  return metres({ lat: s.lat, lng: s.lng }, { lat: centre[1], lng: centre[0] }) < 80;
}
