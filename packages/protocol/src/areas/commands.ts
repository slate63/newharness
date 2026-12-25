import { z } from "zod";
import { type AccessOf, done, id, method } from "../method.ts";

/** Where the commands of a conversation run. */
export const CommandStatus = z.object({
  engine: z.enum(["sandbox", "built-in", "runner", "none"]),
  /** Why nothing runs, or why not in the sandbox. Empty when there is nothing to say. */
  reason: z.string(),
  /** Whether a command can go on in the background there. */
  background: z.boolean(),
  /** Whether hosts can be allowed for commands there. */
  network: z.boolean(),
  /** The other computer they run on. One that was chosen stays chosen while it is away. */
  device: z.object({ id, name: z.string(), online: z.boolean() }).nullable(),
});
export type CommandStatus = z.infer<typeof CommandStatus>;

export const commandsMethods = {
  /** What a command in the background has printed: the last 200,000 characters. `more`: it printed more before them. */
  "background.output": method(z.object({ conversationId: id, handle: z.string().max(20) }), z.object({ text: z.string().max(200_000), more: z.boolean() })),
  /** Deletes the copy of a workspace on the computer that its commands run on, with all that lies only there. The next command makes a new one. */
  "workspaces.clearCopy": method(z.object({ id }), done),
  /** Where an MCP server that is a program runs for this person: on one of their computers, or with null on the server. The place is part of what is agreed to, so it then waits for a new agreement. */
  "connectors.runOn": method(z.object({ id, device: id.nullable() }), done),
};
export const commandsAccess = { "background.output": "read", "workspaces.clearCopy": "browser", "connectors.runOn": "browser" } as const satisfies AccessOf<typeof commandsMethods>;
export const commandsEvents = [
  /** To connections that opened the conversation: its work waits until the state of the files is saved. Only when that takes more than a moment. */
  z.object({ type: z.literal("snapshots.saving"), conversationId: id, on: z.boolean() }),
] as const;
