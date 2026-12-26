import { z } from "zod";
import { CommandStatus } from "./areas/commands.ts";
import { Picture } from "./areas/pictures.ts";
import { WebSource } from "./areas/web.ts";

export const PROTOCOL_VERSION = 1;

const id = z.string().min(1).max(64);
const time = z.string();

export const Role = z.enum(["administrator", "member"]);
export type Role = z.infer<typeof Role>;

export const User = z.object({ id, username: z.string(), role: Role, secondFactor: z.boolean(), disabled: z.boolean(), createdAt: time });
export type User = z.infer<typeof User>;

export const Session = z.object({ id, current: z.boolean(), createdAt: time, lastUsedAt: time, expiresAt: time, address: z.string(), browser: z.string() });
export type Session = z.infer<typeof Session>;

/** What an API key may do: only read, or everything its owner may, apart from what needs a browser. */
export const KeyAccess = z.enum(["read", "change"]);
export type KeyAccess = z.infer<typeof KeyAccess>;
export const ApiKey = z.object({
  id, name: z.string(), access: KeyAccess,
  /** How the key begins, to recognise it by. The rest is never shown again. */
  start: z.string(),
  createdAt: time, lastUsedAt: time.nullable(), expiresAt: time.nullable(),
});
export type ApiKey = z.infer<typeof ApiKey>;

export const ConnectionKind = z.enum(["llamacpp", "ollama", "lmstudio", "vllm", "openai", "anthropic"]);
export type ConnectionKind = z.infer<typeof ConnectionKind>;

/** Which model, on which saved connection. */
export const ModelRef = z.object({ connectionId: id, model: z.string().min(1).max(300) });
export type ModelRef = z.infer<typeof ModelRef>;
/** The connection of the engine that was part of earlier versions. Conversations made then still name it, and go on with the default model. */
export const builtInEngine = "bundled";

export const ReasoningEffort = z.enum(["off", "low", "medium", "high"]);
export type ReasoningEffort = z.infer<typeof ReasoningEffort>;

export const Sampling = z.object({
  temperature: z.number().min(0).max(3).optional(), top_p: z.number().min(0).max(1).optional(), top_k: z.number().int().min(0).max(1000).optional(),
  min_p: z.number().min(0).max(1).optional(), presence_penalty: z.number().min(-2).max(2).optional(),
});

/** What a chat and agent work use while nobody has said how much the model takes, in tokens. */
export const usualWindow = { chat: 32_768, agent: 65_536 } as const;

export const ConnectionModel = z.object({
  id: z.string(),
  purpose: z.enum(["chat", "embedding", "transcription", "speech"]),
  hidden: z.boolean(),
  /** Filled in by the capability probe; null until it has run. */
  tools: z.boolean().nullable(),
  reasoning: z.boolean().nullable(),
  /** Whether it can be shown pictures: as set by hand, or else as the program last said. */
  vision: z.boolean(),
  /** Set by a person, so the program's answer does not count. */
  visionSet: z.boolean().default(false),
  /** The length in force, in tokens: set by hand for this model or else for the connection, or else what the program last said. */
  contextSize: z.number().nullable(),
  /** Set by hand for this model alone. It wins over everything else that is known about the length. */
  contextByHand: z.number().int().min(1024).max(10_000_000).nullable().default(null),
  /** The most the model could do. Its program may well load it with less. */
  contextMaximum: z.number().nullable().default(null),
  /** What its program calls it, where that is not the name it is used under here. Its length is that model's. */
  listedAs: z.string().nullable().default(null),
  sampling: Sampling,
  cache: z.enum(["confirmed", "not confirmed"]),
  detail: z.string(),
});
export type ConnectionModel = z.infer<typeof ConnectionModel>;

export const mostRequestsAtOnce = 16;

/** What an endpoint needs that differs from the usual. */
export const ConnectionCustom = z.object({
  /** Where its API starts. Empty means `/v1`. */
  apiPath: z.string().max(200),
  /** Models to offer besides the ones it lists, for endpoints that list none or not all. */
  modelNames: z.array(z.string().min(1).max(300)).max(100),
  /** The window, in tokens, where the endpoint does not say. */
  contextSize: z.number().int().min(1024).max(10_000_000).nullable(),
  /** How many requests of one person it may work on together. Left out: one. */
  requestsAtOnce: z.number().int().min(1).max(mostRequestsAtOnce).optional(),
  /**
   * Where the model program itself listens, when the address of the connection is a gateway that does not pass on what the program says about
   * its models. Only lengths are asked there, without the key and the headers of the connection. Left out or empty: the connection's address.
   */
  programAddress: z.string().max(500).optional(),
  /** Added to the body of every chat request, for example `{"chat_template_kwargs": {"enable_thinking": false}}`. */
  extraBody: z.record(z.string(), z.unknown()),
});
export type ConnectionCustom = z.infer<typeof ConnectionCustom>;

export const Connection = z.object({
  id, version: z.number(), name: z.string(), kind: ConnectionKind, address: z.string(), scope: z.enum(["shared", "personal"]),
  enabled: z.boolean(), hasKey: z.boolean(),
  /** The machine that receives the conversation text. */
  machine: z.string(),
  models: z.array(ConnectionModel),
  problem: z.string().nullable(),
  /** How many requests at once the program says it takes, such as llama.cpp's slots. Null when it does not say. */
  offeredAtOnce: z.number().nullable().default(null),
  custom: ConnectionCustom,
  /** Names of the extra headers sent with every request. Their values are secret and never leave the server. */
  headerNames: z.array(z.string()),
});
export type Connection = z.infer<typeof Connection>;

const role = ModelRef.nullable();
/** `transcription` turns speech into text, `speech` text into speech. */
export const ModelRoles = z.object({ main: role, utility: role, embedding: role, transcription: role.default(null), speech: role.default(null) });
export type ModelRoles = z.infer<typeof ModelRoles>;
/** Only what changes. It has a shape of its own, because a shape with defaults would fill in the roles that were left out, and so take them away. */
export const RoleChange = z.object({ main: role, utility: role, embedding: role, transcription: role, speech: role }).partial();

export const ConversationKind = z.enum(["chat", "agent"]);
export const WindowName = z.enum(["chat", "agent", "extended"]);
export const PermissionMode = z.enum(["ask", "accept-edits", "auto-run", "plan"]);
export type PermissionMode = z.infer<typeof PermissionMode>;

/** A skill whose instructions are in force in a conversation. `retired`: it belonged to an earlier message and is no longer carried across a compaction. */
export const ActiveSkill = z.object({ id: z.string(), name: z.string(), by: z.enum(["model", "user"]), retired: z.boolean().optional() });
export type ActiveSkill = z.infer<typeof ActiveSkill>;

export const Conversation = z.object({
  id, version: z.number(), kind: ConversationKind, title: z.string(), pinned: z.boolean(), archived: z.boolean(), incognito: z.boolean(),
  projectId: id.nullable(), workspaceId: id.nullable(), model: ModelRef, window: WindowName, effort: ReasoningEffort, mode: PermissionMode,
  instructions: z.string(), createdAt: time, updatedAt: time, skills: z.array(ActiveSkill),
  /** The model the person chose to answer from the next message on. Null while `model` goes on. */
  nextModel: ModelRef.nullable().default(null),
  /** What it is doing now. */
  activity: z.enum(["idle", "queued", "running", "waiting"]),
  /** The goal that stands: the condition the work goes on until. Read from the events and never stored. */
  goal: z.string().nullable(),
  /** Where its commands run. A server from before this was told does not send it. */
  commands: CommandStatus.optional(),
  /** Whether the person lets it use the web. Without a value it does not. It does only as far as the administrator allows, which `web.status` tells. */
  web: z.enum(["on", "off"]).optional(),
  /** It holds text from the web, or did once. Never taken back. */
  webText: z.boolean().optional(),
  /** A fork of a job's conversation, or of such a fork. Its first message is the job's task, which the assistant may have written. */
  fromJob: z.boolean().optional(),
  /** Agent work that is a job. It stands among the jobs and not in the list of conversations. */
  isJob: z.boolean().optional(),
  /** Something in it ended while no page showed it, and nobody has looked since. */
  unread: z.boolean().optional(),
});
export type Conversation = z.infer<typeof Conversation>;

export const Usage = z.object({
  promptTokens: z.number(), cachedTokens: z.number().optional(), completionTokens: z.number(), promptMs: z.number().optional(), tokensPerSecond: z.number().optional(),
});
/** How long one request to the model took, in milliseconds. A request that was cut short has the time until then. */
export const RequestTimes = z.object({
  /** Until the model was free for it. */
  waitedMs: z.number(),
  /** From then until the first word of the answer. */
  firstMs: z.number(),
  /** From the first word to the last. */
  writeMs: z.number(),
});
export type RequestTimes = z.infer<typeof RequestTimes>;

export const ToolCall = z.object({ id: z.string(), name: z.string(), arguments: z.string() });
export type ToolCall = z.infer<typeof ToolCall>;

export const Attachment = z.object({
  id, name: z.string(), mediaType: z.string(), bytes: z.number(), private: z.boolean(),
  /** How the model receives it. */
  delivery: z.enum(["text", "image", "stored", "unreadable"]), note: z.string(),
  /** By its bytes, whatever its name says. Null for no picture, and absent on older ones. */
  picture: Picture.nullable().optional(),
  /** The smaller copy that the model is shown in place of the picture. */
  view: Picture.optional(),
  /** Only in the answer to an upload: the longest side of a smaller copy that the model should be shown. The page that uploaded the picture makes it. */
  wantsView: z.number().int().optional(),
});
export type Attachment = z.infer<typeof Attachment>;

/** So long may the condition of a goal be. Every check repeats it to the model, so it is far less than a message may have. */
export const mostGoalLetters = 20_000;

/** The passage of a side-panel item that a message is about, as it was when the message was sent. `from`: where it began in that version; null when it only describes a part of a page. */
export const MessageAbout = z.object({ itemId: id, version: z.number().int(), title: z.string(), text: z.string().max(8000), from: z.number().int().nullable(), /** It may hold text the person did not write. */ outside: z.boolean() });
export type MessageAbout = z.infer<typeof MessageAbout>;

/** One entry of a conversation's append-only history. `parentId` makes branches. */
const base = { id, conversationId: id, seq: z.number().int(), parentId: id.nullable(), at: time };
export const ConversationEvent = z.discriminatedUnion("kind", [
  /** Starts a frozen prefix; everything before it on the branch is no longer sent to the model. */
  z.object({ ...base, kind: z.literal("prefix"), body: z.object({
    reason: z.enum(["start", "compaction", "instructions", "model", "fallback", "window", "vision", "tools"]), model: ModelRef, protocol: z.enum(["tools", "shell"]),
    tokens: z.number(), summary: z.string(),
    /** What the model was sent before and after a compaction, in tokens. */
    room: z.object({ before: z.number(), after: z.number() }).optional(),
    /** The model before, when this beginning changed it. The same as `model` when the program had begun to answer with another one by itself. */
    from: ModelRef.optional(),
  }) }),
  z.object({ ...base, kind: z.literal("user"), body: z.object({
    text: z.string(), attachments: z.array(Attachment), skill: z.string().optional(),
    /** A call that the person asks for with this message. The server makes it before the model is asked. */
    start: z.object({ tool: z.enum(["delegate", "activate_skill"]), arguments: z.string().max(100_000) }).optional(),
    about: MessageAbout.optional(),
    /** The person asked for this task to be handed to helpers. `atOnce`: how many the model connection lets run at the same time. */
    swarm: z.object({ atOnce: z.number().int().min(1) }).optional(),
  }) }),
  z.object({ ...base, kind: z.literal("assistant"), body: z.object({
    text: z.string(), reasoning: z.string(), toolCalls: z.array(ToolCall), model: z.string(), finish: z.enum(["stop", "tools", "length", "stopped", "failed"]),
    problem: z.string().optional(), usage: Usage.optional(), times: RequestTimes.optional(), usedMemory: z.boolean().optional(), sources: z.array(z.string()).optional(),
    /** Pages of the web that the reply names. */
    webSources: z.array(WebSource).optional(),
    /** Earlier chats that the reply drew on. `eventId`: the first message named for that chat; null opens its end. */
    chats: z.array(z.object({ id, title: z.string(), eventId: id.nullable() })).max(5).optional(),
    /** What the program called the model that answered, when that is another one than `model`, which was asked for. */
    answeredBy: z.string().max(300).optional(),
    /** The server wrote these calls for the person. The model did not choose them. */
    startedBy: z.literal("person").optional(),
  }) }),
  z.object({ ...base, kind: z.literal("tool"), body: z.object({
    callId: z.string(), name: z.string(), ok: z.boolean(), text: z.string(), summary: z.string(), spill: z.string().optional(), detail: z.unknown().optional(),
  }) }),
  /** Text given to the model outside a user message: a permission change, an offered skill, a new file. */
  z.object({ ...base, kind: z.literal("notice"), body: z.object({ text: z.string(), label: z.string(), /** Pictures that the model program did not accept, which are left out from here on. */ pictures: z.array(id).optional(), /** The person's condition, only with the label `goal`. */ goal: z.string().max(mostGoalLetters).optional(), /** It holds text that the person did not write. */ outside: z.boolean().optional(), /** Names of what of the person's own went into it. */ private: z.array(z.string()).optional(), /** Only with the label `commands`: where commands run from here on, as `sandbox`, `built-in`, `none` or `runner:` and the id of the computer. */ place: z.string().optional() }) }),
  /** Collapses older tool results to one line each. */
  z.object({ ...base, kind: z.literal("trim"), body: z.object({ collapsed: z.array(z.string()) }) }),
]);
export type ConversationEvent = z.infer<typeof ConversationEvent>;

/** Which helper asks, when it is not the conversation itself. */
const helper = z.object({ id: z.string(), kind: z.string() }).optional();
/** Something the conversation is waiting for the user to decide. */
export const PendingRequest = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("question"), id, conversationId: id, helper, question: z.string(), options: z.array(z.string()) }),
  z.object({
    kind: z.literal("permission"), id, conversationId: id, helper, tool: z.string(), title: z.string(),
    /** The exact command or change. */
    subject: z.string(), subjectKind: z.enum(["command", "diff", "text"]), reason: z.string(),
    /** Offered as an "always allow" rule, which needs the password. */
    rule: z.string().nullable(), destructive: z.boolean(),
    /** The words of a tick that settles the same question for the rest of the conversation. Without them there is no tick. */
    remember: z.string().nullable().optional(),
    /** Only a person who is signed in with a browser can agree to it. A program with a key can still decline. */
    personOnly: z.boolean().optional(),
  }),
  /** A connector asks for a few values. */
  z.object({
    kind: z.literal("form"), id, conversationId: id, helper, connector: z.string(), message: z.string(),
    fields: z.array(z.object({ name: z.string(), label: z.string(), help: z.string(), type: z.enum(["text", "number", "boolean", "choice"]), options: z.array(z.string()), required: z.boolean(), initial: z.string() })),
  }),
  /** A connector asks the user to open an address outside this app. */
  z.object({ kind: z.literal("link"), id, conversationId: id, helper, connector: z.string(), message: z.string(), url: z.string() }),
  /** The assistant wants to change something in this app itself. Nothing else is changed than what is listed here, and it is asked every time. */
  z.object({
    kind: z.literal("change"), id, conversationId: id, helper, title: z.string(),
    /** `from` is null for something new, `to` for something that goes away. */
    lines: z.array(z.object({ label: z.string(), from: z.string().nullable(), to: z.string().nullable() })),
    /** Values only the person knows. They go to the server with the answer, never to the assistant. */
    secrets: z.array(z.object({ name: z.string(), label: z.string(), help: z.string(), required: z.boolean() })),
    note: z.string(), needsPassword: z.boolean(), destructive: z.boolean(),
    /** It changes something for all people on the server. */
    everyone: z.boolean(),
    /** The conversation holds text the person did not write, which may have led the assistant to this. */
    tainted: z.boolean(),
  }),
  /**
   * A command waits for the computer that its workspace runs commands on. It goes on by itself when that is connected again. With `asking` the computer
   * is there and asks its person about what the work wants to do in a folder of its own: `command` is empty then and `here` null.
   */
  z.object({
    kind: z.literal("device"), id, conversationId: id, helper, title: z.string(), device: z.object({ id, name: z.string() }), command: z.string(),
    /** Where this server would run it instead, once the person says so. Null: nowhere. */
    here: z.enum(["sandbox", "built-in"]).nullable(),
    /** What the computer wants to know. The words are its own, with characters that hide or turn text made visible. It goes away when it was answered there. */
    asking: z.object({
      subject: z.string(), subjectKind: z.enum(["diff", "command", "text"]), since: z.string(),
      /** Whether it can be answered here too. Otherwise only at the computer. */
      answerable: z.boolean(),
    }).optional(),
  }),
]);
export type PendingRequest = z.infer<typeof PendingRequest>;

export const ContextUse = z.object({
  window: z.number(), used: z.number(), trimAt: z.number(), compactAt: z.number(),
  parts: z.array(z.object({ name: z.string(), tokens: z.number() })),
  /** Whether earlier messages are summarised without being asked, and whether that is happening now. */
  automatic: z.boolean(), compacting: z.boolean(),
  /** The chosen level is passed and enough can be won, so the next request compacts first. */
  due: z.boolean(),
  /** The model program did not say how much the model takes, so the window is this app's own assumption. */
  assumed: z.boolean(),
  /** The model all this is about. It differs from the conversation's own after an answer from another model. */
  model: ModelRef.optional(),
  /** Estimated room of each skill's instructions in the window, those of closed skills included until the next compaction. */
  skills: z.array(z.object({ name: z.string(), tokens: z.number() })).optional(),
  /**
   * While another model is chosen for the next message. `used`: about what it would read without a summary. `summary`: who would write one first, the model
   * that answers now (`old`) or, because that one cannot be reached, the chosen one (`new`); `blocked` when the chat is too long for it and auto-compact is off.
   * `pictures`: how many it is not shown, because it cannot see.
   */
  next: z.object({ model: ModelRef, used: z.number(), window: z.number(), assumed: z.boolean(), summary: z.enum(["none", "old", "new", "blocked"]), pictures: z.number().int() }).optional(),
});
export type ContextUse = z.infer<typeof ContextUse>;
export const ContextItem = z.object({ name: z.string(), tokens: z.number() });
export type ContextItem = z.infer<typeof ContextItem>;
/** What a conversation was given, by name. What is on demand takes no room until the assistant looks it up. */
export const ContextLists = z.object({
  tools: z.array(ContextItem), mcpTools: z.array(ContextItem), mcpToolsOnDemand: z.array(ContextItem), skills: z.array(ContextItem), skillsOnDemand: z.array(ContextItem), memories: z.array(ContextItem),
  /** The kinds of helper the assistant can use. Their names stand in the description of a tool. */
  helpers: z.array(z.string()),
});
export type ContextLists = z.infer<typeof ContextLists>;


/** Where a skill was fetched from. */
export const SkillOrigin = z.object({
  /** Of the git host, such as https://github.com. */ address: z.string(), repository: z.string(), /** Empty for the repository itself. */ folder: z.string(),
  /** The branch or tag it follows; null for the default branch. */ ref: z.string().nullable(), commit: z.string(), at: time,
  /** Its name on the list that ships with the app, while it follows that list. */ picked: z.string().nullable(),
});
export type SkillOrigin = z.infer<typeof SkillOrigin>;

const skillFacts = {
  name: z.string(), description: z.string(), licence: z.string(), loadCommands: z.array(z.string()), tools: z.array(z.string()),
  /** Tools the skill asks for that this app does not have. */
  missingTools: z.array(z.string()), unsupported: z.array(z.string()), tokens: z.number(), warnings: z.array(z.string()),
};
export const Skill = z.object({
  ...skillFacts, id: z.string(), source: z.enum(["bundled", "user", "project", "plugin"]), projectId: id.nullable(), enabled: z.boolean(), pinned: z.boolean(), shadowedBy: z.string().nullable(),
  compatibility: z.string(), argumentHint: z.string(), pathTriggers: z.array(z.string()), modelMayActivate: z.boolean(), userMayActivate: z.boolean(), separateContext: z.boolean(), loadConsent: z.boolean(),
  /** Null for a skill that was not fetched. */ origin: SkillOrigin.nullable(), /** Whether a newer version was there when the person last asked. */ newer: z.boolean(),
  /** The offer it was added from, while that lasts. `newer`: something else is offered there now. */ offer: z.object({ id, newer: z.boolean() }).nullable(),
});
export type Skill = z.infer<typeof Skill>;
/** What an upload or a fetched skill contains, shown before anything is installed. */
export const SkillScan = z.object({
  ...skillFacts, stagingId: z.string(), files: z.array(z.string()), scripts: z.array(z.string()), instructions: z.string(), replaces: z.boolean(),
  origin: SkillOrigin.nullable(), /** The id of the skill this is a newer version of. */ updates: z.string().nullable(), /** Where the skill that would be replaced came from. */ replacedOrigin: SkillOrigin.nullable(),
  /** Against the skill that would be replaced; null without one. */ changes: z.array(z.object({ path: z.string(), state: z.enum(["new", "changed", "removed"]) })).nullable(),
  /** The licence of the repository was added, because the skill has none of its own. */ licenceAdded: z.boolean(),
});
export type SkillScan = z.infer<typeof SkillScan>;
/** "Always allow" for one command in one workspace. */
export const ApprovalRule = z.object({ id, workspaceId: id.nullable(), workspace: z.string(), rule: z.string(), createdAt: time });
export type ApprovalRule = z.infer<typeof ApprovalRule>;

export const ProjectFile = z.object({ id, name: z.string(), mediaType: z.string(), bytes: z.number(), tokens: z.number(), state: z.enum(["ready", "unreadable"]), problem: z.string(), addedAt: time });
export type ProjectFile = z.infer<typeof ProjectFile>;
export const Project = z.object({
  id, version: z.number(), name: z.string(), instructions: z.string(),
  /** The project's memory: Markdown the user edits freely and `note` proposes additions to. */
  notes: z.string(),
  memory: z.boolean(), createdAt: time, updatedAt: time, files: z.array(ProjectFile),
  /** The workspace its agent work happens in, unless another is chosen. */
  workspaceId: id.nullable(),
});
export type Project = z.infer<typeof Project>;
export const Memory = z.object({
  id, version: z.number(), text: z.string(), createdAt: time, conversationId: id.nullable(), conversationTitle: z.string(),
  /** Where it was brought over from, and with which list. Null for the others. */
  source: z.string().nullable().default(null), importId: id.nullable().default(null),
});
export type Memory = z.infer<typeof Memory>;
export const MemoryProposal = z.object({ id, scope: z.enum(["project", "everywhere"]), projectId: id.nullable(), text: z.string(), conversationId: id, createdAt: time, /** The name of the helper that wants to note it for its next runs. Then it is no memory. */ helper: z.string().nullable().optional() });
export type MemoryProposal = z.infer<typeof MemoryProposal>;

export const PanelType = z.enum(["markdown", "code", "html", "svg", "diagram", "sheet", "slides"]);
export type PanelType = z.infer<typeof PanelType>;
/** Files that a server can make of an item. */
export const ExportFormat = z.enum(["docx", "pptx", "xlsx", "csv", "md"]);
export type ExportFormat = z.infer<typeof ExportFormat>;
/** Something that is shown beside the conversation, with its versions. The person's own changes gather in one until the model knows of it. */
export const PanelItem = z.object({
  id, conversationId: id, type: PanelType, title: z.string(), language: z.string(), versions: z.array(z.object({ number: z.number().int(), at: time, by: z.enum(["model", "user"]), /** SHA-256 of its text. */ hash: z.string() })), updatedAt: time,
  /** It may hold text the person did not write. */
  outside: z.boolean(),
  /** The assistant may read what was entered in the page. */
  dataOpen: z.boolean(),
  /** Size of the newest version. */
  bytes: z.number(),
});
export type PanelItem = z.infer<typeof PanelItem>;

export const ToolSetting = z.enum(["ask", "allow", "block"]);
export type ToolSetting = z.infer<typeof ToolSetting>;
/** How an MCP server is reached. Values that are secret are only named here; the values themselves are never sent back. */
export const ServerTransport = z.discriminatedUnion("type", [
  z.object({ type: z.literal("program"), command: z.string().min(1).max(500), args: z.array(z.string().max(4000)).max(100), environment: z.record(z.string(), z.string().max(4000)), secretEnvironment: z.array(z.string().max(200)) }),
  z.object({ type: z.literal("remote"), url: z.string().max(2000), headers: z.record(z.string(), z.string().max(4000)), secretHeaders: z.array(z.string().max(200)), /** Empty to have the app register itself. `{origin}` in it stands for the address the browser uses. */ clientId: z.string().max(500),
    /** The client ID has a secret, which is a value named `client_secret`. For a shared MCP server only an administrator can give it. */
    clientSecret: z.boolean().optional(),
    /** The permissions to ask for at the sign-in. Without any, the person chooses, or the service decides. */
    scopes: z.array(z.string().max(300)).max(50).optional() }),
]);
export type ServerTransport = z.infer<typeof ServerTransport>;
const hostPort = z.string().max(300).regex(/^[^\s/:]+:\d{1,5}$/);
const place = z.object({ url: z.string().max(2000) }).nullable();
/** Mail, calendars, contacts and files at a provider, which the server's own code speaks to. The password is a secret and stands nowhere in here. */
export const AccountTransport = z.object({
  type: z.literal("account"), provider: z.string().max(60), user: z.string().max(300),
  mail: z.object({ imap: hostPort, smtp: hostPort.nullable(), smtpSecurity: z.enum(["tls", "starttls"]), from: z.string().max(300), /** The name for the mailbox, where that is another than for the rest. */ user: z.string().max(300).optional() }).nullable(),
  /** With `link`, only the server of a calendar that is read through a secret address. The address itself is a secret like the password. */
  calendar: z.object({ url: z.string().max(2000), link: z.literal(true).optional() }).nullable(), contacts: place, files: place,
  /** SHA-256 of a home server's own certificate that the person agreed to. */
  certificate: z.string().max(100).nullable(),
});
export type AccountTransport = z.infer<typeof AccountTransport>;
/** Every server that an account names, as `host:port`, each once. */
export function accountHosts({ mail, calendar, contacts, files }: AccountTransport): string[] {
  const places = [calendar, contacts, files].flatMap((each) => (each ? [new URL(each.url)] : []));
  return [...new Set([mail?.imap ?? [], mail?.smtp ?? [], places.map((url) => `${url.hostname}:${url.port || (url.protocol === "https:" ? 443 : 80)}`)].flat())];
}
/** The kinds of connection: an MCP server, or an account. */
export const ConnectorTransport = z.discriminatedUnion("type", [...ServerTransport.options, AccountTransport]);
export type ConnectorTransport = z.infer<typeof ConnectorTransport>;
export const ConnectorName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,59}$/, "Use up to 60 letters, digits, spaces, dots, dashes or underscores.");
export const Connector = z.object({
  id, version: z.number(), name: z.string(), scope: z.enum(["shared", "personal"]),
  /** `built-in` is this app's own MCP server, which can be switched off but not changed or removed. */
  transport: z.union([ConnectorTransport, z.object({ type: z.literal("built-in") })]),
  /** Shared connectors: everyone uses the administrator's credential, and calls are recorded per person. */
  sharedCredential: z.boolean(), enabled: z.boolean(), alwaysLoad: z.boolean(),
  /** Whether the model is shown the pictures that its tools return. Not there for the app's own, which returns none. */
  pictures: z.boolean().optional(),
  state: z.enum(["off", "needs-values", "needs-consent", "installing", "starting", "ready", "needs-sign-in", "needs-host", "failed"]),
  problem: z.string(),
  /** Of a program: `server`, or the id of the person's computer that it runs on. */
  runsOn: z.string().optional(),
  /** What the person is being asked to agree to: the exact command, or the host. On another computer its first line says which. */
  consent: z.string(),
  missingValues: z.array(z.string()), hosts: z.array(z.string()),
  /** Of a program on the list that ships with the app: what it is known to need. Only a proposal, until the person agrees to hosts. */
  suggestedHosts: z.array(z.string()).optional(), workspaces: z.array(id), wantsHost: z.string(), signedIn: z.boolean(),
  /** The permission, or several with spaces between them, for lack of which the service refused something. Empty when it did not say which. */
  wantsScope: z.string().optional(),
  tools: z.array(z.object({
    name: z.string(), description: z.string(),
    /** What holds now. "Allow" is for exactly the tool that was allowed, so it turns into "ask" when the tool changes. */
    setting: ToolSetting,
    /** Known to only look. What the server says of itself does not count. */
    looks: z.boolean().optional(),
    /** `always`: it asks each time and cannot be set to "allow". */
    asks: z.enum(["setting", "always"]).optional(),
    /** It was allowed, and has become another tool since. */
    changed: z.boolean().optional(),
    /** False for one that its server made only for pages of its own. The assistant neither sees nor calls it. */
    forModel: z.boolean().optional(),
    /** Stands for exactly this tool. Sent back with "Allow", so that nothing is allowed that was not shown. */
    hash: z.string().optional(),
  })),
  prompts: z.array(z.object({ name: z.string(), description: z.string(), arguments: z.array(z.object({ name: z.string(), required: z.boolean() })) })),
  protocol: z.string(), log: z.array(z.string()),
  /** The workspace whose file named it. Only conversations of that workspace have it. */
  workspaceId: id.nullable().optional(),
  /** The plugin that brought it. It is agreed to as the plugin says it, and changed only with the plugin. */
  plugin: z.object({ id, name: z.string() }).optional(),
  /** The entry of the list of services it was added from. */
  serviceId: z.string().optional(),
  /** What that service is called, and where access is taken back there, when that is known. */
  serviceName: z.string().optional(), manageUrl: z.string().optional(),
  /** When this person signed in, and the permissions that the service gave, as far as that is known. */
  signedInAt: time.optional(), grantedScopes: z.array(z.string()).optional(),
  /** When a tool of it was last called for this person, outside incognito conversations. */
  lastUsedAt: time.nullable().optional(),
});
export type Connector = z.infer<typeof Connector>;
/** A connector found in an imported config or bundle, not saved yet. */
export const ConnectorDraft = z.object({
  name: z.string(), transport: ServerTransport,
  /** Values the user must give, with what the bundle or config says about them. */
  wanted: z.array(z.object({ name: z.string(), title: z.string(), help: z.string(), secret: z.boolean(), required: z.boolean(), initial: z.string() })),
  bundleId: z.string().nullable(), description: z.string(), warnings: z.array(z.string()),
  /** Only where programs cannot run: what does the work of a known one. `serviceId` is an entry of the list of services that this person can see. */
  instead: z.object({ serviceId: z.string().nullable(), text: z.string() }).nullable().optional(),
});
export type ConnectorDraft = z.infer<typeof ConnectorDraft>;

/** A folder where an agent works: on the server, or on a computer of the person. It belongs to one person. */
export const Workspace = z.object({
  id, version: z.number(), name: z.string(), kind: z.enum(["clone", "upload", "scratch", "offered", "held"]), origin: z.string(),
  /** Until trusted, its instruction files and connector configs are not read. */
  trusted: z.boolean(), bytes: z.number(), limitBytes: z.number(), createdAt: time, lastUsedAt: time,
  /** Hosts its commands may reach, from the administrator's list. */
  hosts: z.array(z.string()),
  /** A clone, fetch or push that is running now. */
  busy: z.string(), problem: z.string(),
  git: z.object({ branch: z.string(), changed: z.number(), ahead: z.number(), behind: z.number(), /** Only the newest commits are here. */ partial: z.boolean().optional() }).nullable(), instructionFiles: z.array(z.string()),
  /** What a person should know about a clone, such as files that were not fetched. */
  notes: z.array(z.string()).optional(),
  /** Where the commands of agents that work in it run. */
  commands: CommandStatus.optional(),
  /** The computer that was chosen for its commands. Absent or null: this server. */
  commandsOn: id.nullable().optional(),
  /**
   * Only for the kind `offered`: a folder of the server's machine that the administrator offers to this person. The files lie where they always were,
   * so their size is not counted. `problem` says why it cannot be used now, `undo` whether a change here can be put back.
   */
  offered: z.object({ name: z.string(), writable: z.boolean(), problem: z.string(), undo: z.boolean() }).optional(),
  /**
   * Only for the kind `held`: a folder that lies on a computer of this person. Everything here is what that computer said last, and it alone decides
   * what may be done in the folder. `away`: it is not connected. `gone`: it does not link the folder any more, or does not belong to the server.
   * `mode` is the most that it allows, and `undo` says whether it can put changes back.
   */
  held: z.object({ deviceId: id, deviceName: z.string(), state: z.enum(["online", "away", "paused", "gone"]), mode: PermissionMode, undo: z.boolean() }).optional(),
  /** Only for a copy: the workspace it was made of. Its hosts, its rules for commands and its sign-in for git count here, and the copy is trusted only while both are. */
  copyOf: id.nullable().optional(),
  /** Only for a copy: the conversation it was made for, the branch that was made in it, and how many files changed in it since; null where that was not counted. */
  copy: z.object({ conversationId: id.nullable(), madeAt: time, branch: z.string().nullable(), changed: z.number().int().nullable() }).nullable().optional(),
});
export type Workspace = z.infer<typeof Workspace>;
/** A workspace made from an archive. `leftOut` counts what no workspace gets: devices, hard links and links that lead out of it. */
export const UploadedWorkspace = Workspace.extend({ leftOut: z.number() });
export type UploadedWorkspace = z.infer<typeof UploadedWorkspace>;
/** Newest work first; `more` when there are others that are not in the list. `local` is false for a branch that so far is only on the git host, as of the last fetch. */
export const Branches = z.object({ current: z.string(), more: z.boolean(), branches: z.array(z.object({ name: z.string(), local: z.boolean() })) });
export type Branches = z.infer<typeof Branches>;
export const FileEntry = z.object({ name: z.string(), path: z.string(), kind: z.enum(["file", "folder", "link"]), bytes: z.number() });
export type FileEntry = z.infer<typeof FileEntry>;
/** What an agent conversation changed since it began. `diff` is a unified diff, empty for binary files. */
export const FileChange = z.object({ path: z.string(), status: z.enum(["added", "modified", "deleted"]), added: z.number(), removed: z.number(), binary: z.boolean(), diff: z.string() });
export type FileChange = z.infer<typeof FileChange>;
export const TodoItem = z.object({ text: z.string(), state: z.enum(["open", "doing", "done"]) });
export type TodoItem = z.infer<typeof TodoItem>;
export const BackgroundCommand = z.object({ handle: z.string(), command: z.string(), running: z.boolean(), exitCode: z.number().nullable() });
export type BackgroundCommand = z.infer<typeof BackgroundCommand>;
/** What a helper is doing at this moment. `queued`: it waits for the model. `about` is the file, command or search a tool is busy with. */
export const HelperActivity = z.object({ what: z.enum(["queued", "thinking", "writing", "preparing", "tool"]), tool: z.string(), about: z.string() });
export type HelperActivity = z.infer<typeof HelperActivity>;
/** How far the helpers of the `delegate` call that is running now have come. Times are in milliseconds, so that no clock but the server's counts. */
export const HelperProgress = z.object({
  callId: z.string(),
  /** Since the call began. */
  ms: z.number(),
  tasks: z.array(z.object({
    id: z.string(), helper: z.string(), state: z.enum(["waiting", "running", "asking", "done", "failed", "skipped", "stopped"]),
    /** When it started, counted from the beginning of the call, and how long it has run or took. Null and 0 when it has not started. */
    startedMs: z.number().nullable(), ms: z.number(),
    now: HelperActivity.optional(),
    /** One line of its report, once it has ended. */
    said: z.string().optional(),
  })),
});
export type HelperProgress = z.infer<typeof HelperProgress>;
/** One tool call of a helper, in a few words. */
export const HelperStep = z.object({ n: z.number().int(), tool: z.string(), about: z.string(), state: z.enum(["running", "done", "failed"]), summary: z.string() });
export type HelperStep = z.infer<typeof HelperStep>;
/** What one helper has done so far, for a person who looks at it. Everything in it is cut to a fixed size. */
export const HelperWork = z.object({
  callId: z.string(), taskId: z.string(),
  /** The newest steps, and how many came before them. */
  steps: z.array(HelperStep), earlier: z.number().int(),
  /** The end of what it wrote last. */
  text: z.string(), textCut: z.boolean(),
  report: z.object({ text: z.string(), cut: z.boolean() }).nullable(),
});
export type HelperWork = z.infer<typeof HelperWork>;
/** What stays of a helper in the detail of the call's result, for the interface only: when it ran, one line of its report and its newest steps. */
export const HelperTrace = z.object({ id: z.string(), startedMs: z.number().nullable(), ms: z.number(), said: z.string(), steps: z.array(HelperStep), earlier: z.number().int() });
export type HelperTrace = z.infer<typeof HelperTrace>;

export const JobState = z.enum([
  "queued", "running", "waiting_approval", "waiting_answer",
  "waiting_device", // for a computer that is not connected
  "paused", "finished", "failed", "cancelled",
]);
export type JobState = z.infer<typeof JobState>;
export const JobLimits = z.object({ turns: z.number().int().min(1).max(1000), minutes: z.number().int().min(1).max(10_000) });
export type JobLimits = z.infer<typeof JobLimits>;
/** A conversation that runs without someone watching: agent work, or a chat. Its messages are those of its conversation. */
export const Job = z.object({
  id, conversationId: id, title: z.string(), prompt: z.string(), workspaceId: id, state: JobState, mode: PermissionMode, limits: JobLimits, scheduleId: id.nullable(),
  /** Place in the queue, from 1; null when not queued. */
  position: z.number().int().nullable(), createdAt: time, startedAt: time.nullable(), endedAt: time.nullable(), summary: z.string(), problem: z.string(),
  /** It may use the web, and searches there without asking. */
  web: z.boolean().optional(),
  /** Nothing means agent work. A chat has no workspace, and `workspaceId` holds the id of its conversation. */
  kind: z.enum(["agent", "chat"]).optional(),
  /** The project its conversation is in. Nothing means none. */
  projectId: id.optional(),
});
export type Job = z.infer<typeof Job>;
export const JobEvent = z.object({
  jobId: id, seq: z.number().int().nonnegative(), // strictly increasing per job
  at: time, kind: z.enum(["message", "tool_call", "tool_result", "approval", "state"]), body: z.unknown(),
});
export type JobEvent = z.infer<typeof JobEvent>;
export const Schedule = z.object({
  id, version: z.number(), name: z.string(), prompt: z.string(), workspaceId: id, mode: PermissionMode, model: ModelRef.nullable(), limits: JobLimits, enabled: z.boolean(),
  /** Five cron fields: minute hour day month weekday, in `timeZone`. */
  cron: z.string(), timeZone: z.string(), nextRunAt: time.nullable(), lastRunAt: time.nullable(), lastJobId: id.nullable(),
  /** Its jobs may use the web, and search there without asking. */
  web: z.boolean().optional(),
});
export type Schedule = z.infer<typeof Schedule>;

/** A message sent while the model works. It becomes the event with this id once the step under way is done. */
export const QueuedMessage = z.object({ id, text: z.string(), attachments: z.array(Attachment), about: MessageAbout.optional() });
export type QueuedMessage = z.infer<typeof QueuedMessage>;

export const ConversationView = z.object({
  conversation: Conversation, events: z.array(ConversationEvent), head: id.nullable(), pending: z.array(PendingRequest), context: ContextUse,
  /** Agent conversations: the visible task list and the commands running in the background. */
  todo: z.array(TodoItem), background: z.array(BackgroundCommand),
  /** Present while helpers are at work. */
  helpers: HelperProgress.optional(),
  /** Set when the conversation is a job. */
  jobId: id.nullable(),
  /** Skills that fit the first message, when the model used none. */
  suggestedSkills: z.array(z.string()),
  /** Text streamed so far in a reply that has not finished. */
  partial: z.object({ text: z.string(), reasoning: z.string(), tool: z.string() }).nullable(),
  /** Present while messages wait. */
  queued: z.array(QueuedMessage).optional(),
});
export type ConversationView = z.infer<typeof ConversationView>;

export const HostFunctionName = z.enum(["pick-folder", "pick-file", "save-file", "open-in-app", "notify", "open-browser", "link-folder"]);
export const HostFunction = z.object({ name: HostFunctionName, available: z.boolean(), via: z.enum(["browser", "host", "none"]), reason: z.string() });
export type HostFunction = z.infer<typeof HostFunction>;

/**
 * The shares of the window at which a person can have conversations compacted. Below the lowest, instructions, tools and the
 * summary itself would pass the level on their own. Above the highest, no room is left for a reply.
 */
export const compactionLevels = { lowest: 0.3, highest: 0.9, step: 0.05 } as const;

/** How replies are read aloud, and how the person speaks to the assistant. Always saved as a whole. */
export const VoiceSettings = z.object({
  dictateWith: z.enum(["auto", "server", "browser", "off"]),
  /** Such as `de`. Null: guessed from the text, or recognised by the model that hears it. */
  language: z.string().max(35).nullable(),
  readWith: z.enum(["device", "server"]),
  /** What the browser, or with `readWith` "server" the speech program, calls the voice. Empty, or not known on a device: one is chosen there. */
  voice: z.string().max(200),
  speed: z.number().min(0.7).max(1.5),
  /** Quiet that ends a turn of a spoken conversation, in ms. */
  pause: z.number().int().min(600).max(2000),
  interrupt: z.boolean(),
});
export type VoiceSettings = z.infer<typeof VoiceSettings>;

export const UserSettings = z.object({
  instructions: z.string().max(20_000), theme: z.enum(["system", "light", "dark"]),
  memory: z.object({ enabled: z.boolean(), approval: z.boolean() }),
  /** Whether the browser may show notifications. */
  notifications: z.boolean(),
  /** Whether a page plays two tones with a notification. */
  sound: z.boolean(),
  /** Whether a notification shows the beginning of what was said. Otherwise it only says that there is something. */
  noticeText: z.boolean(),
  /** When a conversation fills the window: summarise by itself, and at which share of it. */
  compaction: z.object({ automatic: z.boolean(), at: z.number().min(compactionLevels.lowest).max(compactionLevels.highest) }),
  /** Such as `Europe/Berlin`. It decides which day the model is told it is. Null until a page of this person has said it. */
  timeZone: z.string().max(100).nullable(),
  /** `inNewChats`: whether a new conversation begins with the web switched on. Null until the person has been told what that means. */
  web: z.object({ inNewChats: z.boolean().nullable(), askBeforeResearch: z.boolean() }),
  /** Whether the assistant may search and read the person's earlier chats. */
  pastChats: z.boolean(),
  /** For new chats and new agent work that name none. Null: the server's main model, and medium effort. A model that cannot be chosen now is passed over and kept. */
  newChat: z.object({ model: ModelRef.nullable(), effort: ReasoningEffort.nullable() }),
  voice: VoiceSettings,
  /** Whose name a commit carries that the person makes here. Empty until they have said it. `forAssistant`: the assistant's own commits carry it too. */
  git: z.object({ name: z.string().max(200), email: z.string().max(200), forAssistant: z.boolean() }),
});
export type UserSettings = z.infer<typeof UserSettings>;

export const ServerSettings = z.object({
  offline: z.boolean(), allowedPrivate: z.array(z.string().max(300)).max(200), hostList: z.array(z.string().max(300)).max(500), requireSecondFactor: z.boolean(),
  updateCheck: z.boolean().nullable(),
  /** Whether the assistant may look at and, when the person agrees, change this app's own setup. */
  builtInMcp: z.boolean(),
  /** Whether commands may be interpreted by the built-in shell where the sandbox cannot run them. */
  builtInEngine: z.boolean(),
  /** Whether people may show copies of single items and chats to others who have an account here. `address`: also an address that anyone can open. */
  sharing: z.enum(["off", "people", "address"]),
  /** Who may add computers that work for this server. */
  computers: z.enum(["nobody", "administrators", "everyone"]),
  limits: z.object({ openChats: z.number().int().min(1).max(100), runningJobs: z.number().int().min(1).max(50), turns: z.number().int().min(1).max(500),
    minutes: z.number().int().min(1).max(10_000), workspaceBytes: z.number().min(1e6).max(1e13), personBytes: z.number().min(1e6).max(1e14) }),
});
export type ServerSettings = z.infer<typeof ServerSettings>;

export const ServerInfo = z.object({
  version: z.string(), protocolVersion: z.number(), user: User, hostFunctions: z.array(HostFunction),
  /** The command sandbox of this machine. `commands` says where commands run when nothing more is known, such as which workspace. */
  sandbox: z.object({ available: z.boolean(), reason: z.string() }), commands: CommandStatus.optional(), /** Whether git works with workspaces, in the sandbox or without it. */ git: z.boolean().optional(), offline: z.boolean(), panelOrigin: z.string(), modelReady: z.boolean(),
  /** The server requires a second factor and this person has none: everything but adding one is refused. */
  mustAddSecondFactor: z.boolean(),
  /** Parts of the product this build has; the interface shows only these. */
  features: z.array(z.string()),
  /** The formats this build can make of an item. `exportsOf` says which suit which kind. */
  exports: z.array(ExportFormat).optional(),
  /** What the administrator allows of sharing, so that every page knows. */
  sharing: ServerSettings.shape.sharing,
  /** Who could open an address for anyone: devices at home, or the whole internet. Only while such addresses are allowed. */
  reach: z.enum(["home", "public"]).optional(),
  /** Whether this person may add computers. */
  mayAddComputers: z.boolean().optional(),
});
export type ServerInfo = z.infer<typeof ServerInfo>;

/** One thing to set up. `where` is a screen's address in the interface, empty when there is none; `tool` is the built-in MCP server's tool that helps, if one does. */
export const SetupStep = z.object({
  id: z.enum(["model", "model-roles", "address", "second-factor", "people", "mcp", "project", "memory", "web", "backup"]), title: z.string(),
  state: z.enum(["done", "todo", "optional", "not-yours"]), where: z.string(), tool: z.string(),
});
export type SetupStep = z.infer<typeof SetupStep>;
export const SetupStatus = z.object({ steps: z.array(SetupStep), summary: z.string() });
export type SetupStatus = z.infer<typeof SetupStatus>;

/** What the update check found. `configured` is false in a build that names no version file. */
export const UpdateState = z.object({ configured: z.boolean(), current: z.string(), latest: z.string().nullable(), newer: z.boolean(), notes: z.string(), checkedAt: time.nullable(), problem: z.string() });
export type UpdateState = z.infer<typeof UpdateState>;

export const AuditEntry = z.object({ id: z.number(), at: time, user: z.string(), action: z.string(), detail: z.string() });
export type AuditEntry = z.infer<typeof AuditEntry>;
export const ConnectionLogEntry = z.object({
  id: z.number(), at: time, user: z.string(), purpose: z.string(), host: z.string(), port: z.number(), allowed: z.boolean(), reason: z.string(), bytesUp: z.number(), bytesDown: z.number(),
});
export type ConnectionLogEntry = z.infer<typeof ConnectionLogEntry>;
export const SearchHit = z.object({ conversationId: id, title: z.string(), eventId: id.nullable(), excerpt: z.string(), at: time });
export type SearchHit = z.infer<typeof SearchHit>;
