import { posix } from "node:path";
import { estimateTokens } from "../conversation/tokens.ts";
import type { Workspace } from "./workspace.ts";

const depth = 4;
const importLine = /^@(\.{0,2}[\w./~-]+)[ \t]*$/gm;

/** Reads `AGENTS.md`, then `CLAUDE.md`, following `@file` imports up to four levels, within a token budget. */
export async function readInstructionFiles(workspace: Workspace, budget: number): Promise<string> {
  const read = async (path: string) => { try { return (await workspace.readText(path)).text.trim(); } catch { return undefined; } };
  const seen = new Set<string>();
  const load = async (path: string, level: number): Promise<string | undefined> => {
    const full = posix.resolve(workspace.folder, path);
    if (seen.has(full)) return "";
    const text = await read(full);
    if (text === undefined) return undefined;
    seen.add(full);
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
  const sections: string[] = [];
  let room = budget;
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    const text = (await load(name, 0))?.trim();
    if (!text) continue;
    const allowed = Math.max(0, Math.floor(room / 0.29) - 80);
    if (allowed < 200) { sections.push(`(${name} was left out: no room.)`); continue; }
    const cut = text.length > allowed ? `${text.slice(0, allowed)}\n[Shortened. Read ${name} for the rest.]` : text;
    room -= estimateTokens(cut);
    sections.push(`## ${name}\n\n${cut}`);
  }
  return sections.length ? `# Instructions from this workspace\n\n${sections.join("\n\n")}` : "";
}
