import { ServerSettings, UserSettings } from "@newharness/protocol";
import type { Database } from "./database.ts";
import { now, sha256 } from "./ids.ts";

const userDefaults: UserSettings = { instructions: "", theme: "system", memory: { enabled: true, approval: true }, notifications: false, compaction: { automatic: true, at: 0.8 } };
const serverDefaults: ServerSettings = {
  offline: false, allowedPrivate: [], hostList: [], requireSecondFactor: false, updateCheck: null, extendedWindow: false, builtInMcp: true,
  limits: { openChats: 3, runningJobs: 2, turns: 40, minutes: 240, workspaceBytes: 5e9, personBytes: 50e9 },
};

export function readUserSettings(db: Database): UserSettings {
  const row = db.get("SELECT value FROM settings WHERE name = 'preferences'");
  return UserSettings.parse({ ...userDefaults, ...(row ? (JSON.parse(String(row.value)) as object) : {}) });
}
export function writeUserSettings(db: Database, change: Partial<UserSettings>): UserSettings {
  const next = UserSettings.parse({ ...readUserSettings(db), ...change });
  const value = JSON.stringify(next);
  db.run("INSERT INTO settings VALUES ('preferences', 1, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET version = settings.version + 1, hash = excluded.hash, updated_at = excluded.updated_at, value = excluded.value", sha256(value), now(), value);
  return next;
}

/** Remembers a text the assistant wrote after it had read something the person did not write. Only its fingerprint is kept. */
export function rememberOutsideText(db: Database, text: string): void {
  const hash = sha256(text.trim());
  db.run("INSERT INTO settings VALUES (?, 1, ?, ?, 'true') ON CONFLICT(name) DO NOTHING", `outside-text:${hash}`, hash, now());
}
/** Whether a text that stands where the person's own words do, such as a job's task, is such a text. */
export const isOutsideText = (db: Database, text: string): boolean => text.trim() !== "" && db.get("SELECT 1 AS one FROM settings WHERE name = ?", `outside-text:${sha256(text.trim())}`) !== undefined;

/** Server-wide values, by name. */
export function readServerValue<T>(db: Database, name: string, fallback: T): T {
  const row = db.get("SELECT value FROM settings WHERE name = ?", name);
  return row ? (JSON.parse(String(row.value)) as T) : fallback;
}
export function writeServerValue(db: Database, name: string, value: unknown): void {
  db.run("INSERT INTO settings VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value", name, JSON.stringify(value));
}
/** Read for nearly every request, and only ever changed below, so they are kept. */
const known = new WeakMap<Database, ServerSettings>();
export function readServerSettings(db: Database): ServerSettings {
  const kept = known.get(db);
  if (kept) return kept;
  const stored = readServerValue<Partial<ServerSettings>>(db, "server", {});
  const settings = ServerSettings.parse({ ...serverDefaults, ...stored, limits: { ...serverDefaults.limits, ...stored.limits } });
  known.set(db, settings);
  return settings;
}
export function writeServerSettings(db: Database, change: Partial<ServerSettings>): ServerSettings {
  const next = ServerSettings.parse({ ...readServerSettings(db), ...change });
  writeServerValue(db, "server", next);
  known.set(db, next);
  return next;
}
