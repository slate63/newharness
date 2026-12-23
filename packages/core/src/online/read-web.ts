import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { comparable, type WebPage } from "@newharness/protocol";
import { visible } from "../built-in/words.ts";
import { markWebText } from "../conversation/web-text.ts";
import type { ReadAddress } from "../feature.ts";
import { askToLeave, cardLine } from "../permissions/leaving.ts";
import type { Services } from "../server/services.ts";
import { notAllowedLine, switchedOff, type ToolContext, type ToolOutput } from "../tools/tool.ts";
import type { UserSpace } from "../users/space.ts";
import { addressesFromPerson, type OpenTarget, savedPage } from "./guard.ts";
import type { PageTarget } from "./pages.ts";
import { rootOf } from "./root.ts";
import { webOn } from "./switch.ts";
import type { Web } from "./web.ts";

type Answer = Awaited<ReturnType<ReadAddress["read"]>>;
const savedPath = /^\/web\/(\d+)$/, reportPath = /^\/web\/report-(\d{1,6})$/, linkPath = /^\/web\/(\d+)\/(\d+)$/, fullAddress = /^https?:\/\//i;
const msToRead = 20_000, mostTurns = 5;

/** What an event keeps of a page. A title that may not be stored is left out by whoever asks. */
export const aboutPage = ({ number, site, state, problem }: WebPage, title: string) => ({ number, site, title, state, problem });
/** What stands at the opening tag of a page's text. */
export const factsOf = ({ site, date }: Pick<WebPage, "site" | "date">, title: string): Record<string, string> =>
  ({ site: cardLine(site), ...(date ? { date: visible(date) } : {}), ...(title ? { title: cardLine(title) } : {}) });
/** Said by the app itself, with nothing of a page in it. */
export const ownWords = (text: string, summary: string, notAllowed = false): ToolOutput => ({ ok: false, text, summary, detail: { builtIn: true, ...(notAllowed ? { notAllowed: true } : {}) } });
export const noPage = (number: string): ToolOutput => ownWords(`There is no web page ${number} in this conversation.`, "no such web page");

/** Pages of the web as addresses of `read`: saved ones are there always, because they reach nobody, and the others where the web is switched on. */
export function webReads(services: Services, web: Web): ReadAddress[] {
  const isOn = (space: UserSpace, id: string) => web.ready("pages") && webOn(space, id);

  /** What is known of a page after it was opened. Its own title is there only when it was read. */
  function give(space: UserSpace, id: string, page: WebPage): Answer {
    // Before anything of it is returned, so that it counts also when the helper that read it is stopped.
    markWebText(services, space, id);
    if (page.state !== "read") return { ok: false, text: page.problem, summary: `could not read web page ${page.number}`, detail: { web: "page", pages: [aboutPage(page, "")] } };
    const { text } = web.pages.text(space, id, page.number);
    return {
      text, summary: `read web page ${page.number}, ${cardLine(page.site)}`, detail: { web: "page", pages: [aboutPage(page, page.title)] },
      source: { name: `web page ${page.number}`, facts: factsOf(page, page.title) },
    };
  }

  /** How a page is asked for that the guard allowed. A result keeps its number, unless the person wrote its address in another form. */
  function wanted(space: UserSpace, id: string, target: OpenTarget, address: string): { target: PageTarget; typed: boolean } {
    const same = (other: string) => comparable(other) === comparable(address);
    const pages = web.pages.list(space, id), typed = addressesFromPerson(space, id).some(same);
    if ("number" in target && pages.some((page) => page.number === target.number && page.address === address)) return { target, typed };
    const found = pages.find((page) => (page.from === "search" || page.from === "research") && page.address && same(page.address));
    return { target: { address, from: typed ? "person" : (found?.from ?? "link") }, typed };
  }

  async function read(path: string, context: ToolContext): Promise<Answer> {
    const space = services.spaces.get(context.userId), { id } = context.conversation, { guard } = web;
    const [, number] = savedPath.exec(path) ?? [], [, page, link] = linkPath.exec(path) ?? [];
    let known: WebPage | undefined;
    if (number !== undefined) {
      known = web.pages.list(space, id).find((each) => each.number === Number(number));
      if (!known) return noPage(number);
      if (known.state === "read") return give(space, id, known);
    }
    if (!guard || !isOn(space, id)) return switchedOff;
    // Its address is no longer known. What is left is what the site made of it, which is not the app's own words.
    if (known && !known.address) return give(space, id, known);
    const target: OpenTarget = number !== undefined ? { number: Number(number) } : page !== undefined ? { page: Number(page), link: Number(link) } : { address: path };

    let leadsTo: string | undefined;
    for (let turn = 0; turn <= mostTurns; turn++) {
      const may = guard.mayOpen(space, id, target, leadsTo);
      if ("refuse" in may) return ownWords(may.refuse, "not opened");
      const asked = await askToLeave(space, id, may, context);
      // A card can wait for days, and a page takes a while to lead on.
      if (!isOn(space, id)) return switchedOff;
      if (!asked.ok) return ownWords(asked.text, notAllowedLine(asked.text), true);
      const saved = savedPage(web.pages.list(space, id), may.address);
      if (saved) return give(space, id, saved);
      // A link and where it led on to are one page.
      if (leadsTo === undefined) guard.spend(space, id, "pages", !may.ok);
      const { target: opens, typed } = wanted(space, id, target, may.address);
      const opened = await web.pages.open(space, id, opens, { ms: msToRead, signal: context.signal, typed, redirects: may.redirects });
      if (!("leadsTo" in opened)) return give(space, id, opened);
      ({ leadsTo } = opened);
    }
    return ownWords("This address leads on in a way that is not followed.", "not opened");
  }

  /** The report of finished research. Its links are the app's own, but what it says comes from pages. */
  async function readReport(path: string, { userId, conversation: { id } }: ToolContext): Promise<Answer> {
    const space = services.spaces.get(userId), number = Number(reportPath.exec(path)?.[1]);
    const file = join(space.conversationFolder(rootOf(space, id)), "web", `report-${number}.md`), name = `research report ${number}`;
    if (!existsSync(file)) return ownWords(`There is no ${name} in this conversation.`, "no such research report");
    markWebText(services, space, id);
    return { text: readFileSync(file, "utf8"), summary: `read ${name}`, source: { name } };
  }

  return [
    { takes: (path) => savedPath.test(path), describe: "", offered: () => web.guard !== undefined, read },
    { takes: (path) => reportPath.test(path), describe: "", offered: () => web.guard !== undefined, read: readReport },
    { takes: (path) => linkPath.test(path) || fullAddress.test(path), describe: "A web page is /web/3, a link on it /web/3/12.", offered: (space, { id }) => isOn(space, id), read },
  ];
}
