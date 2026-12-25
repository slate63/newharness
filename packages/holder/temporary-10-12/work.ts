// What the proofs and the process that is killed share.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HolderCall } from "@newharness/protocol/holder";
import { carryOut, FolderUndo, putBackHere, type UndoLimits, type What } from "../src/index.ts";
import { held } from "./held.ts";

export const sha = (text: string | Uint8Array) => createHash("sha256").update(text).digest("hex");
export function numbers(seed: number): () => number { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const temporary = /^\.nh-[0-9a-f]{12}\.tmp$/;
/** Everything below a folder: kind, rights and bytes. */
export function picture(folder: string, at = ""): string[] {
  return readdirSync(join(folder, at)).sort().filter((name) => !temporary.test(name)).flatMap((name) => {
    const path = at ? `${at}/${name}` : name, stat = lstatSync(join(folder, path));
    return stat.isDirectory() ? [`folder ${path}`, ...picture(folder, path)] : [`file ${path} ${(stat.mode & 0o777).toString(8)} ${sha(readFileSync(join(folder, path)))}`];
  });
}
export const temporaries = (folder: string): number => readdirSync(folder, { recursive: true }).filter((name) => temporary.test(String(name).split(/[\\/]/).at(-1) as string)).length;
export function fill(root: string, random: () => number): void {
  mkdirSync(join(root, "d", "e"), { recursive: true }); mkdirSync(join(root, "empty")); mkdirSync(join(root, "g"));
  for (const [i, path] of ["a", "b.txt", "d/c", "d/e/f.sh", "g/h", "g/i", "d/j", "k"].entries()) {
    writeFileSync(join(root, path), Buffer.from(Array.from({ length: Math.floor(random() * 3000) }, () => Math.floor(random() * 256))));
    chmodSync(join(root, path), [0o644, 0o755, 0o600, 0o700, 0o640, 0o444, 0o664, 0o644][i] as number);
  }
}
export const signal = new AbortController().signal;
export class Folder {
  readonly root: string; readonly store: string; readonly id: string; undo: FolderUndo; count = 0; readonly limits: Partial<UndoLimits>;
  constructor(root: string, store: string, id = "f1", limits: Partial<UndoLimits> = {}) { this.root = root; this.store = store; this.id = id; this.limits = limits; this.undo = new FolderUndo({ folder: store, folderId: id, host: root, limits }); }
  /** As after a new start of the app. */
  again(): void { this.undo = new FolderUndo({ folder: this.store, folderId: this.id, host: this.root, limits: this.limits }); }
  get own() { return { held: held({ id: this.id, mode: "auto-run" }), host: this.root }; }
  does(call: HolderCall, { who = "u1", conversation = "c1", id = `n${++this.count}`, ...more }: { who?: string; conversation?: string; id?: string; agreed?: string; onlyPlan?: boolean } = {}): Promise<unknown> {
    return carryOut(call, this.own, { signal, undo: this.undo, by: { call: id, ownerId: who, conversationId: conversation }, ...more });
  }
  back(what: What, force: string[] = []) { return putBackHere(this.own, this.undo, what, { call: `p${++this.count}`, force, signal }); }
  hash(path: string): string | null { return existsSync(join(this.root, path)) && !lstatSync(join(this.root, path)).isDirectory() ? sha(readFileSync(join(this.root, path))) : null; }
  write(path: string, text: string, more = {}) { return this.does({ do: "writeText", path: `/workspace/${path}`, text, base: this.hash(path) }, more); }
  remove(path: string, more = {}) { return this.does({ do: "remove", path: `/workspace/${path}`, base: this.hash(path) as string }, more); }
  move(path: string, to: string, more = {}) { return this.does({ do: "move", path: `/workspace/${path}`, to: `/workspace/${to}`, base: this.hash(path) as string }, more); }
  files(kind: "file" | "folder" = "file"): string[] { return picture(this.root).filter((line) => line.startsWith(kind)).map((line) => line.split(" ")[1] as string); }
  /** One change of a kind that chance picks. Gives its kind, or what refused it. */
  async random(random: () => number, more: { who?: string; conversation?: string } = {}): Promise<string> {
    const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
    const names = ["a", "b.txt", "k", "x", "y", "d", "d/c", "d/new", "n", "n/x", "n/m/z", "g/h", "empty/q", "g/i", "d/e/f.sh", "x/y"], files = this.files();
    const kind = pick(["write", "write", "write", "move", "move", "remove", "remove", "folder"]);
    try {
      if (kind === "write") await this.write(pick(random() < 0.5 && files.length ? files : names), `${random()}`.repeat(Math.floor(random() * 60)), more);
      else if (kind === "folder") await this.does({ do: "makeFolder", path: `/workspace/${pick(names)}` }, more);
      else { const path = pick(files); if (!path) return "none"; if (kind === "remove") await this.remove(path, more); else await this.move(path, pick(names), more); }
      return kind;
    } catch (error) { const { problem, message, fileCode } = error as { problem?: string; fileCode?: string; message: string }; if (!problem && !fileCode) throw error; return `refused: ${message.replaceAll(/\S*\/\S*|^\S+/g, "…")}`; }
  }
}
