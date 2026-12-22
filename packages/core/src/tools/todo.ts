import type { ConversationEvent, TodoItem } from "@newharness/protocol";
import { z } from "zod";
import { defineTool } from "./tool.ts";

export const todoTool = defineTool({
  name: "todo",
  description: "Keep the task list the user sees, for work of three steps or more. Send the whole list every time. Keep one item doing.",
  kinds: ["agent"],
  parameters: z.object({ items: z.array(z.object({ text: z.string().min(1).max(300), state: z.enum(["open", "doing", "done"]) })).max(40) }),
  run: async ({ items }) => {
    const left = items.filter((item) => item.state !== "done").length;
    return { text: left ? `Saved. ${left} left.` : "Saved. Everything is done.", summary: `task list: ${items.length - left} of ${items.length} done`, detail: { items } };
  },
});
/** The list as it stands on a branch. */
export function todoOn(path: readonly ConversationEvent[]): TodoItem[] {
  const event = path.findLast((entry) => entry.kind === "tool" && entry.body.name === "todo" && entry.body.ok);
  return event?.kind === "tool" ? ((event.body.detail as { items?: TodoItem[] } | undefined)?.items ?? []) : [];
}
