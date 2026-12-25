import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { enginesOf } from "../workspace/engines/engines.ts";
import { LocalWorkspace } from "../workspace/local.ts";
import type { Workspace } from "../workspace/workspace.ts";
import type { HookAnswer } from "./format.ts";
import type { HeldHook } from "./store.ts";
import { answerOf, type Happened, inputOf } from "./told.ts";

const mostRead = 64 * 1024;
export const noPlace = "Needs the command sandbox, which this server does not have.";

/**
 * Runs a command where the workspace runs all others, without any host. What happened is its standard input. The files for it lie in `/tmp`, where
 * the model's commands write too, so they are made and read by the workspace's own functions, which follow no link, under a name nobody can guess.
 */
export async function runCommand(workspace: Workspace, hook: HeldHook, happened: Happened, options: { signal: AbortSignal; timeoutMs: number }): Promise<HookAnswer & { output: string; late?: true }> {
  if (hook.action.kind !== "command") throw new Error("Not a command.");
  if (workspace.commands.engine === "none") return { failed: noPlace, output: "" };
  const file = `/tmp/hooks/${randomBytes(16).toString("hex")}`;
  const [told, wrong] = [`${file}.json`, `${file}.err`];
  try {
    await workspace.writeText(told, JSON.stringify(inputOf(hook, happened, false)), { base: null });
    const { exitCode, output, timedOut } = await workspace.run(`{ ${hook.action.command}\n} < ${told} 2> ${wrong}`, { ...options, network: false });
    if (timedOut) return { late: true, output: "" };
    const errors = (await workspace.readEnd(wrong, mostRead).catch(() => undefined))?.bytes.toString("utf8") ?? "";
    return { ...answerOf(hook, exitCode ?? 1, output.slice(0, mostRead), errors), output: [output, errors].filter((text) => text.trim()).join("\n").slice(0, mostRead) };
  } finally {
    for (const path of [told, wrong]) await workspace.remove(path).catch(() => { /* It was never made. */ });
  }
}

/** A workspace without a conversation, with a `/tmp` of its own that is gone afterwards. */
export async function inWorkspace<T>(s: Services, space: UserSpace, workspaceId: string, work: (workspace: Workspace) => Promise<T>): Promise<T> {
  // Fails for one that is not this person's.
  s.workspaceManager.name(space, workspaceId);
  if (!s.workspaceManager.trusted(space, workspaceId)) throw new UserError("refused", "Choose a workspace you trust to try this in.");
  mkdirSync(join(space.folder, "tmp"), { recursive: true, mode: 0o700 });
  const temporary = mkdtempSync(join(space.folder, "tmp", "hook-"));
  const workspace = new LocalWorkspace({
    of: { userId: space.id, conversationId: null, workspaceId }, spillFolder: join(temporary, "spill"),
    roots: () => [s.workspaceManager.rootFor(space, workspaceId), { inside: "/tmp", host: temporary, writable: true }, ...s.workspaces.alsoReads(space)],
    commands: { status: () => enginesOf(s).status(space, { kind: "agent", workspaceId }), open: (place) => enginesOf(s).open(space, null, place) },
  });
  try { return await work(workspace); } finally { await workspace.close(); rmSync(temporary, { recursive: true, force: true }); }
}
