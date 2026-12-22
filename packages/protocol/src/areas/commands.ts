import { z } from "zod";
import { type AccessOf, id } from "../method.ts";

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

export const commandsMethods = {};
export const commandsAccess = {} as const satisfies AccessOf<typeof commandsMethods>;
export const commandsEvents = [] as const;
