import { z } from "zod";
import { ConnectorDraft } from "../entities.ts";
import { type AccessOf, method, none } from "../method.ts";
import { Service } from "./services.ts";

/** An MCP server of somebody else's that a person can look at and then add. Everything in it but `category`, `checked` and `notes` is what its publisher says, and showing it contacts nobody. */
export const MarketEntry = z.object({
  /** Within its list. */
  id: z.string().max(300), title: z.string().max(100), /** One sentence. */ summary: z.string().max(400), publisher: z.string().max(200),
  /** Where its source is. Empty when it names none. */
  repository: z.string().max(500), site: z.string().max(500), licence: z.string().max(100), version: z.string().max(100),
  runs: z.enum(["program", "remote"]),
  /** What it needs to reach, as far as that is known. */
  hosts: z.array(z.string().max(300)).max(20),
  notes: z.array(z.string().max(400)).max(10),
  /** The ways to add it. They go through `connectors.save` like those of a file. Empty when it cannot be used here, and `problem` says why. */
  drafts: z.array(ConnectorDraft).max(4), problem: z.string().max(300),
});
export type MarketEntry = z.infer<typeof MarketEntry>;
/** One of the list that ships with the app. It names one version of a project on GitHub. */
export const PickedServer = MarketEntry.extend({
  category: Service.shape.category, /** The day its source was read for this list, as 2026-12-24. */ read: z.iso.date(), /** The day somebody ran it with this app. Empty when nobody has yet. */ checked: z.string(),
});
export type PickedServer = z.infer<typeof PickedServer>;

export const marketMethods = {
  /** The list that ships with the app. Asks nobody. */
  "market.picked": method(none, z.array(PickedServer)),
  /** The registry that the administrator entered. `address` is empty when there is none. */
  "market.registry": method(none, z.object({ address: z.string() })),
  /** An empty address removes it. `allowPrivate` lets the server reach it at a private address. */
  "market.saveRegistry": method(z.object({ address: z.string().max(500), allowPrivate: z.boolean().optional() }), z.object({ address: z.string() })),
  /** Sends the words to the registry. `cursor` is what the answer before gave as `next`. */
  "market.search": method(z.object({ query: z.string().max(100), cursor: z.string().max(500).optional() }), z.object({ entries: z.array(MarketEntry), next: z.string().nullable() })),
};
/** Only a signed-in page can use them: what a registry says never reaches the model from here. */
export const marketAccess = { "market.picked": "browser", "market.registry": "browser", "market.saveRegistry": "browser", "market.search": "browser" } as const satisfies AccessOf<typeof marketMethods>;
export const marketEvents = [/** The administrator chose another registry. */ z.object({ type: z.literal("market.changed") })] as const;
