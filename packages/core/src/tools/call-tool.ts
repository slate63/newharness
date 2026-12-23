import type { CallToolResult } from "@modelcontextprotocol/client";
import { nearestNames, validate } from "@newharness/runtime";
import { z } from "zod";
import { outcomeOf } from "../built-in/server.ts";
import { type Connectors, type FoundTool, PermissionMissing, ServerHeld, SignInLapsed, ToolChanged } from "../connectors/manager.ts";
import { fileInWords, findMarkers, type GivenFile, giveFiles, holdsNoFile, lookAt, markedPath, readAgain, standIns, takesFile } from "../connectors/give-files.ts";
import { toolHash } from "../connectors/history.ts";
import { placesOf, readResult } from "../connectors/results.ts";
import { carryOut, UploadStopped } from "../connectors/upload.ts";
import type { PrefixPart } from "../conversation/prefix.ts";
import { asSource, quoteOutside } from "../conversation/source.ts";
import type { EventOf } from "../conversation/store.ts";
import { estimateTokens } from "../conversation/tokens.ts";
import { UserError } from "../errors.ts";
import { visible } from "../built-in/words.ts";
import { lexicalScores, lowestScore } from "../search/rank.ts";
import { mayReach } from "../helpers/kinds.ts";
import { askToLeave, cardLine, type LeaveAnswer, mayLeave, type PermissionAsk } from "../permissions/leaving.ts";
import { decide } from "../permissions/permissions.ts";
import type { Ranker } from "../skills/service.ts";
import type { Services } from "../server/services.ts";
import type { UserSpaces } from "../users/space.ts";
import { rootOf } from "../online/root.ts";
import type { FindSource } from "./find.ts";
import { mayRunNamed } from "../starts/unattended.ts";
import { defineTool, notAllowed, notAllowedLine } from "./tool.ts";

const schemasReturned = 5;

/** A schema without the parts that only cost tokens. */
function compact(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(compact);
  if (!schema || typeof schema !== "object") return schema;
  return Object.fromEntries(Object.entries(schema).filter(([key]) => !["$schema", "title", "examples", "$comment", "$id"].includes(key) || typeof (schema as Record<string, unknown>)[key] === "object").map(([key, value]) => [key, key === "description" && typeof value === "string" ? value.slice(0, 200) : compact(value)]));
}
export const describeTool = (found: FoundTool) => `${found.full}\n${(found.tool.description ?? "").replace(/\s+/g, " ").slice(0, 300)}\nArguments: ${JSON.stringify(compact(found.tool.inputSchema))}${found.upload ? `\nFor a file give {"file": "<path>"} as ${found.upload.argument}.` : !found.builtIn && takesFile(found.tool.inputSchema) ? `\nTo pass a file give {"file": "<path>"}.` : ""}`;
const searchText = (found: FoundTool) => `${found.full.replace(/[._-]/g, " ")} ${found.tool.description ?? ""} ${Object.entries((found.tool.inputSchema.properties ?? {}) as Record<string, { description?: string }>).map(([name, field]) => `${name} ${field?.description ?? ""}`).join(" ")}`;

export const toolSource = (connectors: Connectors, ranker: () => Ranker): FindSource => ({
  kind: "tools", describe: "tools of the user's MCP servers, which reach other services, called with call_tool.",
  search: async (query, { userId, outputCap, conversation }) => {
    const tools = (await connectors.tools(userId, conversation.workspaceId)).filter((tool) => mayReach(conversation, tool));
    if (!tools.length) return { text: "No MCP servers are ready. The user can add one on the MCP screen.", summary: "no MCP servers" };
    const best = (await ranker()(userId, query, tools.map(searchText))).slice(0, schemasReturned).map((index) => tools[index] as FoundTool);
    if (!best.length) return { text: `No MCP server tool matches that. There are tools from: ${[...new Set(tools.map((tool) => tool.connector))].join(", ")}.`, summary: `no tool for "${query.slice(0, 60)}"` };
    let room = outputCap;
    const shown = best.filter((found, index) => { room -= estimateTokens(describeTool(found)); return index === 0 || room > 0; });
    return { text: `${shown.map(describeTool).join("\n\n")}\n\nCall one with call_tool, using its full name.`, summary: `found ${shown.map((found) => found.full).join(", ")}`, keep: true, uncapped: true, detail: { builtIn: shown.every((found) => found.builtIn) } };
  },
});

/** Schemas of the connectors the user marked "always load", as part of the frozen prefix. */
export async function alwaysLoaded(connectors: Connectors, userId: string, budget: number): Promise<PrefixPart[]> {
  const ids = connectors.alwaysLoaded(userId);
  if (!ids.length) return [];
  const lines: { name: string; text: string }[] = [];
  let room = budget - 40;
  let outside = false;
  for (const found of (await connectors.tools(userId)).filter((tool) => ids.includes(tool.connectorId))) { const text = describeTool(found); room -= estimateTokens(text); if (room < 0) break; lines.push({ name: found.full, text }); outside ||= !found.builtIn; }
  return lines.length ? [{ name: "Connector schemas", text: `# Tools of MCP servers\n\nCall these with call_tool, using the full name.\n\n${lines.map((line) => line.text).join("\n\n")}`, items: lines, outside }] : [];
}

/** A line for each server, with the names of its tools. */
export function serviceLines(tools: FoundTool[]): string[] {
  const byConnector = Map.groupBy(tools, (found) => found.full.slice(0, found.full.indexOf(".")));
  return [...byConnector].slice(0, 20).map(([name, found]) => {
    let names = "";
    for (const { tool } of found) { if (names.length > 240) { names += `, and ${found.length} in all`; break; } names += `${names ? ", " : ""}${tool.name}`; }
    return `- ${name}${found.every((each) => each.builtIn) ? " (this app itself: its setup and settings)" : ""}: ${names}`;
  });
}
/** Which services are connected. Without it a model does not think to look for a tool. */
export async function connectedServices(connectors: Connectors, userId: string): Promise<PrefixPart[]> {
  const tools = await connectors.tools(userId);
  if (!tools.length) return [];
  return [{ name: "Connected services", text: `# Connected services\n\nThe user has connected these services, each an MCP server, and you can act in them. When a request is about something kept there, use the service instead of saying you cannot: search with find, kind tools, to get a tool's arguments, then use call_tool with its full name, like ${tools[0]?.full}. The user is asked before anything happens.\n\n${serviceLines(tools).join("\n")}` }];
}
/** Names the connector tools nearest to a message, for the same reason skills are named. */
export function toolHint(connectors: Connectors, userId: string, text: string, workspaceId: string | null): EventOf<"notice">["body"][] {
  const tools = connectors.readyNow(userId, workspaceId);
  if (text.trim().length < 10 || !tools.length) return [];
  const scores = lexicalScores(text, tools.map(searchText));
  const near = scores.map((score, index) => ({ score, name: tools[index]?.full as string })).filter((entry) => entry.score > lowestScore(1.5, tools.length)).sort((a, b) => b.score - a.score).slice(0, 4);
  return near.length ? [{ label: "hint", text: `Connected tools that may fit this message: ${near.map((entry) => entry.name).join(", ")}. Get their arguments with find, kind tools. If none fits, ignore this.` }] : [];
}

/** The line that stays in the conversation once the result itself is collapsed. */
const summaryOf = (found: FoundTool, text: string) => `${found.full}: ${quoteOutside(text.replace(/\s+/g, " ").slice(0, 100))}`;

/** The app's own tools answer with text alone. */
const ownText = ({ content = [] }: CallToolResult): string => content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

const hasChanged = "This tool has changed since you allowed it.";
/** The card for a call that hands over files. It comes each time, whatever was allowed before, so nothing on it settles anything for later. */
function filesCard(found: FoundTool, args: Record<string, unknown>, files: ReadonlyMap<string, GivenFile>, leaving: LeaveAnswer, uploadedTo: readonly string[]): PermissionAsk {
  const tool = cardLine(found.tool.name), server = cardLine(found.connector);
  const each = [...new Map([...files.values()].map((file) => [file.path, file])).values()];
  const reasons = [
    `Hands over: ${each.map((file) => fileInWords(cardLine(file.name), file)).join("; ")}. ${server} receives ${each.length === 1 ? "the whole file" : "all of each file"}.${uploadedTo.length ? ` ${each.length === 1 ? "It is" : "One is"} sent to ${uploadedTo.map((host) => cardLine(host)).join(" or ")}.` : ""}`,
    found.changed ? hasChanged : "", !leaving.ok && "ask" in leaving ? leaving.ask.reason : "", cardLine(found.tool.description ?? "", 300),
  ];
  return {
    kind: "permission", tool: "call_tool", title: `Let the assistant use ${tool} from ${server}?`, subject: visible(JSON.stringify(args, null, 2)), subjectKind: "text",
    reason: reasons.filter(Boolean).join(" "), rule: null, destructive: found.tool.annotations?.destructiveHint === true, remember: null, personOnly: true,
  };
}
/** For the page: which MCP server the person can sign in to. */
const signInAt = ({ isTheirs }: SignInLapsed, connectorId: string) => (isTheirs ? { needsSignIn: connectorId } : {});
const without = (args: Record<string, unknown>, name: string) => Object.fromEntries(Object.entries(args).filter(([key]) => key !== name));
/** The definition with one argument left open. */
function anyFor(schema: FoundTool["tool"]["inputSchema"], name: string): FoundTool["tool"]["inputSchema"] {
  return { ...schema, properties: { ...schema.properties, [name]: {} } };
}
/** The check of arguments that hold whole files. */
function fits(schema: unknown, args: Record<string, unknown>): string | undefined {
  try { return validate(schema, args); } catch (error) {
    // A pattern cannot be tried on some millions of characters. The form was checked with a stand-in, and the MCP server looks for itself.
    if (error instanceof RangeError) return undefined;
    throw error;
  }
}

export const callTool = (spaces: UserSpaces, connectors: Connectors, services: Services) => defineTool({
  name: "call_tool",
  description: "Call an MCP server's tool by its full name, as returned by find (kind tools).",
  kinds: ["chat", "agent"],
  parameters: z.object({ name: z.string().min(1).describe("Full name, like github.create_issue"), arguments: z.record(z.string(), z.unknown()).optional().describe('Arguments that match the tool\'s schema. For a file give {"file": "<path>"}') }),
  run: async ({ name, arguments: args = {} }, context) => {
    const { userId, conversation } = context;
    // What a helper may not reach is answered as if it were not there, also where a server is only held or signed out.
    const tools = (await connectors.tools(userId, conversation.workspaceId)).filter((tool) => mayReach(conversation, tool));
    const found = tools.find((tool) => tool.full === name) ?? (tools.filter((tool) => tool.tool.name === name).length === 1 ? tools.find((tool) => tool.tool.name === name) : undefined);
    // It said nothing, so what it is asked about must not count as something it brought.
    const refused = (problem: string, detail: Record<string, unknown>) => ({ ok: false, text: problem, summary: "not used", detail: { ...detail, notAllowed: true } });
    const held = found ? undefined : connectors.heldTool(userId, name, conversation.workspaceId);
    if (held && mayReach(conversation, { full: name, connector: held.connector })) return refused(held.problem, { connector: held.connector, connectorId: held.connectorId, tool: name.slice(name.indexOf(".") + 1) });
    const waits = found ? undefined : connectors.lapsedTool(userId, name, conversation.workspaceId);
    if (waits && mayReach(conversation, { full: name, connector: waits.connector })) return refused(waits.lapsed.forModel, { connector: waits.connector, connectorId: waits.connectorId, tool: name.slice(name.indexOf(".") + 1), ...signInAt(waits.lapsed, waits.connectorId) });
    if (!found) return { ok: false, text: tools.length ? `There is no MCP server tool named "${name}". The nearest are: ${nearestNames(name, tools.map((tool) => tool.full)).join(", ")}. Search with find, kind tools.` : "No MCP servers are ready.", summary: `no tool "${name}"`, detail: { invalid: true } };
    if (found.builtIn) {
      // Looking is free, and each change puts its own card to the user, so there is nothing to allow here.
      const result = await connectors.call(userId, found, args, context.ask, context.signal, conversation);
      const text = ownText(result);
      return { ok: result.isError !== true, text: asSource(found.full, text), summary: summaryOf(found, text), detail: { connector: found.connector, tool: found.tool.name, builtIn: true, ...outcomeOf(result) } };
    }
    const detail = { connector: found.connector, connectorId: found.connectorId, tool: found.tool.name };
    const { inputSchema } = found.tool;
    // The one file that goes to an address of the service. The tool is given a reference in its place, which nobody knows yet.
    const uploaded = found.upload && Object.hasOwn(args, found.upload.argument) ? markedPath(args[found.upload.argument]) : undefined;
    const upload = uploaded === undefined ? undefined : found.upload;
    const given = upload ? without(args, upload.argument) : args;
    const checked = upload ? anyFor(inputSchema, upload.argument) : inputSchema;
    const paths = [...findMarkers(inputSchema, given), ...(uploaded === undefined ? [] : [uploaded])];
    const problem = holdsNoFile(inputSchema, given) ? 'A file is given as {"file": "<path>"}, not by its contents.' : validate(checked, paths.length ? { ...standIns(inputSchema, given, connectors.givingPlace(userId, found.connectorId)), ...(upload && { [upload.argument]: "" }) } : args);
    if (problem) return { ok: false, text: `Invalid arguments for ${found.full}. ${problem}\nIts schema: ${JSON.stringify(compact(found.tool.inputSchema))}`, summary: "invalid arguments", detail: { ...detail, invalid: true } };
    const modeNow = () => (conversation.kind === "agent" ? spaces.get(userId).conversation(conversation.id).mode : "ask");
    const mode = modeNow();
    const verdict = decide({ kind: "connector", name: found.full, setting: found.setting }, mode);
    if (verdict === "block") return { ok: false, text: mode === "plan" ? "Plan mode is on: MCP servers are not used." : "The user has blocked this tool.", summary: "blocked", detail: { ...detail, notAllowed: true } };
    const space = spaces.get(userId), destructive = found.tool.annotations?.destructiveHint === true;
    const workspace = () => services.workspaces.for(space, conversation);
    /** Where it is, or what it runs, as the person agreed to it. */
    const reaches = () => connectors.describe(userId, found.connectorId).consent;
    let files: Map<string, GivenFile> | undefined, receiver = "";
    /** The service's own tools that the upload needs, as they are now. */
    const stepsOf = (from: FoundTool[]) => new Map([upload?.start.tool, upload?.finish?.tool].flatMap((step) => {
      if (step === undefined) return [];
      const tool = from.find((each) => each.connectorId === found.connectorId && each.tool.name === step);
      if (!tool) throw new UserError("refused", `${found.connector} takes files only with its tool ${step}, which is blocked or missing. Nothing was sent.`);
      return [[step, tool] as const];
    }));
    let steps = new Map<string, FoundTool>();
    if (paths.length) {
      try { steps = stepsOf(tools); if (upload) connectors.mayUpload(userId, upload); files = await lookAt(workspace(), paths); receiver = reaches(); } catch (error) { if (error instanceof UserError) return refused(error.message, detail); throw error; }
    }
    // A tick is only for a tool that is allowed. One from before the tool was set to ask does not take the warning off its card.
    const readOnly = verdict === "allow" && found.tool.annotations?.readOnlyHint === true;
    // Its own card shows all that it will do, so one here would only be a second. What is refused stays refused. Files are the exception: that card names them.
    const asksItself = found.asksItself === true && files === undefined;
    const mayGo = mayLeave(services, space, conversation.id, { kind: "tool", connectorId: found.connectorId, connector: found.connector, tool: found.tool.name, full: found.full, readOnly, arguments: args, asksAnyway: verdict === "ask" || files !== undefined, ofWorkspace: found.ofWorkspace });
    const leaving: LeaveAnswer = asksItself && !mayGo.ok && "ask" in mayGo ? { ok: true } : mayGo;
    // The person named it in the start that began this work, so the usual card is answered.
    const named = !files && !asksItself && (verdict === "ask" || !leaving.ok) && mayRunNamed(services, space, conversation.id, found, leaving);
    if (!named && (files || !leaving.ok)) {
      // Where the tool asks anyway, this one card stands for both, and a tick would settle nothing.
      const shown: LeaveAnswer = !leaving.ok && "refuse" in leaving ? leaving
        : files ? { ok: false, ask: filesCard(found, args, files, leaving, upload?.hosts ?? []), consent: null }
        : leaving.ok ? leaving
        : verdict === "ask" ? { ...leaving, ask: { ...leaving.ask, destructive, reason: [found.changed ? hasChanged : "", leaving.ask.reason, cardLine(found.tool.description ?? "", 300)].filter(Boolean).join(" "), remember: null }, consent: null }
        : { ...leaving, ask: { ...leaving.ask, destructive } };
      const asked = await askToLeave(space, conversation.id, shown, context);
      if (!asked.ok) return { ok: false, text: asked.text, summary: notAllowedLine(asked.text), detail: { ...detail, notAllowed: true } };
    } else if (!named && verdict === "ask" && !asksItself) {
      const answer = await context.ask({ kind: "permission", tool: "call_tool", title: `Let the assistant use ${found.tool.name} from ${found.connector}?`, subject: JSON.stringify(args, null, 2), subjectKind: "text", reason: [found.changed ? hasChanged : "", found.tool.description?.slice(0, 300) ?? ""].filter(Boolean).join(" "), rule: found.alwaysAsks ? null : found.full, destructive });
      if (answer.kind !== "permission" || !answer.allow) { const text = notAllowed(answer, "The user did not allow this."); return { ok: false, text, summary: notAllowedLine(text), detail: { ...detail, notAllowed: true } }; }
      if (answer.always && !found.alwaysAsks) connectors.setTool(userId, found.connectorId, found.tool.name, "allow", found.tool);
    }
    let sent = args, target = found, bytes: Buffer | undefined;
    if (files) {
      try {
        // The card can have waited for days, and what has gone out cannot be taken back.
        const current = await connectors.tools(userId, conversation.workspaceId);
        const now = current.find((each) => each.connectorId === found.connectorId && each.tool.name === found.tool.name);
        if (!now || reaches() !== receiver || decide({ kind: "connector", name: now.full, setting: now.setting }, modeNow()) === "block") return refused(`${found.full} cannot be used any more. Nothing was sent.`, detail);
        if (toolHash(now.tool) !== toolHash(found.tool)) return refused(new ToolChanged(found.full).message, detail);
        const stepsNow = stepsOf(current);
        for (const [step, tool] of steps) if (toolHash((stepsNow.get(step) as FoundTool).tool) !== toolHash(tool.tool)) return refused(new ToolChanged(tool.full).message, detail);
        target = now;
        steps = stepsNow;
        const place = connectors.givingPlace(userId, now.connectorId);
        const release = place === "base64" ? () => {} : await services.disk.ensureRoom(userId, [...files.values()].reduce((sum, file) => sum + file.bytes, 0));
        const read = readAgain(workspace(), files);
        try { sent = (await giveFiles(now.tool.inputSchema, given, read, place)).args; } finally { release(); }
        if (uploaded !== undefined) bytes = await read(uploaded);
        const misfit = fits(checked, upload ? { ...sent, [upload.argument]: "" } : sent);
        if (misfit) return refused(`${found.full} does not take this file. ${misfit} The tool was not called.`, detail);
      } catch (error) { if (error instanceof UserError) return refused(error.message, detail); throw error; }
    }
    const root = space.conversation(rootOf(space, conversation.id));
    const how = { conversationId: root.incognito ? null : root.id, asked: !named && (files !== undefined || !leaving.ok || (verdict === "ask" && !asksItself)) };
    try {
      const file = uploaded === undefined ? undefined : files?.get(uploaded), contents = bytes;
      if (upload && file && contents) {
        const step = (name: string, its: Record<string, unknown>) => connectors.call(userId, steps.get(name) as FoundTool, its, context.ask, context.signal, conversation, how);
        const reference = await connectors.forUpload(userId, found.connectorId, upload, context.signal, (fetch) => carryOut(upload, file, contents, step, fetch));
        sent = { ...sent, [upload.argument]: reference };
        const misfit = fits(target.tool.inputSchema, sent);
        if (misfit) return { ok: false, text: `The file was sent, but ${found.full} does not take the reference that the service gave for it. The tool was not called.`, summary: "failed", detail };
      }
      const result = await connectors.call(userId, target, sent, context.ask, context.signal, conversation, how);
      const { text, links, ...kept } = await readResult(result, found.tool.name, placesOf(services, space, { conversationId: conversation.id, connectorId: found.connectorId, from: `Tool ${found.full}`, signal: context.signal }));
      const from = links && { links: links.map((link) => ({ ...link, connectorId: found.connectorId })) };
      return { ok: result.isError !== true, text: asSource(found.full, text || "(No content.)"), summary: summaryOf(found, text), detail: { ...detail, ...kept, ...from } };
    } catch (error) {
      if (context.signal.aborted) throw error;
      if (error instanceof ServerHeld || error instanceof ToolChanged) return refused(error.message, detail);
      if (error instanceof SignInLapsed) return { ok: false, text: error.forModel, summary: "needs a new sign-in", detail: { ...detail, ...signInAt(error, found.connectorId) } };
      if (error instanceof UploadStopped) return { ok: false, text: `${error.message} ${asSource(found.full, error.words || "(No content.)")}`, summary: "failed", detail };
      if (error instanceof PermissionMissing) return { ok: false, text: error.message, summary: "a permission is missing", detail };
      // Answered here and not passed on, so that the result says which server it came from.
      if (error instanceof UserError) return { ok: false, text: error.message, summary: "failed", detail };
      services.config.log(`Tool ${found.full}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      // The server chooses the words of its errors too.
      return { ok: false, text: `The tool failed: ${asSource(found.full, error instanceof Error ? error.message : String(error))}`, summary: "failed", detail };
    }
  },
});
