import { z } from "zod";
import { type AccessOf, id, method, none } from "../method.ts";

export const SearchProvider = z.enum(["none", "brave", "tavily", "searxng", "wikipedia"]);
export type SearchProvider = z.infer<typeof SearchProvider>;

/** What the administrator chose for the web. It is off with `pages: false` and `provider: "none"`; every service for searching sets `pages` to true. The key is never told, only that there is one. */
export const WebSettings = z.object({
  pages: z.boolean(), provider: SearchProvider, /** Of a SearXNG server. */ address: z.string().max(500), hasKey: z.boolean(), usedThisMonth: z.number().int(),
  country: z.string().regex(/^([a-z]{2})?$/), language: z.string().regex(/^[a-z]{2,3}$/),
  searchesPerMonth: z.number().int().min(10).max(1_000_000), searchesPerPersonPerDay: z.number().int().min(1).max(10_000),
  /** Never opened, with everything below them. */
  blockedSites: z.array(z.string().max(300)).max(500),
});
export type WebSettings = z.infer<typeof WebSettings>;
/** What everybody may know. `service` is a name for people, such as "Brave Search" or "SearXNG at search.home"; empty without one. */
export const WebStatus = z.object({ pages: z.boolean(), provider: SearchProvider, service: z.string(), searchesLeftToday: z.number().int(), problem: z.string() });
export type WebStatus = z.infer<typeof WebStatus>;

/** A page of the web in a conversation. Its number never comes to mean another page. */
export const WebPage = z.object({
  number: z.number().int(), address: z.string(), site: z.string(), title: z.string(), date: z.string().nullable(),
  from: z.enum(["person", "search", "link", "research"]), state: z.enum(["found", "read", "failed"]), problem: z.string(), at: z.string(), characters: z.number().int(),
});
export type WebPage = z.infer<typeof WebPage>;
/**
 * A page that a reply names by its number, once for each page, and whether the figures and quotations of the sentences that name it stand there.
 * `missing` holds those that do not. `quote` is the passage of the page closest to the first such sentence, or to the first that names it.
 * Of a page that was not read `readAt` is empty, and address and title are too when they may not be kept.
 */
export const WebSource = z.object({
  number: z.number().int(), address: z.string(), site: z.string(), title: z.string(), date: z.string().nullable(), readAt: z.string(),
  check: z.enum(["ok", "no-page", "not-read", "missing"]), missing: z.array(z.string()).max(10), quote: z.string().max(300),
  /**
   * Which of the page's numbers stand in a sentence with something that is missing, when not all do. `count` says how often the reply names the page
   * outside of code. `at` holds places among those, in the order of the text and from 0, and `missing` what is missing from the sentence they stand in.
   */
  places: z.object({ count: z.number().int(), doubts: z.array(z.object({ at: z.array(z.number().int()), missing: z.array(z.string()).max(10) })) }).optional(),
});
export type WebSource = z.infer<typeof WebSource>;

export const webMethods = {
  "web.status": method(none, WebStatus),
  "web.settings": method(none, WebSettings),
  /** What is left out stays as it is. An empty `key` removes the saved one, and so does another service without a key of its own. */
  "web.saveSettings": method(WebSettings.omit({ hasKey: true, usedThisMonth: true }).partial().extend({ key: z.string().max(500).optional(), allowPrivate: z.boolean().optional() }), WebSettings),
  /** Makes one search, which counts like any other. */
  "web.test": method(none, z.object({ ok: z.boolean(), results: z.number().int(), ms: z.number().int(), problem: z.string() })),
  "web.pages": method(z.object({ conversationId: id }), z.array(WebPage)),
  "web.pageText": method(z.object({ conversationId: id, number: z.number().int().min(1) }), z.object({ page: WebPage, text: z.string() })),
};
export const webAccess = {
  "web.status": "read", "web.settings": "read", "web.saveSettings": "change", "web.test": "change", "web.pages": "read", "web.pageText": "read",
} as const satisfies AccessOf<typeof webMethods>;
export const webEvents = [
  /** The administrator changed the settings of the web. */
  z.object({ type: z.literal("web.changed") }),
] as const;
