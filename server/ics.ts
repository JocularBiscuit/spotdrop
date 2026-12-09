// iCalendar helpers (RFC 5545), pure so they can be tested without the server.
import { cleanDate } from "./validate.ts";

/** Escape a TEXT value: backslash, newline (CR dropped), comma, semicolon. */
export const icsEscape = (t: unknown) =>
  String(t ?? "").replace(/\r/g, "").replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/([,;])/g, "\\$1");

/** Fold a content line at 75 octets (continuation lines start with one space), never inside a UTF-8 character. */
export function icsFold(line: string): string {
  if (Buffer.byteLength(line) <= 75) return line;
  const out: string[] = [];
  let cur = "";
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > limit) {
      out.push(cur);
      cur = "";
      bytes = 0;
      limit = 74; // the leading space counts
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

/** The day after a YYYY-MM-DD (DTEND of an all-day event is exclusive); null for anything that is not a real date. */
export function nextDay(d: unknown): string | null {
  const day = cleanDate(d);
  if (!day) return null;
  const x = new Date(`${day}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
}
