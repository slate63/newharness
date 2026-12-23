import { z } from "zod";
import { Attachment, Connector, ConnectorDraft, FileChange } from "../entities.ts";
import { type AccessOf, done, id, method } from "../method.ts";
import { Picture } from "./pictures.ts";

/** A file that a step of a conversation made (`chat`, `workspace`) or a tool handed over (`tool`). */
export const MadeFile = z.object({
  id, conversationId: id, /** The step that made it. Null for a helper's. */ eventId: id.nullable(), place: z.enum(["chat", "workspace", "tool"]), name: z.string(),
  /** As the model sees it, for example /received/plan.pdf. */
  path: z.string(),
  mediaType: z.string(), bytes: z.number(), picture: Picture.nullable(), changedAt: z.string(), /** It was deleted or renamed since. */ gone: z.boolean(),
});
export type MadeFile = z.infer<typeof MadeFile>;

/** An MCP server that the file `.mcp.json` of a workspace names. It is only offered: nothing runs before the person adds it. */
export const WorkspaceServer = z.object({
  key: z.string(), /** Of all the file says about it. */ hash: z.string(), state: z.enum(["new", "added", "changed", "removed", "declined", "blocked", "invalid"]), problem: z.string(),
  /** Without the values in the file that look secret. */
  draft: ConnectorDraft.nullable(),
  /** What is asked now, one fact to a line, and what was agreed to before. */
  consent: z.string(), agreed: z.string(), connectorId: id.nullable(),
});
export type WorkspaceServer = z.infer<typeof WorkspaceServer>;

/**
 * What a conversation changed in its workspace. `snapshots` holds everything, `edits` only what the assistant's own tools wrote. `why` says why there
 * are no snapshots, or that nothing has changed; `reason` adds to it what the server knows, for people to read.
 */
export const ChangesOverview = z.object({
  source: z.enum(["snapshots", "edits"]), why: z.enum(["", "not-here", "too-large", "failed", "expired", "nothing-yet"]), reason: z.string(),
  /** Since when, if that is not the beginning of the conversation. */
  since: z.string().nullable(), /** Whether the files as a whole can go back to an earlier message. */ rewind: z.boolean(),
  /** A diff is empty when all of them together would be too much to send. The counts are there all the same. */
  changes: z.array(FileChange.extend({ undo: z.boolean() })),
});
export type ChangesOverview = z.infer<typeof ChangesOverview>;

/** What files take before they are packed. Git history is `.git`, and packages are `node_modules`, `.venv` and `__pycache__`, at any depth. */
export const Sizes = z.object({ bytes: z.number(), files: z.number(), gitBytes: z.number(), packageBytes: z.number(), /** False when counting was ended early. */ whole: z.boolean() });
export type Sizes = z.infer<typeof Sizes>;
/** What an archive is made without. */
export const LeaveOut = z.array(z.enum(["git", "packages"])).max(2);
export type LeaveOut = z.infer<typeof LeaveOut>;

/** One entry of the file, exactly as it was shown. */
const entry = { id, key: z.string().max(200), hash: z.string().length(64) };

export const filesMethods = {
  /** Nothing is listed before the workspace is trusted. `problem` says why the file as a whole cannot be read. */
  "workspaces.servers": method(z.object({ id }), z.object({ problem: z.string(), servers: z.array(WorkspaceServer) })),
  /** The newest files, at most 500. `bytes` is what those take that are still there. */
  "files.list": method(z.object({ conversationId: id }), z.object({ files: z.array(MadeFile), bytes: z.number(), more: z.boolean() })),
  /** `text` is null for a file that is no text or is over 1 MB. */
  "files.text": method(z.object({ conversationId: id, id }), z.object({ text: z.string().nullable(), bytes: z.number() })),
  "files.download": method(z.object({ conversationId: id, /** Left out: all as one archive. */ id: id.optional() }), z.object({ ticket: z.string() })),
  /** Copies a file into a project, a folder of a workspace ("" is its top), or as text the side panel. It replaces nothing, and `name` is the one that was free. */
  "files.keep": method(
    z.object({ conversationId: id, id, to: z.union([z.object({ projectId: id }), z.object({ workspaceId: id, folder: z.string().max(1000) }), z.object({ panel: z.literal(true) })]) }),
    z.object({ name: z.string() }),
  ),
  /** Copies a file into an attachment for the message being written. */
  "files.attach": method(z.object({ conversationId: id, id }), Attachment),
  /** Agrees to an entry, saves it and switches it on. `values` are those that `draft.wanted` names; a secret one that is left out is taken from the file. */
  "workspaces.addServer": method(z.object({ ...entry, values: z.record(z.string(), z.string().max(20_000)) }), Connector),
  /** Not now: holds until the entry changes. */
  "workspaces.declineServer": method(z.object(entry), done),
  "changes.overview": method(z.object({ conversationId: id }), ChangesOverview),
  /** What a download of the workspace, or of a folder in it, would hold. `busy`: an agent is working in it. */
  "workspaces.sizes": method(z.object({ id, path: z.string().max(4000).optional() }), Sizes.extend({ busy: z.boolean() })),
  /** What an export would hold with all workspaces. Git history and packages are those of the workspaces. */
  "account.exportSizes": method(z.object({}), Sizes.extend({ workspaces: z.array(Sizes.extend({ id, name: z.string() })) })),
};
export const filesAccess = {
  "workspaces.servers": "read", "workspaces.addServer": "change", "workspaces.declineServer": "change", "changes.overview": "read", "workspaces.sizes": "read", "account.exportSizes": "read", "files.list": "read", "files.text": "read", "files.download": "read", "files.keep": "change", "files.attach": "change",
} as const satisfies AccessOf<typeof filesMethods>;
export const filesEvents = [
  /** To connections that opened the conversation: a step made or changed files, or a tool handed one over. */
  z.object({ type: z.literal("files.changed"), conversationId: id }),
] as const;
