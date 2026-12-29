import { z } from "zod";
import { addressEvents, addressMethods } from "./areas/address.ts";
import { marketEvents, marketMethods } from "./areas/market.ts";
import { skillSourcesEvents, skillSourcesMethods } from "./areas/skill-sources.ts";
import { chatsEvents, chatsMethods } from "./areas/chats.ts";
import { commandsEvents, commandsMethods } from "./areas/commands.ts";
import { commentsEvents, commentsMethods } from "./areas/comments.ts";
import { copiesEvents, copiesMethods } from "./areas/copies.ts";
import { desktopEvents, desktopMethods } from "./areas/desktop.ts";
import { devicesEvents, devicesMethods } from "./areas/devices.ts";
import { factoryEvents, factoryMethods } from "./areas/factory.ts";
import { filesEvents, filesMethods, LeaveOut } from "./areas/files.ts";
import { foldersEvents, foldersMethods } from "./areas/folders.ts";
import { helpersEvents, helpersMethods } from "./areas/helpers.ts";
import { hooksEvents, hooksMethods } from "./areas/hooks.ts";
import { importEvents, importMethods } from "./areas/import.ts";
import { itemsEvents, itemsMethods } from "./areas/items.ts";
import { languagesEvents, languagesMethods } from "./areas/languages.ts";
import { NoticeKind, noticesEvents, noticesMethods } from "./areas/notices.ts";
import { offersEvents, offersMethods } from "./areas/offers.ts";
import { Picture, picturesEvents, picturesMethods } from "./areas/pictures.ts";
import { pluginsEvents, pluginsMethods } from "./areas/plugins.ts";
import { previewsEvents, previewsMethods } from "./areas/previews.ts";
import { pullsEvents, pullsMethods } from "./areas/pulls.ts";
import { researchEvents, researchMethods } from "./areas/research.ts";
import { reviewsEvents, reviewsMethods } from "./areas/reviews.ts";
import { servicesEvents, servicesMethods } from "./areas/services.ts";
import { sharesEvents, sharesMethods } from "./areas/shares.ts";
import { startsEvents, startsMethods } from "./areas/starts.ts";
import { terminalsEvents, terminalsMethods } from "./areas/terminals.ts";
import { voiceEvents, voiceMethods } from "./areas/voice.ts";
import { webEvents, webMethods } from "./areas/web.ts";
import { workfilesEvents, workfilesMethods } from "./areas/workfiles.ts";
import * as e from "./entities.ts";
import { done, id, method, none } from "./method.ts";

/** One task of the `delegate` call that is running now in a conversation. */
const helper = z.object({ id, callId: z.string().min(1).max(500), taskId: id });
const username = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}._-]{0,39}$/u, "Use up to 40 letters, digits, dots, dashes or underscores.");
const password = z.string().min(10, "Use at least 10 characters.").max(200);

/** Requests made before there is a session, sent as plain HTTP under `/api`. */
export const signInRequests = {
  setup: z.object({ code: z.string().max(40), username, password }),
  signin: z.object({ username: z.string().max(100), password: z.string().max(200), secondFactor: z.string().max(10).optional() }),
  invitation: z.object({ code: z.string().max(40), username, password }),
  reset: z.object({ username: z.string().max(100), code: z.string().max(40), password }),
};
export const SignInState = z.object({
  state: z.enum(["setup", "signed-out", "signed-in"]), protocolVersion: z.number(),
  /** Set when a request was refused. */
  problem: z.string().optional(), retryAfterSeconds: z.number().optional(), needsSecondFactor: z.boolean().optional(),
});
export type SignInState = z.infer<typeof SignInState>;

/** The core's own requests. Those of an area stand in its file in `areas/`. */
export const coreMethods = {
  "server.info": method(none, e.ServerInfo),
  /** What is set up and what is left, for the person who asks. */
  "setup.status": method(none, e.SetupStatus),

  "account.sessions": method(none, z.array(e.Session)),
  "account.revokeSession": method(z.object({ id }), done),
  "account.changePassword": method(z.object({ password }), done),
  "account.startSecondFactor": method(none, z.object({ secret: z.string(), uri: z.string() })),
  "account.finishSecondFactor": method(z.object({ code: z.string().max(10) }), done),
  "account.removeSecondFactor": method(none, done),
  "account.export": method(z.object({ /** Left out: all. */ workspaces: z.array(id).max(10_000).optional(), /** Of the workspaces. */ leaveOut: LeaveOut.optional() }), z.object({ ticket: z.string() })),
  "account.deleteEverything": method(z.object({ username: z.string() }), done),

  /** Keys for programs. The answer to `create` is the only time the whole key is shown. */
  "apiKeys.list": method(none, z.array(e.ApiKey)),
  "apiKeys.create": method(z.object({ name: z.string().trim().min(1).max(80), access: e.KeyAccess, expiresAt: z.iso.datetime().nullable().optional() }), e.ApiKey.extend({ key: z.string() })),
  "apiKeys.remove": method(z.object({ id }), done),

  "settings.get": method(none, e.UserSettings),
  "settings.update": method(e.UserSettings.partial(), e.UserSettings),
  /** How much disk the caller's data takes. */
  "account.storage": method(none, z.object({ bytes: z.number(), mostBytes: z.number() })),
  "server.update": method(z.object({ checkNow: z.boolean().optional() }), e.UpdateState),
  "server.diagnostics": method(none, z.object({ ticket: z.string() })),
  "server.settings": method(none, e.ServerSettings),
  "server.updateSettings": method(e.ServerSettings.partial(), e.ServerSettings),
  "server.audit": method(z.object({ before: z.number().optional() }), z.array(e.AuditEntry)),
  "privacy.log": method(z.object({ before: z.number().optional() }), z.array(e.ConnectionLogEntry)),

  "models.connections": method(none, z.array(e.Connection)),
  "models.saveConnection": method(z.object({
    id: id.optional(), name: z.string().min(1).max(80), kind: e.ConnectionKind, address: z.string().max(500), key: z.string().max(500).optional(),
    scope: z.enum(["shared", "personal"]), enabled: z.boolean(),
    /** Left out: unchanged on an existing connection, the usual on a new one. */
    custom: e.ConnectionCustom.optional(),
    /** Replaces all extra headers. Left out: unchanged. Empty: none. */
    headers: z.record(z.string().min(1).max(100), z.string().max(2000)).optional(),
    /** Administrator only: also list this private address as allowed. */
    allowPrivate: z.boolean().optional(),
  }), e.Connection),
  "models.deleteConnection": method(z.object({ id }), done),
  "models.refresh": method(z.object({ id }), e.Connection),
  /**
   * Asks the program again how much its models take, or one of them, because a model can be loaded at any time. Often asked in a row, it asks
   * the program only now and then. What it learns arrives as `models.changed` and `conversation.context`. With `statesNothing` the program
   * answers but gives neither a length nor a maximum, so there is no use in asking again. With `now` a person asked, so the program is asked
   * at once, also at addresses that were missing a while ago.
   */
  "models.checkLengths": method(z.object({ id, model: z.string().max(300).optional(), now: z.boolean().optional() }), z.object({ statesNothing: z.boolean().optional() })),
  "models.probe": method(e.ModelRef, e.ConnectionModel),
  /** `contextByHand`: the length of this model alone, or null to have its program asked again. Left out: unchanged. */
  "models.updateModel": method(z.object({ ref: e.ModelRef, hidden: z.boolean().optional(), vision: z.boolean().optional(), sampling: e.Sampling.optional(), contextByHand: e.ConnectionModel.shape.contextByHand.unwrap().optional() }), e.ConnectionModel),
  "models.roles": method(none, e.ModelRoles),
  "models.setRoles": method(e.RoleChange, e.ModelRoles),

  "conversations.list": method(z.object({ archived: z.boolean().optional(), projectId: id.nullable().optional() }), z.array(e.Conversation)),
  "conversations.create": method(z.object({
    kind: e.ConversationKind, model: e.ModelRef.optional(), projectId: id.nullable().optional(), workspaceId: id.nullable().optional(), incognito: z.boolean().optional(),
    window: e.WindowName.optional(), effort: e.ReasoningEffort.optional(), mode: e.PermissionMode.optional(), instructions: z.string().max(20_000).optional(),
    /** Whether it may use the web. Left out, the person's setting for new chats counts. */
    web: z.boolean().optional(),
    /** Agent work in a copy of the workspace, which is made for it. The first message waits until it is there. */
    ownCopy: z.boolean().optional(),
    /** Agent work with a helper itself: one that can be used there, or the text of one that need not be kept. */
    helper: z.union([z.object({ id }), z.object({ text: z.string().max(32_768) })]).optional(),
  }), e.Conversation),
  /** Also subscribes this connection to the conversation's live events until `conversations.close`. */
  "conversations.open": method(z.object({ id, afterSeq: z.number().int().optional() }), e.ConversationView),
  "conversations.close": method(z.object({ id }), done),
  /** With `model`, that one answers from the next message on; the model in force takes such a choice back. Before the first message it replaces the model at once. */
  "conversations.update": method(z.object({
    id, title: z.string().min(1).max(200).optional(), pinned: z.boolean().optional(), archived: z.boolean().optional(), projectId: id.nullable().optional(),
    effort: e.ReasoningEffort.optional(), mode: e.PermissionMode.optional(), window: e.WindowName.optional(), web: z.boolean().optional(), model: e.ModelRef.optional(),
  }), e.Conversation),
  /** With `keepItems`, what was made in its side panel moves to the library first, with all versions. */
  "conversations.delete": method(z.object({ id, keepItems: z.boolean().optional() }), done),
  /**
   * While the conversation works, the message waits for the step under way and is then read before the next one; `eventId` names it already.
   * With `parentId`, the message starts a branch after that event (null: from the beginning).
   */
  "conversations.send": method(z.object({ id, text: z.string().max(400_000), attachments: z.array(id).max(20).optional(), parentId: id.nullable().optional(), /** Comments on lines that go along. With them the text may be empty. */ comments: z.array(id).max(50).optional(),
    /**
     * A passage of a side-panel item that the message is about. `baseHash` is the hash of the newest version; when the text is another one by now, the answer is `conflict`.
     * `from` and `to` count in the text as `panel.content` gives it, at most 8,000 characters. `part` is what a page shows, found in its source when it stands there once.
     */
    about: z.union([
      z.object({ itemId: id, baseHash: z.string().length(64), from: z.number().int().min(0), to: z.number().int().min(1) }),
      z.object({ itemId: id, baseHash: z.string().length(64), part: z.string().min(1).max(4000) }),
    ]).optional(),
    /** The person said it aloud and is going to hear the answer, which is asked for in a few short sentences and without reasoning. Only in a chat. */
    spoken: z.boolean().optional(),
  }), z.object({ eventId: id })),
  /** Takes back a message that still waits. It may be repeated, and fails only when the message was read. */
  "conversations.unsend": method(z.object({ id, eventId: id }), done),
  /** A copy of the conversation as it stands, to go on in without touching the original, which may be at work. Agent work goes on in the same workspace. */
  "conversations.fork": method(z.object({ id, /** Agent work goes on in a copy of the workspace. */ ownCopy: z.boolean().optional() }), e.Conversation),
  /** Answers an earlier user message again, as a branch; optionally with another model. */
  "conversations.regenerate": method(z.object({ id, eventId: id, model: e.ModelRef.optional() }), done),
  "conversations.selectBranch": method(z.object({ id, eventId: id }), z.object({ head: id })),
  "conversations.stop": method(z.object({ id }), done),
  /** Sets the condition that agent work goes on until, or clears it with null. Only from a browser. */
  "conversations.setGoal": method(z.object({ id, goal: z.string().trim().min(1).max(e.mostGoalLetters).nullable() }), done),
  /** What one helper has done so far. Also subscribes this connection to its work until `conversations.closeHelper` or the end of the call. */
  "conversations.openHelper": method(helper, e.HelperWork),
  "conversations.closeHelper": method(helper, done),
  /** Stops one helper; what needs its report is skipped, and the others go on. Answers once it has stopped. */
  "conversations.stopHelper": method(helper, done),
  /** Summarises earlier messages now. `keep` says what the summary must not lose. */
  "conversations.compact": method(z.object({ id, keep: z.string().max(2000).optional() }), done),
  "conversations.answer": method(z.object({
    id, requestId: id,
    answer: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("question"), text: z.string().max(20_000) }),
      z.object({ kind: z.literal("form"), accept: z.boolean(), values: z.record(z.string(), z.union([z.string().max(20_000), z.number(), z.boolean()])).optional() }),
      z.object({ kind: z.literal("link"), accept: z.boolean() }),
      z.object({ kind: z.literal("permission"), allow: z.boolean(), always: z.boolean().optional(), /** The tick of the card. It counts only when the card had one. */ remember: z.boolean().optional(), feedback: z.string().max(5000).optional() }),
      /** `values` are the secrets the card asked for. Agreeing needs the password when the card says so. */
      z.object({ kind: z.literal("change"), allow: z.boolean(), values: z.record(z.string(), z.string().max(20_000)).optional(), feedback: z.string().max(5000).optional() }),
      /** `here`: the commands of the workspace run on this server from now on, which only a person in a browser can say. Otherwise the command does not run. */
      z.object({
        kind: z.literal("device"), here: z.boolean().optional(),
        /** For a card with `asking`, in place of `here`: the answer to the computer's question. Only its person can give it, in a browser. */
        allow: z.boolean().optional(), feedback: z.string().max(2000).optional(),
      }),
    ]),
  }), done),
  "conversations.export": method(z.object({ id, format: z.enum(["markdown", "json"]) }), z.object({ ticket: z.string() })),
  "conversations.performance": method(z.object({ id }), z.array(z.object({ at: z.string(), label: z.string(), usage: e.Usage.nullable(), times: e.RequestTimes.nullable() }))),
  /** The names behind the parts of the context meter. */
  "conversations.contextLists": method(z.object({ id }), e.ContextLists),
  /** Stops following a skill in this conversation. */
  "conversations.dismissSkill": method(z.object({ id, skillId: z.string().max(200) }), done),

  /** Files are added with `POST /api/project-file?project=<id>&name=<file name>`, which returns a `ProjectFile`. */
  "projects.list": method(none, z.array(e.Project)),
  "projects.create": method(z.object({ name: z.string().min(1).max(120), instructions: z.string().max(20_000).optional() }), e.Project),
  "projects.update": method(z.object({ id, name: z.string().min(1).max(120).optional(), instructions: z.string().max(20_000).optional(), notes: z.string().max(100_000).optional(), memory: z.boolean().optional(), workspaceId: id.nullable().optional() }), e.Project),
  /** Its conversations stay, outside any project, unless they are to go too. Then `keepItems` moves what was made in their side panels to the library first. */
  "projects.delete": method(z.object({ id, conversations: z.boolean(), keepItems: z.boolean().optional() }), done),
  "projects.removeFile": method(z.object({ id, fileId: id }), done),
  "projects.downloadFile": method(z.object({ id, fileId: id }), z.object({ ticket: z.string() })),

  "attachments.remove": method(z.object({ conversationId: id, id }), done),

  "panel.list": method(z.object({ conversationId: id }), z.array(e.PanelItem)),
  "panel.content": method(z.object({ conversationId: id, id, version: z.number().int().optional() }), z.object({ version: z.number().int(), content: z.string(), hash: z.string() })),
  /** An address for the isolated frame. It carries no session and stops working after a short while; ask again to reload. With `present` it is for a tab of its own, and only for slides. With `print` it is for a tab that prints the item, always light; of a page it shows what is left without its scripts. */
  "panel.frame": method(z.object({ conversationId: id, id, version: z.number().int().optional(), theme: z.enum(["light", "dark"]), mode: z.enum(["show", "point", "print", "present"]).optional() }), z.object({
    url: z.string(),
    /** False when this browser cannot stop a page's script from reaching other hosts, so the page is shown without script. */
    scripts: z.boolean(),
    /** Whether what the person enters in a page is kept. */
    keeps: z.boolean(), /** Why a page's script does not run, or why nothing is kept. */ reason: z.string(),
  })),
  /** Steps back: an earlier version becomes the newest. */
  "panel.restore": method(z.object({ conversationId: id, id, version: z.number().int() }), e.PanelItem),
  /** `entered`: a page comes with what was entered in it, and puts that back where it is opened. */
  "panel.download": method(z.object({ conversationId: id, id, version: z.number().int().optional(), entered: z.boolean().optional() }), z.object({ ticket: z.string() })),

  /** Bundles go to `POST /api/connector-bundle?name=<file name>` (.mcpb), which returns a `ConnectorDraft`. */
  "connectors.list": method(none, z.array(e.Connector)),
  /** Reads a config file's text in the common `mcpServers` shape. Saves nothing. */
  "connectors.readConfig": method(z.object({ text: z.string().max(500_000) }), z.array(e.ConnectorDraft)),
  "connectors.save": method(z.object({
    id: id.optional(), name: e.ConnectorName, scope: z.enum(["shared", "personal"]), transport: e.ConnectorTransport,
    sharedCredential: z.boolean().optional(), bundleId: z.string().max(64).nullable().optional(),
    /** Values for `secretEnvironment`, `secretHeaders` and the wanted values of a draft. Left out ones keep what was saved. */
    values: z.record(z.string(), z.string().max(20_000)).optional(),
  }), e.Connector),
  "connectors.delete": method(z.object({ id }), done),
  /** Each person gives their own values for a shared connector. */
  "connectors.setValues": method(z.object({ id, values: z.record(z.string(), z.string().max(20_000)) }), e.Connector),
  "connectors.enable": method(z.object({ id, enabled: z.boolean() }), e.Connector),
  /** Agrees to the exact command or host shown, with any extra folders and hosts. */
  "connectors.consent": method(z.object({ id, consent: z.string(), hosts: z.array(z.string().max(300)).max(20).optional(), workspaces: z.array(id).max(20).optional() }), e.Connector),
  "connectors.allowHost": method(z.object({ id, host: z.string().max(300) }), e.Connector),
  "connectors.restart": method(z.object({ id }), e.Connector),
  "connectors.setTool": method(z.object({ id, tool: z.string().max(300), setting: e.ToolSetting, /** Of the tool as it was shown. "Allow" is refused when it is another by now. */ hash: z.string().max(100).optional() }), e.Connector),
  "connectors.setAlwaysLoad": method(z.object({ id, alwaysLoad: z.boolean() }), e.Connector),
  /** The address to open. The third party returns the browser to this server, or to an address that cannot be opened and is given to `connectors.finishSignIn`. */
  "connectors.signIn": method(z.object({
    id, /** What to ask for. An empty list lets the service decide. */ scopes: z.array(z.string().max(300)).max(50).optional(),
    /** The way back, in place of the one the server would choose. */ return: z.enum(["itself", "paste"]).optional(),
  }), z.object({
    url: z.string(),
    /** With `paste` the person copies the address the browser ends at. */
    return: z.enum(["itself", "paste"]), expiresAt: z.string(),
    /** Set when the person should choose first. `before` is what they chose the last time. Until they do, `url` asks for what the service would be asked for by itself. */
    choose: z.object({ offered: z.array(z.string()), before: z.array(z.string()) }).nullable(),
  })),
  /** `endedAtService` says whether the service confirmed that it ended the access. Left out when there was none. */
  "connectors.signOut": method(z.object({ id }), e.Connector.extend({ endedAtService: z.boolean().optional() })),
  "connectors.resources": method(z.object({ id }), z.array(z.object({ uri: z.string(), name: z.string(), description: z.string() }))),
  "connectors.attachResource": method(z.object({ id, uri: z.string().max(4000), conversationId: id }), e.Attachment.extend({ /** The other parts of the resource, each a file of its own. */ others: z.array(e.Attachment).max(9).optional() })),

  /** An uploaded folder or archive becomes a workspace: `POST /api/workspace?name=<file name>` (.zip, .tar, .tar.gz), which returns an `UploadedWorkspace`. */
  "workspaces.list": method(none, z.array(e.Workspace)),
  "workspaces.create": method(z.object({
    name: z.string().min(1).max(120), kind: z.enum(["scratch", "clone", "offered"]), url: z.string().max(2000).optional(), branch: z.string().max(200).optional(),
    /** For the kind `offered`: which folder of the server's machine. Asked for again, it gives the workspace that is there already. */
    offered: z.string().max(100).optional(),
    /** For a private repository. Kept in the secret store and used only by clone, fetch and push. */
    credential: z.object({ username: z.string().max(200), password: z.string().max(2000) }).optional(),
  }), e.Workspace),
  "workspaces.update": method(z.object({ id, name: z.string().min(1).max(120).optional(), trusted: z.boolean().optional(), hosts: z.array(z.string().max(300)).max(50).optional(), instructionsHash: z.string().length(64).optional(),
    /** The computer that its commands run on from now on, or null for this server. Only from a browser. */
    commandsOn: id.nullable().optional() }), e.Workspace),
  /**
   * What the question about trust shows: every instruction file and what it imports, whole, and the hash over them, which `workspaces.update` takes back with
   * `trusted`, so that nobody trusts anything they were not shown. `changed`: the person agreed to other files of this workspace before, and not to these.
   */
  "workspaces.instructions": method(z.object({ id }), z.object({ files: z.array(z.object({ path: z.string(), text: z.string() })), hash: z.string().length(64), changed: z.boolean() })),
  /** Hosts a person may choose from. */
  "workspaces.hostChoices": method(none, z.array(z.string())),
  "workspaces.git": method(z.object({ id, action: z.enum(["fetch", "fetch-all", "pull", "push"]), credential: z.object({ username: z.string().max(200), password: z.string().max(2000) }).optional(),
    /** For a push: the files that run on the host and that the person was shown, as `workspaces.gitFiles` names them. */
    workflows: z.array(z.string().max(1000)).max(50).optional() }), e.Workspace),
  "workspaces.branches": method(z.object({ id }), e.Branches),
  /** With `create`, a new branch from where the workspace is now, which takes changes that are not committed along. */
  "workspaces.switchBranch": method(z.object({ id, branch: z.string().min(1).max(200), create: z.boolean().optional() }), e.Workspace),
  "workspaces.files": method(z.object({ id, path: z.string().max(4000) }), z.array(e.FileEntry)),
  "workspaces.file": method(z.object({ id, path: z.string().max(4000) }), z.object({
    text: z.string().nullable(), bytes: z.number(), picture: Picture.nullable().optional(),
    /** Over the whole file, for `workspaces.saveFile`. Not there for a picture or for what is not shown. */
    hash: z.string().optional(), kind: z.enum(["text", "picture", "binary"]).optional(), lineEnds: z.enum(["lf", "crlf", "mixed"]).optional(), byteOrderMark: z.boolean().optional(),
    editable: z.boolean().optional(), /** Why it cannot be edited. */ why: z.string().optional(),
    /** It can make programs run or change what the assistant is told: ask before the first change. */
    actsLater: z.boolean().optional(),
  })),
  /** One file, or without a path the whole workspace as a zip. */
  "workspaces.download": method(z.object({ id, path: z.string().max(4000).optional(), leaveOut: LeaveOut.optional() }), z.object({ ticket: z.string() })),
  "workspaces.delete": method(z.object({ id }), done),
  /** Paths for `@` in an agent conversation. */
  "workspaces.findFiles": method(z.object({ id, query: z.string().max(300) }), z.array(z.string())),

  "changes.list": method(z.object({ conversationId: id }), z.array(e.FileChange)),
  "changes.revert": method(z.object({ conversationId: id, path: z.string().max(4000) }), z.array(e.FileChange)),
  /** Goes back to just before a message. The answer says what could not be covered. */
  "changes.rewind": method(z.object({ conversationId: id, eventId: id, what: z.enum(["files", "conversation", "both"]) }), z.object({ head: id.nullable(), notes: z.array(z.string()) })),
  "conversations.stopBackground": method(z.object({ id, handle: z.string().max(20) }), done),
  /** Leaves plan mode for the chosen one and tells the model to carry the plan out. */
  "conversations.approvePlan": method(z.object({ id, mode: z.enum(["ask", "accept-edits", "auto-run"]) }), done),
  /** Makes an agent conversation that starts from a summary of a chat. `files`: whether the files made in the chat are copied into the folder `from-chat` of the workspace. */
  "conversations.continueAsAgent": method(z.object({ id, workspaceId: id, files: z.boolean().optional() }), e.Conversation),

  "jobs.list": method(none, z.array(e.Job)),
  "jobs.create": method(z.object({ prompt: z.string().min(1).max(100_000), title: z.string().max(200).optional(), workspaceId: id, model: e.ModelRef.optional(), mode: e.PermissionMode, limits: e.JobLimits.partial().optional(), web: z.boolean().optional(), /** In a copy of the workspace, which is made for it. */ ownCopy: z.boolean().optional() }), e.Job),
  "jobs.pause": method(z.object({ id }), e.Job),
  "jobs.resume": method(z.object({ id }), e.Job),
  "jobs.cancel": method(z.object({ id }), e.Job),
  "jobs.setMode": method(z.object({ id, mode: e.PermissionMode }), e.Job),
  /** Moves a queued job to a place among the person's own queued jobs, from 1. */
  "jobs.move": method(z.object({ id, position: z.number().int().min(1) }), z.array(e.Job)),
  "jobs.delete": method(z.object({ id }), done),
  /** Everything after event `afterSeq`; live events follow as `job.event`. */
  "jobs.follow": method(z.object({ id, afterSeq: z.number().int().min(-1) }), z.array(e.JobEvent)),
  "schedules.list": method(none, z.array(e.Schedule)),
  "schedules.save": method(z.object({
    id: id.optional(), name: z.string().min(1).max(120), prompt: z.string().min(1).max(100_000), workspaceId: id, mode: e.PermissionMode, model: e.ModelRef.nullable().optional(), limits: e.JobLimits.partial().optional(),
    enabled: z.boolean(), cron: z.string().max(100), timeZone: z.string().max(100),
    /** Left out, it stays as it is. */
    web: z.boolean().optional(),
  }), e.Schedule),
  "schedules.delete": method(z.object({ id }), done),
  "schedules.runNow": method(z.object({ id }), e.Job),

  "users.list": method(none, z.array(e.User.extend({ sessions: z.number(), storageBytes: z.number() }))),
  "users.create": method(z.object({ username, password, role: e.Role }), e.User),
  /** A single-use code that lets one person make their own account. */
  "users.invite": method(z.object({ role: e.Role }), z.object({ code: z.string(), expiresAt: z.string() })),
  "users.invitations": method(none, z.array(z.object({ id, role: e.Role, expiresAt: z.string() }))),
  "users.withdrawInvitation": method(z.object({ id }), done),
  "users.update": method(z.object({ id, role: e.Role.optional(), disabled: z.boolean().optional() }), e.User),
  "users.resetCode": method(z.object({ id }), z.object({ code: z.string(), expiresAt: z.string() })),
  /** For someone who lost their authenticator. They are signed out everywhere and sign in with their password. */
  "users.removeSecondFactor": method(z.object({ id }), done),
  "users.endSessions": method(z.object({ id }), done),
  /** Removes the account and everything the person has on the server. */
  "users.delete": method(z.object({ id, username: z.string() }), done),

  "memory.list": method(z.object({ query: z.string().max(300).optional() }), z.array(e.Memory)),
  "memory.add": method(z.object({ text: z.string().min(1).max(500) }), e.Memory),
  "memory.edit": method(z.object({ id, text: z.string().min(1).max(500) }), e.Memory),
  "memory.delete": method(z.object({ id }), done),
  "memory.forgetEverything": method(none, done),
  "memory.proposals": method(none, z.array(e.MemoryProposal)),
  "memory.decide": method(z.object({ id, accept: z.boolean(), text: z.string().min(1).max(500).optional() }), done),

  /** Uploads go to `POST /api/skill?name=<file name>` (zip, .skill or SKILL.md) and return a `SkillScan`. */
  "skills.list": method(z.object({ projectId: id.nullable().optional() }), z.array(e.Skill)),
  "skills.contents": method(z.object({ id: z.string().max(200) }), z.array(z.object({ path: z.string(), text: z.string().nullable() }))),
  /** A file of a skill that is shown before it is added, and the same file of the skill it would replace. Null when there is none, or it is no text or too long to show. */
  "skills.stagedFile": method(z.object({ stagingId: z.string().max(64), path: z.string().max(1000) }), z.object({ text: z.string().nullable(), before: z.string().nullable() })),
  "skills.create": method(z.object({ name: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase letters, digits and single dashes.").max(64), description: z.string().min(1).max(1024) }), e.SkillScan),
  /** Scans a draft the model wrote in a conversation's folder. */
  "skills.stageDraft": method(z.object({ conversationId: id, path: z.string().max(1000) }), e.SkillScan),
  "skills.install": method(z.object({ stagingId: z.string().max(64), projectId: id.nullable().optional() }), e.Skill),
  "skills.discard": method(z.object({ stagingId: z.string().max(64) }), done),
  "skills.update": method(z.object({ id: z.string().max(200), enabled: z.boolean().optional(), pinned: z.boolean().optional(), loadConsent: z.boolean().optional() }), e.Skill),
  "skills.uninstall": method(z.object({ id: z.string().max(200) }), done),
  "permissions.rules": method(none, z.array(e.ApprovalRule)),
  "permissions.removeRule": method(z.object({ id }), done),

  "search": method(z.object({ query: z.string().min(1).max(300) }), z.array(e.SearchHit)),
} as const;

/** Every request the interface can make of a core. Sensitive ones also need `confirm` on the message. */
export const methods = {
  ...coreMethods,
  ...noticesMethods, ...filesMethods, ...picturesMethods, ...chatsMethods, ...importMethods, ...languagesMethods,
  ...webMethods, ...researchMethods, ...servicesMethods, ...commandsMethods, ...devicesMethods, ...itemsMethods,
  ...sharesMethods, ...addressMethods, ...voiceMethods, ...workfilesMethods, ...terminalsMethods, ...previewsMethods,
  ...commentsMethods, ...pullsMethods, ...reviewsMethods, ...helpersMethods, ...hooksMethods, ...pluginsMethods,
  ...startsMethods, ...copiesMethods, ...offersMethods, ...foldersMethods, ...desktopMethods, ...skillSourcesMethods, ...marketMethods, ...factoryMethods,
} as const;

export type Methods = typeof methods;
export type MethodName = keyof Methods;
export type Params<M extends MethodName> = z.input<Methods[M]["params"]>;
export type ParsedParams<M extends MethodName> = z.output<Methods[M]["params"]>;
export type Result<M extends MethodName> = z.output<Methods[M]["result"]>;

/** The core's own events. Those of an area stand in its file in `areas/`. */
export const coreEvents = [
  z.object({ type: z.literal("conversation.changed"), conversation: e.Conversation }),
  z.object({ type: z.literal("conversation.deleted"), id }),
  /** The next eight go only to connections that opened the conversation. */
  z.object({ type: z.literal("conversation.event"), event: e.ConversationEvent, head: id }),
  z.object({ type: z.literal("conversation.head"), id, head: id.nullable() }),
  z.object({ type: z.literal("conversation.delta"), id, part: z.enum(["text", "reasoning", "tool", "output"]), text: z.string() }),
  z.object({ type: z.literal("conversation.partial-cleared"), id }),
  z.object({ type: z.literal("conversation.context"), id, context: e.ContextUse }),
  z.object({ type: z.literal("conversation.pending"), id, pending: z.array(e.PendingRequest) }),
  z.object({ type: z.literal("conversation.queued"), id, queued: z.array(e.QueuedMessage) }),
  z.object({ type: z.literal("conversation.suggested-skills"), id, skills: z.array(z.string()) }),
  z.object({ type: z.literal("skills.changed") }),
  z.object({ type: z.literal("projects.changed") }),
  z.object({ type: z.literal("connectors.changed") }),
  z.object({ type: z.literal("workspaces.changed") }),
  z.object({ type: z.literal("job.changed"), job: e.Job }),
  z.object({ type: z.literal("job.deleted"), id }),
  z.object({ type: z.literal("job.event"), event: e.JobEvent }),
  z.object({ type: z.literal("schedules.changed") }),
  z.object({ type: z.literal("users.changed") }),
  /** To connections that opened the conversation. */
  z.object({ type: z.literal("conversation.work"), id, todo: z.array(e.TodoItem), background: z.array(e.BackgroundCommand), helpers: e.HelperProgress.optional() }),
  /** To the same connections, at a limited rate: what the helpers named here are doing now. Everything else about them comes with `conversation.work`. */
  z.object({ type: z.literal("conversation.helper-activity"), id, callId: z.string(), tasks: z.array(z.object({ id: z.string(), now: e.HelperActivity })) }),
  /** Only to connections that opened this helper, at a limited rate. Without `steps` those are as they were. */
  z.object({ type: z.literal("conversation.helper-work"), id, work: e.HelperWork.partial({ steps: true }) }),
  z.object({ type: z.literal("changes.changed"), conversationId: id }),
  z.object({ type: z.literal("panel.changed"), item: e.PanelItem }),
  z.object({ type: z.literal("memory.changed"), proposals: z.array(e.MemoryProposal) }),
  z.object({ type: z.literal("models.changed") }),
  /** The person's own settings, on whichever page or card they were changed. */
  z.object({ type: z.literal("settings.changed") }),
  z.object({ type: z.literal("server.changed"), offline: z.boolean(), modelReady: z.boolean() }),
  /** The helper is or is not carrying this user's traffic to another machine. */
  z.object({ type: z.literal("network.activity"), active: z.boolean() }),
  /** `show`: whether the page shows it itself, or asks the browser to. The server always says the three that may be missing. */
  z.object({ type: z.literal("notification"), id: id.optional(), kind: NoticeKind.optional(), show: z.enum(["notice", "toast"]).optional(), title: z.string(), body: z.string(), conversationId: id.optional() }),
] as const;

/** Pushed by the core to every connection the data belongs to. */
export const PushedEvent = z.discriminatedUnion("type", [
  ...coreEvents,
  ...noticesEvents, ...filesEvents, ...picturesEvents, ...chatsEvents, ...importEvents, ...languagesEvents,
  ...webEvents, ...researchEvents, ...servicesEvents, ...commandsEvents, ...devicesEvents, ...itemsEvents,
  ...sharesEvents, ...addressEvents, ...voiceEvents, ...workfilesEvents, ...terminalsEvents, ...previewsEvents,
  ...commentsEvents, ...pullsEvents, ...reviewsEvents, ...helpersEvents, ...hooksEvents, ...pluginsEvents,
  ...startsEvents, ...copiesEvents, ...offersEvents, ...foldersEvents, ...desktopEvents, ...skillSourcesEvents, ...marketEvents, ...factoryEvents,
]);
export type PushedEvent = z.infer<typeof PushedEvent>;

export const ErrorCode = z.enum(["invalid", "not-found", "refused", "password-required", "second-factor-required", "wrong-password", "conflict", "unavailable", "internal"]);
export type ErrorCode = z.infer<typeof ErrorCode>;
export const Confirmation = z.object({ password: z.string().max(200), secondFactor: z.string().max(10).optional() });

export const RequestMessage = z.object({ id: z.number().int(), method: z.string(), params: z.unknown(), confirm: Confirmation.optional() });
export type RequestMessage = z.infer<typeof RequestMessage>;
export const ServerMessage = z.union([
  z.object({ id: z.number().int(), result: z.unknown() }),
  z.object({ id: z.number().int(), error: z.object({ code: ErrorCode, message: z.string() }) }),
  z.object({ hello: z.object({ protocolVersion: z.number() }) }),
  z.object({ event: PushedEvent }),
]);
export type ServerMessage = z.infer<typeof ServerMessage>;
