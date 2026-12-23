import { posix } from "node:path";
import { estimateTokens } from "../conversation/tokens.ts";
import { UserError } from "../errors.ts";
import { sha256 } from "../storage/ids.ts";
import type { Workspace } from "./workspace.ts";

const depth = 4;
const importLine = /^@(\.{0,2}[\w./~-]+)[ \t]*$/gm;
/** More than this nobody looks through, and files that nobody trusts yet must not fill the server's memory. */
const most = { bytes: 1_000_000, files: 1000 };

/** An instruction file, or one that such a file imports, whole. The path starts in the workspace's folder. */
export type InstructionSource = { path: string; text: string };
/** `sources`: each file as it is. `whole`: `AGENTS.md` and `CLAUDE.md` with their imports in place, made from those same texts. */
export type Instructions = { sources: InstructionSource[]; whole: { name: string; text: string }[] };

/** Reads `AGENTS.md`, then `CLAUDE.md`, following `@file` imports up to four levels. What is not there or cannot be read is left out. */
export async function readInstructions(workspace: Workspace): Promise<Instructions> {
  const sources: InstructionSource[] = [];
  let bytes = 0;
  let looked = 0;
  const seen = new Set<string>();
  const load = async (path: string, level: number): Promise<string | undefined> => {
    const full = posix.resolve(workspace.folder, path);
    if (seen.has(full)) return "";
    const file = await workspace.readText(full).catch(() => undefined);
    bytes += file?.bytes ?? 0;
    if (bytes > most.bytes || ++looked > most.files) throw new UserError("invalid", "The instruction files of this workspace are too long to look through. Together with what they import they may hold 1 MB in 1,000 files.");
    if (!file) return undefined;
    seen.add(full);
    sources.push({ path: posix.relative(workspace.folder, full), text: file.text });
    const text = file.text.trim();
    if (level >= depth) return text;
    const parts: string[] = [];
    let last = 0;
    for (const match of text.matchAll(importLine)) {
      const inner = await load(posix.resolve(posix.dirname(full), match[1] as string), level + 1);
      parts.push(text.slice(last, match.index), inner ?? match[0]);
      last = match.index + match[0].length;
    }
    return parts.join("") + text.slice(last);
  };
  const whole: Instructions["whole"] = [];
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    const text = (await load(name, 0))?.trim();
    if (text) whole.push({ name, text });
  }
  return { sources, whole };
}
export const instructionSources = async (workspace: Workspace): Promise<InstructionSource[]> => (await readInstructions(workspace)).sources;

/** Tells one content of the instruction files from any other. No files at all is a content too. */
export const instructionsHash = (sources: readonly InstructionSource[]): string =>
  sha256(JSON.stringify(sources.map(({ path, text }) => [path, text] as const).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));

/** The instruction files as the model gets them, within a token budget. */
export function writeInstructions(whole: Instructions["whole"], budget: number): string {
  const sections: string[] = [];
  let room = budget;
  for (const { name, text } of whole) {
    const allowed = Math.max(0, Math.floor(room / 0.29) - 80);
    if (allowed < 200) { sections.push(`(${name} was left out: no room.)`); continue; }
    const cut = text.length > allowed ? `${text.slice(0, allowed)}\n[Shortened. Read ${name} for the rest.]` : text;
    room -= estimateTokens(cut);
    sections.push(`## ${name}\n\n${cut}`);
  }
  return sections.length ? `# Instructions from this workspace\n\n${sections.join("\n\n")}` : "";
}
