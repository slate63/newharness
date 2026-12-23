/** Stores 200 contents in the folder it is given and kills itself before a chosen step on the disk, in the middle of it where that step writes. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

export const contents = Array.from({ length: 200 }, (_, index) => {
  const seed = createHash("sha256").update(`content ${index}`).digest();
  // Every second one can be made smaller.
  return index % 2 ? Buffer.alloc(20_000, seed) : Buffer.concat(Array.from({ length: 100 }, (_, part) => createHash("sha256").update(seed).update(String(part)).digest()));
});

if (import.meta.main) {
  const [root = "", last = "0"] = process.argv.slice(2);
  let steps = 0;
  const now = (half?: () => void) => { if (++steps === Number(last)) { half?.(); process.kill(process.pid, "SIGKILL"); } };
  const { openSync, writeFile, renameSync } = fs;
  Object.assign(fs, {
    openSync: (...args: Parameters<typeof openSync>) => { now(); return openSync(...args); },
    writeFile: (file: number, bytes: Buffer, done: (error: Error | null) => void) => { now(() => fs.writeSync(file, bytes, 0, Math.floor(bytes.length / 2))); writeFile(file, bytes, done); },
    renameSync: (from: string, to: string) => { now(); renameSync(from, to); },
    // What a killed process has written stays, flushed or not, and flushing is slow.
    fsync: (_: number, done: (error: Error | null) => void) => { now(); done(null); },
  });
  syncBuiltinESMExports();
  const { Snapshots } = await import("../../packages/core/src/snapshots/snapshots.ts");
  const store = new Snapshots(root);
  for (const bytes of contents) await store.put(bytes);
  process.stdout.write(String(steps));
}
