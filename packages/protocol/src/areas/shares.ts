import { z } from "zod";
import * as e from "../entities.ts";
import { type AccessOf, done, id, method, none } from "../method.ts";

/** Exactly what the others are shown: a copy, made when it was shared. It names no project, workspace or file, and no page of the web. */
export const SharedCopy = z.object({
  kind: z.enum(["item", "chat"]), title: z.string(), /** The name of who shares it. */ by: z.string(), at: z.string(), revision: z.number().int(), endsAt: z.string().nullable(),
  /** The branch that was shown, without attachments, tools, reasoning and notices. `leftOut` names what is missing at a message. */
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string(), at: z.string(), leftOut: z.array(z.string()) })),
  items: z.array(z.object({ type: e.PanelType, title: z.string(), language: z.string(), content: z.string() })),
  /** The chat holds text from the web, or an item of the copy was written while such text was there. */
  webText: z.boolean(),
});
export type SharedCopy = z.infer<typeof SharedCopy>;
/** A share as its owner sees it. `problem` says why it stopped following. */
export const Share = z.object({
  id, kind: z.enum(["item", "chat"]), title: z.string(), conversationId: id, itemId: id.nullable(), audience: z.enum(["people", "everyone", "address"]), people: z.array(z.object({ id, name: z.string() })),
  follows: z.boolean(), revision: z.number().int(), bytes: z.number(), problem: z.string(), createdAt: z.string(), endsAt: z.string().nullable(),
});
export type Share = z.infer<typeof Share>;
export const SharedWithMe = z.object({ id, kind: z.enum(["item", "chat"]), title: z.string(), by: z.string(), at: z.string(), endsAt: z.string().nullable(), /** Not opened yet. */ isNew: z.boolean() });
export type SharedWithMe = z.infer<typeof SharedWithMe>;
/** After how many days a share ends. Null: never. */
const days = z.union([z.literal(7), z.literal(30), z.literal(90)]).nullable();
export const ShareAudience = z.discriminatedUnion("to", [z.object({ to: z.literal("people"), people: z.array(id).min(1).max(50) }), z.object({ to: z.literal("everyone") }), z.object({ to: z.literal("address") })]);
export type ShareAudience = z.infer<typeof ShareAudience>;
/** `secret` and the whole `address` with it are for a copy that anyone can open. They are given once, when the address is made. */
const Shared = Share.extend({ secret: z.string().nullable(), address: z.string().nullable().optional() });

export const sharesMethods = {
  /** The other people of this server who can be shared with. */
  "people.list": method(none, z.array(z.object({ id, name: z.string() }))),
  /** Exactly the copy that sharing would make, and the lines in it that look like a password or key. With `itemId` the copy of that item alone. */
  "shares.preview": method(z.object({ conversationId: id, itemId: id.optional() }), z.object({ copy: SharedCopy, secrets: z.array(z.string()) })),
  /** What the person shares. */
  "shares.list": method(none, z.array(Share)),
  "shares.withMe": method(none, z.array(SharedWithMe)),
  "shares.open": method(z.object({ id }), SharedCopy),
  /** An address for the isolated frame that shows one item of a copy. With `scripts: false` a page's own script never runs. */
  "shares.frame": method(z.object({ id, index: z.number().int().min(0), theme: z.enum(["light", "dark"]), scripts: z.boolean() }), z.object({ url: z.string(), scripts: z.boolean(), reason: z.string() })),
  /** `despiteSecrets`: the person saw the lines that look like a password or key and shares anyway. */
  "shares.create": method(z.object({ conversationId: id, itemId: id.optional(), audience: ShareAudience, follows: z.boolean(), days, despiteSecrets: z.boolean().optional() }), Shared),
  "shares.update": method(z.object({ id, audience: ShareAudience.optional(), follows: z.boolean().optional(), days: days.optional(), despiteSecrets: z.boolean().optional() }), Shared),
  "shares.withdraw": method(z.object({ id }), done),
  /** Makes the copy the person's own: an item goes into their library, a chat becomes a new one of theirs. */
  "shares.copy": method(z.object({ id }), z.object({ conversationId: id, itemId: id.nullable() })),
};
export const sharesAccess = {
  "people.list": "read", "shares.preview": "read", "shares.list": "read", "shares.withMe": "read", "shares.open": "read", "shares.frame": "read", "shares.copy": "change",
  "shares.create": "browser", "shares.update": "browser", "shares.withdraw": "browser",
} as const satisfies AccessOf<typeof sharesMethods>;
export const sharesEvents = [
  /** To the owner and to those it is shared with. */
  z.object({ type: z.literal("shares.changed") }),
] as const;
