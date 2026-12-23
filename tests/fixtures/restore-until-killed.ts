/** Puts a state back in the folder it is given and kills itself before a chosen step on the disk, in the middle of it where that step writes. */
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const [store = "", folder = "", snapshot = "", last = "0"] = process.argv.slice(2);
let steps = 0;
const now = (half?: () => void) => { if (++steps === Number(last)) { half?.(); process.kill(process.pid, "SIGKILL"); } };
const { write } = fs;
type Done = (error: Error | null, count?: number) => void;
const before = (name: "mkdirSync" | "renameSync" | "rmdirSync" | "symlinkSync" | "unlinkSync" | "fchmodSync") => {
  const real = fs[name] as (...args: unknown[]) => unknown;
  Object.assign(fs, { [name]: (...args: unknown[]) => { now(); return real(...args); } });
};
for (const name of ["mkdirSync", "renameSync", "rmdirSync", "symlinkSync", "unlinkSync", "fchmodSync"] as const) before(name);
Object.assign(fs, {
  write: (file: number, bytes: Buffer, from: number, length: number, at: number, done: Done) => { now(() => fs.writeSync(file, bytes, from, Math.floor(length / 2), at)); write(file, bytes, from, length, at, done); },
  // What a killed process has written stays, flushed or not, and flushing is slow.
  fsync: (_: number, done: Done) => { now(); done(null); },
});
syncBuiltinESMExports();
const { States } = await import("../../packages/core/src/snapshots/states.ts");
const answer = await new States({ store, workspaceId: "w", folder }, { alive() {}, room: async () => {} }).restore(snapshot);
process.stdout.write(JSON.stringify({ steps, ...answer }));
