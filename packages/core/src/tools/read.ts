import { basename } from "node:path";
import { type Picture, pictureLimits } from "@newharness/protocol";
import { z } from "zod";
import { asSource } from "../conversation/source.ts";
import type { ReadAddress } from "../feature.ts";
import { modelName } from "../files/made.ts";
import { mediaType } from "../knowledge/extract.ts";
import { pictureOf } from "../pictures/header.ts";
import { sha256 } from "../storage/ids.ts";
import type { Workspaces } from "../workspace/registry.ts";
import type { UserSpaces } from "../users/space.ts";
import { isBinary, textIn } from "../workspace/workspace.ts";
import { defineTool, switchedOff, type ToolContext, type ToolOutput } from "./tool.ts";

type Wanted = { start: number; count: number | undefined; outputCap: number };
/** Numbered lines from `start` on, filled to just under the cap, so the result is never cut in the middle. `size` is what a line takes there. */
function part(lines: readonly string[], { start, count, outputCap }: Wanted, taken = 0, size = (text: string): number => text.length): { text: string; range: string; more: string } {
  let room = Math.floor(outputCap / 0.29) - 300 - taken;
  // What is taken stands around the text and must not be cut away, so there even a single line has to fit.
  const longest = taken ? Math.max(100, Math.min(2000, Math.floor(room * 0.8))) : 2000;
  const shown: string[] = [];
  for (const [index, line] of lines.slice(start - 1, count === undefined ? undefined : start - 1 + count).entries()) {
    const text = `${start + index}\t${line.length > longest ? `${line.slice(0, longest)}… [line cut, ${line.length} characters]` : line}`;
    room -= size(text) + 1;
    if (room < 0 && shown.length) break;
    shown.push(text);
  }
  const end = start + shown.length - 1;
  return { text: shown.join("\n"), range: `lines ${start} to ${end} of ${lines.length}`, more: end < lines.length ? `\n[Lines ${start} to ${end} of ${lines.length}. Continue with start: ${end + 1}.]` : "" };
}

/** What a feature has at an address, in parts like a file. What it says about the answer stays with every part. */
async function readAddress(address: ReadAddress, path: string, wanted: Wanted, context: ToolContext): Promise<ToolOutput> {
  const answer = await address.read(path, context);
  if (answer.ok === false) return answer;
  const { text, source, ...about } = answer;
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (!lines.length) return { ...about, text: `${path} is empty.` };
  if (wanted.start > lines.length) return { ...about, text: `${path} has only ${lines.length} lines.` };
  const mark = (inner: string) => (source ? asSource(source.name, inner, source.facts) : inner);
  const taken = mark("").length;
  const shown = part(lines, wanted, taken, (line) => mark(line).length - taken);
  return { ...about, text: mark(shown.text) + shown.more, summary: `${about.summary}, ${shown.range}` };
}

/** Keeps what was read of a picture, because the file can change, and says whether the model is shown it. The person sees it below the step. */
async function look(spaces: UserSpaces, path: string, bytes: Buffer, picture: Picture, { userId, conversation, signal }: ToolContext): Promise<ToolOutput> {
  const space = spaces.get(userId);
  const file = await spaces.made.keep(space, conversation.id, { name: basename(path), bytes, eventId: null, place: "tool" });
  const shown = await spaces.pictures.forModel(space, conversation.id, file.id, signal);
  const size = `${picture.width} × ${picture.height}`;
  const smaller = shown.ok && (shown.width !== picture.width || shown.height !== picture.height);
  return {
    text: shown.ok ? `${modelName(file.name)} is a picture, ${size}. It follows${smaller ? ` as a smaller copy, ${shown.width} × ${shown.height}` : ""}.` : shown.text,
    summary: `read ${modelName(path)}, a picture, ${size}`, detail: { path, hash: sha256(bytes), made: [file.id], toModel: shown.ok ? [file.id] : [] },
  };
}

/** `addresses` are those on offer in the conversation. It does not name those that are `off`, but a conversation may have begun with one. */
export const readTool = (spaces: UserSpaces, workspaces: Workspaces, addresses: readonly ReadAddress[] = [], off: readonly ReadAddress[] = []) => defineTool({
  name: "read",
  description: ["Read a text file, with line numbers, or look at a picture. Relative paths start in /workspace. Long files come in parts.", ...addresses.map((address) => address.describe).filter(Boolean)].join(" "),
  kinds: ["chat", "agent"],
  parameters: z.object({
    path: z.string().min(1), start: z.number().int().min(1).optional().describe("First line, from 1"), count: z.number().int().min(1).optional().describe("How many lines"),
  }),
  run: async ({ path, start = 1, count }, context) => {
    const { userId, conversation, outputCap } = context;
    const wanted = { start, count, outputCap };
    const address = addresses.find((each) => each.takes(path));
    if (address) return readAddress(address, path, wanted, context);
    if (off.some((each) => each.takes(path))) return switchedOff;
    const workspace = workspaces.for(spaces.get(userId), conversation);
    const full = workspace.resolve(path).path;
    // Read once: what decides whether it is a picture is what the model gets.
    const bytes = await workspace.readBytes(path, pictureLimits.bytes);
    const picture = pictureOf(bytes);
    // A drawing is a text, which can be read and edited.
    if (picture && picture.mediaType !== "image/svg+xml") return look(spaces, full, bytes, picture, context);
    if (isBinary(bytes) && mediaType(full).startsWith("image/")) return { ok: false, text: `${modelName(basename(full))} cannot be read as a picture.`, summary: "not a picture" };
    const file = textIn(full, bytes);
    if (file.lines === 0) return { text: `${file.path} is empty.`, summary: `read ${file.path}, empty`, detail: { path: file.path, hash: file.hash } };
    if (start > file.lines) return { ok: false, text: `${file.path} has only ${file.lines} lines.`, summary: "past the end" };
    const shown = part(file.text.split("\n").slice(0, file.lines), wanted);
    const warning = file.utf8 ? "" : "\n[This file is not UTF-8 text, so some characters may be wrong and it cannot be edited here.]";
    return { text: shown.text + shown.more + warning, summary: `read ${file.path}, ${shown.range}`, detail: { path: file.path, hash: file.hash } };
  },
});
