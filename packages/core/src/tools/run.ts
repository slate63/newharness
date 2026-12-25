import type { CommandStatus } from "@newharness/protocol";
import { z } from "zod";
import { writableFiles } from "../helpers/kinds.ts";
import { askToLeave, cardLine, consentsOf } from "../permissions/leaving.ts";
import { asLook, looksOnly } from "../permissions/looks-only.ts";
import { decide, destructiveReason, ruleAllows, ruleFor } from "../permissions/permissions.ts";
import { privateMaterial } from "../permissions/private-material.ts";
import { ApprovalRules } from "../permissions/rules.ts";
import { hostsClosed } from "../conversation/closed-hosts.ts";
import type { StoredConversation } from "../conversation/store.ts";
import { modelName } from "../files/made.ts";
import { heldOf } from "../folders/held.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { rulesPlace } from "../workspace/copies.ts";
import { cannotRun, placeOf } from "../workspace/engines/engine.ts";
import { enginesOf } from "../workspace/engines/engines.ts";
import { words } from "../workspace/engines/runner-copy.ts";
import type { Workspace } from "../workspace/workspace.ts";
import type { Workspaces } from "../workspace/registry.ts";
import { type Answer, defineTool, notAllowed, notAllowedLine, type Tool, type ToolContext, type ToolOutput } from "./tool.ts";

/** What is told when a command took too long, which depends on where it ran. */
const tooLong = (engine: CommandStatus["engine"]) => (engine === "built-in" ? "[Stopped after 300 seconds.]" : "[Stopped after 120 seconds. Use background for long commands.]");

/** Whether a command of agent work does nothing but look. That of a helper with limits on its files is never taken for one, and git only where its config is known. */
function onlyLooks(command: string, context: ToolContext, spaces: UserSpaces, engine: CommandStatus["engine"], services?: () => Services): boolean {
  const { conversation, userId } = context;
  if (conversation.kind !== "agent" || !conversation.workspaceId || writableFiles(conversation)) return false;
  if (looksOnly(command, { git: false })) return true;
  // The built-in shell has a git of its own, which starts no programs. For the others the config is read, so only when it matters.
  return looksOnly(command, { git: true }) && (engine === "built-in" || services?.().workspaceManager.hasOwnConfig(spaces.get(userId), conversation.workspaceId) === true);
}

const titleOf = (destructive: string | undefined) => (destructive ? `Allow a command that could destroy work (${destructive})?` : "Allow this command?");
const noOtherWay = " Do not try it another way; ask what they would like instead.";
/** Asks when a command could carry something of the person's own to a host. `asked`: they said yes to this command. */
async function askToSend(command: string, context: ToolContext, space: UserSpace, allowHost?: AllowHost, services?: () => Services): Promise<{ asked: boolean; refusal?: string }> {
  const { id } = context.conversation;
  if (!allowHost || !services) return { asked: false };
  let agreed: string[] | undefined;
  for (;;) {
    const hosts = allowHost.hosts(space, space.conversation(id)).toSorted();
    // While a card waits, another host can be allowed. The yes was not for that one.
    if (hosts.every((host) => agreed?.includes(host))) break;
    const consent = `leaving:commands:${hosts.join(",")}`;
    // That commands work in the workspace is what its hosts were allowed for.
    const names = privateMaterial(services(), space, id).filter((name) => !name.startsWith("workspace ")).map((name) => cardLine(name));
    if (!names.length || consentsOf(space, id).includes(consent)) break;
    const more = names.length > 3 ? ` and ${names.length - 3} more` : "";
    const destructive = destructiveReason(command);
    const said = await askToLeave(space, id, {
      ok: false, consent,
      ask: {
        kind: "permission", tool: "run", title: titleOf(destructive), subject: command, subjectKind: "command", reason: `This conversation holds ${names.slice(0, 3).join(", ")}${more}, and commands here may reach ${hosts.join(", ")}.`,
        rule: null, destructive: destructive !== undefined, remember: "Do not ask again in this conversation",
      },
    }, context);
    if (!said.ok) return { asked: true, refusal: said.absent ? said.text : `${said.text}${noOtherWay}` };
    agreed = hosts;
  }
  return { asked: agreed !== undefined };
}

const planned = "Plan mode is on: commands are not run. Finish the plan and ask the user to approve it.";
async function permit(command: string, looks: boolean, reason: string, engine: CommandStatus["engine"], context: ToolContext, spaces: UserSpaces, allowHost?: AllowHost, services?: () => Services): Promise<string | undefined> {
  const space = spaces.get(context.userId);
  const { conversation } = context;
  const refused = (answer: Answer) => (answer.absent ? notAllowed(answer, "") : `${notAllowed(answer, "The user did not allow this command.")}${noOtherWay}`);
  if (conversation.kind === "chat") {
    // One consent per conversation covers a chat's own folder.
    if (space.conversation(conversation.id).consents.includes("run")) return undefined;
    const answer = await context.ask({ kind: "permission", tool: "run", title: "Let the assistant run commands in this chat?", subject: command, subjectKind: "command", reason: reason || `Commands run in this chat's private folder, ${engine === "built-in" ? "in the built-in shell, without network access." : "inside a sandbox without network access."}`, rule: null, destructive: false });
    if (answer.kind !== "permission" || !answer.allow) return refused(answer);
    space.storeFor(conversation.id).update(conversation.id, { consents: [...space.conversation(conversation.id).consents, "run"] });
    return undefined;
  }
  const verdictNow = () => decide({ kind: "command", command, looks }, space.conversation(conversation.id).mode);
  if (verdictNow() === "block") return planned;
  if (!looks) {
    const { asked, refusal } = await askToSend(command, context, space, allowHost, services);
    if (refusal) return refusal;
    // One card for a command, unless plan mode was switched on while it waited.
    if (asked) return verdictNow() === "block" ? planned : undefined;
  }
  if (verdictNow() === "allow") return undefined;
  const rules = new ApprovalRules(space.db);
  // A copy has the rules of the workspace it was made of, and a rule made in it is one of those.
  const rulesOf = rulesPlace({ spaces }, space, conversation.workspaceId);
  if (ruleAllows(rules.for(rulesOf), command)) return undefined;
  const destructive = destructiveReason(command);
  const rule = ruleFor(command);
  const answer = await context.ask({ kind: "permission", tool: "run", title: titleOf(destructive), subject: command, subjectKind: "command", reason, rule, destructive: destructive !== undefined });
  if (answer.kind !== "permission" || !answer.allow) return refused(answer);
  if (answer.always && rule) rules.add(rulesOf, rule);
  return undefined;
}

export type AllowHost = {
  listed: (userId: string, host: string) => boolean; allow: (userId: string, workspaceId: string, host: string) => Promise<void>;
  /** Hosts that commands of this conversation can reach now. Empty for a chat, without a list of hosts, where commands have no network, and for work whose hosts are closed. */
  hosts: (space: UserSpace, conversation: StoredConversation) => string[];
};
/** A command was refused a host. If the administrator lists it, the person may allow it for this workspace. */
async function offerHosts(hosts: string[], context: ToolContext, spaces: UserSpaces, allowHost: AllowHost | undefined): Promise<string> {
  const { conversation, userId } = context;
  const notes: string[] = [];
  const space = spaces.get(userId);
  const closed = hosts.length > 0 && hostsClosed(space, space.conversation(conversation.id));
  for (const host of hosts.slice(0, 3)) {
    if (closed) { notes.push(`[No network access to ${host}: the commands of this work reach no host.]`); continue; }
    if (!allowHost || !conversation.workspaceId || !allowHost.listed(userId, host)) { notes.push(`[No network access to ${host}: the administrator does not list it.]`); continue; }
    if (decide({ kind: "new-host", host }, space.conversation(conversation.id).mode) === "block") continue;
    const answer = await context.ask({ kind: "permission", tool: "network", title: `Allow commands in this workspace to reach ${host}?`, subject: host, subjectKind: "text", reason: "A command tried to connect to it.", rule: null, destructive: false });
    if (answer.kind === "permission" && answer.allow) { await allowHost.allow(userId, conversation.workspaceId, host); notes.push(`[The user now allows ${host}. Run the command again.]`); } else notes.push(answer.absent ? `[No network access to ${host}. ${notAllowed(answer, "")}]` : `[The user did not allow network access to ${host}.]`);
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

/** Where a step ran, for the interface. */
const ranAt = ({ engine, device }: CommandStatus) => ({ engine, ...(device ? { on: device.name } : {}) });
const isAway = ({ engine, device }: CommandStatus): boolean => engine === "runner" && device?.online === false;
/** How often a waiting command looks whether its computer is back. */
const looksAgain = 2000;
/** Waits while the computer for the commands is away. Gives what the model is told when the person does not want to wait. */
async function connected(command: string, { conversation, userId, ask, signal }: ToolContext, workspace: Workspace, spaces: UserSpaces): Promise<string | undefined> {
  const space = spaces.get(userId);
  for (;;) {
    const { commands } = workspace;
    const { device } = commands;
    // In plan mode it is refused anyway, so nobody waits for that.
    if (!device || !isAway(commands) || space.conversation(conversation.id).mode === "plan") return undefined;
    const here = enginesOf({ spaces }).here(space, conversation).engine;
    const changed = new AbortController();
    const look = setInterval(() => {
      // The way to the computer can end while this looks, and then the next round says so.
      try { if (isAway(workspace.commands) && placeOf(workspace.commands) === placeOf(commands)) return; } catch { /* It is asked again below. */ }
      changed.abort();
    }, looksAgain);
    try {
      const answer = await ask({ kind: "device", title: `${device.name} is not connected.`, device: { id: device.id, name: device.name }, command, here: here === "sandbox" || here === "built-in" ? here : null }, changed.signal);
      if (answer.kind !== "device" || !answer.here) return words.away(device.name);
    } catch (error) {
      if (signal.aborted || !changed.signal.aborted) throw error;
    } finally { clearInterval(look); }
  }
}

/** A command in a folder on a computer of the person. That computer asks them and says which hosts it may reach, so there is no card here. It never runs on the server instead. */
async function runThere(command: string, background: boolean, context: ToolContext, workspace: Workspace, spaces: UserSpaces): Promise<ToolOutput> {
  const space = spaces.get(context.userId);
  const isPlan = () => space.conversation(context.conversation.id).mode === "plan";
  if (!isPlan()) await heldOf({ spaces })?.connected(space, context.conversation.id, command, context.ask, context.signal);
  const at = workspace.commands;
  if (isPlan()) return { ok: false, text: planned, summary: notAllowedLine(planned), detail: { command, ...ranAt(at), notAllowed: true } };
  if (at.engine === "none") throw cannotRun(at);
  if (background && !at.background) return { ok: false, text: "Background commands do not run here. Run it without background.", summary: "no background commands here", detail: ranAt(at) };
  const short = command.replace(/\s+/g, " ").slice(0, 100);
  if (background) {
    const started = await workspace.runInBackground(command);
    return { text: `Started in the background as ${started.handle}. Its output goes to ${started.outputPath}; read that file to check on it.`, summary: `started ${started.handle}: ${short}`, detail: { command, ...ranAt(at), ...started } };
  }
  const result = await workspace.run(command, { signal: context.signal, onOutput: context.stream });
  if (result.stopped) throw new Error("Stopped.");
  const status = result.timedOut ? tooLong(at.engine) : result.exitCode === 0 ? "" : `[Exit code ${result.exitCode}]`;
  return {
    ok: result.exitCode === 0 && !result.timedOut, text: [result.output.trimEnd(), status].filter(Boolean).join("\n") || "(No output. Exit code 0.)",
    summary: `ran ${short} (${result.timedOut ? "timed out" : `exit ${result.exitCode}`})`, detail: { command, ...ranAt(at), exitCode: result.exitCode, ...(result.timedOut ? { timedOut: true } : {}) },
  };
}

const description = "Run a bash command in /workspace. Python 3, Node, git and common tools are there. There is no network unless the user allowed a host. Set background for servers and long jobs, then read its output file. Pass a handle to stop a background command.";
const inTheShell = "Run a command in /workspace. This is a small bash, not Linux: text and file commands, sqlite3, git (status, diff, log, show, add, commit, branch, switch, restore), and python3 with numpy, pandas, matplotlib, openpyxl, python-docx, python-pptx, pypdf, reportlab, xlsxwriter, lxml and Pillow. No npm, node, compiler, server, network or installing. For longer work write Python. Save charts as files.";
const why = z.string().optional().describe("Why, in a few words, for the user");
const parameters = z.object({
  command: z.string().optional(), reason: why, background: z.boolean().optional(), handle: z.string().optional().describe("A background command to stop"),
});
const parametersInTheShell = z.object({ command: z.string(), reason: why });
const noBackground = "Background commands do not run here. Run it without background; it may take 300 seconds.";
/** Made once for the server; `services` is asked only when a command runs. The function it gives makes the tool for one place. */
export const runTool = (spaces: UserSpaces, workspaces: Workspaces, allowHost?: AllowHost, services?: () => Services) => (place: CommandStatus): Tool => defineTool({
  name: "run",
  description: place.engine === "built-in" ? inTheShell : description,
  // What commands make in agent work is seen in the changes of the workspace.
  describe: ({ kind }) => `${place.engine === "built-in" ? inTheShell : description}${kind === "chat" ? " Files you make in /workspace are shown to the user with a download button. Name them in your reply." : ""}`,
  kinds: ["chat", "agent"],
  parameters: place.engine === "built-in" ? parametersInTheShell : parameters,
  // A conversation that began in one place may go on in another, whose definition holds less.
  accepts: parameters,
  run: async ({ command, reason, background, handle }, context) => {
    const workspace = workspaces.for(spaces.get(context.userId), context.conversation);
    // Definitions from before the commands moved here still have both.
    if (place.engine === "built-in" && (background || handle)) return { ok: false, text: noBackground, summary: "no background commands here", detail: { engine: place.engine } };
    if (handle) {
      const stopped = await workspace.stopBackground(handle);
      return { text: stopped ? `Stopped ${handle}.` : `${handle} is not running.`, summary: `stop ${handle}` };
    }
    if (!command?.trim()) return { ok: false, text: "Give a command to run.", summary: "no command" };
    if (workspace.asksItself) return runThere(command, background === true, context, workspace, spaces);
    let looks: boolean;
    let at: CommandStatus;
    // What was allowed was allowed for one place, so when the person moves the commands meanwhile everything is asked again.
    for (;;) {
      const missing = await connected(command, context, workspace, spaces);
      at = workspace.commands;
      if (missing) return { ok: false, text: missing, summary: "the computer is not connected", detail: { command, ...ranAt(at) } };
      if (at.engine === "none") throw cannotRun(at);
      if (at.engine === "built-in" && background) return { ok: false, text: noBackground, summary: "no background commands here", detail: ranAt(at) };
      // What runs in the background goes on when nobody waits for it, so it is no look.
      looks = !background && onlyLooks(command, context, spaces, at.engine, services);
      const refusal = await permit(command, looks, reason ?? "", at.engine, context, spaces, allowHost, services);
      if (refusal) return { ok: false, text: refusal, summary: notAllowedLine(refusal), detail: { command, ...ranAt(at), notAllowed: true } };
      const now = workspace.commands;
      if (placeOf(now) === placeOf(at) && !isAway(now)) break;
    }
    const short = command.replace(/\s+/g, " ").slice(0, 100);
    if (background) {
      const started = await workspace.runInBackground(command);
      return { text: `Started in the background as ${started.handle}. Its output goes to ${started.outputPath}; read that file to check on it.`, summary: `started ${started.handle}: ${short}`, detail: { command, ...ranAt(at), ...started } };
    }
    const { command: line, environment } = looks && at.engine !== "built-in" ? asLook(command) : { command, environment: {} };
    const result = await workspace.run(line, { signal: context.signal, onOutput: context.stream, environment });
    if (result.stopped) throw new Error("Stopped.");
    const network = await offerHosts(workspace.refusedHosts(), context, spaces, allowHost);
    const made = await madeBy(context, spaces, services);
    const status = result.timedOut ? tooLong(at.engine) : result.exitCode === 0 ? "" : `[Exit code ${result.exitCode}]`;
    return {
      ok: result.exitCode === 0 && !result.timedOut, text: [[result.output.trimEnd(), status, network].filter(Boolean).join("\n") || "(No output. Exit code 0.)", made.text].filter(Boolean).join("\n"),
      summary: `ran ${short} (${result.timedOut ? "timed out" : `exit ${result.exitCode}`})`, detail: { command, ...ranAt(at), exitCode: result.exitCode, ...(result.timedOut ? { timedOut: true } : {}), ...(made.ids.length ? { made: made.ids } : {}) },
    };
  },
});
