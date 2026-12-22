import type { PanelItem } from "@newharness/protocol";
import { z } from "zod";
import type { Panel } from "../panel/panel.ts";
import type { UserSpaces } from "../users/space.ts";
import { defineTool } from "./tool.ts";

export const panelTool = (spaces: UserSpaces, panel: Panel, changed: (userId: string, item: PanelItem) => void) => defineTool({
  name: "panel",
  description: "Show a document, code file, web page, SVG or Mermaid diagram beside the chat. Use it for things the user will keep or edit, not for short answers. An html page must be complete in one file with its own style and script; it has no network, but may load /panel-lib/chart.js (Chart.js) or /panel-lib/d3.js.",
  kinds: ["chat", "agent"],
  parameters: z.object({
    action: z.enum(["create", "update"]), id: z.string().optional().describe("The item to update"), type: z.enum(["markdown", "code", "html", "svg", "diagram"]).optional().describe("For create"),
    title: z.string().max(200).optional(), language: z.string().max(40).optional().describe("For code"), content: z.string().min(1).describe("The whole content, also when updating"),
  }),
  run: async ({ action, id, type, title, language, content }, { userId, conversation }) => {
    const space = spaces.get(userId);
    let item: PanelItem;
    if (action === "update") {
      const items = panel.list(space, conversation.id);
      const target = items.find((entry) => entry.id === id) ?? items.find((entry) => entry.title === title) ?? (id === undefined && items.length === 1 ? items[0] : undefined);
      if (!target) return { ok: false, text: items.length ? `Say which item to update. The items are: ${items.map((entry) => `${entry.id} "${entry.title}"`).join(", ")}.` : "There is nothing to update yet. Use action create.", summary: "no such item" };
      item = panel.update(space, conversation.id, target.id, content, title);
    } else {
      if (!type) return { ok: false, text: "Give a type: markdown, code, html, svg or diagram.", summary: "no type" };
      item = panel.create(space, conversation.id, { type, title: title?.trim() || "Untitled", content, language: language ?? "" });
    }
    changed(userId, item);
    const version = item.versions.at(-1)?.number ?? 1;
    return { text: `Shown to the user as "${item.title}", id ${item.id}, version ${version}. Do not repeat its content in your reply.`, summary: `${action === "create" ? "made" : "updated"} "${item.title}"`, detail: { itemId: item.id, version, title: item.title, type: item.type } };
  },
});
