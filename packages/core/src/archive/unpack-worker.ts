/** Runs in its own thread, which is ended from outside. Nothing it makes is a link before everything else is there, and every step is opened from the opened folder above it. */
import { once } from "node:events";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readdirSync, renameSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { pipeline, Readable } from "node:stream";
import { type MessagePort, parentPort, workerData } from "node:worker_threads";
import { createGunzip } from "node:zlib";
import { isTemporary } from "../workspace/files.ts";
import { staysInside } from "./archive.ts";
import { type Found, longestName, Wrong } from "./found.ts";
import { readTar } from "./read-tar.ts";
import { partsOf, readZip } from "./read-zip.ts";
import { innerOf, type UnpackAsk, type UnpackMessage, type Unpacked } from "./unpack.ts";
import { openFolder, placeOf } from "./walk.ts";

const { archive, kind, into, entries, bytes: mostBytes } = workerData as UnpackAsk;
const port = parentPort as MessagePort;
const send = (message: UnpackMessage) => port.postMessage(message);
const roomAtOnce = 64 * 1024 * 1024;

const done: Unpacked = { files: 0, bytes: 0, leftOut: 0, names: [] };
const leaveOut = (path: string) => { done.leftOut++; done.names.push(path); };
/** Entries read, and things made for them. A folder that is only named again makes nothing, but reading its name takes time all the same. */
let read = 0;
let made = 0;
const most = (count: number) => { if (count > entries) throw new Wrong("entries"); };
/** Links that are still to be made, by their path. */
const links = new Map<string, string>();

let room = 0;
async function needRoom(): Promise<void> {
  const more = Math.min(roomAtOnce, mostBytes - room);
  const answer = once(port, "message");
  send({ room: more });
  await answer;
  room += more;
}

const isAbsent = (error: NodeJS.ErrnoException): undefined => { if (!["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code ?? "")) throw error; return undefined; };
/** Makes a name free, whatever has it. There are no links yet that this could follow. */
function clear(path: string): void {
  try { unlinkSync(path); } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EISDIR" || code === "EPERM") rmSync(path, { recursive: true, force: true });
    else if (code !== "ENOENT") throw error;
  }
}
/** The folder that was used last stays open, because most entries follow others of the same folder. */
let here: { path: string; opened: FileHandle; at: string } | undefined;
async function leave(): Promise<void> { const last = here; here = undefined; await last?.opened.close(); }
/** Opens a folder and gives the way to it. With `make`, what is missing is made, and what is no folder gives way to one. */
async function enter(steps: readonly string[], make: boolean): Promise<string | undefined> {
  const path = steps.join("/");
  if (here?.path === path) return here.at;
  await leave();
  let opened: FileHandle | undefined = await openFolder(into);
  let at = await placeOf(opened);
  try {
    for (const [index, step] of steps.entries()) {
      if (make) links.delete(steps.slice(0, index + 1).join("/"));
      let next: FileHandle | undefined = await openFolder(`${at}/${step}`).catch(isAbsent);
      if (!next) {
        if (!make) return undefined;
        most(++made);
        clear(`${at}/${step}`);
        mkdirSync(`${at}/${step}`);
        next = await openFolder(`${at}/${step}`);
      }
      await opened.close();
      opened = next;
      at = await placeOf(opened);
    }
    here = { path, opened, at };
    opened = undefined;
    return at;
  } finally { await opened?.close(); }
}

/** The steps of a name; none for the top folder itself. The whole archive is refused for a name that no honest program writes. */
function stepsOf(name: string): string[] {
  const steps = name.split("/").filter((step) => step !== "" && step !== ".");
  if (name.startsWith("/") || steps.includes("..")) throw new Wrong("outside", name);
  if (name.includes("\0") || Buffer.byteLength(steps.join("/")) > longestName) throw new Wrong("name", name);
  return steps;
}
/** Companions that macOS adds, which are not part of anyone's work. */
const ofMac = (step: string) => step === "__MACOSX" || step.startsWith("._");

async function writeFile(path: string, { content, executable }: Found): Promise<void> {
  // Whoever opens it now makes it: a thing of the same name was removed before.
  const descriptor = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, executable ? 0o755 : 0o644);
  try {
    for await (const part of content()) {
      if (done.bytes + part.length > mostBytes) throw new Wrong("bytes");
      while (done.bytes + part.length > room) await needRoom();
      for (let at = 0; at < part.length;) at += writeSync(descriptor, part, at);
      done.bytes += part.length;
    }
  } finally { closeSync(descriptor); }
}

async function place(found: Found): Promise<void> {
  const steps = stepsOf(found.name);
  if (steps.some(ofMac)) return;
  // No tool shows such a file, so nothing may come in by that name.
  if (found.kind === "other" || steps.some(isTemporary)) { leaveOut(steps.join("/")); return; }
  if (!steps.length) return;
  if (found.kind === "folder") { await enter(steps, true); return; }
  // Too long to be read, or nothing that could be a link.
  if (found.kind === "link" && (!found.target || found.target.includes("\0") || Buffer.byteLength(found.target) > longestName)) { leaveOut(steps.join("/")); return; }
  most(++made);
  const at = await enter(steps.slice(0, -1), true) as string;
  const path = steps.join("/");
  // Of two with the same name the last one counts.
  clear(`${at}/${steps.at(-1)}`);
  links.delete(path);
  if (found.target !== undefined) { links.set(path, found.target); return; }
  await writeFile(`${at}/${steps.at(-1)}`, found);
  done.files++;
}

/** The one folder that holds everything gives way to its contents. True when there was one. */
async function unwrap(): Promise<boolean> {
  await leave();
  const [only, more] = readdirSync(into, { withFileTypes: true });
  if (!only?.isDirectory() || more || [...links.keys()].some((path) => !path.includes("/"))) return false;
  renameSync(`${into}/${only.name}`, innerOf(into));
  rmdirSync(into);
  renameSync(innerOf(into), into);
  done.only = only.name;
  return true;
}
async function makeLinks(unwrapped: boolean): Promise<void> {
  for (const [before, target] of links) {
    const path = unwrapped ? before.slice(before.indexOf("/") + 1) : before;
    if (!staysInside(Buffer.from(path), target)) { leaveOut(before); continue; }
    const steps = path.split("/");
    // Something else took the place of its folder later on.
    const at = await enter(steps.slice(0, -1), false);
    if (at === undefined) continue;
    try { symlinkSync(target, `${at}/${steps.at(-1)}`); }
    // On a disk that does not tell the two names apart, the other one is there already.
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; leaveOut(before); }
  }
  await leave();
}

function entriesIn(descriptor: number): AsyncIterable<Found> {
  const { size } = fstatSync(descriptor);
  if (kind === "zip") return readZip(descriptor, size);
  const parts = Readable.from(partsOf(descriptor, 0, size));
  if (kind === "tar") return readTar(parts as AsyncIterable<Buffer>, mostBytes);
  const gunzip = createGunzip({ chunkSize: 256 * 1024 });
  // Its failure reaches whoever reads it.
  pipeline(parts, gunzip, () => {});
  return readTar(gunzip as AsyncIterable<Buffer>, mostBytes);
}

/** The reason to give, or undefined for a fault of the server's own. */
function reason(error: unknown): Wrong | undefined {
  if (error instanceof Wrong) return error;
  const code = String((error as NodeJS.ErrnoException).code);
  if (code.startsWith("Z_")) return new Wrong("damaged");
  return code === "ENOSPC" || code === "EDQUOT" ? new Wrong("full") : undefined;
}
const shown = (name: string) => name.replace(/\p{C}/gu, "?").slice(0, 200);

const descriptor = openSync(archive, constants.O_RDONLY | constants.O_NOFOLLOW);
let now = "";
try {
  await needRoom();
  for await (const found of entriesIn(descriptor)) { now = found.name; most(++read); await place(found); }
  await makeLinks(await unwrap());
  send({ done });
} catch (error) {
  // What a disk says of a name that it does not take.
  const badName = ["ENAMETOOLONG", "EINVAL", "EILSEQ"].includes(String((error as NodeJS.ErrnoException).code)) ? new Wrong("name", now) : undefined;
  const wrong = badName ?? reason(error);
  if (!wrong) throw error;
  send({ wrong: wrong.why, name: shown(wrong.entry) });
} finally { closeSync(descriptor); }
