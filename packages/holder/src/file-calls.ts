import { createHash } from "node:crypto";
import { closeSync, realpathSync } from "node:fs";
import { posix } from "node:path";
import { describer } from "@newharness/core/snapshots";
import { changedSince, FileError, type FileStat, foldedName, missing, openFiles, type WorkspaceFiles } from "@newharness/core/workspace/files";
import { cutInWords, searchInWorker } from "@newharness/core/workspace/search";
import type { HeldFolder, HolderCall, HolderResult } from "@newharness/protocol/holder";
import { largestMessage } from "@newharness/protocol/holder-channel";
import { foldersHold, openReal, pathOf } from "@newharness/sandbox";
import { Problem } from "./commands.ts";
import { inFull, inner, judge, type OwnFolder, type Why } from "./folder-rules.ts";
import { secretNames, seen } from "./names.ts";

/** The calls that `carryOut` knows. */
export const fileCalls: ReadonlySet<string> = new Set(["readText", "readBytes", "exists", "list", "hash", "search", "writeText", "makeFolder", "move", "remove", "turn"] satisfies HolderCall["do"][]);
/** What the protocol lets a text have, in characters. */
const longestText = 500_000;
/** A file is held in memory and kept until the server has it. */
const largestFile = 64 * 1024 * 1024;
/** Leaves room for what stands around a result in its message. */
const largestResult = largestMessage - 64 * 1024;
/** What the protocol lets a question show. */
const longestQuestion = 200_000;

const sameFile = (a: FileStat, b: FileStat) => a.kind === b.kind && a.inode === b.inode && a.bytes === b.bytes && a.modifiedMs === b.modifiedMs && a.changedMs === b.changedMs;
/** The file as it stands, when it is still the one with this hash. */
async function still(files: WorkspaceFiles, path: string, base: string): Promise<FileStat> {
  const before = await files.stat(path);
  if (!before) throw missing(path);
  if (before.kind === "folder") throw new FileError("EISDIR", `${path} is a folder.`);
  const hash = await files.hash(path);
  const now = await files.stat(path);
  if (hash !== base || !now || !sameFile(before, now)) throw changedSince(path);
  return now;
}
function textOf(path: string, bytes: Buffer): string {
  if (bytes.subarray(0, 8000).includes(0)) throw new Problem("invalid", `${path} is not a text file.`);
  const text = bytes.toString("utf8");
  if (text.length > longestText) throw new Problem("invalid", `${path} is too long to be read whole.`);
  return text;
}

/** `root` is the opened folder itself, `host` its name. */
async function does(call: HolderCall, held: HeldFolder, root: string, host: string, signal: AbortSignal): Promise<unknown> {
  const files = openFiles(root, { caller: "model" });
  const at = "path" in call && call.path !== undefined ? inner(call.path) : "";
  for (const path of [at, ..."to" in call ? [inner(call.to)] : []]) {
    // A disk can take a spelling for a name that no rule here foresaw. The rules were asked about the one that was given.
    const written = await files.written(path);
    if (written.split("/").map(foldedName).join("/") !== path.split("/").map(foldedName).join("/")) throw new Problem("refused", `${path} is written ${written} in this folder. Use that name.`);
  }
  signal.throwIfAborted();
  switch (call.do) {
    case "readText": {
      const bytes = await files.readBytes(at, 4 * longestText);
      const text = textOf(at, bytes);
      return { text, bytes: bytes.length, lines: text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0), hash: createHash("sha256").update(bytes).digest("hex") } satisfies HolderResult<"readText">;
    }
    case "readBytes": return files.readBytes(at, Math.min(call.limit, largestFile));
    case "exists": try { return ["file", "folder"].includes((await files.stat(at))?.kind ?? ""); } catch (error) { if (error instanceof FileError) return false; throw error; }
    case "list": return (await files.list(at)).map(({ name, kind, bytes }) => ({ name, path: posix.join(call.path, name), kind: kind === "other" ? "file" as const : kind, bytes: kind === "file" ? bytes : 0 }))
      .sort((a, b) => Number(b.kind === "folder") - Number(a.kind === "folder") || a.name.localeCompare(b.name)) satisfies HolderResult<"list">;
    case "hash": return files.hash(at);
    case "search": {
      const kind = (await files.stat(at))?.kind;
      if (kind !== "folder" && kind !== "file") throw missing(at);
      // The search runs in a thread of its own, which can use an opened folder only on Linux. Elsewhere it watches the names.
      const { hits, more, cut, leftOut = 0 } = await searchInWorker({ mode: call.mode, pattern: call.pattern, limit: call.limit, root: process.platform === "linux" ? root : host, folder: at, file: kind === "file", leftOut: secretNames }, signal);
      const note = [cutInWords(cut, signal.aborted), leftOut ? `[Left out: ${leftOut === 1 ? "1 file that often holds" : `${leftOut} files that often hold`} secrets.]` : ""].filter(Boolean).join("\n");
      const above = posix.join("/workspace", kind === "file" ? posix.dirname(at) : at);
      return { hits: at ? hits.map((hit) => `${above}/${hit}`) : hits, more, ...(note ? { note } : {}) } satisfies HolderResult<"search">;
    }
    case "writeText": return { created: (await files.writeBytes(at, Buffer.from(call.text), { base: call.base })).created } satisfies HolderResult<"writeText">;
    case "makeFolder": await files.makeFolder(at); return null;
    case "move": {
      const to = inner(call.to);
      await still(files, at, call.base);
      if (await files.stat(to)) throw new FileError("EEXIST", `${to} exists already.`);
      if (posix.dirname(to) !== ".") await files.makeFolder(posix.dirname(to));
      await files.move(at, to);
      return null;
    }
    case "remove": {
      const file = await still(files, at, call.base);
      await files.remove(at, { expected: (_, now) => sameFile(file, now) });
      return null;
    }
    case "turn": return { place: held.place, move: held.move } satisfies HolderResult<"turn">;
    default: throw new Problem("unknown", "This version does not know that kind of call.");
  }
}

/** Does something in the linked folder and in no other: a link that stands anywhere on the way to it by now leads to a folder that nobody linked. */
async function inLinked<T>(host: string, work: (root: string) => Promise<T>): Promise<T> {
  const gone = () => new Problem("not-found", "The folder is not there any more. Choose it again in Folders.");
  if (foldersHold) {
    const opened = openReal(host);
    if (opened === undefined) throw gone();
    try { return await work(pathOf(opened, host)); } finally { closeSync(opened); }
  }
  const check = () => { let real: string | undefined; try { real = realpathSync.native(host); } catch { /* It is gone. */ } if (real !== host) throw gone(); };
  check();
  const done = await work(host);
  check();
  return done;
}
/**
 * Carries out a call on the files of a linked folder and gives its result; for `readBytes` the bytes. Whether a person has to be asked first is
 * decided before; what is refused in any case is refused here too. Throws a Problem.
 */
export async function carryOut(call: HolderCall, folder: OwnFolder, { signal }: { signal: AbortSignal }): Promise<unknown> {
  const judged = judge(call, folder.held, "auto-run");
  if (judged.verdict === "refuse") throw new Problem("refused", judged.message);
  let result: unknown;
  try { result = await inLinked(folder.host, (root) => does(call, folder.held, root, folder.host, signal)); } catch (error) {
    if (!(error instanceof Problem || error instanceof FileError)) throw error;
    const paths = ["path" in call && call.path !== undefined ? inner(call.path) : "", "to" in call ? inner(call.to) : ""];
    const message = paths.reduce(inFull, error.message.replace(/^The server (has|may)/, "This computer's app $1"));
    throw error instanceof Problem ? new Problem(error.problem, message) : new FileError(error.fileCode, message);
  }
  if (!(result instanceof Uint8Array) && Buffer.byteLength(JSON.stringify(result)) > largestResult) throw new Problem("invalid", "This is too much to be sent at once.");
  return result;
}

export type Asked = { title: string; subject: string; subjectKind: "diff" | "command" | "text" };
/**
 * What a person is asked before a call is carried out. `look` carries out a call that only reads. All of it goes to the server too, so a file that
 * often holds secrets is not shown as it is now.
 */
export async function questionFor(call: HolderCall, folder: string, why: Why, look: (call: HolderCall) => Promise<unknown>): Promise<Asked> {
  const name = (path: string) => { const text = seen(inner(path) || "the whole folder"); return text.length > 200 ? `...${text.slice(-200)}` : text; };
  const unchanged = async (path: string, base: string | null) => {
    const now = await look({ do: "hash", path });
    if (now === null && call.do !== "writeText") throw missing(path);
    if (now !== base) throw new Problem("changed", `${path} has changed since. Nothing was changed.`);
  };
  const kept = why === "secret" ? " It often holds passwords or keys." : "";
  const asked = await (async (): Promise<Asked> => {
    switch (call.do) {
      case "run": case "start": return { title: `Run a command in ${folder}?`, subject: call.command, subjectKind: "command" };
      case "readText": case "readBytes": case "search": return { title: "This file often holds passwords or keys. Send it to your server?", subject: `${folder}: ${seen(inner(call.path ?? ""))}`, subjectKind: "text" };
      case "makeFolder": return { title: `Make the folder ${name(call.path)}?${kept}`, subject: `${folder}: ${seen(inner(call.path))}`, subjectKind: "text" };
      case "move": await unchanged(call.path, call.base); return { title: `Move ${name(call.path)}?${kept}`, subject: `${folder}\nfrom ${seen(inner(call.path))}\nto ${seen(inner(call.to))}`, subjectKind: "text" };
      case "remove": await unchanged(call.path, call.base); return { title: `Delete ${name(call.path)}?`, subject: `${folder}: ${seen(inner(call.path))}`, subjectKind: "text" };
      case "writeText": {
        await unchanged(call.path, call.base);
        const title = `${call.base === null ? "Create" : "Change"} ${name(call.path)}?${kept}`;
        const whole = (reason: string): Asked => ({ title, subject: `${folder}: ${seen(inner(call.path))}\n${reason}The whole new text:\n\n${call.text}`, subjectKind: "text" });
        if (why === "secret") return whole(call.base === null ? "" : "What it holds now is not shown, because this question goes to your server too.\n");
        let old: string | undefined;
        if (call.base !== null) try { old = (await look({ do: "readText", path: call.path }) as HolderResult<"readText">).text; } catch { return whole("What it holds now is no text, or too long to be shown.\n"); }
        const side = (text: string) => { const bytes = Buffer.from(text); return { kind: "file" as const, size: bytes.length, read: async () => bytes }; };
        const { diff, binary } = await describer()(inner(call.path), old === undefined ? undefined : side(old), side(call.text));
        return binary ? whole("The change cannot be shown line by line.\n") : { title, subject: diff, subjectKind: "diff" };
      }
      default: throw new Problem("unknown", "This version does not know that kind of call.");
    }
  })();
  // An answer counts for what was shown, so nothing may be left out of it.
  if (asked.subject.length > longestQuestion) throw new Problem("refused", "This is too long to be shown to the person who has to allow it. Do it in smaller steps.");
  return asked;
}
