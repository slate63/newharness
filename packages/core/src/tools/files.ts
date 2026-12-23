import { createTwoFilesPatch } from "diff";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { UserError } from "../errors.ts";
import { type Action, decide } from "../permissions/permissions.ts";
import { sha256 } from "../storage/ids.ts";
import type { UserSpaces } from "../users/space.ts";
import { FileError } from "../workspace/files.ts";
import type { Workspaces } from "../workspace/registry.ts";
import { FileTooLarge, keptAll, textIn, type Workspace } from "../workspace/workspace.ts";
import { type Ask, defineTool, type ToolContext, type ToolOutput } from "./tool.ts";

export function unifiedDiff(path: string, before: string, after: string): string {
  return createTwoFilesPatch(path, path, before, after, "", "", { context: 3 }).split("\n").slice(2).join("\n").slice(0, 200_000);
}

/** The same, or nothing when more lines differ than that: looking for all of them can take very long. */
export function smallDiff(path: string, before: string, after: string, mostLines: number): string | undefined {
  return createTwoFilesPatch(path, path, before, after, "", "", { context: 3, maxEditLength: mostLines })?.split("\n").slice(2).join("\n");
}

type Card = Pick<Extract<Ask, { kind: "permission" }>, "tool" | "title" | "subject" | "subjectKind"> & { reason?: string; destructive?: boolean };
/** Asks about a change when the mode says so. Returns the answer to give the model when it is refused. */
async function permit(space: ReturnType<UserSpaces["get"]>, context: ToolContext, actions: (Action & { path: string })[], card: Card): Promise<ToolOutput | undefined> {
  const { mode } = space.conversation(context.conversation.id);
  const verdicts = actions.map((action) => decide(action, mode));
  const refused = (text: string): ToolOutput => ({ ok: false, text, summary: "not allowed by the user", detail: { path: actions[0]?.path, notAllowed: true } });
  if (verdicts.includes("block")) return refused("Plan mode is on: files are not changed. Finish the plan and ask the user to approve it.");
  if (!verdicts.includes("ask")) return undefined;
  const answer = await context.ask({ kind: "permission", reason: "", rule: null, destructive: false, ...card });
  if (answer.kind === "permission" && answer.allow) return undefined;
  return refused(`The user did not allow this change.${answer.kind === "permission" && answer.feedback ? ` They said: ${answer.feedback}` : " Ask what they would like instead."}`);
}
/** A path as people and cards have it: from the top of the workspace. */
const short = (path: string) => path.replace(/^\/workspace\//, "");

/** Before a file is read to be changed: waits for other work in the same folder. In plan mode nothing is changed, so nobody is made to wait for it. */
async function takeTurn(space: ReturnType<UserSpaces["get"]>, workspace: Workspace, context: ToolContext, path: string): Promise<void> {
  if (!path.startsWith(`${workspace.folder}/`) || decide({ kind: "change-file", path }, space.conversation(context.conversation.id).mode) === "block") return;
  await workspace.takeTurn?.(context.signal, context.stream);
}

/** The hash a file had when this conversation last read or wrote it. Calls that failed name none. */
function lastSeen(space: ReturnType<UserSpaces["get"]>, conversationId: string, path: string): string | undefined {
  for (const event of space.storeFor(conversationId).path(conversationId).toReversed()) {
    const detail = event.kind === "tool" ? (event.body.detail as { path?: unknown; movedTo?: unknown; hash?: unknown } | undefined) : undefined;
    if ((detail?.path === path || detail?.movedTo === path) && typeof detail.hash === "string") return detail.hash;
  }
  return undefined;
}
const notUtf8 = (path: string): ToolOutput => ({ ok: false, text: `${path} is not UTF-8 text, so it cannot be edited here. Nothing was changed.`, summary: `${path} is not UTF-8 text`, detail: { path } });
const outOfDate = (path: string): ToolOutput => ({ ok: false, text: "The file changed since it was read. Read it again.", summary: `${path} changed since it was read`, detail: { path } });

const nothingMoved = "Nothing is moved in this folder, because there is no undo yet.";

/** A quick check that a file still parses. Undefined means fine, or a kind of file that is not checked. */
export async function syntaxProblem(workspace: Workspace, path: string, text: string, signal: AbortSignal): Promise<string | undefined> {
  const extension = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase();
  if (extension === "json") { try { JSON.parse(text); return undefined; } catch (error) { return (error as Error).message; } }
  if (extension === "yaml" || extension === "yml") { try { parseYaml(text, { logLevel: "silent" }); return undefined; } catch (error) { return (error as Error).message.split("\n")[0]; } }
  const command = ({
    py: `python3 -c 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1])' "$NH_FILE"`,
    js: 'node --check "$NH_FILE"', mjs: 'node --check "$NH_FILE"', cjs: 'node --check "$NH_FILE"', sh: 'bash -n "$NH_FILE"', bash: 'bash -n "$NH_FILE"',
  } as Record<string, string>)[extension ?? ""];
  if (!command || workspace.commands.engine !== "sandbox") return undefined;
  const result = await workspace.run(command, { timeoutMs: 15_000, signal, environment: { NH_FILE: path } });
  // A module written for the browser or for ES imports is not a mistake.
  if (result.exitCode === 0 || result.timedOut || /Cannot use import statement|Unexpected token 'export'/.test(result.output)) return undefined;
  return result.output.trim().split("\n").filter((line) => !/^\s+at |^Node\.js|^$/.test(line)).slice(-6).join("\n").slice(0, 800);
}

/**
 * Writes, checks, and puts the old text back if the change broke a file that parsed before. Each time the file must still hold what was there last.
 * `done` is told of a change that was not put back, also when something failed after it, because the old text is gone from the file then.
 */
async function apply(workspace: Workspace, context: ToolContext, path: string, before: string | undefined, after: string, done: (after: string) => void): Promise<{ output?: ToolOutput; diff: string }> {
  const diff = unifiedDiff(short(path), before ?? "", after);
  const [old, saved] = [before === undefined ? null : sha256(before), sha256(after)];
  let problem: string | undefined;
  let stands = false;
  try {
    await workspace.writeText(path, after, { base: old });
    stands = true;
    problem = await syntaxProblem(workspace, path, after, context.signal);
    if (problem && before !== undefined) {
      await workspace.writeText(path, before, { base: saved });
      stands = false;
      if (!(await syntaxProblem(workspace, path, before, context.signal))) {
        return { diff, output: { ok: false, text: `The change was undone, because ${path} would no longer parse:\n${problem}\nThe file is as it was before. Correct the change and try again.`, summary: `change to ${path} undone: does not parse` } };
      }
      // It did not parse before either, so the change stands.
      await workspace.writeText(path, after, { base: old });
      stands = true;
    }
  } finally { if (stands) done(saved); }
  return { diff, ...(problem ? { output: { ok: true, text: `Saved ${path}, but it does not parse:\n${problem}\nFix it if this was not intended.`, summary: `saved ${path}, does not parse`, detail: { path, diff, created: before === undefined, hash: saved } } } : {}) };
}

/** The passage of a file that looks most like the one that was not found. */
export function nearestPassage(text: string, wanted: string): string {
  const lines = text.split("\n");
  const target = wanted.split("\n").map((line) => line.trim()).filter(Boolean);
  const size = Math.max(1, wanted.split("\n").length);
  let best = { score: 0, at: 0 };
  const words = new Set(target.flatMap((line) => line.match(/\w+/g) ?? []));
  for (let at = 0; at < lines.length; at++) {
    const window = lines.slice(at, at + size);
    const score = window.reduce((sum, line) => sum + (target.includes(line.trim()) && line.trim() ? 3 : 0) + (line.match(/\w+/g) ?? []).filter((word) => words.has(word)).length / 10, 0);
    if (score > best.score) best = { score, at };
  }
  const start = Math.max(0, best.at - 2);
  return lines.slice(start, best.at + size + 2).map((line, index) => `${start + index + 1}\t${line}`).join("\n").slice(0, 3000);
}

const changed = (path: string, diff: string, created: boolean, text: string): ToolOutput => {
  const count = (sign: string) => diff.split("\n").filter((line) => line.startsWith(sign) && !line.startsWith(sign.repeat(3))).length;
  return { text: `${created ? "Created" : "Changed"} ${path}: ${count("+")} lines added, ${count("-")} removed.`, summary: `${created ? "created" : "changed"} ${path}`, detail: { path, diff, created, hash: sha256(text) } };
};

/** The person or a command can put something else there while a question is open, and that stays. */
async function unlessChanged(work: () => Promise<ToolOutput>, otherwise: () => ToolOutput | Promise<ToolOutput>): Promise<ToolOutput> {
  try { return await work(); } catch (error) {
    if (!(error instanceof FileError && error.fileCode === "ECHANGED")) throw error;
    return otherwise();
  }
}
/** Saves only over the text the change was made from, once that is kept. */
function save(workspaces: Workspaces, space: ReturnType<UserSpaces["get"]>, workspace: Workspace, context: ToolContext, path: string, before: string | undefined, after: string): Promise<ToolOutput> {
  const action = before === undefined ? { path, what: "made" as const, base: null } : { path, what: "changed" as const, base: sha256(before) };
  return unlessChanged(() => workspaces.beforeChange(space, context.conversation, action, async ({ done }) => {
    const { output, diff } = await apply(workspace, context, path, before, after, done);
    return output ?? changed(path, diff, before === undefined, after);
  }), async () => {
    const now = await workspace.readText(path).catch(() => undefined);
    return now && !now.utf8 ? notUtf8(path) : outOfDate(path);
  });
}

/** Where a call wants to change something. Throws when it may not. */
function changeable(workspace: Workspace, path: string): ReturnType<Workspace["resolve"]> {
  const target = workspace.resolve(path);
  if (!target.writable) throw new UserError("refused", target.refusal ?? `${target.path} cannot be changed.`);
  return target;
}
/** The hash of the one file that is to be deleted or moved, or why it is not. Nothing else than a file goes this way. */
async function fileToGo(space: ReturnType<UserSpaces["get"]>, workspace: Workspace, context: ToolContext, path: string): Promise<string | ToolOutput> {
  const hash = await workspace.hash(path);
  if (hash === null) return { ok: false, text: (await workspace.exists(path)) ? `${path} is not a file. Only single files can be deleted or moved.` : `${path} does not exist, or is a link, which is not followed.`, summary: `no file ${path}`, detail: { path } };
  return (lastSeen(space, context.conversation.id, path) ?? hash) === hash ? hash : outOfDate(path);
}
const mostShown = 1024 * 1024;
/** What a file holds, for the card and for the list of changes. */
async function goingText(workspace: Workspace, path: string): Promise<{ diff: string; card: Pick<Card, "subject" | "subjectKind"> }> {
  let size = "It is empty.";
  try {
    const bytes = await workspace.readBytes(path, mostShown);
    if (bytes.length) size = `${bytes.length} bytes, not text`;
    const { text, utf8 } = textIn(path, bytes);
    const diff = utf8 ? unifiedDiff(short(path), text, "") : "";
    if (text && diff) return { diff, card: { subject: diff, subjectKind: "diff" } };
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    if (error instanceof FileTooLarge) size = `${(error.bytes / 1048576).toFixed(1)} MB, too large to show here`;
  }
  return { diff: "", card: { subject: `${short(path)}\n${size}`, subjectKind: "text" } };
}
async function removeFile(workspaces: Workspaces, space: ReturnType<UserSpaces["get"]>, workspace: Workspace, context: ToolContext, wanted: string): Promise<ToolOutput> {
  const { path, keepsAll } = changeable(workspace, wanted);
  if (keepsAll) throw new UserError("refused", keptAll);
  await takeTurn(space, workspace, context, path);
  const base = await fileToGo(space, workspace, context, path);
  if (typeof base !== "string") return base;
  const { diff, card } = await goingText(workspace, path);
  const ask = (undoable: boolean, reason: string) => permit(space, context, [{ kind: "remove-file", path, undoable }], { tool: "write", title: `Delete ${path}?`, ...card, reason, destructive: !undoable });
  // In plan mode nothing is kept for nothing.
  if (decide({ kind: "remove-file", path, undoable: true }, space.conversation(context.conversation.id).mode) === "block") return (await ask(true, "")) as ToolOutput;
  return unlessChanged(() => workspaces.beforeChange(space, context.conversation, { path, what: "removed", base }, async ({ undoable, why, done }) => {
    const refusal = await ask(undoable, why);
    if (refusal) return refusal;
    await workspace.remove(path, { base });
    done(null);
    return { text: `Deleted ${short(path)}. ${undoable ? "The user can undo this." : "This cannot be undone."}`, summary: `deleted ${path}`, detail: { path, removed: true, diff } };
  }), () => outOfDate(path));
}
async function moveFile(workspaces: Workspaces, space: ReturnType<UserSpaces["get"]>, workspace: Workspace, context: ToolContext, from: string, wanted: string): Promise<ToolOutput> {
  const [{ path, keepsAll }, { path: to }] = [changeable(workspace, from), changeable(workspace, wanted)];
  if (keepsAll) throw new UserError("refused", nothingMoved);
  for (const each of [path, to]) await takeTurn(space, workspace, context, each);
  const base = await fileToGo(space, workspace, context, path);
  if (typeof base !== "string") return base;
  if (await workspace.exists(to)) return { ok: false, text: `${to} exists already. Nothing was moved.`, summary: `${to} exists already`, detail: { path } };
  const refusal = await permit(space, context, [path, to].map((each) => ({ kind: "change-file", path: each })), { tool: "write", title: `Move ${path} to ${to}?`, subject: `${path}\n${to}`, subjectKind: "text" });
  if (refusal) return refusal;
  return workspaces.beforeChange(space, context.conversation, { path, what: "moved", base, to }, async ({ done }) => {
    if ((await workspace.hash(path)) !== base) return outOfDate(path);
    await workspace.move(path, to);
    done(base);
    return { text: `Moved ${short(path)} to ${short(to)}.`, summary: `moved ${path} to ${to}`, detail: { path, movedTo: to, hash: base } };
  });
}

export const searchTool = (spaces: UserSpaces, workspaces: Workspaces) => defineTool({
  name: "search",
  description: "Find files by name (mode names, a glob like *.ts or part of a name) or lines by a regular expression (mode content). Skips ignored files.",
  kinds: ["agent"],
  parameters: z.object({ mode: z.enum(["names", "content"]), pattern: z.string().min(1), path: z.string().optional().describe("Folder to search, default the whole workspace") }),
  run: async ({ mode, pattern, path }, { userId, conversation, signal }) => {
    const { hits, more, note } = await workspaces.for(spaces.get(userId), conversation).search(mode, pattern, path, 50, signal);
    const found = hits.length ? `${hits.join("\n")}${more ? "\n[More than 50 matches. Narrow the pattern or give a path.]" : ""}` : note ? `Nothing found so far for ${pattern}.` : `Nothing matches ${pattern}.`;
    return { text: note ? `${found}\n${note}` : found, summary: `${hits.length}${more ? "+" : ""} matches for ${pattern.slice(0, 60)}`, detail: { mode, pattern, count: hits.length } };
  },
});

export const editTool = (spaces: UserSpaces, workspaces: Workspaces) => defineTool({
  name: "edit",
  description: "Replace one exact passage in a file. old_text must appear exactly once, copied character for character without line numbers; include enough lines around it to make it unique. With all, every occurrence is replaced.",
  kinds: ["agent"],
  parameters: z.object({ path: z.string().min(1), old_text: z.string().min(1), new_text: z.string(), all: z.boolean().optional() }),
  run: async ({ path, old_text, new_text, all }, context) => {
    const space = spaces.get(context.userId);
    const workspace = workspaces.for(space, context.conversation);
    const target = changeable(workspace, path);
    await takeTurn(space, workspace, context, target.path);
    const { text: whole, hash, utf8 } = await workspace.readText(target.path);
    if (!utf8) return notUtf8(target.path);
    if ((lastSeen(space, context.conversation.id, target.path) ?? hash) !== hash) return outOfDate(target.path);
    // A byte order mark stays in front, whether or not the model copied it.
    const mark = whole.startsWith("\uFEFF") ? "\uFEFF" : "";
    const text = whole.slice(mark.length);
    // Files with Windows line ends are matched and saved as they are.
    const windows = text.includes("\r\n");
    const adapt = (value: string) => { const bare = mark && value.startsWith(mark) ? value.slice(mark.length) : value; return windows ? bare.replace(/\r?\n/g, "\r\n") : bare; };
    let wanted = adapt(old_text);
    let next = adapt(new_text);
    const times = (passage: string) => (passage ? text.split(passage).length - 1 : 0);
    let count = times(wanted);
    if (count === 0) {
      // The commonest slip is copying the line numbers that `read` adds.
      const bare = (value: string) => value.split("\n").map((line) => line.replace(/^\s*\d+\t/, "")).join("\n");
      if (old_text.split("\n").every((line) => /^\s*\d+\t/.test(line) || line === "")) { wanted = adapt(bare(old_text)); next = adapt(bare(new_text)); count = times(wanted); }
    }
    if (count === 0) return { ok: false, text: `old_text was not found in ${target.path}. The nearest passage is:\n${nearestPassage(text, old_text)}\nCopy the text exactly, without the line numbers.`, summary: `no match in ${target.path}`, detail: { path: target.path, noMatch: true } };
    if (count > 1 && !all) return { ok: false, text: `old_text appears ${count} times in ${target.path}. Include more of the lines around it.`, summary: `${count} matches in ${target.path}`, detail: { path: target.path, noMatch: true } };
    if (wanted === next) return { ok: false, text: "old_text and new_text are the same, so there is nothing to change.", summary: "no change" };
    const after = mark + text.replaceAll(wanted, () => next);
    const refusal = await permit(space, context, [{ kind: "change-file", path: target.path }], { tool: "edit", title: `Change ${target.path}?`, subject: unifiedDiff(short(target.path), whole, after), subjectKind: "diff" });
    if (refusal) return refusal;
    return save(workspaces, space, workspace, context, target.path, whole, after);
  },
});

export const writeTool = (spaces: UserSpaces, workspaces: Workspaces) => defineTool({
  name: "write",
  description: "Create a file or replace all of one (content), delete one (delete), or move one (move_to). Give exactly one of the three. content must be the complete text.",
  kinds: ["agent"],
  parameters: z.object({ path: z.string().min(1), content: z.string().optional(), delete: z.literal(true).optional(), move_to: z.string().min(1).optional() }),
  run: async ({ path, content, delete: gone, move_to }, context) => {
    if ([content, gone, move_to].filter((given) => given !== undefined).length !== 1) return { ok: false, text: "Give content, delete or move_to.", summary: "nothing was changed" };
    const space = spaces.get(context.userId);
    const workspace = workspaces.for(space, context.conversation);
    if (move_to !== undefined) return moveFile(workspaces, space, workspace, context, path, move_to);
    if (content === undefined) return removeFile(workspaces, space, workspace, context, path);
    const target = changeable(workspace, path);
    const now = async () => ((await workspace.exists(target.path)) ? await workspace.readText(target.path) : undefined);
    const asked = await now();
    await takeTurn(space, workspace, context, target.path);
    const file = await now();
    if (file && !file.utf8) return notUtf8(target.path);
    // The content was made without knowing what others wrote here during the wait, and would replace all of it.
    if (file && file.hash !== asked?.hash) return outOfDate(target.path);
    const seen = lastSeen(space, context.conversation.id, target.path);
    if (file && seen !== undefined && seen !== file.hash) return outOfDate(target.path);
    const before = file?.text;
    if (file && before === content) return { text: `${target.path} already holds exactly that.`, summary: "no change", detail: { path: target.path, hash: file.hash } };
    const refusal = await permit(space, context, [{ kind: "change-file", path: target.path }], { ...(file ? { tool: "edit", title: `Change ${target.path}?` } : { tool: "write", title: `Create ${target.path}?` }), subject: unifiedDiff(short(target.path), before ?? "", content), subjectKind: "diff" });
    if (refusal) return refusal;
    const output = await save(workspaces, space, workspace, context, target.path, before, content);
    const { created } = (output.detail ?? {}) as { created?: boolean };
    if (!created || !target.path.startsWith("/workspace/")) return output;
    return { ...output, detail: { ...(output.detail as object), made: [spaces.made.note(space, context.conversation.id, target.path).id] } };
  },
});
