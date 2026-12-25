import { z } from "zod";
import { type AccessOf, done, id, method } from "../method.ts";

/**
 * A shell that a person opened in one of their workspaces. It goes on while no page shows it. `endedWhy` is empty when the shell ended by itself, and then `exitCode` says how.
 * `kind`: a screen that programs draw on, or the built-in shell, which takes one line at a time.
 */
export const Terminal = z.object({
  id, workspaceId: id, name: z.string(), kind: z.enum(["screen", "lines"]), cols: z.number().int(), rows: z.number().int(), state: z.enum(["starting", "running", "ended"]),
  /** Something other than the shell itself is running in it. */
  busy: z.boolean(), exitCode: z.number().int().nullable(), endedWhy: z.string(),
});
export type Terminal = z.infer<typeof Terminal>;

const cols = z.number().int().min(2).max(400);
const rows = z.number().int().min(1).max(200);
const seq = z.number().int().min(0);

export const terminalsMethods = {
  /** Those of the workspace, also ones that ended lately, the oldest first. */
  "terminals.list": method(z.object({ workspaceId: id }), z.array(Terminal)),
  "terminals.open": method(z.object({ workspaceId: id, cols, rows }), Terminal),
  /**
   * From then on this page gets `terminal.output`. The text is what was printed after `afterSeq`, as far as it is still kept, and `seq` is the number of its last part.
   * Parts with a higher number can arrive before this answer does. `cut`: something between `afterSeq` and the text is no longer kept.
   */
  "terminals.attach": method(z.object({ id, afterSeq: seq.optional() }), z.object({ text: z.string(), seq: z.number().int(), cut: z.boolean() })),
  "terminals.detach": method(z.object({ id }), done),
  /** What was typed. In one of lines, one whole line, which is refused while another runs, or the character U+0003 alone, which stops the one that runs. */
  "terminals.input": method(z.object({ id, text: z.string().max(65_536) }), done),
  "terminals.resize": method(z.object({ id, cols, rows }), done),
  /** The page has drawn everything up to this part. A terminal whose output no page draws waits. */
  "terminals.seen": method(z.object({ id, seq }), done),
  /** Ends it when it still runs, and forgets it. */
  "terminals.close": method(z.object({ id }), done),
};
export const terminalsAccess = {
  "terminals.list": "browser", "terminals.open": "browser", "terminals.attach": "browser", "terminals.detach": "browser", "terminals.input": "browser", "terminals.resize": "browser", "terminals.seen": "browser", "terminals.close": "browser",
} as const satisfies AccessOf<typeof terminalsMethods>;
export const terminalsEvents = [
  /** To pages that attached. The numbers rise by one. */
  z.object({ type: z.literal("terminal.output"), id, seq: z.number().int(), text: z.string() }),
  /** To every page of the person. One that was closed comes as ended for the last time. */
  z.object({ type: z.literal("terminal.changed"), terminal: Terminal }),
] as const;
