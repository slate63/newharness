import type { LeaveOut, Sizes } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { archivesOf } from "./places.ts";
import { type Entry, walk, type WalkOptions } from "./walk.ts";

/** More are not packed into one archive. */
export const mostFiles = 300_000;
const countMs = 10_000;
const keptMs = 60_000;
const packageFolders = new Set(["node_modules", ".venv", "__pycache__"]);

/** Which of the parts that can be left out begins here. */
function partAt(path: string, kind: Entry["kind"]): LeaveOut[number] | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name === ".git" ? "git" : kind === "folder" && packageFolders.has(name) ? "packages" : undefined;
}
/** What a walk skips for a person who leaves these parts out. */
export const leaving = (leaveOut: LeaveOut = []): NonNullable<WalkOptions["skip"]> => (path, kind) => { const part = partAt(path, kind); return part !== undefined && leaveOut.includes(part); };

/** What the files in a folder take that a command may be changing. Called off by `signal`, it answers with what was counted until then. */
export async function sizesOf(root: string, options: Omit<WalkOptions, "unopened"> = {}): Promise<Sizes> {
  const sizes: Sizes = { bytes: 0, files: 0, gitBytes: 0, packageBytes: 0, whole: true };
  /** The part that the present entry is in. One inside another counts to the outer one. */
  let inside: { folder: string; part: LeaveOut[number] } | undefined;
  try {
    for await (const { path: raw, kind, bytes } of walk(root, { ...options, unopened: true })) {
      const path = raw.toString();
      if (inside && !path.startsWith(inside.folder)) inside = undefined;
      const part = inside?.part ?? partAt(path, kind);
      if (part && !inside && kind === "folder") inside = { folder: `${path}/`, part };
      if (kind !== "file") continue;
      sizes.files++;
      sizes.bytes += bytes;
      if (part === "git") sizes.gitBytes += bytes;
      else if (part) sizes.packageBytes += bytes;
    }
  } catch (error) {
    if (!options.signal?.aborted) throw error;
    sizes.whole = false;
  }
  return sizes;
}

type Counting = { below?: string; leaveOut?: LeaveOut; /** In place of `leaveOut`. The same one for a folder each time. */ skip?: WalkOptions["skip"]; signal?: AbortSignal };
/** Counts for ten seconds at most, or until `signal` ends it, and keeps the count for a minute. Whether the person may see the folder has to be asked before. */
export function countedOnce(services: Pick<Services, "spaces">, userId: string, root: string, { below = "", leaveOut = [], skip = leaving(leaveOut), signal = AbortSignal.timeout(countMs) }: Counting = {}): Promise<Sizes> {
  const { sizes } = archivesOf(services);
  const now = Date.now();
  for (const [key, { until }] of sizes) if (until <= now) sizes.delete(key);
  const key = JSON.stringify([userId, root, below, [...new Set(leaveOut)].sort()]);
  const known = sizes.get(key);
  if (known) return known.sizes;
  const counting = sizesOf(root, { below, skip, signal });
  sizes.set(key, { until: now + keptMs, sizes: counting });
  counting.catch(() => sizes.delete(key));
  return counting;
}

/** Refuses what is known to be too much for one archive. */
export function needFewer(files: number): void {
  if (files > mostFiles) throw new UserError("refused", "This has more than 300,000 files. Leave out the installed packages, or download folder by folder.");
}
