import type { CommandStatus } from "@newharness/protocol";
import { z } from "zod";
import { decide, destructiveReason, ruleAllows, ruleFor } from "../permissions/permissions.ts";
import { ApprovalRules } from "../permissions/rules.ts";
import type { StoredConversation } from "../conversation/store.ts";
import { modelName } from "../files/made.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { cannotRun } from "../workspace/engines/engine.ts";
import type { Workspaces } from "../workspace/registry.ts";
import { defineTool, type Tool, type ToolContext } from "./tool.ts";

const foregroundLimit = 120_000;

async function permit(command: string, reason: string, context: ToolContext, spaces: UserSpaces): Promise<string | undefined> {
  const space = spaces.get(context.userId);
  const { conversation } = context;
  const refused = (feedback?: string) => `The user did not allow this command.${feedback ? ` They said: ${feedback}` : ""} Do not try it another way; ask what they would like instead.`;
  if (conversation.kind === "chat") {
    // One consent per conversation covers a chat's own folder.
    if (space.conversation(conversation.id).consents.includes("run")) return undefined;
    const answer = await context.ask({ kind: "permission", tool: "run", title: "Let the assistant run commands in this chat?", subject: command, subjectKind: "command", reason: reason || "Commands run in this chat's private folder, inside a sandbox without network access.", rule: null, destructive: false });
    if (answer.kind !== "permission" || !answer.allow) return refused(answer.kind === "permission" ? answer.feedback : undefined);
    space.storeFor(conversation.id).update(conversation.id, { consents: [...space.conversation(conversation.id).consents, "run"] });
    return undefined;
  }
  const { mode } = space.conversation(conversation.id);
  const verdict = decide({ kind: "command", command }, mode);
  if (verdict === "allow") return undefined;
  if (verdict === "block") return "Plan mode is on: commands are not run. Finish the plan and ask the user to approve it.";
  const rules = new ApprovalRules(space.db);
  if (ruleAllows(rules.for(conversation.workspaceId), command)) return undefined;
  const destructive = destructiveReason(command);
  const rule = ruleFor(command);
  const answer = await context.ask({ kind: "permission", tool: "run", title: destructive ? `Allow a command that could destroy work (${destructive})?` : "Allow this command?", subject: command, subjectKind: "command", reason, rule, destructive: destructive !== undefined });
  if (answer.kind !== "permission" || !answer.allow) return refused(answer.kind === "permission" ? answer.feedback : undefined);
  if (answer.always && rule) rules.add(conversation.workspaceId, rule);
  return undefined;
}

export type AllowHost = {
  listed: (userId: string, host: string) => boolean; allow: (userId: string, workspaceId: string, host: string) => Promise<void>;
  /** Hosts that commands of this conversation can reach now. Empty for a chat, without a list of hosts, and where commands have no network. */
  hosts: (space: UserSpace, conversation: StoredConversation) => string[];
};
/** A command was refused a host. If the administrator lists it, the person may allow it for this workspace. */
async function offerHosts(hosts: string[], context: ToolContext, spaces: UserSpaces, allowHost: AllowHost | undefined): Promise<string> {
  const { conversation, userId } = context;
  const notes: string[] = [];
  for (const host of hosts.slice(0, 3)) {
    if (!allowHost || !conversation.workspaceId || !allowHost.listed(userId, host)) { notes.push(`[No network access to ${host}: the administrator does not list it.]`); continue; }
    if (decide({ kind: "new-host", host }, spaces.get(userId).conversation(conversation.id).mode) === "block") continue;
    const answer = await context.ask({ kind: "permission", tool: "network", title: `Allow commands in this workspace to reach ${host}?`, subject: host, subjectKind: "text", reason: "A command tried to connect to it.", rule: null, destructive: false });
    if (answer.kind === "permission" && answer.allow) { await allowHost.allow(userId, conversation.workspaceId, host); notes.push(`[The user now allows ${host}. Run the command again.]`); } else notes.push(`[The user did not allow network access to ${host}.]`);
  }
  return notes.join("\n");
}

/** So many of a step's files are named to the model, and so many to the interface. */
const mostNamed = 5;
const mostShown = 20;
/** What a command made in a chat's folder. It has run, so its result counts even when nobody can look at its files. */
async function madeBy({ userId, conversation }: ToolContext, spaces: UserSpaces, services?: () => Services): Promise<{ text: string; ids: string[] }> {
  try {
    const files = await spaces.made.look(spaces.get(userId), conversation.id);
    const names = files.slice(0, mostNamed).map((file) => modelName(file.name)).join(", ");
    const more = files.length > mostNamed ? ` and ${files.length - mostNamed} more` : "";
    return { text: files.length ? `[The user can now see and download: ${names}${more}]` : "", ids: files.slice(0, mostShown).map((file) => file.id) };
  } catch (error) {
    // Without the message, which can hold the name of a file.
    services?.().config.log(`The files that a command made could not be looked at: ${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`);
    return { text: "", ids: [] };
  }
}

const description = "Run a bash command in /workspace. Python 3, Node, git and common tools are there. There is no network unless the user allowed a host. Set background for servers and long jobs, then read its output file. Pass a handle to stop a background command.";
const parameters = z.object({
  command: z.string().optional(), reason: z.string().optional().describe("Why, in a few words, for the user"), background: z.boolean().optional(), handle: z.string().optional().describe("A background command to stop"),
});
/** Made once for the server; `services` is asked only when a command runs. The function it gives makes the tool for one place. */
export const runTool = (spaces: UserSpaces, workspaces: Workspaces, allowHost?: AllowHost, services?: () => Services) => (place: CommandStatus): Tool => defineTool({
  name: "run",
  description,
  // What commands make in agent work is seen in the changes of the workspace.
  describe: ({ kind }) => (kind === "chat" ? `${description} Files you make in /workspace are shown to the user with a download button. Name them in your reply.` : description),
  kinds: ["chat", "agent"],
  parameters,
  // A conversation that began in one place may go on in another, whose definition holds less.
  accepts: parameters,
  run: async ({ command, reason, background, handle }, context) => {
    const workspace = workspaces.for(spaces.get(context.userId), context.conversation);
    if (handle) {
      const stopped = await workspace.stopBackground(handle);
      return { text: stopped ? `Stopped ${handle}.` : `${handle} is not running.`, summary: `stop ${handle}` };
    }
    if (!command?.trim()) return { ok: false, text: "Give a command to run.", summary: "no command" };
    if (place.engine === "none") throw cannotRun(place);
    const refusal = await permit(command, reason ?? "", context, spaces);
    if (refusal) return { ok: false, text: refusal, summary: "not allowed by the user", detail: { command, notAllowed: true } };
    const short = command.replace(/\s+/g, " ").slice(0, 100);
    if (background) {
      const started = await workspace.runInBackground(command);
      return { text: `Started in the background as ${started.handle}. Its output goes to ${started.outputPath}; read that file to check on it.`, summary: `started ${started.handle}: ${short}`, detail: { command, ...started } };
    }
    const result = await workspace.run(command, { timeoutMs: foregroundLimit, signal: context.signal, onOutput: context.stream });
    if (result.stopped) throw new Error("Stopped.");
    const network = await offerHosts(workspace.refusedHosts(), context, spaces, allowHost);
    const made = await madeBy(context, spaces, services);
    const status = result.timedOut ? `[Stopped after ${foregroundLimit / 1000} seconds. Use background for long commands.]` : result.exitCode === 0 ? "" : `[Exit code ${result.exitCode}]`;
    return {
      ok: result.exitCode === 0 && !result.timedOut, text: [[result.output.trimEnd(), status, network].filter(Boolean).join("\n") || "(No output. Exit code 0.)", made.text].filter(Boolean).join("\n"),
      summary: `ran ${short} (${result.timedOut ? "timed out" : `exit ${result.exitCode}`})`, detail: { command, exitCode: result.exitCode, ...(result.timedOut ? { timedOut: true } : {}), ...(made.ids.length ? { made: made.ids } : {}) },
    };
  },
});
