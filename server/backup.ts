// Safety copies of the database before one-time migrations and bulk moves.
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./config.ts";
import { db } from "./db.ts";

export const BACKUP_DIR = path.join(DATA_DIR, "backups");
const KEEP = 10;

const stamp = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
};

/** Consistent copy of the live DB (VACUUM INTO works in WAL mode). Returns the file, or null if it failed. */
export function backupDb(opts: { minAgeMs?: number } = {}): string | null {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    // Frequent restarts must not push the older copies out: skip when a recent one exists.
    if (opts.minAgeMs) {
      const newest = fs.readdirSync(BACKUP_DIR).filter((f) => /^spotdrop-\d{8}-\d{4}\.db$/.test(f)).sort().at(-1);
      if (newest && Date.now() - fs.statSync(path.join(BACKUP_DIR, newest)).mtimeMs < opts.minAgeMs) return null;
    }
    const file = path.join(BACKUP_DIR, `spotdrop-${stamp(new Date())}.db`);
    // Same minute twice: the first copy is just as good.
    if (fs.existsSync(file)) return file;
    db.prepare("VACUUM INTO ?").run(file);
    const all = fs.readdirSync(BACKUP_DIR).filter((f) => /^spotdrop-\d{8}-\d{4}\.db$/.test(f)).sort();
    for (const old of all.slice(0, Math.max(0, all.length - KEEP))) fs.rmSync(path.join(BACKUP_DIR, old), { force: true });
    return file;
  } catch (e) {
    console.warn("[backup]", (e as Error).message);
    return null;
  }
}
