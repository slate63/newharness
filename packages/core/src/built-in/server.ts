import { type CallToolResult, InMemoryTransport, Server, type Transport } from "@modelcontextprotocol/server";
import { methods, type Params, type PendingRequest, type Result, type StartDraft, type ToolSetting } from "@newharness/protocol";
import { z } from "zod";
import { addressOf } from "../address/address.ts";
import { hostsClosed } from "../conversation/closed-hosts.ts";
import { holdsOutsideText } from "../conversation/outside-text.ts";
import { holdsWebText } from "../conversation/web-text.ts";
import type { StoredConversation } from "../conversation/store.ts";
import { UserError } from "../errors.ts";
import { createDispatch, type Dispatch } from "../server/dispatch.ts";
import type { AskedBy, Caller, Handler, Handlers, Services } from "../server/services.ts";
import { newId } from "../storage/ids.ts";
import { rememberOutsideText, rememberWebText } from "../storage/settings.ts";
import { type Answer, type Ask, notAllowed } from "../tools/tool.ts";
import { changeTools } from "./change-tools.ts";
import { readTools } from "./read-tools.ts";
import { type BuiltInTool, type ChangeCall, changeMethods, type ChangeTool, type Desk, ForeignError, type Plan, readMethods } from "./tool.ts";
import { hideSecrets, holdsSecret, quoted, secretProblem, splitLine, visible } from "./words.ts";

export const builtInId = "newharness";
export const builtInName = "NewHarness";
/** Nobody else's MCP server may go by this name, or one that reads like it. */
export const isBuiltInName = (name: string): boolean => name.toLowerCase().replace(/[^a-z0-9]/g, "").startsWith(builtInId);

/** One call the assistant makes. It is kept here and only its key travels, so nothing the model writes can stand in for it. */
type Talk = { userId: string; conversation: StoredConversation; ask: (request: Ask) => Promise<Answer>; signal: AbortSignal };
const callKey = "newharness/call";
const outcomeKey = "newharness/outcome";
/** How a call ended, beside its text: for the interface, and to know what a conversation has taken in. */
export type Outcome = { invalid?: true; notAllowed?: true; foreign?: true };
export const outcomeOf = (result: CallToolResult): Outcome => (result._meta?.[outcomeKey] ?? {}) as Outcome;

const tools: ReadonlyMap<string, BuiltInTool> = new Map([...readTools, ...changeTools].map((tool) => [tool.name, tool]));
const answer = (text: string, outcome: Outcome = {}, isError = false): CallToolResult => ({ content: [{ type: "text", text: hideSecrets(text) }], isError, _meta: { [outcomeKey]: outcome } });
const refuse = (text: string, outcome: Outcome = {}) => answer(text, outcome, true);

/** A list written as text: in JSON, with commas, or, for a program's arguments, as a command line. */
function listFrom(text: string, line: boolean): unknown[] {
  if (text.startsWith("[")) try { const read: unknown = JSON.parse(text); if (Array.isArray(read)) return read; } catch { /* It only looks like JSON. */ }
  const commas = /^[^\s,]+(?:,\s+[^\s,]+)+$|^[^\s,=]+(?:,[^\s,=]+)+$/.test(text);
  return line && !commas ? splitLine(text) : text.split(",").map((entry) => entry.trim()).filter(Boolean);
}
/** Reads "yes" as true, "5" as 5 and "a, b" as a list, because small models write those. */
function forgiving(tool: BuiltInTool, given: Record<string, unknown>): Record<string, unknown> {
  const types = (z.toJSONSchema(tool.parameters, { io: "input" }).properties ?? {}) as Record<string, { type?: string; enum?: string[] }>;
  return Object.fromEntries(Object.entries(given).flatMap(([name, value]): [string, unknown][] => {
    const { type, enum: choices } = types[name] ?? {};
    if (value === null || value === undefined || !type) return [];
    const text = typeof value === "string" ? value.trim() : undefined;
    if (type === "boolean" && text !== undefined) return [[name, /^(true|yes|on|1)$/i.test(text) ? true : /^(false|no|off|0)$/i.test(text) ? false : value]];
    if (type === "number" && text) return [[name, Number.isNaN(Number(text)) ? value : Number(text)]];
    if (type === "array" && text !== undefined) return [[name, listFrom(text, name === "args")]];
    if (type === "string" && typeof value === "number") return [[name, String(value)]];
    if (choices && text !== undefined) return [[name, choices.find((choice) => choice.toLowerCase() === text.toLowerCase()) ?? value]];
    return [[name, value]];
  }));
}

/**
 * This app's own MCP server, inside the core: it speaks the protocol over a transport in memory, one connection per person.
 * Its tools run through the same dispatch as every other request. Looking needs no permission. Every change is shown to the
 * person first, on a card only they can answer, whatever the conversation's mode is.
 */
export class BuiltInServer {
  readonly #services: () => Services;
  readonly #handlers: () => Handlers;
  readonly #talks = new Map<string, Talk>();
  readonly #idle = new Map<string, (() => void)[]>();
  #run: Dispatch | undefined;
  constructor(services: () => Services, handlers: () => Handlers) { this.#services = services; this.#handlers = handlers; }

  /** Whether the administrator lets anyone use it. */
  allowed(): boolean { return this.#services().settings().builtInMcp; }
  /** What this person may use. A member is not even told of the administrator's tools. */
  offers(userId: string, name: string): boolean {
    const tool = tools.get(name);
    return tool !== undefined && (!tool.administrator || this.#services().accounts.user(userId)?.role === "administrator");
  }
  setting(name: string): ToolSetting { return tools.get(name)?.kind === "read" ? "allow" : "ask"; }

  /** The client's end of a new connection for one person. */
  async connect(userId: string): Promise<Transport> {
    const [client, own] = InMemoryTransport.createLinkedPair();
    const server = new Server({ name: builtInName, version: this.#services().config.version }, { capabilities: { tools: {} } });
    server.setRequestHandler("tools/list", async () => ({
      tools: [...tools.values()].map((tool) => {
        const { $schema: _schema, additionalProperties: _extra, ...schema } = z.toJSONSchema(tool.parameters, { io: "input" }) as Record<string, unknown>;
        return { name: tool.name, description: tool.description, inputSchema: schema as { type: "object" }, annotations: { readOnlyHint: tool.kind === "read" } };
      }),
    }));
    server.setRequestHandler("tools/call", async ({ params }) => {
      const talk = this.#talks.get(String(params._meta?.[callKey] ?? ""));
      if (!talk || talk.userId !== userId) return refuse("This MCP server works only inside a conversation.");
      return this.#call(talk, params.name, params.arguments ?? {});
    });
    await server.connect(own);
    return client;
  }
  /** Marks a call as belonging to a conversation, for as long as it lasts. */
  open(talk: Talk): { meta: Record<string, unknown>; close: () => void } {
    const key = `${newId()}${newId()}`;
    this.#talks.set(key, talk);
    return { meta: { [callKey]: key }, close: () => { this.#talks.delete(key); if (!this.#busy(talk.userId)) { this.#idle.get(talk.userId)?.forEach((done) => done()); this.#idle.delete(talk.userId); } } };
  }
  #busy(userId: string): boolean { return [...this.#talks.values()].some((talk) => talk.userId === userId); }
  /** Resolves once no call of this person is waiting, so that closing the connection does not leave a card behind that nobody listens to. */
  async whenIdle(userId: string): Promise<void> { if (this.#busy(userId)) await new Promise<void>((resolve) => { this.#idle.set(userId, [...(this.#idle.get(userId) ?? []), resolve]); }); }

  #caller(userId: string, by: AskedBy): Caller {
    const services = this.#services();
    const { accounts, spaces, config } = services;
    const user = accounts.user(userId);
    if (!user) throw new UserError("refused", "This account is not in use any more.");
    // No browser asked, so nothing says which address of a home network leads here.
    const safe = config.homeNetwork ? addressOf(services).origin() : null;
    return { user, sessionId: "", by, space: spaces.get(userId), open: new Set(), browser: "", origin: safe ?? config.origin, panelOrigin: safe ?? config.panelOrigin };
  }
  #dispatch(caller: Caller, method: string, params: unknown): Promise<unknown> { return (this.#run ??= createDispatch(this.#services(), this.#handlers()))(caller, { method, params }); }
  #desk(userId: string): Desk {
    const caller = this.#caller(userId, { kind: "assistant", confirmed: false });
    return {
      caller, services: this.#services(),
      read: async (method, params) => {
        if (!readMethods.includes(method)) throw new UserError("refused", "The assistant cannot do this.");
        return await this.#dispatch(caller, method, params ?? ({} as Params<typeof method>)) as Result<typeof method>;
      },
    };
  }

  async #call(talk: Talk, name: string, given: Record<string, unknown>): Promise<CallToolResult> {
    const { userId } = talk;
    const tool = tools.get(name);
    if (!tool || !this.offers(userId, name)) return refuse(`There is no tool named ${quoted(name, 60)} for this user.`, { invalid: true });
    if (!this.#on(userId)) return refuse("The user or the administrator has switched this off.", { notAllowed: true });
    const read = forgiving(tool, given);
    // Looked at both ways: a flag and its key only stand apart once a line has been split.
    if (holdsSecret(given) || holdsSecret(read)) return refuse(secretProblem, { invalid: true });
    const parsed = tool.parameters.safeParse(read);
    if (!parsed.success) return refuse(`Invalid arguments. ${parsed.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".") || "arguments"}: ${issue.message}`).join(" ")}`, { invalid: true });
    const ignored = Object.keys(given).filter((key) => !(key in tool.parameters.shape));
    const note = ignored.length ? `\n(Not known here, so not used: ${ignored.slice(0, 8).map((key) => quoted(key, 40)).join(", ")}.)` : "";
    try {
      if (tool.kind === "change") return await this.#change(talk, tool, parsed.data as never, note);
      const { text, foreign } = await tool.run(parsed.data as never, this.#desk(userId));
      return answer(`${text}${note}`, foreign ? { foreign } : {});
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      return refuse(`${error.message}${note}`, error instanceof ForeignError ? { foreign: true } : {});
    }
  }
  #on(userId: string): boolean { return this.allowed() && this.#services().connectors.describe(userId, builtInId).enabled; }

  /** Shows the change, waits, and makes exactly what was shown. */
  async #change(talk: Talk, tool: ChangeTool, args: never, note: string): Promise<CallToolResult> {
    const { userId, conversation, signal } = talk;
    const planning = () => { const now = this.#services().spaces.get(userId).conversation(conversation.id); return now.kind === "agent" && now.mode === "plan"; };
    if (planning()) return refuse("Plan mode is on, so nothing is changed. Looking is possible.", { notAllowed: true });
    const plan = await tool.plan(args, this.#desk(userId));
    if (typeof plan === "string") return answer(`${plan}${note}`);
    if (plan.calls.some(reachesHosts) && hostsClosed(this.#services().spaces.get(userId), this.#services().spaces.get(userId).conversation(conversation.id))) {
      return refuse("This work may reach no host, so it cannot start other work that may. The user can start that themselves.", { notAllowed: true });
    }
    const card = this.#card(userId, plan);
    // This is asked in every mode, and there is no setting or rule that answers it.
    const fromWeb = holdsWebText(this.#services().spaces.get(userId), conversation.id);
    const tainted = fromWeb || holdsOutsideText(this.#services(), this.#services().spaces.get(userId), conversation.id);
    const said = await talk.ask({ ...card, tainted });
    if (said.kind !== "change" || !said.allow) return refuse(notAllowed(said, "The user did not allow this, so nothing was changed."), { notAllowed: true });
    if (signal.aborted) return refuse("Stopped before anything was changed.");
    if (!this.#on(userId)) return refuse("This was switched off before the user answered, so nothing was changed.", { notAllowed: true });
    // The world may have moved while the card was open. What is made must be what the person read.
    const now = await tool.plan(args, this.#desk(userId));
    if (typeof now === "string" || !sameChange(plan, card, now, this.#card(userId, now))) return refuse("Something changed while the card was open, so nothing was done. Look again, then ask again.");
    const values = Object.fromEntries((plan.secrets ?? []).map(({ name }) => [name, said.values?.[name] ?? ""]));
    const missing = (plan.secrets ?? []).find(({ name, required }) => required && !values[name]?.trim());
    if (missing) return refuse(`The user left "${missing.label}" empty, so nothing was changed.`);
    const clean = (text: string) => Object.values(values).filter((value) => value.length > 3).sort((a, b) => b.length - a.length).reduce((all, value) => all.replaceAll(value, "[hidden]"), text);
    const caller = this.#caller(userId, { kind: "assistant", confirmed: card.needsPassword });
    // Such a text is read later as if the person wrote it: as a job's task, or as instructions. The warning has to go with it.
    if (tainted) for (const { params } of plan.calls) for (const text of [taskIn(params), params.instructions]) if (typeof text === "string" && text.trim()) rememberOutsideText(caller.space.db, text);
    // A task becomes the first message of work that then holds text from the web. Instructions do not count: they would reach every later conversation, and the person agreed to them here.
    if (fromWeb) for (const { params } of plan.calls) { const task = taskIn(params); if (typeof task === "string" && task.trim()) rememberWebText(caller.space.db, task); }
    const results: unknown[] = [];
    for (const call of plan.calls) {
      try { results.push(await this.#dispatch(caller, allowedChange(call), paramsOf(call, values, results[0]))); } catch (error) {
        if (!(error instanceof UserError)) throw error;
        // What a model program answered can stand in its error.
        return refuse(clean(`${results.length ? "Only the first part was done. Then it failed" : "Nothing was changed"}: ${error.message}${note}`), call.method.startsWith("models.") ? { foreign: true } : {});
      }
    }
    if (plan.everyone) this.#services().accounts.audit(caller.user.username, "agreed to a change by the assistant", tool.name);
    const done = plan.done(results);
    const { text, foreign } = typeof done === "string" ? { text: done } : done;
    return answer(clean(`The user agreed. ${text}${note}`), foreign ? { foreign } : {});
  }

  #card(userId: string, plan: Plan): Omit<Extract<PendingRequest, { kind: "change" }>, "id" | "conversationId" | "tainted"> {
    const s = this.#services();
    const caller = this.#caller(userId, { kind: "assistant", confirmed: false });
    const needsPassword = plan.calls.some((call) => {
      const handler = this.#handlers()[allowedChange(call)] as Handler<never> | undefined;
      const params = methods[call.method].params.safeParse(paramsOf(call, {}, { id: "new" }));
      if (!params.success) throw new UserError("invalid", `Invalid arguments. ${params.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".") || "arguments"}: ${issue.message}`).join(" ")}`);
      return typeof handler?.sensitive === "function" ? handler.sensitive(params.data as never, caller, s) : handler?.sensitive === true;
    });
    const show = (text: string | null) => text && visible(text);
    return {
      kind: "change", title: visible(plan.title), lines: plan.lines.map(({ label, from, to }) => ({ label: visible(label), from: show(from), to: show(to) })), secrets: (plan.secrets ?? []).map((secret) => ({ ...secret, help: visible(secret.help) })), note: visible(plan.note ?? ""),
      needsPassword, destructive: plan.destructive === true, everyone: plan.everyone === true,
    };
  }
}

function allowedChange(call: ChangeCall): ChangeCall["method"] {
  if (!changeMethods.includes(call.method)) throw new UserError("refused", "The assistant cannot do this.");
  return call.method;
}
/** Whether it begins work whose commands may reach the hosts of a workspace. */
const reachesHosts = ({ method, params }: ChangeCall): boolean => {
  if (method === "jobs.create") return true;
  const { does } = (method === "starts.save" ? params.start : {}) as Partial<StartDraft>;
  return does?.kind === "agent" && does.hosts;
};
/** What a job, or a start, is to do. */
const taskIn = (params: Record<string, unknown>): unknown => params.prompt ?? (params.start as { prompt?: unknown } | undefined)?.prompt;
const paramsOf = ({ params, withSecrets, aboutFirst }: ChangeCall, values: Record<string, string>, first: unknown): Record<string, unknown> => ({ ...params, ...withSecrets?.(values), ...(aboutFirst ? { id: (first as { id: string }).id } : {}) });
/** The note is left out: it can hold a time that moves on by itself. */
const sameChange = (plan: Plan, card: object, laterPlan: Plan, laterCard: object): boolean => {
  const whole = (of: Plan, shown: object) => JSON.stringify([{ ...shown, note: "" }, of.calls.map(({ method, params, aboutFirst }) => [method, params, aboutFirst])]);
  return whole(plan, card) === whole(laterPlan, laterCard);
};
