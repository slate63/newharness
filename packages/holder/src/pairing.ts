import { createHash } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { JoinText } from "@newharness/protocol/holder";
import { z } from "zod";

/** Which server this computer was added to, and the key it is known by there. The private part never leaves this file and the memory of the holder. */
const Pairing = z.object({
  identity: z.object({ key: z.string(), private: z.string() }), server: z.string(), address: z.string(), deviceId: z.string(),
  /** Of the join text that was used, so that the same one is not used again at the next start. */
  joinedWith: z.string(),
});
export type Pairing = z.infer<typeof Pairing>;

const fileIn = (folder: string): string => join(folder, "identity.json");
export const markOf = (join: JoinText): string => createHash("sha256").update(`${join.key} ${join.code}`).digest("hex");

/** Undefined when this computer was not added to a server yet. Throws when the file is there and cannot be used. */
export function readPairing(folder: string): Pairing | undefined {
  let text: string;
  try { text = readFileSync(fileIn(folder), "utf8"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return Pairing.parse(JSON.parse(text));
}

/** Written beside its place first, so that a sudden end leaves the one before or the new one. */
export function savePairing(folder: string, pairing: Pairing): void {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = fileIn(folder), making = `${file}.new`;
  const opened = openSync(making, "w", 0o600);
  try { writeSync(opened, JSON.stringify(pairing)); fsyncSync(opened); } finally { closeSync(opened); }
  renameSync(making, file);
}

/** What the next start does: go on with the server from before, or join with a text that was not used yet. Undefined: neither is possible. */
export function nextPairing(folder: string, join: JoinText | undefined): { known: Pairing } | { join: JoinText } | undefined {
  const known = readPairing(folder);
  if (join && known?.joinedWith !== markOf(join)) return { join };
  return known && { known };
}
