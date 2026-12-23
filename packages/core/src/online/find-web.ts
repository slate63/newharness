import { comparable, type WebPage } from "@newharness/protocol";
import { visible } from "../built-in/words.ts";
import { asSource, quoteOutside } from "../conversation/source.ts";
import { markWebText } from "../conversation/web-text.ts";
import { UserError } from "../errors.ts";
import type { OfferedFind } from "../feature.ts";
import { askToLeave, cardLine } from "../permissions/leaving.ts";
import { lexicalScores } from "../search/rank.ts";
import type { Services } from "../server/services.ts";
import { today } from "../storage/settings.ts";
import { notAllowedLine, switchedOff, type ToolContext, type ToolOutput } from "../tools/tool.ts";
import type { UserSpace } from "../users/space.ts";
import { firstOf } from "./characters.ts";
import { bestPassages, between } from "./rank-passages.ts";
import { aboutPage, factsOf, noPage, ownWords } from "./read-web.ts";
import type { FoundPage } from "./search/adapter.ts";
import { webOn } from "./switch.ts";
import { searchWords, type Web } from "./web.ts";

/** What a result may take, in tokens, however large the window is. */
const mostTokens = 4000;
const perSite = 2, wantedPages = 4, mostTried = 8, msForPages = 8000;
/** With less than this for each page there is no use in showing all of them. */
const leastForPage = 150;
const longestSnippet = 300, wordsInSummary = 80;

/** A page after a search, with the title that may be stored. */
type Seen = { page: WebPage; title: string; snippet: string };

/** The results to look at: at most two of one site, those whose title and snippet say most about the words first. */
export function chosen(words: string, results: readonly FoundPage[]): FoundPage[] {
  const known = new Set<string>(), sites = new Map<string, number>();
  const few = results.filter(({ address }) => {
    const site = new URL(address).hostname.replace(/^www\./, ""), count = sites.get(site) ?? 0;
    if (known.has(comparable(address)) || count >= perSite) return false;
    known.add(comparable(address));
    sites.set(site, count + 1);
    return true;
  });
  const scores = lexicalScores(words, few.map(({ title, snippet }) => `${title} ${snippet}`));
  // Those that say the same stay in the order of the service.
  return few.map((result, index) => ({ result, score: scores[index] as number })).sort((a, b) => b.score - a.score).map(({ result }) => result);
}

/** Things on one line, as many as fit. */
function line(before: string, things: readonly string[], room: number): string {
  if (!things.length) return "";
  let text = before;
  for (const [index, thing] of things.entries()) {
    const next = `${index ? "," : ""} ${quoteOutside(thing)}`;
    if (text.length + next.length > room - 20) return `${text}${index ? " and" : ""} ${things.length - index} more`;
    text += next;
  }
  return text;
}

/** Searching the web, and searching in one saved page. */
export function webFind(services: Services, web: Web): OfferedFind {
  const isOn = (space: UserSpace, id: string) => web.ready("search") && webOn(space, id);

  /**
   * The best of the pages that were read, each as a source, below a line that says what they are, and then what became of the others. All of it
   * stays within the room, because a result that is cut in the middle could lose the end of a source.
   */
  async function show({ space, id, words, outputCap, signal }: { space: UserSpace; id: string; words: string; outputCap: number; signal: AbortSignal }, where: string, read: readonly Seen[], failed: readonly Seen[] = [], rest: readonly Seen[] = []): Promise<string> {
    const { date, weekday } = today(space), most = Math.floor(Math.min(outputCap, mostTokens) / 0.29);
    const head = `Web results for "${quoteOutside(firstOf(words, Math.floor(most / 4)))}"${where}. Today is ${weekday}, ${date}.`;
    const frame = ({ page, title }: Seen, text: string) => asSource(`web page ${page.number}`, text, factsOf(page, title));
    const named = ({ page }: Seen) => `[${page.number}] ${cardLine(page.site)}`;
    const ends = [
      line("Could not be read:", failed.map((each) => `${named(each)} (${visible(each.page.problem)})`), most / 5),
      line("Not opened:", rest.map(named), most / 8),
    ].filter(Boolean);
    let room = most - [head, ...ends].reduce((sum, text) => sum + text.length + 1, 0);

    // What the service said of the others, as far as it leaves the pages most of the room.
    let forSnippets = Math.floor(room / 4);
    for (const each of rest) {
      if (!each.title && !each.snippet) continue;
      const about = frame(each, firstOf(each.snippet, longestSnippet)), taken = about.length + 1;
      if (taken > forSnippets) continue;
      ends.push(about);
      forSnippets -= taken;
      room -= taken;
    }

    // In a very small window not every page can have its place.
    const shown = [...read], left: Seen[] = [], forLeft = 120;
    const roomFor = () => room - shown.reduce((sum, each) => sum + frame(each, "").length + 1, 0) - (left.length ? forLeft : 0);
    while (shown.length > 1 && roomFor() < shown.length * leastForPage) left.unshift(shown.pop() as Seen);
    if (left.length) ends.unshift(line("Read, but there is no room for:", left.map(named), forLeft));
    const passages = await bestPassages(services, space, words, shown.map(({ page: { number } }) => ({ number, text: web.pages.text(space, id, number).text })), roomFor(), signal);
    const sources = shown.map((each) => frame(each, passages.filter(({ number }) => number === each.page.number).map(({ text }) => text).join(between)));
    return [head, ...sources, ...ends].join("\n");
  }

  /** Opens results in their order, four at a time, until four were read, eight were tried or the time is over. The answer has what became of those that were tried. */
  async function open(space: UserSpace, id: string, found: readonly WebPage[], signal: AbortSignal): Promise<Map<number, WebPage>> {
    const tried = new Map<number, WebPage>(), waiting = found.slice(0, mostTried), until = AbortSignal.any([signal, AbortSignal.timeout(msForPages)]);
    const one = async (page: WebPage): Promise<WebPage> => {
      try {
        const opened = await web.pages.open(space, id, { number: page.number }, { ms: msForPages, signal: until, typed: false, redirects: "all" });
        return "leadsTo" in opened ? page : opened;
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof UserError) && !until.aborted) throw error;
        return { ...page, state: "failed", problem: error instanceof UserError ? error.message : `${page.site} did not answer in time.` };
      }
    };
    // Each of the four goes on until it has read one, so that no more are opened than are wanted.
    await Promise.all(Array.from({ length: wantedPages }, async () => {
      while (!until.aborted && isOn(space, id)) {
        const page = waiting.shift();
        if (!page) return;
        const opened = await one(page);
        tried.set(page.number, opened);
        if (opened.state === "read") return;
      }
    }));
    signal.throwIfAborted();
    return tried;
  }

  /** Searches in one saved page. It reaches nobody and counts for nothing. */
  async function inPage(space: UserSpace, words: string, place: string, { conversation: { id }, outputCap, signal }: ToolContext): Promise<ToolOutput> {
    const number = /^\/web\/(\d+)$/.exec(place)?.[1];
    if (number === undefined) return ownWords("in takes one page, like /web/3.", "no such web page");
    const page = web.pages.list(space, id).find((each) => each.number === Number(number));
    if (!page) return noPage(number);
    if (page.state !== "read") return ownWords(`Web page ${page.number} was not read. Only a page that was read can be searched.`, `web page ${page.number} was not read`);
    markWebText(services, space, id);
    return {
      text: await show({ space, id, words, outputCap, signal }, ` in /web/${page.number}`, [{ page, title: page.title, snippet: "" }]),
      summary: `searched web page ${page.number} for "${firstOf(words, wordsInSummary)}"`, detail: { web: "page", words, pages: [aboutPage(page, page.title)] },
    };
  }

  return {
    kind: "web", describe: "the internet, as numbered pages.", within: "Web only: one page, like /web/3", offered: (space, { id }) => isOn(space, id),
    search: async (given, context, place) => {
      const space = services.spaces.get(context.userId), { conversation: { id }, outputCap, signal } = context, { guard } = web;
      // What the checks and the card see is what is sent.
      const words = searchWords(given);
      if (place) return inPage(space, words, place, context);
      if (!guard) return switchedOff;
      const may = guard.maySearch(space, id, words);
      if ("refuse" in may) return ownWords(may.refuse, "not searched");
      const asked = await askToLeave(space, id, may, context);
      // A card can wait for days.
      if (!isOn(space, id)) return switchedOff;
      if (!asked.ok) return ownWords(asked.text, notAllowedLine(asked.text), true);
      guard.spend(space, id, "searches", !may.ok);
      const { keeps, results } = await web.search(space, id, words, signal);

      // Before anything of it is returned, so that it counts also when the helper that searched is stopped.
      markWebText(services, space, id);
      const shortly = `searched the web for "${firstOf(words, wordsInSummary)}"`;
      const wanted = chosen(words, results);
      if (!wanted.length) return { text: `${await show({ space, id, words, outputCap, signal }, "", [])}\nNothing was found. Try other words.`, summary: `${shortly}: nothing found`, detail: { web: "search", words, pages: [] } };
      const found = web.pages.found(space, id, wanted, keeps, "search");
      const tried = await open(space, id, found, signal);
      const seen = found.map((before, index): Seen => {
        const page = tried.get(before.number) ?? before, result = wanted[index] as FoundPage;
        // What a service said of a page goes into no event unless the service allows that. A page's own title is its own.
        return { page, title: page.state === "read" ? page.title : keeps ? result.title : "", snippet: keeps ? result.snippet : "" };
      });
      const opened = seen.filter(({ page }) => tried.has(page.number)), rest = seen.filter(({ page }) => !tried.has(page.number));
      const read = opened.filter(({ page }) => page.state === "read"), failed = opened.filter(({ page }) => page.state !== "read");
      const numbers = read.map(({ page }) => page.number).join(", ");
      return {
        text: await show({ space, id, words, outputCap, signal }, "", read, failed, rest),
        summary: `${shortly}: ${numbers ? `${read.length === 1 ? "page" : "pages"} ${numbers}` : "no page could be read"}`,
        detail: { web: "search", words, pages: seen.map(({ page, title }) => aboutPage(page, title)) },
      };
    },
  };
}
