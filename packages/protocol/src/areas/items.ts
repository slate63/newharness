import { z } from "zod";
import * as e from "../entities.ts";
import { type AccessOf, done, id, method } from "../method.ts";

const title = z.string().trim().min(1).max(200);
const TextChange = z.tuple([z.number().int().min(0), z.number().int().min(0), z.string()]);

export const itemsMethods = {
  /** Without a conversation it is made in the library. */
  "panel.create": method(z.object({ conversationId: id.optional(), type: e.PanelType, title, language: z.string().max(40).optional(), content: z.string().max(1_000_000) }), e.PanelItem),
  /** Exactly one of `content` and `changes`: [from, to, insert] in the text with `baseHash`, ascending. `conflict` when the newest text is another. */
  "panel.save": method(z.object({ conversationId: id, id, baseHash: z.string().length(64), content: z.string().max(1_000_000).optional(), changes: z.array(TextChange).max(5000).optional() }), e.PanelItem),
  "panel.update": method(z.object({ conversationId: id, id, title: title.optional(), language: z.string().max(40).optional(), dataOpen: z.boolean().optional() }), e.PanelItem),
  "panel.delete": method(z.object({ conversationId: id, id }), done),
  /** Copies the newest version. The original stays. */
  "panel.copyTo": method(z.object({ conversationId: id, id, to: z.discriminatedUnion("place", [z.object({ place: z.literal("chat"), id }), z.object({ place: z.literal("new-chat") }), z.object({ place: z.literal("library") })]) }), e.PanelItem),
};
export const itemsAccess = { "panel.create": "change", "panel.save": "change", "panel.update": "change", "panel.delete": "change", "panel.copyTo": "change" } as const satisfies AccessOf<typeof itemsMethods>;
export const itemsEvents = [
  z.object({ type: z.literal("panel.deleted"), conversationId: id, id }),
] as const;
