import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ConnectionRecord, connectControl, createDialer, hostMatches, type Purpose } from "@newharness/nethelper";
import { type Fetch, fetchThrough } from "@newharness/runtime";
import { Accounts } from "./accounts/accounts.ts";
import type { CoreConfig } from "./config.ts";
import { UserError } from "./errors.ts";
import type { FeatureModule } from "./feature.ts";
import { buildFeatures, featureModules, type Features } from "./features.ts";
import { Engine } from "./conversation/engine.ts";
import { hostsClosed } from "./conversation/closed-hosts.ts";
import { holdsOutsideText } from "./conversation/outside-text.ts";
import { writeTitle } from "./conversation/titles.ts";
import { helperBrief, mayUse } from "./helpers/kinds.ts";
import { SharedSlots } from "./models/shared-slots.ts";
import { DiskUse, forgetOldCheckpoints, UpdateCheck } from "./server/upkeep.ts";
import { removeBuiltInEngine } from "./server/upgrade.ts";
import { Connections, hostPort, normaliseAddress } from "./models/connections.ts";
import { apiKeyHandlers } from "./server/api-key-handlers.ts";
import { accountHandlers } from "./server/account-handlers.ts";
import { conversationHandlers } from "./server/conversation-handlers.ts";
import { createDispatch, type Dispatch } from "./server/dispatch.ts";
import { createCoreServer, type Route } from "./server/http.ts";
import { modelHandlers } from "./server/model-handlers.ts";
import { NetworkPolicy } from "./server/network.ts";
import type { Handlers, Services } from "./server/services.ts";
import { setupHandlers } from "./server/setup.ts";
import { BuiltInServer } from "./built-in/server.ts";
import { Tickets } from "./server/tickets.ts";
import { DatabaseError, Store } from "./storage/database.ts";
import { FileSecretStore, SERVER_OWNER } from "./storage/secrets.ts";
import { readServerSettings, today, writeServerSettings } from "./storage/settings.ts";
import { askUser } from "./tools/ask-user.ts";
import { Attachments } from "./attachments/attachments.ts";
import { Connectors } from "./connectors/manager.ts";
import { connectorHandlers, connectorRoutes } from "./server/connector-handlers.ts";
import { alwaysLoaded, callTool, connectedServices, toolSource } from "./tools/call-tool.ts";
import { SandboxEgress } from "./workspace/egress.ts";
import { heldOf } from "./folders/held.ts";
import { HelperBoards } from "./helpers/board.ts";
import { clearLeftHelpers } from "./helpers/leftovers.ts";
import { delegateTool } from "./tools/delegate.ts";
import { editTool, searchTool, writeTool } from "./tools/files.ts";
import { todoOn, todoTool } from "./tools/todo.ts";
import { atMessage, atTurn, isMarked } from "./server/session-place.ts";
import { copyWork } from "./workspace/copy-work.ts";
import { workspaceHandlers, workspaceUpload } from "./server/workspace-handlers.ts";
import { writeInstructions } from "./workspace/instruction-files.ts";
import { WorkspaceManager } from "./workspace/manager.ts";
import { packageHosts } from "./workspace/programs.ts";
import { Jobs, placeOn } from "./jobs/jobs.ts";
import { jobHandlers } from "./server/job-handlers.ts";
import { userHandlers } from "./server/user-handlers.ts";
import { Embedder } from "./knowledge/embedder.ts";
import { describeReply, knowledgeSource, memorySource } from "./knowledge/sources.ts";
import { Memories } from "./memory/memories.ts";
import { reviewConversation } from "./memory/review.ts";
import { PanelFrames, panelRoutes } from "./panel/frames.ts";
import { Panel } from "./panel/panel.ts";
import { Projects } from "./projects/projects.ts";
import { panelHandlers } from "./server/panel-handlers.ts";
import { panelTool } from "./tools/panel.ts";
import { cosine, lexicalScores, mergeRankings, rankByScore } from "./search/rank.ts";
import { fileUploads, knowledgeHandlers, memoryChanged } from "./server/knowledge-handlers.ts";
import { noteTool } from "./tools/note.ts";
import { Bus } from "./users/bus.ts";
import { type UserSpace, UserSpaces } from "./users/space.ts";
import { skillHandlers, skillUpload } from "./server/skill-handlers.ts";
import { Skills } from "./skills/service.ts";
import { findTool } from "./tools/find.ts";
import { readTool } from "./tools/read.ts";
import { type AllowHost, runTool } from "./tools/run.ts";
import type { StoredConversation } from "./conversation/store.ts";
import type { Tool } from "./tools/tool.ts";
import { Workspaces } from "./workspace/registry.ts";
import { builtInSource } from "./workspace/engines/built-in.ts";
import { enginesOf } from "./workspace/engines/engines.ts";
import { sandboxSource } from "./workspace/engines/sandbox.ts";
import { checkSandbox, type SandboxStatus } from "./workspace/sandbox-status.ts";

export type RunningCore = { services: Services; dispatch: Dispatch; close: () => Promise<void> };

/** Builds a core and starts it listening on its private socket. */
export async function startCore(given: CoreConfig, modules: readonly FeatureModule[] = featureModules): Promise<RunningCore> {
  // The latest lines are kept in memory for "Export diagnostics"; nothing sends them anywhere.
  const logLines: string[] = [];
  const config: CoreConfig = { ...given, log: (line) => { logLines.push(`${new Date().toISOString()} ${line}`); logLines.splice(0, Math.max(0, logLines.length - 500)); given.log(line); } };
  // Sockets stay on this machine: the data folder may be on network storage, which cannot hold them.
  const socketDir = mkdtempSync(join(tmpdir(), "nh-"));
  const tables = new Store(config.database);
  const db = tables.server;
  config.log(`Database: ready (${config.database.kind === "embedded" ? "embedded" : config.database.external ? "external" : "internal"})`);
  const secrets = new FileSecretStore(config.dataDir);
  const bus = new Bus();
  const spaces = new UserSpaces(config.dataDir, tables);
  const accounts = new Accounts(db, secrets, { countAddresses: config.countAddresses, log: config.log });
  const settings = () => readServerSettings(db);

  // The log is written a moment later and together. A connection that failed because the database is away can only be written once it is back.
  const unwritten: ConnectionRecord[] = [];
  let writing: NodeJS.Timeout | undefined;
  const writeLog = () => {
    clearTimeout(writing);
    writing = undefined;
    try { while (unwritten[0]) { write(unwritten[0]); unwritten.shift(); } } catch (error) {
      if (!(error instanceof DatabaseError) || error.code !== "unreachable") { unwritten.shift(); config.log(`Connection log: ${String(error)}`); }
      writing = setTimeout(writeLog, 5000).unref();
    }
  };
  const record = (entry: ConnectionRecord) => {
    if (unwritten.push(entry) > 5000) unwritten.shift();
    writing ??= setTimeout(writeLog, 250).unref();
  };
  const write = (entry: ConnectionRecord) => {
    const user = entry.user === SERVER_OWNER ? SERVER_OWNER : (accounts.user(entry.user)?.username ?? "a removed user");
    db.run('INSERT INTO connection_log (at, user_id, "user", purpose, host, port, allowed, reason, bytes_up, bytes_down) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      entry.at, entry.user, user, entry.purpose, entry.host, entry.port, entry.allowed ? 1 : 0, entry.reason, entry.bytesUp, entry.bytesDown);
  };
  const control = await connectControl(join(config.runDir, "control.sock"), record);
  const network = new NetworkPolicy(control, settings);
  const dial = createDialer(join(config.runDir, "egress.sock"));

  // One set of connections per person and purpose, so the log says whose traffic it was.
  const fetches = new Map<string, ReturnType<typeof fetchThrough>>();
  const fetchFor = (purpose: Purpose, userId: string): Fetch => {
    const key = `${purpose}:${userId}`;
    let fetch = fetches.get(key);
    if (!fetch) fetches.set(key, (fetch = fetchThrough(({ host, port }) => dial({ host, port, purpose, user: userId }))));
    return fetch;
  };

  const updates = new UpdateCheck(config.updateUrl, config.version, fetchFor("update", SERVER_OWNER));
  network.addSource("update", () => (settings().updateCheck ? updates.host : []));
  const disk = new DiskUse((id) => [spaces.get(id).folder, join(config.workspacesDir, id), ...connectors.bundleFolders(id)], () => settings().limits.personBytes, (id) => spaces.get(id).db.bytes());
  const connections = new Connections({
    server: db, userDb: (id) => spaces.get(id).db, secrets, networkFetch: (userId) => fetchFor("model", userId),
    lengthChanged: (userId, shared) => { if (shared) bus.toEveryone({ type: "models.changed" }); else bus.toUser(userId, { type: "models.changed" }); },
    atOnceChanged: (connectionId, queueKey, atOnce) => engine.atOnceChanged(connectionId, queueKey, atOnce),
  });
  network.addSource("model", () => connections.addresses(accounts.users().filter((user) => !user.disabled).map((user) => user.id)));

  let sandbox: SandboxStatus = { available: false, reason: "The sandbox has not been checked yet." };
  // Where commands run is asked for each conversation. Features make other places known.
  const engines = enginesOf({ spaces });
  engines.set("sandbox", sandboxSource(() => sandbox));
  const shell = config.engine ? builtInSource({ config: config.engine, mayRun: () => settings().builtInEngine, whyNoSandbox: () => (sandbox.available ? "" : sandbox.reason), log: config.log }) : undefined;
  if (shell) engines.set("built-in", shell);
  const commandsFor = engines.status.bind(engines);
  const workspaces = new Workspaces(engines);
  const skills = new Skills(config.skillsDir, spaces, workspaces);
  const embedder: Embedder = new Embedder(connections, (key) => engine.queue(key));
  const projects = new Projects(embedder);
  const memories = new Memories(embedder);
  const attachments = new Attachments(connections, workspaces, () => engine);
  // Words and, when an embedding model is there, meaning.
  skills.ranker = async (userId, query, texts, signal) => {
    const byWords = rankByScore(lexicalScores(query, texts));
    const atMost = (ms: number) => AbortSignal.any([AbortSignal.timeout(ms), ...(signal ? [signal] : [])]);
    const [asked, known] = await Promise.all([embedder.embed(userId, [query], "query", atMost(15_000)), embedder.embed(userId, texts, "passage", atMost(60_000))]);
    if (!asked || !known) return byWords;
    const byMeaning = rankByScore(known.vectors.map((vector) => cosine(asked.vectors[0] as Float32Array, vector)));
    return mergeRankings([byWords, byMeaning], texts.length);
  };
  // Anything the person did not type themselves makes a proposal wait for them, even with approval off.
  const tainted = (space: UserSpace, conversationId: string) => holdsOutsideText(services, space, conversationId);
  const egress = new SandboxEgress(join(socketDir, "egress"), dial);
  const isListed = (host: string, port?: number) => settings().hostList.some((entry) => (port === undefined ? [443, 80] : [port]).some((each) => hostMatches(entry, host, each)));
  const mayReach = (userId: string, host: string, port?: number) => accounts.user(userId)?.role === "administrator" || isListed(host, port);
  const builtIn = new BuiltInServer(() => services, () => handlers);
  const connectors: Connectors = new Connectors({
    builtIn,
    server: db, userDb: (id) => spaces.get(id).db, userFolder: (id) => spaces.get(id).folder, dataDir: config.dataDir, secrets, origin: config.origin, egress, sandbox: () => sandbox,
    fetchFor: (userId) => fetchFor("connector", userId), applyNetwork: () => network.apply(), mayReach, workspaceMount: (userId, id) => { try { const space = spaces.get(userId); return workspaceManager.programRefusal(space, id) ? undefined : { host: workspaceManager.rootFor(space, id).host, inside: `/folders/${workspaceManager.name(space, id).replace(/[^\w.-]+/g, "-")}` }; } catch { return undefined; } }, log: config.log,
    changed: (userId) => { if (userId) bus.toUser(userId, { type: "connectors.changed" }); else bus.toEveryone({ type: "connectors.changed" }); },
    audit: (userId, action, detail) => accounts.audit(accounts.user(userId)?.username ?? "", action, detail),
  });
  const activeUsers = () => accounts.users().filter((user) => !user.disabled).map((user) => user.id);
  network.addSource("connector", () => connectors.remoteHosts(activeUsers()));
  network.addSource("package", () => (connectors.installing ? packageHosts : []));
  network.addSource("sandbox", () => activeUsers().flatMap((id) => connectors.list(id).filter((entry) => entry.enabled && entry.runsOn === "server").flatMap((entry) => entry.hosts)));
  const workspaceManager: WorkspaceManager = new WorkspaceManager({
    root: config.workspacesDir, secrets, egress, sandbox: () => services.sandbox(), applyNetwork: () => network.apply(), limitBytes: () => settings().limits.workspaceBytes, gitFetch: (userId) => fetchFor("git", userId), version: config.version, mayReach, hostList: () => settings().hostList,
    commands: (space, id) => commandsFor(space, { kind: "agent", workspaceId: id }),
    changed: (userId) => bus.toUser(userId, { type: "workspaces.changed" }), log: config.log,
  });
  workspaceManager.trustTaken = (userId, id) => connectors.stopOfWorkspace(userId, id);
  workspaceManager.ownGit = () => shell?.git();
  workspaceManager.commandRuns = (id) => workspaces.commandRuns(id);
  const workspaceExists = (space: UserSpace, id: string) => workspaceManager.has(space, id);
  network.addSource("git", () => workspaceManager.gitHosts());
  network.addSource("sandbox", () => activeUsers().flatMap((id) => workspaceManager.allHosts(spaces.get(id))));
  workspaces.agentFolder = (space, conversation) => workspaceManager.folder(space, conversation.workspaceId ?? "");
  const egressKey = (id: string) => `conversation:${id}`;
  /** The hosts that commands of a conversation can reach now. Everything that opens or names them asks here, so what is closed here is closed everywhere. */
  const hostsFor = (space: UserSpace, conversation: StoredConversation): string[] =>
    (conversation.kind === "agent" && conversation.workspaceId && settings().hostList.length && commandsFor(space, conversation).network && !hostsClosed(space, conversation) ? workspaceManager.hosts(space, conversation.workspaceId) : []);
  workspaces.hosts = hostsFor;
  workspaces.egressSocket = async (space, conversation) => {
    if (conversation.kind !== "agent" || !conversation.workspaceId || !settings().hostList.length || hostsClosed(space, conversation)) return undefined;
    return egress.socket(egressKey(conversation.id), { user: space.id, purpose: "sandbox", hosts: () => hostsFor(space, conversation), evenIfNone: true });
  };
  workspaces.refusedHosts = (id) => egress.takeRefused(egressKey(id));
  workspaces.closed = (id) => { egress.close(egressKey(id)); egress.takeRefused(egressKey(id)); };
  /** Conversations whose helpers are at work now, and how far those are. */
  const helperBoards = new HelperBoards(bus);
  const work = (space: UserSpace, conversation: { id: string }) => {
    const helpers = helperBoards.progress(conversation.id);
    return {
      todo: todoOn(space.storeFor(conversation.id).path(conversation.id)), background: (workspaces.opened(conversation.id)?.background() ?? []).map(({ handle, command, running, exitCode }) => ({ handle, command, running, exitCode })),
      ...(helpers ? { helpers } : {}),
    };
  };
  const sendWork = (space: UserSpace, id: string) => bus.toOpen(space.id, id, { type: "conversation.work", id, ...work(space, { id }) });
  const allowHost: AllowHost = {
    hosts: hostsFor,
    listed: (_userId: string, host: string) => isListed(host),
    allow: async (userId: string, id: string, host: string) => { const space = spaces.get(userId); await workspaceManager.update(space, id, { hosts: [...new Set([...workspaceManager.hosts(space, id), host])] }); },
  };
  const panel = new Panel();
  const frames = new PanelFrames();
  const quiet = new Map<string, NodeJS.Timeout>();
  let features: Features;
  const dateFor = (space: UserSpace) => { const { weekday, date } = today(space); return { name: "Date", text: `Today is ${weekday}, ${date}.` }; };
  const engine: Engine = new Engine({
    bus, connections, log: config.log, seed: config.seed,
    hooks: {
      tools: (space, conversation, held) => toolset.map((tool) => (typeof tool === "function" ? tool(space, conversation) : tool)).filter((tool) => tool.kinds.includes(conversation.kind) && (tool.name !== "run" || held?.includes("run") || commandsFor(space, conversation).engine !== "none") && mayUse(conversation, tool.name)),
      commands: commandsFor,
      work: (space, conversation) => ({ ...work(space, conversation), jobId: conversation.incognito ? null : (jobs.forConversation(space, conversation.id)?.id ?? null) }),
      still: async (space, conversation, signal, ask) => {
        // Before anything of a job begins, so that it also reads the instruction files of the folder.
        await heldOf(services)?.connected(space, conversation.id, conversation.title, ask, signal);
        await copyWork(services).ready(space, conversation, signal);
        const { workspaceId } = space.conversation(conversation.id);
        if (workspaceId) await workspaceManager.still(workspaceId, signal);
      },
      beforeTurn: async (space, conversation, event, append) => { await atMessage(services, space, conversation, event, append); await features.hooks.beforeTurn(space, conversation, event, append); },
      beforeAgain: async (space, conversation, event, append) => { if (!isMarked(space, conversation.id, event.id)) await atMessage(services, space, conversation, event, append); },
      atTurn: async (space, conversation, own, append) => { await atTurn(services, space, conversation, own, append); await features.hooks.atTurn(space, conversation, own, append); },
      prefixParts: async (space, conversation, first) => [
        ...(conversation.helper ? [{ name: "Helper", text: helperBrief(conversation.helper, commandsFor(space, conversation).engine !== "none") }] : []),
        ...projects.prefixParts(space, conversation.projectId),
        ...(conversation.kind === "agent" && conversation.workspaceId
          ? [{ name: "Instruction files", text: writeInstructions(await workspaceManager.instructionsFor(space, conversation.workspaceId), 2500) }].filter((part) => part.text) : []),
        ...(mayUse(conversation, "call_tool") ? [...(await connectedServices(connectors, space.id)), ...(await alwaysLoaded(connectors, space.id, conversation.kind === "agent" ? 1000 : 500))] : []),
        ...(mayUse(conversation, "activate_skill") ? await skills.catalogue(space, conversation, first) : []),
        ...(await features.hooks.prefixParts(space, conversation, first)),
      ],
      background: async (space, conversation, first, compacting, window) => [
        // Here and not in the instructions, which stay the same from one day to the next.
        dateFor(space),
        ...(conversation.seed && !compacting ? [{ name: "Earlier chat", text: `<notice>${conversation.seed.startsWith("<source ") ? "This chat goes on from a copy of one that somebody else shared. Its last messages, which the user did not write:" : "This work continues a chat. Its summary:"}\n\n${conversation.seed}</notice>` }] : []),
        ...(await memories.background(space, conversation.projectId, conversation.incognito, first)), ...projects.background(space, conversation.projectId, window),
        ...(compacting ? await skills.retained(space, conversation) : []),
        ...(await features.hooks.background(space, conversation, first, compacting, window)),
      ],
      userContent: (space, event, vision, leftOut) => attachments.content(space, event, vision, leftOut),
      describeReply: (space, conversation, reply) => ({
        ...describeReply(conversation.projectId ? projects.get(space, conversation.projectId).files.map((file) => file.name) : [], reply), ...features.hooks.describeReply(space, conversation, reply),
      }),
      afterTools: async (space, conversation, calls) => {
        engine.announce(space, conversation.id);
        if (conversation.kind === "agent") {
          if (calls.some((call) => ["todo", "run"].includes(call.name))) sendWork(space, conversation.id);
          if (calls.some((call) => ["edit", "write", "run", "delegate", "activate_skill"].includes(call.name))) {
            // What a helper changes shows where its work was asked for.
            const conversationId = conversation.parentId ?? conversation.id;
            bus.toOpen(space.id, conversationId, { type: "changes.changed", conversationId });
          }
        }
        return [...(mayUse(conversation, "activate_skill") ? skills.offerByPath(space, conversation, calls) : []), ...(await features.hooks.afterTools(space, conversation, calls))];
      },
      suggestedSkills: (_space, conversation) => skills.suggestions(conversation.id),
      spill: (space, conversation, name, text) => workspaces.for(space, conversation).spill(name, text),
      turnLimit: (space, conversation) => (conversation.incognito ? undefined : jobs.forConversation(space, conversation.parentId ?? conversation.id)?.limits.turns) ?? settings().limits.turns,
      // The model that `delegate` gives its helpers.
      helpersAtOnce: (space, conversation) => connections.atOnce(space.id, engine.modelInUse(space, conversation.id) ?? conversation.model),
      recorded: (space, id, event) => { jobs.recorded(space, id, event); features.hooks.recorded(space, id, event); },
      waiting: (space, id, pending) => { const told = jobs.waiting(space, id, pending); features.hooks.waiting(space, id, pending); return told; },
      atMessage: (...given) => features.hooks.atMessage(...given), beforeTool: (...given) => features.hooks.beforeTool(...given),
      afterTool: (...given) => features.hooks.afterTool(...given), atEnd: (...given) => features.hooks.atEnd(...given),
      unattended: (...asked) => features.hooks.unattended(...asked),
      heldBack: async (space, conversation) => {
        if (conversation.kind !== "agent") return undefined;
        try { await disk.ensureRoom(space.id, 0, 60_000); return undefined; } catch (error) { if (error instanceof UserError) return error.message; throw error; }
      }, chatLimit: () => settings().limits.openChats, sharedSlots: new SharedSlots(),
      settled: (space, conversation, model) => {
        if (conversation.kind === "agent" && conversation.workspaceId) {
          workspaceManager.measureAfterWork(space, conversation.workspaceId);
          bus.toOpen(space.id, conversation.id, { type: "changes.changed", conversationId: conversation.id });
        }
        void writeTitle(engine, connections, space, conversation, model).catch(() => undefined);
        clearTimeout(quiet.get(conversation.id));
        quiet.set(conversation.id, setTimeout(() => {
          quiet.delete(conversation.id);
          void reviewConversation({ engine, connections, memories, tainted, space, conversationId: conversation.id }).then((count) => { if (count) memoryChanged(services, space); }).catch(() => undefined);
        }, config.idleReviewMs ?? 180_000).unref());
        void skills.suggest(space, conversation).then((names) => { if (names.length) bus.toOpen(space.id, conversation.id, { type: "conversation.suggested-skills", id: conversation.id, skills: names }); }).catch(() => undefined);
        features.hooks.settled(space, conversation, model);
      },
    },
  });
  const jobs: Jobs = new Jobs({
    spaces, engine, settings, userIds: () => activeUsers(), push: (userId, event) => bus.toUser(userId, event), log: config.log,
    workspaceExists,
    place: placeOn(connections),
    createConversation: (space, input) => {
      const model = input.model ?? connections.defaultModel(space.id);
      if (!model) throw new UserError("unavailable", "There is no model yet, so nothing can run.");
      if (input.workspaceId !== null) workspaceManager.touch(space, input.workspaceId);
      const kind = input.workspaceId === null ? "chat" : "agent";
      return space.createConversation({ kind, pinned: false, incognito: false, projectId: input.projectId, workspaceId: input.workspaceId, model, window: kind, effort: "medium", mode: input.mode, instructions: "", title: input.title, ...(input.ownCopy ? { ownCopy: true } : {}), ...(input.hostsClosed ? { hostsClosed: true } : {}) });
    },
  });
  const services: Services = {
    config, db, secrets, accounts, spaces, bus, engine, connections, network, tickets: new Tickets(), sandbox: () => sandbox, workspaces, skills, projects, memories, attachments, panel, connectors, workspaceManager, helperBoards, frames, fetchFor, mayReach, sendWork, jobs, settings, disk, updates, logLines, writeLog, logConnection: record,
    outsideText: (space, id) => features.outsideText(space, id), privateText: (space, id) => features.privateText(space, id),
    workspaceExists, workspaceName: (space, id) => { if (id === null) return "Chats"; try { return workspaceManager.name(space, id); } catch { return "A deleted workspace"; } }, features: new Set(["chat", "models", "account", "privacy", "skills", "tools", "projects", "attachments", "memory", "panel", "connectors", "agent", "jobs", "users", "personal-connections", "personal-connectors", "storage", "api", ...(config.updateUrl ? ["update-check"] : [])]), removers: [(userId) => skills.forget(userId), (userId) => connectors.closeAll(userId), (userId) => workspaceManager.removeAll(userId), (userId) => connectors.dropStaged(userId), (userId) => disk.forget(userId)],
  };

  const ownFinds = [skills.source(), toolSource(connectors, () => skills.ranker), knowledgeSource(spaces, projects), memorySource(spaces, memories)];
  const runIn = runTool(spaces, workspaces, allowHost, () => services);
  // `read`, `run` and `find` are made for each conversation, from what is on offer in it.
  const toolset: (Tool | ((space: UserSpace, conversation: StoredConversation) => Tool))[] = [
    (space, conversation) => { const { on, off } = features.reads(space, conversation); return readTool(spaces, workspaces, on, off); }, (space, conversation) => runIn(commandsFor(space, conversation)), searchTool(spaces, workspaces), editTool(spaces, workspaces), writeTool(spaces, workspaces), todoTool, delegateTool(spaces, workspaces, () => engine, {
      progress: (space, id) => sendWork(space, id), boards: helperBoards, sharesTurns: (space, id) => !space.conversation(id).incognito && jobs.forConversation(space, id) !== undefined,
    }), panelTool(spaces, panel, (userId, item) => bus.toUser(userId, { type: "panel.changed", item })), callTool(spaces, connectors, services), (space, conversation) => { const { on, off } = features.finds(space, conversation); return findTool(on, off); }, skills.tool(), askUser,
    noteTool(spaces, memories, tainted, (userId) => memoryChanged(services, spaces.get(userId))),
  ];
  const ownHandlers: Handlers = { ...accountHandlers, ...setupHandlers, ...apiKeyHandlers, ...modelHandlers, ...conversationHandlers, ...skillHandlers, ...knowledgeHandlers, ...panelHandlers(frames), ...connectorHandlers, ...workspaceHandlers, ...jobHandlers, ...userHandlers };
  // Last of all that is built, because a feature may use every service, and before anything is reached or served.
  try { features = buildFeatures(modules, services, { handlers: ownHandlers, finds: ownFinds }); } catch (error) {
    control.close();
    clearTimeout(writing);
    spaces.close();
    tables.close();
    rmSync(socketDir, { recursive: true, force: true });
    throw error;
  }

  // A new reference file is made known to the project's conversations that are in use.
  projects.onChanged = (space) => bus.toUser(space.id, { type: "projects.changed" });
  removeBuiltInEngine({ dataDir: config.dataDir, runDir: config.runDir, connections, spaces, userIds: accounts.users().map((user) => user.id), log: config.log });
  if (!db.get("SELECT 1 AS one FROM settings WHERE name = 'server'") && Object.keys(config.firstLimits).length) writeServerSettings(db, { limits: { ...settings().limits, ...config.firstLimits } });
  if (config.firstModel && !db.get("SELECT 1 AS one FROM settings WHERE name = 'first-model'")) {
    const url = normaliseAddress(config.firstModel.address);
    writeServerSettings(db, { allowedPrivate: [...new Set([...settings().allowedPrivate, hostPort(url)])] });
    connections.save(SERVER_OWNER, "shared", { name: url.hostname, kind: config.firstModel.kind as never, address: url.href, enabled: true });
    db.run("INSERT INTO settings VALUES ('first-model', 'true')");
  }
  await network.apply();
  sandbox = await checkSandbox();
  config.log(sandbox.available ? "Command sandbox: ready" : `Command sandbox: not available${shell ? "" : ", so commands are refused"}. ${sandbox.reason}`);
  if (!sandbox.available) await shell?.check();

  const routes: Route[] = [panelRoutes(services, frames), skillUpload(services), fileUploads(services), connectorRoutes(services), workspaceUpload(services), ...features.routes];
  const handlers: Handlers = { ...ownHandlers, ...features.handlers };
  const dispatch = createDispatch(services, handlers);
  const server = createCoreServer(services, handlers, dispatch, routes, features);
  const socket = join(config.runDir, "core.sock");
  rmSync(socket, { force: true });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(socket, resolve); });
  chmodSync(socket, 0o600);

  // Ask every backend what it has, without holding up the start.
  const asked = (async () => {
    const answers = await Promise.allSettled(connections.list(SERVER_OWNER).filter((connection) => connection.enabled).map((connection) => connections.refresh(SERVER_OWNER, connection.id)));
    for (const answer of answers) if (answer.status === "rejected") config.log(`Model check: ${String(answer.reason)}`);
    adoptFirstModel(services);
  })().catch((error: unknown) => config.log(`Model check: ${String(error)}`));

  const clearHelpers = () => { for (const { id } of accounts.users()) try { clearLeftHelpers(spaces.get(id), engine); } catch (error) { config.log(`Left helpers of account ${id}: ${String(error)}`); } };
  // Before jobs go on, because a conversation at work is left alone.
  clearHelpers();
  for (const { id } of accounts.users()) try { spaces.get(id).clearUnfinished(); } catch (error) { config.log(`Unfinished copies of account ${id}: ${String(error)}`); }
  // Before jobs go on, because their work may use one.
  features.start();
  // Before any work begins, and once offered folders are known.
  for (const { id } of accounts.users()) try { await workspaceManager.noteInstructions(spaces.get(id)); } catch (error) { config.log(`Instruction files of account ${id}: ${String(error)}`); }
  // Without a model yet, jobs wait for that answer: one may be a moment away, and a job without a model fails for good.
  if (connections.defaultModel(SERVER_OWNER)) jobs.start();
  else {
    const start = (): void => {
      try { jobs.start(); } catch (error) {
        config.log(`Jobs: ${String(error)}`);
        setTimeout(start, 10_000).unref();
      }
    };
    void asked.then(start);
  }

  connectors.dropStaged();
  const upkeep = () => {
    connectors.dropStaged(undefined, 3_600_000);
    clearHelpers();
    void forgetOldCheckpoints(services).catch((error: unknown) => config.log(`Old checkpoints: ${String(error)}`));
    if (settings().updateCheck) void updates.check();
  };
  upkeep();
  const daily = setInterval(() => { upkeep(); features.upkeep(); }, 86_400_000);

  const { port } = new URL(config.origin);
  const where = config.homeNetwork ? `http://<address of this machine>:${port || 80}, or the port you gave it in Docker,` : config.origin;
  if (config.homeNetwork) config.log("The server is open to your home network, without encryption. Do not open its port to the internet. To add a certificate, see \"Reaching the server\" in docs/administration.md.");
  accounts.onSetupCode = (code) => config.log(`Setup code: ${code}   Open ${where} and enter the code within 10 minutes to create the administrator account.`);
  accounts.offerSetupCode(true);

  return {
    services, dispatch,
    close: async () => {
      clearInterval(daily);
      jobs.close();
      server.close();
      server.closeAllConnections();
      for (const timer of quiet.values()) clearTimeout(timer);
      await engine.stopAll();
      await features.close();
      await shell?.close();
      await workspaces.closeAll();
      await connectors.closeAll();
      egress.closeAll();
      for (const fetch of fetches.values()) void fetch.close().catch(() => undefined);
      control.close();
      writeLog();
      clearTimeout(writing);
      spaces.close();
      tables.close();
      rmSync(socketDir, { recursive: true, force: true });
    },
  };
}

/** When the server still has no main model, a chat model that is now there takes the role. */
function adoptFirstModel({ connections, bus }: Services): void {
  if (!connections.roles().main) {
    const main = connections.defaultModel(SERVER_OWNER);
    if (main) connections.setRoles({ main });
  }
  bus.toEveryone({ type: "models.changed" });
}
