/** Runs in its own thread, which is ended from outside when a pattern takes too long. Follows no link. */
import { closeSync, constants, fstatSync, lstatSync, readdirSync, readSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { foldersHold, openInside, pathOf, steadily } from "@newharness/sandbox";
import { foldedName, isTemporary } from "./files.ts";
import { type FileStamp, nameTest, type SearchAsk, type SearchCut, type SearchMessage } from "./search.ts";

const mostFiles = 50_000;
const largestFile = 2 * 1024 * 1024;

const given = workerData as SearchAsk;
/** Where folders are watched by their names, no name on the way to the root may be a link, as `/var` is on a Mac. The root itself is not followed. */
function named(root: string): string { try { return join(realpathSync.native(dirname(root)), basename(root)); } catch { return root; } }
const ask: SearchAsk = foldersHold || !("root" in given) ? given : { ...given, root: named(given.root) };
const send = (message: SearchMessage) => parentPort?.postMessage(message);
let found = 0;
/** Sent at once, so that it is not lost when the next line is the one that never ends. */
const hit = (text: string) => { send({ hit: text }); found++; };
/** Size and time of each file, where they are asked for. Looked up in the opened folder, so that no link leads elsewhere. */
const sizes = new Map<string, string>();
/** All of them are sent together, because there can be many. */
const stamps: string[] = [];
const stamp = (...given: FileStamp) => { stamps.push(JSON.stringify(given)); if (given[1] !== null) found++; };
/** One more than was asked for shows that there are more. */
const enough = () => found > ask.limit;

/** Opens below the root and gives nothing for what cannot be opened: one closed folder must not end the search. */
function open(root: string, path: string, flags: number): number | undefined {
  try { return openInside(root, path, flags); } catch { return undefined; }
}
/** Folders end with a slash. Links and special files are left out. */
function entries(root: string, folder: string): string[] {
  const descriptor = open(root, folder, constants.O_RDONLY | constants.O_DIRECTORY);
  const closed = () => { if (ask.mode === "stamps") stamp(relative(root, folder), null); return []; };
  if (descriptor === undefined) return closed();
  const at = pathOf(descriptor, folder);
  try {
    const names = (steadily(folder, () => readdirSync(at, { withFileTypes: true })) ?? [])
      .flatMap((entry) => (isTemporary(entry.name) ? [] : entry.isDirectory() ? [`${entry.name}/`] : entry.isFile() ? [entry.name] : [])).sort();
    if (ask.mode === "stamps") for (const name of names) {
      const stat = name.endsWith("/") ? undefined : steadily(folder, () => lstatSync(join(at, name), { throwIfNoEntry: false }));
      if (stat) sizes.set(join(folder, name), `${stat.size} ${stat.mtimeMs}`);
    }
    return names;
  } catch { return closed(); } finally { closeSync(descriptor); }
}
function textOf(root: string, path: string): string | undefined {
  // Non-blocking, so a named pipe that took the file's place cannot hold the search up.
  const descriptor = open(root, path, constants.O_RDONLY | constants.O_NONBLOCK);
  if (descriptor === undefined) return undefined;
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size > largestFile) return undefined;
    const bytes = Buffer.alloc(stat.size);
    let done = 0;
    while (done < bytes.length) { const count = readSync(descriptor, bytes, done, bytes.length - done, done); if (!count) break; done += count; }
    return bytes.subarray(0, Math.min(done, 8000)).includes(0) ? undefined : bytes.toString("utf8", 0, done);
  } catch { return undefined; } finally { closeSync(descriptor); }
}

/** Calls `each` for every file, in the order of the names, until it has had enough. */
function walk(top: string, root: string, each: (name: string, path: string) => void): SearchCut {
  if ("file" in ask && ask.file) { each(basename(top), top); return ""; }
  const leftOut = "leftOut" in ask && ask.leftOut !== undefined ? new RegExp(ask.leftOut) : undefined;
  let files = 0;
  const passedOver = new Set([".git", "node_modules", ...("passedOver" in ask ? (ask.passedOver ?? []) : [])].map((name) => `${name}/`));
  // A stack of its own, because folders can lie deeper than calls may.
  const left = [{ path: top, prefix: "", names: entries(root, top), at: 0 }];
  for (let folder = left.at(-1); folder; folder = left.at(-1)) {
    const name = folder.names[folder.at++];
    if (name === undefined) { left.pop(); continue; }
    if (passedOver.has(name)) continue;
    const path = join(folder.path, name);
    if (name.endsWith("/")) { left.push({ path, prefix: folder.prefix + name, names: entries(root, path), at: 0 }); continue; }
    if (++files > mostFiles) return "files";
    if (leftOut?.test(foldedName(name))) { send({ leftOut: name }); continue; }
    each(folder.prefix + name, path);
    if (enough()) break;
  }
  return "";
}

function search(): SearchCut {
  if (ask.mode === "names") {
    const wanted = nameTest(ask.pattern);
    if (!("names" in ask)) return walk(join(ask.root, ask.folder), ask.root, (name) => { if (wanted(name)) hit(name); });
    for (const name of ask.names) { if (wanted(name)) hit(name); if (enough()) break; }
    return "";
  }
  if ("names" in ask) return "";
  if (ask.mode === "stamps") {
    const wanted = nameTest(ask.pattern);
    const cut = walk(join(ask.root, ask.folder), ask.root, (name, path) => { const size = sizes.get(path); sizes.delete(path); if (size !== undefined && wanted(name)) stamp(name, size); });
    send({ hits: stamps });
    return cut;
  }
  const { root, folder } = ask;
  const expression = new RegExp(ask.pattern);
  return walk(join(root, folder), root, (name, path) => {
    for (const [index, line] of (textOf(root, path)?.split("\n") ?? []).entries()) {
      if (expression.test(line)) hit(`${name}:${index + 1}:${line.slice(0, 300)}`);
      if (enough()) return;
    }
  });
}

function valid(): boolean { if (ask.mode === "content") try { new RegExp(ask.pattern); } catch { return false; } return true; }
send(valid() ? { done: search() } : { wrong: true });
