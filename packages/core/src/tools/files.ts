import { createTwoFilesPatch } from "diff";
import { parseAllDocuments } from "yaml";
import { z } from "zod";
import { UserError } from "../errors.ts";
import { holderReady, isThere } from "../folders/held.ts";
import { type Action, decide } from "../permissions/permissions.ts";
import { sha256 } from "../storage/ids.ts";
import type { UserSpaces } from "../users/space.ts";
import { FileError } from "../workspace/files.ts";
import type { Workspaces } from "../workspace/registry.ts";
import { FileTooLarge, textIn, type Workspace } from "../workspace/workspace.ts";
import { replaceOnce } from "./replace.ts";
import { type Ask, defineTool, notAllowed, notAllowedLine, type ToolContext, type ToolOutput } from "./tool.ts";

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
  const refused = (text: string): ToolOutput => ({ ok: false, text, summary: notAllowedLine(text), detail: { path: actions[0]?.path, notAllowed: true } });
  if (verdicts.includes("block")) return refused("Plan mode is on: files are not changed. Finish the plan and ask the user to approve it.");
  if (!verdicts.includes("ask")) return undefined;
  const answer = await context.ask({ kind: "permission", reason: "", rule: null, destructive: false, ...card });
  if (answer.kind === "permission" && answer.allow) return undefined;
  return refused(notAllowed(answer, "The user did not allow this change.", " Ask what they would like instead."));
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

/** A quick check that a file still parses. Undefined means fine, or a kind of file that is not checked. */
export async function syntaxProblem(workspace: Workspace, path: string, text: string, signal: AbortSignal): Promise<string | undefined> {
  const extension = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase();
  if (extension === "json") { try { JSON.parse(text); return undefined; } catch (error) { return (error as Error).message; } }
  if (extension === "yaml" || extension === "yml") return [...parseAllDocuments(text, { logLevel: "silent" })].flatMap((document) => document.errors)[0]?.message.split("\n")[0];
  // Its commands do not run where this file lies, or the person there would be asked about one that nobody gave.
  if (workspace.asksItself) return undefined;
  const command = ({
    py: `python3 -c 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1])' "$NH_FILE"`,
    js: 'node --check "$NH_FILE"', mjs: 'node --check "$NH_FILE"', cjs: 'node --check "$NH_FILE"', sh: 'bash -n "$NH_FILE"', bash: 'bash -n "$NH_FILE"',
  } as Record<string, string>)[extension ?? ""];
  if (!command) return undefined;
  if (workspace.commands.engine !== "sandbox") return workspace.parses(path, text, signal);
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
  const { path } = changeable(workspace, wanted);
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
  const [{ path }, { path: to }] = [changeable(workspace, from), changeable(workspace, wanted)];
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

const plannedChange = "Plan mode is on: files are not changed. Finish the plan and ask the user to approve it.";
/**
 * Before a change in a folder on a computer of the person. That computer asks them, so there is no card here, and nothing is kept here for going back.
 * In plan mode nothing is sent to it.
 */
async function beforeHeld(spaces: UserSpaces, workspace: Workspace, context: ToolContext, path: string, doing: string): Promise<ToolOutput | undefined> {
  const isPlan = () => spaces.get(context.userId).conversation(context.conversation.id).mode === "plan";
  const planned = (): ToolOutput => ({ ok: false, text: plannedChange, summary: notAllowedLine(plannedChange), detail: { path, notAllowed: true } });
  if (isPlan()) return planned();
  await holderReady(spaces, context, workspace, path, doing);
  return isPlan() ? planned() : undefined;
}
/** Looks at the text before it is sent, because nothing is put back there. One call writes it, over the text the change was made from and nothing else. */
async function saveHeld(workspace: Workspace, context: ToolContext, path: string, before: string | undefined, after: string): Promise<ToolOutput> {
  const diff = unifiedDiff(short(path), before ?? "", after);
  const problem = await syntaxProblem(workspace, path, after, context.signal);
  // A new YAML file can be a template, which parses only once it is filled in. It is written, and the model is told.
  if (problem && (before === undefined ? /\.json$/i.test(path) : !(await syntaxProblem(workspace, path, before, context.signal)))) {
    return { ok: false, text: `Nothing was changed, because ${path} would not parse:\n${problem}\nCorrect the text and try again.`, summary: `${path} not changed: would not parse`, detail: { path } };
  }
  return unlessChanged(async () => {
    await workspace.writeText(path, after, { base: before === undefined ? null : sha256(before) });
    if (!problem) return changed(path, diff, before === undefined, after);
    return { text: `Saved ${path}, but it does not parse:\n${problem}\nFix it if this was not intended.`, summary: `saved ${path}, does not parse`, detail: { path, diff, created: before === undefined, hash: sha256(after) } };
  }, () => outOfDate(path));
}
/** The hash that a file has now, when it is the one this conversation knows. */
async function heldToGo(space: ReturnType<UserSpaces["get"]>, workspace: Workspace, context: ToolContext, path: string): Promise<string | ToolOutput> {
  const hash = await workspace.hash(path);
  if (hash === null) return { ok: false, text: `${path} does not exist, or is not a single file.`, summary: `no file ${path}`, detail: { path } };
  return (lastSeen(space, context.conversation.id, path) ?? hash) === hash ? hash : outOfDate(path);
}
async function goHeld(spaces: UserSpaces, workspace: Workspace, context: ToolContext, path: string, to: string | undefined): Promise<ToolOutput> {
  const refusal = await beforeHeld(spaces, workspace, context, path, to === undefined ? `delete ${path}` : `move ${path} to ${to}`);
  if (refusal) return refusal;
  const base = await heldToGo(spaces.get(context.userId), workspace, context, path);
  if (typeof base !== "string") return base;
  return unlessChanged(async () => {
    if (to === undefined) {
      await workspace.remove(path, { base });
      return { text: `Deleted ${short(path)}.`, summary: `deleted ${path}`, detail: { path, removed: true } };
    }
    await workspace.move(path, to, { base });
    return { text: `Moved ${short(path)} to ${short(to)}.`, summary: `moved ${path} to ${to}`, detail: { path, movedTo: to, hash: base } };
  }, () => outOfDate(path));
}

export const searchTool = (spaces: UserSpaces, workspaces: Workspaces) => defineTool({
  name: "search",
  description: "Find files by name (mode names, a glob like *.ts or part of a name) or lines by a regular expression (mode content). Skips ignored files.",
  kinds: ["agent"],
  parameters: z.object({ mode: z.enum(["names", "content"]), pattern: z.string().min(1), path: z.string().optional().describe("Folder to search, default the whole workspace") }),
  run: async ({ mode, pattern, path }, context) => {
    const { userId, conversation, signal } = context;
    const workspace = workspaces.for(spaces.get(userId), conversation);
    await holderReady(spaces, context, workspace, path === undefined ? workspace.folder : workspace.resolve(path).path, `search for ${pattern}`);
    const { hits, more, note } = await workspace.search(mode, pattern, path, 50, signal);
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
    const isHeld = isThere(workspace, target.path);
    const planned = isHeld ? await beforeHeld(spaces, workspace, context, target.path, `change ${target.path}`) : undefined;
    if (planned) return planned;
    await takeTurn(space, workspace, context, target.path);
    const { text: whole, hash, utf8 } = await workspace.readText(target.path);
    if (!utf8) return notUtf8(target.path);
    if ((lastSeen(space, context.conversation.id, target.path) ?? hash) !== hash) return outOfDate(target.path);
    // A byte order mark stays in front, whether or not the model copied it.
    const mark = whole.startsWith("\uFEFF") ? "\uFEFF" : "";
    const text = whole.slice(mark.length);
    const bare = (value: string) => (mark && value.startsWith(mark) ? value.slice(mark.length) : value);
    const replaced = replaceOnce(text, bare(old_text), bare(new_text), { name: target.path, all });
    if ("problem" in replaced) return { ok: false, text: replaced.problem, summary: replaced.summary, ...(replaced.matches === undefined ? {} : { detail: { path: target.path, noMatch: true } }) };
    const after = mark + replaced.after;
    if (isHeld) return saveHeld(workspace, context, target.path, whole, after);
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
    if (gone || move_to !== undefined) {
      const { path: from } = changeable(workspace, path);
      const to = move_to === undefined ? undefined : changeable(workspace, move_to).path;
      if (isThere(workspace, from) || (to !== undefined && isThere(workspace, to))) return goHeld(spaces, workspace, context, from, to);
    }
    if (move_to !== undefined) return moveFile(workspaces, space, workspace, context, path, move_to);
    if (content === undefined) return removeFile(workspaces, space, workspace, context, path);
    const target = changeable(workspace, path);
    const isHeld = isThere(workspace, target.path);
    const planned = isHeld ? await beforeHeld(spaces, workspace, context, target.path, `write ${target.path}`) : undefined;
    if (planned) return planned;
    const now = async () => {
      if (!isHeld) return (await workspace.exists(target.path)) ? workspace.readText(target.path) : undefined;
      // Asked once: a second question could be another card for the person there.
      try { return await workspace.readText(target.path); } catch (error) { if (error instanceof UserError && error.code === "not-found") return undefined; throw error; }
    };
    const asked = isHeld ? undefined : await now();
    await takeTurn(space, workspace, context, target.path);
    const file = await now();
    if (file && !file.utf8) return notUtf8(target.path);
    // The content was made without knowing what others wrote here during the wait, and would replace all of it.
    if (file && !isHeld && file.hash !== asked?.hash) return outOfDate(target.path);
    const seen = lastSeen(space, context.conversation.id, target.path);
    if (file && seen !== undefined && seen !== file.hash) return outOfDate(target.path);
    const before = file?.text;
    if (file && before === content) return { text: `${target.path} already holds exactly that.`, summary: "no change", detail: { path: target.path, hash: file.hash } };
    if (isHeld) return saveHeld(workspace, context, target.path, before, content);
    const refusal = await permit(space, context, [{ kind: "change-file", path: target.path }], { ...(file ? { tool: "edit", title: `Change ${target.path}?` } : { tool: "write", title: `Create ${target.path}?` }), subject: unifiedDiff(short(target.path), before ?? "", content), subjectKind: "diff" });
    if (refusal) return refusal;
    const output = await save(workspaces, space, workspace, context, target.path, before, content);
    const { created } = (output.detail ?? {}) as { created?: boolean };
    if (!created || !target.path.startsWith("/workspace/")) return output;
    return { ...output, detail: { ...(output.detail as object), made: [spaces.made.note(space, context.conversation.id, target.path).id] } };
  },
});
