import { z } from "zod";
import { ConnectorDraft } from "../entities.ts";
import { type AccessOf, id, method } from "../method.ts";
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

export const filesMethods = {
  /** Nothing is listed before the workspace is trusted. `problem` says why the file as a whole cannot be read. */
  "workspaces.servers": method(z.object({ id }), z.object({ problem: z.string(), servers: z.array(WorkspaceServer) })),
};
export const filesAccess = { "workspaces.servers": "read" } as const satisfies AccessOf<typeof filesMethods>;
export const filesEvents = [] as const;
