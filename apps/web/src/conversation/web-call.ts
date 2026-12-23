import { type ToolCall, WebPage } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { argument } from "./describe-call.ts";

const words = strings.web.row;

const Facts = WebPage.pick({ number: true, site: true, title: true, state: true, problem: true });
export type PageFacts = Pick<WebPage, "number" | "site" | "title" | "state" | "problem">;
/** What became of a search or a page. The core sends these facts for the interface only, so nothing about them is certain. */
export type WebFacts = { web: "search" | "page"; pages: PageFacts[] };

export function webFacts(detail: unknown): WebFacts | null {
  const { web, pages } = (typeof detail === "object" && detail !== null ? detail : {}) as Record<string, unknown>;
  if (web !== "search" && web !== "page") return null;
  return { web, pages: (Array.isArray(pages) ? pages : []).flatMap((page) => { const read = Facts.safeParse(page); return read.success ? [read.data] : []; }) };
}

const savedPage = /^\/web\/(\d+)(?:\/(\d+))?$/, fullAddress = /^https?:\/\//i;
/** Whether a call is about the web, by what it asks for or by what came back. */
export function isWebCall(call: ToolCall, detail: unknown): boolean {
  const path = argument(call, "path");
  return (call.name === "find" && argument(call, "kind") === "web") || (call.name === "read" && (savedPage.test(path) || fullAddress.test(path))) || webFacts(detail) !== null;
}

function placeOf(path: string): string {
  const [, page, link] = savedPage.exec(path) ?? [];
  return page === undefined ? path : link === undefined ? words.page(page) : words.link(link, page);
}

/** The first two by name. A third alone is named too, because counting it takes as much room. */
function sites(pages: readonly PageFacts[]): string {
  const names = [...new Set(pages.map(({ site }) => site))];
  const [last = "", ...before] = names.length > 3 ? [words.more(names.length - 2), names[1], names[0]] : names.toReversed();
  return before.length > 0 ? words.and(before.toReversed().join(", "), last) : last;
}

/** What the closed line of a call says: what it does, what it brought, or without a result only what was asked for. */
export function sentenceOf(call: ToolCall, facts: WebFacts | null, running: boolean): string {
  const query = argument(call, "query"), place = placeOf(argument(call, "in"));
  if (facts) {
    const read = facts.pages.filter(({ state }) => state === "read");
    if (facts.web === "search") return read.length > 0 ? words.read(sites(read)) : facts.pages.length > 0 ? words.noneRead(query) : words.foundNothing(query);
    return read.length === 0 ? words.notRead(sites(facts.pages) || placeOf(argument(call, "path"))) : query ? words.lookedFor(query, sites(read)) : words.read(sites(read));
  }
  const say = running ? words.doing : words.asked;
  return call.name !== "find" ? say.open(placeOf(argument(call, "path"))) : place ? say.look(query, place) : say.search(query);
}
