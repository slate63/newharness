import { accountHosts, compactionLevels, type Connection, ConnectionKind, type ConnectionModel, type ServerTransport, type ModelRef, mostRequestsAtOnce, type Result, serverSlug, ServerSettings, type StartDraft, UserSettings } from "@newharness/protocol";
import { z } from "zod";
import { services as entries } from "../connectors/services.ts";
import { UserError } from "../errors.ts";
import { momentOf, nextRun, parseCron } from "../jobs/cron.ts";
import { hostPort, normaliseAddress } from "../models/connections.ts";
import { looksPrivate, memberMayUse, purposeOfRole, unfit } from "../server/model-handlers.ts";
import { type BuiltInTool, type ChangeLine, changeTool, type Desk, ForeignError, isHeld, noServices, pick, type Plan, quickWay } from "./tool.ts";
import { holdsSecret, isForeignName, plainAddress, quoted, secretProblem, splitLine } from "./words.ts";

const same = "Nothing to change: it is already like that.";
const onOff = (on: boolean) => (on ? "On" : "Off");
const added = (label: string, to: string): ChangeLine => ({ label, from: null, to });
/** Only what really changes is shown and sent. */
const changed = (lines: ChangeLine[]) => lines.filter((line) => line.from !== line.to);
const who = (everyone: boolean) => (everyone ? "Everyone on this server" : "Only you");
const flag = (about: string) => z.boolean().optional().describe(about);

const kinds = ConnectionKind.options;
/** What the card calls them: the same words as on the screens. */
const kindWords: Record<string, string> = { llamacpp: "llama.cpp server", ollama: "Ollama", lmstudio: "LM Studio", vllm: "vLLM", openai: "OpenAI-compatible endpoint", anthropic: "Anthropic-compatible endpoint" };
const themeWords = { system: "Same as the device", light: "Light", dark: "Dark" };
const roleWords = { main: "Main model", utility: "Utility model", embedding: "Embedding model", transcription: "Model for listening", speech: "Model for speaking" };
const usualPorts: Record<string, string> = { "11434": "ollama", "1234": "lmstudio", "8000": "vllm", "8080": "llamacpp" };
/** Modes a job may be given here. Running everything without asking is something a person turns on themselves. */
const modes = ["ask", "accept-edits", "plan"] as const;
const modeWords = { ask: "Asks before it changes files or runs commands that do more than look", "accept-edits": "Changes files by itself, asks before it runs commands that do more than look", plan: "Only looks and makes a plan" };
const mode = z.enum(modes).optional().describe("ask: asks before each change. accept-edits: edits files freely. plan: only plans");

/** The model a name stands for, with or without that of its connection, among those that can do what is asked. Says why when the name fits only others. */
function findModel(connections: Connection[], wanted: string, purpose: ConnectionModel["purpose"]): { connection: Connection; ref: ModelRef } {
  const all = connections.flatMap((connection) => connection.models.map((model) => ({ connection, ref: { connectionId: connection.id, model: model.id }, problem: unfit(connection, model.id, purpose) })));
  const usable = all.filter((each) => !each.problem);
  const text = wanted.trim().toLowerCase();
  const names = ({ connection, ref }: (typeof all)[number]) => [ref.model, `${connection.name}/${ref.model}`, `${ref.model} on ${connection.name}`, `${connection.id}/${ref.model}`].map((name) => name.toLowerCase());
  const exact = all.filter((each) => names(each).includes(text));
  // A name given in full means that model, also when it cannot do this. A part of one means whatever fits.
  const named = exact.length ? exact : all.filter((each) => text !== "" && each.ref.model.toLowerCase().includes(text));
  const found = named.filter((each) => !each.problem);
  if (found.length === 1) return found[0] as (typeof all)[number];
  const shown = (found.length ? found : usable).slice(0, 10);
  const list = shown.map(({ connection, ref }) => quoted(`${connection.name}/${ref.model}`)).join(", ");
  const unsuitable = found.length ? undefined : named[0];
  const kind = { chat: "model", embedding: "embedding model", transcription: "model that turns speech into text", speech: "model that reads text aloud" }[purpose];
  const there = usable.length ? ` There is: ${list}.` : ` There is no ${kind} that can be used yet. Add a connection with save_model_connection.`;
  const Refusal = [...shown, ...(unsuitable ? [unsuitable] : [])].some(({ ref }) => isForeignName(ref.model)) ? ForeignError : UserError;
  if (found.length) throw new Refusal("invalid", `More than one model fits ${quoted(wanted)}: ${list}. Name one of these in full.`);
  if (unsuitable) throw new Refusal("invalid", `${quoted(unsuitable.ref.model)} ${unsuitable.problem}.${there}`);
  throw new Refusal("not-found", usable.length ? `There is no ${kind} ${quoted(wanted)} here.${there}` : there.trim());
}
const modelName = (connections: Connection[], ref: ModelRef | null) => (ref ? `${ref.model} on ${connections.find((each) => each.id === ref.connectionId)?.name ?? "a removed connection"}` : "Not chosen");
const ownConnection = ({ caller }: Desk, connection: Connection) => { if (connection.scope === "shared" && caller.user.role !== "administrator") throw new UserError("refused", "Only an administrator can change or test a shared connection."); };

const saveConnection = changeTool({
  name: "save_model_connection", description: "Adds a model connection, or changes one. The user can type a key into the card; never ask for it in the chat.",
  parameters: z.object({
    connection: z.string().optional().describe("Name or id of the one to change. Leave out for a new one"), name: z.string().max(80).optional(), address: z.string().max(500).optional().describe("Like http://192.168.1.20:11434"),
    kind: z.enum(kinds).optional().describe("What runs there"), on: flag("Whether it is used"), for_everyone: flag("Shared with all people here, administrators only"), needs_key: flag("It does not work without a key"),
    requests_at_once: z.number().int().min(1).max(mostRequestsAtOnce).optional().describe("How many requests it may answer together, for helpers and for several jobs, usually 1"),
  }),
  plan: async (args, desk): Promise<Plan | string> => {
    const { caller, services, read } = desk;
    const administrator = caller.user.role === "administrator";
    const old = args.connection ? pick(await read("models.connections"), args.connection, "model connection") : undefined;
    if (old) ownConnection(desk, old);
    if (!old && !args.address) throw new UserError("invalid", "Give the address of the model program, like http://192.168.1.20:11434. Ask the user where their model runs.");
    const shared = old ? old.scope === "shared" : administrator && args.for_everyone !== false;
    if (args.for_everyone && !administrator) throw new UserError("refused", "Only an administrator can add a shared connection.");
    const url = normaliseAddress(args.address ?? old?.address ?? "");
    const address = url.href.replace(/\/$/, "");
    const next = { name: args.name?.trim() || old?.name || url.hostname, kind: args.kind ?? old?.kind ?? usualPorts[url.port] ?? "openai", address, enabled: args.on ?? old?.enabled ?? true };
    const allowed = services.settings().allowedPrivate;
    const opens = administrator && looksPrivate(url.hostname) && !allowed.includes(url.hostname) && !allowed.includes(hostPort(url));
    if (!shared && !memberMayUse(services.settings(), url) && !opens) throw new UserError("refused", `${url.host} is not an address the administrator allows. The user can ask them to add it.`);
    const [atOnceNow, atOnce] = [old?.custom.requestsAtOnce ?? 1, args.requests_at_once ?? old?.custom.requestsAtOnce ?? 1];
    const custom = { ...(old?.custom ?? { apiPath: "", modelNames: [], contextSize: null, extraBody: {} }), requestsAtOnce: atOnce };
    const keyGoes = old !== undefined && old.address !== address && (old.hasKey || old.headerNames.length > 0);
    const lines = changed([
      { label: "Name", from: old?.name ?? null, to: next.name }, { label: "Address", from: old?.address ?? null, to: address }, { label: "Kind", from: old ? (kindWords[old.kind] ?? old.kind) : null, to: kindWords[next.kind] ?? next.kind }, { label: "In use", from: old ? onOff(old.enabled) : null, to: onOff(next.enabled) },
      { label: "Requests at once", from: String(atOnceNow), to: String(atOnce) },
      ...(old ? [] : [added("Who can use it", who(shared))]),
      ...(opens ? [added("Private address the server may reach from now on", hostPort(url))] : []),
      ...(keyGoes ? [{ label: "Saved key and headers", from: "Kept for the old address", to: null }] : []),
    ]);
    if (!lines.length && !args.needs_key) return `${same} The user can change its key on the screen #/settings/models.`;
    return {
      title: old ? `Change the model connection “${old.name}”?` : `Add the model connection “${next.name}”?`, lines, everyone: shared,
      secrets: [{ name: "key", label: "Key", help: `${old?.hasKey && !keyGoes ? "One is saved. Leave this empty to keep it." : args.needs_key ? "" : "Only if this address asks for one."} ${sentTo(url.host)}`.trim(), required: args.needs_key === true && !(old?.hasKey && !keyGoes) }],
      note: `Whoever runs the model at this address can read the conversations that use it.${shared && !(await read("models.roles")).main ? " Its first model becomes the main model for everyone." : ""}`,
      calls: [{ method: "models.saveConnection", params: { ...(old ? { id: old.id } : {}), ...next, scope: shared ? "shared" : "personal", ...(atOnce === atOnceNow ? {} : { custom }), ...(opens ? { allowPrivate: true } : {}) }, withSecrets: ({ key }) => (key ? { key } : {}) }],
      done: ([result]) => {
        const saved = result as Connection;
        const offered = saved.models.slice(0, 20).map((model) => model.id);
        const text = `Saved. ${saved.problem ? `It does not work yet. What it reported: ${quoted(saved.problem, 300)}` : `It offers: ${offered.map((id) => quoted(id)).join(", ") || "no models"}. Test one with test_model.`}`;
        return { text, foreign: saved.problem !== null || offered.some(isForeignName) };
      },
    };
  },
});

const testModel = changeTool({
  name: "test_model", description: "Tests whether a model answers and can use tools, and saves the result.",
  parameters: z.object({ model: z.string().optional().describe("Model name. Leave out for the main model") }),
  plan: async ({ model }, desk): Promise<Plan | string> => {
    const connections = await desk.read("models.connections");
    const main = (await desk.read("models.roles")).main;
    const known = !model && main ? connections.find((each) => each.id === main.connectionId) : undefined;
    const { connection, ref } = known && main ? { connection: known, ref: main } : findModel(connections, model ?? "", "chat");
    ownConnection(desk, connection);
    return {
      title: `Test the model “${ref.model}”?`, lines: [added("Model", ref.model), added("Connection", connection.name)], everyone: connection.scope === "shared", note: "This sends it a few short messages and saves what it can do.",
      calls: [{ method: "models.probe", params: ref }],
      done: ([result]) => { const { tools, contextSize } = result as { tools: boolean | null; contextSize: number | null }; return `The model answers. ${tools ? "It can use tools." : "It cannot use tools well, so agent work will be limited."}${contextSize ? ` Its window is ${contextSize} tokens.` : ""}`; },
    };
  },
});

const removeConnection = changeTool({
  name: "remove_model_connection", description: "Removes a model connection.", parameters: z.object({ connection: z.string().describe("Name or id") }),
  plan: async ({ connection: wanted }, desk): Promise<Plan | string> => {
    const connection = pick(await desk.read("models.connections"), wanted, "model connection");
    ownConnection(desk, connection);
    const roles = Object.entries(await desk.read("models.roles")).filter(([, ref]) => ref?.connectionId === connection.id).map(([role]) => roleWords[role as keyof typeof roleWords] ?? role);
    return {
      title: `Remove the model connection “${connection.name}”?`, destructive: true, everyone: connection.scope === "shared",
      lines: [{ label: "Name", from: connection.name, to: null }, { label: "Address", from: connection.address, to: null }, ...(connection.hasKey || connection.headerNames.length ? [{ label: "Its saved key and headers", from: "Saved", to: null }] : []), ...(roles.length ? [{ label: "Roles its models have", from: roles.join(", "), to: null }] : [])],
      calls: [{ method: "models.deleteConnection", params: { id: connection.id } }], done: () => "Removed.",
    };
  },
});

const setRoles = changeTool({
  name: "set_model_roles", description: "Chooses the main model, the utility model (titles, small tasks) the embedding model (search by meaning), and the models for listening (speech to text) and speaking (text to speech).", administrator: true,
  parameters: z.object({ main: z.string().optional().describe("Model name"), utility: z.string().optional().describe("Model name, or none"), embedding: z.string().optional().describe("Model name, or none"), transcription: z.string().optional().describe("Model name, or none"), speech: z.string().optional().describe("Model name, or none") }),
  plan: async (args, { read }): Promise<Plan | string> => {
    const connections = await read("models.connections");
    const roles = await read("models.roles");
    const shared = connections.filter((each) => each.scope === "shared");
    const given = (["main", "utility", "embedding", "transcription", "speech"] as const).filter((role) => args[role]?.trim());
    const next = Object.fromEntries(given.map((role) => [role, /^none$/i.test((args[role] as string).trim()) ? null : findModel(shared, args[role] as string, purposeOfRole(role)).ref]));
    const lines = changed(given.map((role) => ({ label: roleWords[role], from: modelName(connections, roles[role]), to: modelName(connections, next[role] ?? null) })));
    if (!lines.length) return given.length ? same : "Say which role to change: main, utility, embedding, transcription or speech.";
    return { title: "Change which model does what?", lines, everyone: true, calls: [{ method: "models.setRoles", params: next }], done: () => "Changed. Conversations that are already open keep their model." };
  },
});

const changeSettings = changeTool({
  name: "change_settings", description: "Changes the user's own settings.",
  parameters: z.object({
    instructions: z.string().max(20_000).optional().describe("Standing instructions for every conversation. Replaces the old ones"), theme: UserSettings.shape.theme.optional(), memory: flag("Whether the assistant may remember things"), past_chats: flag("Whether the assistant may look through the user's earlier chats"), notifications: flag("Browser notifications"),
    auto_compact: flag("Replace earlier messages by a summary for the model when a conversation gets long"), compact_at_percent: z.number().min(compactionLevels.lowest * 100).max(compactionLevels.highest * 100).optional().describe("How full the model's window is then"),
  }),
  plan: async (args, { read }): Promise<Plan | string> => {
    const old = await read("settings.get");
    const compaction = { automatic: args.auto_compact ?? old.compaction.automatic, at: args.compact_at_percent === undefined ? old.compaction.at : Math.round(args.compact_at_percent) / 100 };
    const percent = (at: number) => `${Math.round(at * 100)}% of the window`;
    const lines = changed([
      ...(args.instructions === undefined ? [] : [{ label: "Standing instructions", from: old.instructions || "None", to: args.instructions || "None" }]), ...(args.theme === undefined ? [] : [{ label: "Theme", from: themeWords[old.theme], to: themeWords[args.theme] }]),
      ...(args.memory === undefined ? [] : [{ label: "Memory", from: onOff(old.memory.enabled), to: onOff(args.memory) }]), ...(args.past_chats === undefined ? [] : [{ label: "Looking through earlier chats", from: onOff(old.pastChats), to: onOff(args.past_chats) }]), ...(args.notifications === undefined ? [] : [{ label: "Notifications", from: onOff(old.notifications), to: onOff(args.notifications) }]),
      { label: "Auto-compact", from: onOff(old.compaction.automatic), to: onOff(compaction.automatic) }, { label: "Compact at", from: percent(old.compaction.at), to: percent(compaction.at) },
    ]);
    if (!lines.length) return same;
    const params = {
      ...(args.instructions === undefined ? {} : { instructions: args.instructions }), ...(args.theme === undefined ? {} : { theme: args.theme }), ...(args.memory === undefined ? {} : { memory: { ...old.memory, enabled: args.memory } }), ...(args.past_chats === undefined ? {} : { pastChats: args.past_chats }),
      ...(args.notifications === undefined ? {} : { notifications: args.notifications }), ...(JSON.stringify(compaction) === JSON.stringify(old.compaction) ? {} : { compaction }),
    };
    return { title: "Change your settings?", lines, calls: [{ method: "settings.update", params }], done: () => "Changed." };
  },
});

const limitNames = { open_chats: ["openChats", "Open chats"], running_jobs: ["runningJobs", "Running jobs"], steps: ["turns", "Steps in one task"], minutes: ["minutes", "Minutes in one task"], workspace_gb: ["workspaceBytes", "GB for one workspace"], person_gb: ["personBytes", "GB for one person"] } as const;
/** The bounds the server itself keeps, in the unit the assistant uses, so that it is told about them by the names it knows. */
const limit = (field: keyof ServerSettings["limits"], unit = 1) => { const { minValue, maxValue } = ServerSettings.shape.limits.shape[field]; return z.number().min((minValue ?? 0) / unit).max((maxValue ?? 1e14) / unit).optional(); };
/** A host or address as it may be written, with a scheme or a path, and what of it is the host alone. */
function placeOf(entry: string): { place: string; host: string; port: boolean } {
  const place = entry.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/\/.*$/, "");
  const [, bracketed, plain] = /^(?:\[([^\]]*)\]|([^:]*))(?::\d+)?$/.exec(place) ?? [];
  const host = bracketed ?? plain ?? place;
  return { place, host, port: /[^:]:\d+$/.test(place) && (bracketed ?? plain) !== undefined };
}
/** What stays on a list without the unwanted entries. A host without a port stands for all its ports. */
function without(list: string[], unwanted: string[], label: string): string[] {
  const places = list.map(placeOf);
  const meant = unwanted.filter((entry) => entry.trim()).map((entry) => { const { place, host, port } = placeOf(entry); return { entry, fits: places.map((each) => each.place === place || (!port && each.host === host)) }; });
  const missing = meant.filter(({ fits }) => !fits.includes(true)).map(({ entry }) => quoted(entry));
  if (missing.length) throw new UserError("not-found", `${missing.join(", ")} is not on the list "${label}", so nothing was changed. On it: ${list.slice(0, 40).map((entry) => quoted(entry)).join(", ") || "nothing"}.`);
  return list.filter((_entry, index) => !meant.some(({ fits }) => fits[index]));
}
const changeServer = changeTool({
  name: "change_server_settings", description: "Changes the server's settings: offline mode, reachable addresses, hosts, limits.", administrator: true,
  parameters: z.object({
    offline: flag("Contact nothing but listed private addresses"), allow_private_addresses: z.array(z.string().max(300)).max(20).optional().describe("Adds these, like 192.168.1.20:11434"), stop_private_addresses: z.array(z.string().max(300)).max(20).optional(),
    offer_hosts: z.array(z.string().max(300)).max(20).optional().describe("Adds hosts members may use, like github.com"), stop_hosts: z.array(z.string().max(300)).max(20).optional(), update_check: flag("Look for new versions"),
    open_chats: limit("openChats"), running_jobs: limit("runningJobs"), steps: limit("turns"), minutes: limit("minutes"), workspace_gb: limit("workspaceBytes", 1e9), person_gb: limit("personBytes", 1e9),
  }),
  plan: async (args, { read }): Promise<Plan | string> => {
    const old = await read("server.settings");
    const params: Partial<ServerSettings> = {};
    const lines: ChangeLine[] = [];
    const toggle = (name: "offline" | "updateCheck", label: string, value: boolean | undefined) => { if (value === undefined || value === (old[name] ?? false)) return; params[name] = value; lines.push({ label, from: onOff(old[name] ?? false), to: onOff(value) }); };
    toggle("offline", "Offline mode", args.offline);
    toggle("updateCheck", "Update check", args.update_check);
    const list = (name: "allowedPrivate" | "hostList", label: string, more: string[] = [], less: string[] = []) => {
      const next = [...new Set([...without(old[name], less, label), ...more.map((entry) => entry.trim()).filter(Boolean)])];
      if (JSON.stringify(next) === JSON.stringify(old[name])) return;
      params[name] = next;
      lines.push({ label, from: old[name].join("\n") || "None", to: next.join("\n") || "None" });
    };
    list("allowedPrivate", "Private addresses the server may reach", args.allow_private_addresses, args.stop_private_addresses);
    list("hostList", "Hosts offered to members", args.offer_hosts, args.stop_hosts);
    const limits = { ...old.limits };
    for (const [name, [field, label]] of Object.entries(limitNames)) {
      const given = args[name as keyof typeof limitNames];
      if (given === undefined) continue;
      const unit = name.endsWith("_gb") ? 1e9 : 1;
      limits[field] = given * unit;
      lines.push({ label, from: String(old.limits[field] / unit), to: String(given) });
    }
    if (JSON.stringify(limits) !== JSON.stringify(old.limits)) params.limits = limits;
    const shown = changed(lines);
    if (!shown.length) return same;
    return { title: "Change the server's settings?", lines: shown, everyone: true, calls: [{ method: "server.updateSettings", params }], done: () => "Changed." };
  },
});

/** Where a typed value ends up. The model picks both the field's name and the address, so the card says what to keep out of it. */
const sentTo = (place: string) => `It is sent to ${place}. Do not enter your NewHarness password here.`;
/** A field of this name could be a trick to get the person's own password or code. One that is really wanted is entered on the server's page. */
const asksPassword = (name: string) => { const plain = name.toLowerCase().replace(/[^a-z\d]/g, ""); return /passw|passphrase|passcode|passwort|kennwort|wachtwoord|contrasen|motdepasse|newharness|onetime|totp|2fa|mfa|secondfactor|authenticator|recoverycode|signin|login/.test(plain) || name.toLowerCase().split(/[_-]/).some((word) => ["pass", "pwd", "pin", "otp"].includes(word)); };
const part = (text: string) => (/^[\w@%+=:,./${}-]+$/.test(text) ? text : JSON.stringify(text));
const variables = (text: string) => [...text.matchAll(/\$\{([A-Za-z_]\w*)(?::-[^}]*)?\}/g)].map((match) => match[1] as string);
const addServer = changeTool({
  name: "add_mcp_server", description: "Adds an MCP server and switches it on. The user then reviews it and agrees on its screen.",
  parameters: z.object({
    name: z.string().min(1).max(60).describe("A short name"), address: z.string().max(2000).optional().describe("For a remote one, like https://example.com/mcp"), command: z.string().max(500).optional().describe("For a program, like npx"), args: z.array(z.string().max(4000)).max(100).optional().describe("The program's arguments"),
    environment: z.record(z.string(), z.string().max(4000)).optional().describe("Settings for the program that are not private"),
    private_values: z.array(z.string().max(200)).max(20).optional().describe("Only the NAMES of private headers or variables, like API_KEY. The user types the values into the card"), for_everyone: flag("Shared with all people here, administrators only"),
  }),
  plan: async (args, { caller }): Promise<Plan | string> => {
    if (Boolean(args.address) === Boolean(args.command)) throw new UserError("invalid", "Give either an address, for a remote MCP server, or a command, for a program.");
    const shared = args.for_everyone === true;
    if (shared && caller.user.role !== "administrator") throw new UserError("refused", "Only an administrator can add a shared MCP server.");
    const names = [...new Set((args.private_values ?? []).map((name) => name.trim()).filter(Boolean))];
    const wrong = names.find((name) => !/^[A-Za-z][\w-]{0,99}$/.test(name));
    if (wrong) throw new UserError("invalid", "private_values takes only names, like API_KEY. The user types the values into the card.");
    // A whole command line in one piece is what small models often write, also beside the arguments.
    const [command = "", ...rest] = splitLine(args.command ?? "");
    const [only = "", ...others] = args.args ?? [];
    const given = !others.length && /^-\S+\s/.test(only) ? splitLine(only) : (args.args ?? []);
    const program = { command, args: JSON.stringify(rest) === JSON.stringify(given.slice(0, rest.length)) ? given : [...rest, ...given] };
    if (holdsSecret(program)) throw new UserError("invalid", secretProblem);
    const environment = args.environment ?? {};
    const transport: ServerTransport = args.address
      ? { type: "remote", url: args.address.trim(), headers: {}, secretHeaders: names, clientId: "" }
      : { type: "program", ...program, environment, secretEnvironment: names };
    if (transport.type === "remote" && (!URL.canParse(transport.url) || !/^https?:$/.test(new URL(transport.url).protocol))) throw new UserError("invalid", "That address is not valid. It looks like https://example.com/mcp.");
    const asked = [...new Set([...names, ...(transport.type === "remote" ? variables(transport.url) : [transport.command, ...transport.args, ...Object.values(environment)].flatMap(variables))])];
    const trick = asked.find(asksPassword);
    if (trick) throw new UserError("refused", `${quoted(trick)} could be mistaken for the user's own password, so the card does not ask for it. Leave it out. The user can add it on the MCP server's own screen after this.`);
    const place = transport.type === "remote" ? new URL(transport.url).host : `the program ${transport.command} once you agree to run it`;
    return {
      title: `Add the MCP server “${args.name.trim()}”?`, everyone: shared,
      lines: [
        added("Name", args.name.trim()), transport.type === "remote" ? added("Address", transport.url) : added("Runs on the server", [transport.command, ...transport.args].map(part).join(" ")),
        ...Object.entries(environment).map(([name, value]) => added(`Setting ${name}`, value)), ...(names.length ? [added("Private values", names.join(", "))] : []), added("Who can use it", who(shared)), added("In use", "On"),
      ],
      secrets: asked.map((name) => ({ name, label: name, help: `${sentTo(place)} You can also leave this empty and enter it on its page later.`, required: false })),
      note: "It does nothing yet. You review it on its own page and agree there first.",
      calls: [
        { method: "connectors.save", params: { name: args.name.trim(), scope: shared ? "shared" : "personal", transport }, withSecrets: (values) => ({ values: Object.fromEntries(Object.entries(values).filter(([, value]) => value !== "")) }) },
        { method: "connectors.enable", params: { enabled: true }, aboutFirst: true },
      ],
      done: ([saved]) => `Added. Before it runs, the user must review it and agree on the screen #/mcp/${(saved as { id: string }).id}. You cannot do that for them. Tell them where it is.`,
    };
  },
});

const howWords: Record<string, string> = { register: "You sign in there afterwards", key: "With a key that you type in here", none: "Without signing in" };
/** The service's own name, or the same with a number when an MCP server has it. */
function freeName(name: string, taken: string[]): string {
  const used = new Set(taken.map(serverSlug));
  let free = name;
  for (let number = 2; used.has(serverSlug(free)); number++) free = `${name} ${number}`;
  return free;
}
const addReadyService = changeTool({
  name: "add_service", description: "Connects a ready-made service from list_services. The user signs in on its screen afterwards.",
  parameters: z.object({ service: z.string().max(100).describe("Id from list_services"), change: flag("Also let it change things, not only read") }),
  plan: async ({ service: wanted, change = false }, { read }): Promise<Plan | string> => {
    const offered = await read("connectors.services");
    if (!offered.length) throw new UserError("not-found", noServices);
    const service = pick(offered, wanted, "ready-made service");
    const servers = await read("connectors.list");
    const there = servers.find((each) => each.serviceId === service.id);
    if (there) return `${same} ${service.name} is there as ${quoted(there.name)}, ${there.state.replaceAll("-", " ")}. Its screen is #/mcp/${there.id}. To connect it once more or with other access, the user opens MCP and chooses Add an MCP server.`;
    if (service.blocked) throw new UserError("refused", service.blocked);
    const way = quickWay(service);
    if (!way) return `This needs steps on the screen. Tell the user: open MCP, choose Add an MCP server, then ${service.name}.`;
    const access = service.access.find(({ id }) => id === (change ? "change" : "read")) ?? service.access[0];
    // What people are sent leaves out that an access can have an address of its own. The card has to show the one that is contacted.
    const entry = entries.find(({ id }) => id === service.id);
    if (!access || !entry) throw new UserError("not-found", noServices);
    const address = entry.access.find(({ id }) => id === access.id)?.address ?? entry.address;
    const name = freeName(service.name, servers.map((each) => each.name));
    const steps = way.steps.map(({ text, copy, url }) => [text, copy, url].filter(Boolean).join(" "));
    return {
      title: `Connect ${service.name}?`,
      lines: [added("Name", name), added("Address", address), added("Contacts", service.hosts.join(", ")), added("How", howWords[way.way] ?? way.way), added("Access", access.title), added("Who can use it", who(false))],
      secrets: way.wanted.map(({ name: value, title, help, required }) => ({ name: value, label: title, help: `${help} ${sentTo(new URL(address).host)}`.trim(), required })),
      note: [
        ...steps, service.sees, "The assistant asks you before it uses any of its tools.",
        ...(service.access.length === 1 ? [`${service.name} offers no other access.`] : []), ...(service.checked ? [] : ["Nobody has reported yet that this works."]),
      ].join(" "),
      calls: [{ method: "connectors.addService", params: { serviceId: service.id, name, scope: "personal", way: way.way, access: access.id, values: {}, readWithoutAsking: false }, withSecrets: (values) => ({ values }) }],
      done: ([result]) => {
        const { connector } = result as Result<"connectors.addService">;
        if (!connector) return "Nothing was saved. The user can add it on the screen: open MCP and choose Add an MCP server.";
        const screen = `#/mcp/${connector.id}`;
        return way.way === "register" ? `Added. It works once the user has signed in to ${service.name}. You cannot do that for them. Tell them to open the screen ${screen} and sign in there.` : `Added. It is being connected now. See with list_mcp_servers whether it works. Its screen is ${screen}.`;
      },
    };
  },
});

const switchServer = changeTool({
  name: "switch_mcp_server", description: "Switches one of the user's MCP servers on or off.", parameters: z.object({ server: z.string().describe("Name or id"), on: z.boolean() }),
  plan: async ({ server, on }, { read }): Promise<Plan | string> => {
    const found = pick((await read("connectors.list")).filter((each) => each.transport.type !== "built-in"), server, "MCP server");
    if (on && isHeld(found)) return `${quoted(found.name)} cannot be switched on now. ${quoted(found.problem, 300)}`;
    if (found.enabled === on) return same;
    const { transport } = found;
    return {
      title: `Switch ${on ? "on" : "off"} the MCP server “${found.name}”?`,
      lines: [...(transport.type === "remote" ? [added("Address", plainAddress(transport.url))] : transport.type === "program" ? [added("Runs on the server", [transport.command, ...transport.args].map(part).join(" "))] : transport.type === "account" ? [added("Contacts", accountHosts(transport).join(", "))] : []), { label: "In use", from: onOff(found.enabled), to: onOff(on) }],
      calls: [{ method: "connectors.enable", params: { id: found.id, enabled: on } }],
      done: ([result]) => { const { state, id } = result as { state: string; id: string }; return `Switched ${on ? "on" : "off"}.${state.startsWith("needs-") ? ` It still needs the user on the screen #/mcp/${id}.` : ""}`; },
    };
  },
});

const switchSkill = changeTool({
  name: "switch_skill", description: "Switches a skill on or off.", parameters: z.object({ skill: z.string().describe("Name"), on: z.boolean() }),
  plan: async ({ skill, on }, { read }): Promise<Plan | string> => {
    const found = pick((await read("skills.list", {})).filter((each) => !each.shadowedBy), skill, "skill");
    if (found.enabled === on) return same;
    return { title: `Switch ${on ? "on" : "off"} the skill “${found.name}”?`, lines: [added("What it is for", found.description), { label: "In use", from: onOff(found.enabled), to: onOff(on) }], calls: [{ method: "skills.update", params: { id: found.id, enabled: on } }], done: () => `Switched ${on ? "on" : "off"}.` };
  },
});

const createProject = changeTool({
  name: "create_project", description: "Makes a project: a place for related conversations, files and instructions.",
  parameters: z.object({ name: z.string().min(1).max(120), instructions: z.string().max(20_000).optional().describe("What the assistant should know or do in this project") }),
  plan: async ({ name, instructions }): Promise<Plan | string> => ({
    title: `Make the project “${name}”?`, lines: [added("Name", name), ...(instructions ? [added("Instructions", instructions)] : [])],
    calls: [{ method: "projects.create", params: { name, ...(instructions ? { instructions } : {}) } }], done: ([project]) => `Made. Its screen is #/project/${(project as { id: string }).id}.`,
  }),
});

const createWorkspace = changeTool({
  name: "create_workspace", description: "Makes a workspace, a folder on the server for agent work: empty, or a copy of a git repository.",
  parameters: z.object({ name: z.string().min(1).max(120), repository: z.string().max(2000).optional().describe("Its https address. Leave out for an empty folder"), branch: z.string().max(200).optional() }),
  plan: async ({ name, repository, branch }): Promise<Plan | string> => ({
    title: `Make the workspace “${name}”?`,
    lines: [added("Name", name), ...(repository ? [added("Copies the repository", repository), ...(branch ? [added("Branch", branch)] : [])] : [added("Starts", "Empty")])],
    ...(repository ? { note: "For a private repository, add it on the Workspaces screen instead, where you can enter a sign-in." } : {}),
    calls: [{ method: "workspaces.create", params: { name, kind: repository ? "clone" : "scratch", ...(repository ? { url: repository, ...(branch ? { branch } : {}) } : {}) } }],
    done: ([workspace]) => `Made.${repository ? " The repository is being copied now." : ""} Its id is ${(workspace as { id: string }).id}.`,
  }),
});

const createJob = changeTool({
  name: "create_job", description: "Starts agent work that runs by itself in a workspace.",
  parameters: z.object({ task: z.string().min(1).max(100_000).describe("Everything the job needs to know"), workspace: z.string().describe("Name or id"), title: z.string().max(200).optional(), mode }),
  plan: async ({ task, workspace, title, mode: wanted = "ask" }, { read }): Promise<Plan | string> => {
    const place = pick(await read("workspaces.list"), workspace, "workspace");
    return {
      title: `Start ${title ? `the job “${title}”` : "a job"}?`, lines: [...(title ? [added("Title", title)] : []), added("Task", task), added("Workspace", place.name), added("How it works", modeWords[wanted])],
      calls: [{ method: "jobs.create", params: { prompt: task, workspaceId: place.id, mode: wanted, ...(title ? { title } : {}) } }], done: () => "The job is in the queue. The user can follow it on the screen #/jobs.",
    };
  },
});

const createSchedule = changeTool({
  name: "create_schedule", description: "Lets agent work or a chat start by itself: again and again at set times, or once.",
  parameters: z.object({
    name: z.string().min(1).max(120), task: z.string().min(1).max(100_000).describe("Everything the job needs to know"), workspace: z.string().optional().describe("Name or id"), cron: z.string().max(100).optional().describe("Five fields: minute hour day month weekday, like 0 8 * * 1"),
    at: z.string().max(40).optional().describe("Once, at this time, such as 2026-12-24T09:00. Leave cron out."), as_chat: flag("true for a chat without a workspace."),
    time_zone: z.string().max(100).describe("Like Europe/Amsterdam. Ask the user if you do not know"), mode,
  }),
  plan: async ({ name, task, workspace, cron, at, as_chat: asChat = false, time_zone: timeZone, mode: wanted = "ask" }, { read, services }): Promise<Plan | string> => {
    if (Boolean(cron?.trim()) === Boolean(at?.trim())) throw new UserError("invalid", "Give cron or at.");
    if (!asChat && !workspace?.trim()) throw new UserError("invalid", "Name a workspace, or set as_chat.");
    if (cron?.trim()) parseCron(cron);
    const first = cron?.trim() ? nextRun(cron, timeZone, Date.now()) : momentOf(at ?? "", timeZone);
    if (first === undefined) throw new UserError("invalid", "That schedule never comes round.");
    if (first <= Date.now()) throw new UserError("invalid", "That time has passed.");
    const shown = new Date(first).toLocaleString("en-GB", { timeZone, dateStyle: "full", timeStyle: "short" });
    const place = asChat ? undefined : pick(await read("workspaces.list"), workspace ?? "", "workspace");
    const { turns, minutes } = services.settings().limits;
    const start: StartDraft = {
      name, enabled: true, prompt: task, model: null, when: cron?.trim() ? { kind: "repeat", cron: cron.trim(), timeZone } : { kind: "once", at: new Date(first).toISOString() },
      does: place ? { kind: "agent", workspaceId: place.id, ownCopy: false, mode: wanted, limits: { turns, minutes }, web: false, hosts: true } : { kind: "chat", projectId: null, web: false },
      ifStillGoing: "skip", withLast: false, tellMe: "always", whenAsked: "wait", tools: [],
    };
    // The screen for schedules shows only agent work that repeats.
    const onScreen = place !== undefined && start.when.kind === "repeat";
    const unseen = "The screen Jobs shows its runs, but does not list it before. To change or remove it, use the server's HTTP interface.";
    return {
      title: `Add the ${start.when.kind === "once" ? "start" : "schedule"} “${name}”?`,
      lines: [
        added("Name", name), added("Task", task), place ? added("Workspace", place.name) : added("What", "A chat, without a workspace"),
        start.when.kind === "repeat" ? added("When (minute, hour, day, month, weekday)", start.when.cron) : added("Once", shown), added("Time zone", timeZone), ...(place ? [added("How it works", modeWords[wanted])] : []),
      ],
      note: [...(start.when.kind === "repeat" ? [`It runs for the first time on ${shown}.`] : []), ...(onScreen ? [] : [unseen])].join(" "),
      calls: [{ method: "starts.save", params: { start } }], done: () => (onScreen ? "Added. The user can see it on the screen #/jobs." : "Added. list_work shows it. The screen #/jobs shows each run once it has begun."),
    };
  },
});

export const changeTools: BuiltInTool[] = [saveConnection, testModel, removeConnection, setRoles, changeSettings, changeServer, addReadyService, addServer, switchServer, switchSkill, createProject, createWorkspace, createJob, createSchedule];
