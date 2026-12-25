import { closeSync, constants, fstatSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { openInside, pathOf, steadily } from "@newharness/sandbox";
/** The three looks of the search: names of a folder, what each is, and the text of a file. */
const { root, watched, seconds } = workerData as { root: string; watched: boolean; seconds: number };
const a = join(root, "a"); let tries = 0, leaks = 0, went = 0;
const looks: (() => boolean | undefined)[] = watched ? [
  () => { const d = openInside(root, a, constants.O_RDONLY | constants.O_DIRECTORY); if (d === undefined) return undefined; try { return steadily(a, () => readdirSync(pathOf(d, a)))?.includes("OUTSIDE-only.txt"); } finally { closeSync(d); } },
  () => { const d = openInside(root, a, constants.O_RDONLY | constants.O_DIRECTORY); if (d === undefined) return undefined; try { return steadily(a, () => lstatSync(join(pathOf(d, a), "OUTSIDE-only.txt"), { throwIfNoEntry: false }) !== undefined); } finally { closeSync(d); } },
  () => { const d = openInside(root, join(a, "f.txt"), constants.O_RDONLY | constants.O_NONBLOCK); if (d === undefined) return undefined; try { return fstatSync(d).isFile() && readFileSync(d, "utf8").includes("OUTSIDE"); } finally { closeSync(d); } },
] : [() => readdirSync(a).includes("OUTSIDE-only.txt"), () => lstatSync(join(a, "OUTSIDE-only.txt"), { throwIfNoEntry: false }) !== undefined, () => readFileSync(join(a, "f.txt"), "utf8").includes("OUTSIDE")];
for (const end = Date.now() + seconds * 1000; Date.now() < end;) for (const look of looks) { tries++; try { const seen = look(); if (seen !== undefined) went++; if (seen) leaks++; } catch { /* Refused. */ } }
parentPort?.postMessage({ tries, leaks, went });
