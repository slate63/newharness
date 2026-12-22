import { comparable, type ConversationEvent, copiedUpTo, typedAddresses, type WebPage } from "@newharness/protocol";
import { visible } from "../built-in/words.ts";
import { looksSecret } from "../memory/memories.ts";
import { cardLine, consentsOf, type LeaveAnswer, type PermissionAsk } from "../permissions/leaving.ts";
import { privateMaterial } from "../permissions/private-material.ts";
import type { Services } from "../server/services.ts";
import { isOutsideText, isWebText } from "../storage/settings.ts";
import type { UserSpace } from "../users/space.ts";
import { readAddress } from "./address.ts";
import { Budget, type Spent } from "./budget.ts";
import { rootOf } from "./root.ts";
import { searchWords, type Web } from "./web.ts";

/** `address` is the known form to request, never the one in the call. `redirects` is for `WebPages.open`; beside a card it is what holds after a yes. */
export type OpenAnswer = { ok: false; refuse: string } | (({ ok: true } | { ok: false; ask: PermissionAsk; consent: string | null }) & { address: string; redirects: "all" | "same-host" });
export type OpenTarget = { number: number } | { address: string } | { page: number; link: number };
/**
 * Decides in code what may be looked up and opened, whatever a page or the model says. An address that nobody gave is refused before its name is
 * looked up, because the name alone can carry private words out. It holds in every permission mode, for helpers and for jobs.
 */
export type Guard = {
  maySearch(space: UserSpace, conversationId: string, words: string): LeaveAnswer;
  /** With `leadsTo` it decides about the address that a link led on to. */
  mayOpen(space: UserSpace, conversationId: string, target: OpenTarget, leadsTo?: string): OpenAnswer;
  /** Counts one search or page after it was allowed. `more`: the person agreed on a card, which also grants the next budget when this one is used up. */
  spend(space: UserSpace, conversationId: string, what: Spent, more?: boolean): void;
};

const unknownAddress = "Only addresses the user gave or a search found can be opened. Search for it, or ask the user for the address.";
const forgotten = "This result is no longer known. Search again.";
const longestQuery = 300;
/** A page stays the same for an hour. A little less counts here, so that it is not over before the page is opened. */
const msSaved = 55 * 60_000;

const hostOf = (address: string): string => new URL(address).hostname;
const sameSite = (one: string, other: string): boolean => hostOf(one).replace(/^www\./, "") === hostOf(other).replace(/^www\./, "");

/** The page with an address that is still the same, which is read again without the network. */
export function savedPage(pages: readonly WebPage[], address: string): WebPage | undefined {
  const wanted = comparable(address);
  return pages.findLast((page) => page.state === "read" && comparable(page.address) === wanted && Date.now() - Date.parse(page.at) <= msSaved);
}

/** What the person wrote in an event: a message, or an answer to a question that they typed. An option they only chose is the model's words. */
function writtenIn(event: ConversationEvent): string {
  if (event.kind === "user") return event.body.text;
  const typed = event.kind === "tool" && event.body.name === "ask_user" ? (event.body.detail as { typed?: unknown } | undefined)?.typed : undefined;
  return typeof typed === "string" ? typed : "";
}
/**
 * The addresses the person wrote themselves on the branch, also for a helper, whose own task the model wrote. Left out are messages that the
 * assistant wrote after it had read something, such as a job's task, and those that were copied from a chat somebody shared. Attached files are no message.
 */
export function addressesFromPerson(space: UserSpace, conversationId: string): string[] {
  const root = rootOf(space, conversationId), store = space.storeFor(root), copied = copiedUpTo(store.events(root));
  return store.path(root).flatMap((event) => {
    const text = event.seq > copied ? writtenIn(event) : "";
    return text && !isOutsideText(space.db, text) && !isWebText(space.db, text) ? typedAddresses(text) : [];
  });
}

/** The one of these addresses that is the same as another, with `https` if there is one. */
function formOf(known: readonly string[], address: string): string | undefined {
  const same = known.filter((each) => comparable(each) === comparable(address));
  return same.find((each) => /^https:/i.test(each)) ?? same[0];
}

export function createGuard(services: Services, web: Web): Guard {
  const budget = new Budget(services);
  const card = (title: string, subject: string, reason: string, remember: string | null = null): PermissionAsk =>
    ({ kind: "permission", tool: "web", title, subject, subjectKind: "text", reason, rule: null, destructive: false, remember });
  /** Says what of the person's own the conversation holds, or nothing. */
  const holdsOwn = (space: UserSpace, id: string): string => {
    const names = privateMaterial(services, space, id);
    return names.length ? `This conversation holds your own material: ${names.slice(0, 3).map((name) => cardLine(name)).join(", ")}.` : "";
  };
  const goOn = (space: UserSpace, id: string, what: Spent): Exclude<LeaveAnswer, { refuse: string }> => (budget.usedUp(space, id, what)
    ? { ok: false, consent: null, ask: card("Go on looking things up?", budget.describe(space, id), "A page can try to keep the assistant busy. Yes allows as many again.") } : { ok: true });
  const furtherSearches = { consent: "web:searches", remember: "Also further searches and the pages they find in this conversation" };

  /** What an address is to the conversation. A link that the person wrote as well, or that a search found, is known without the page it stands on. */
  function known(space: UserSpace, id: string, pages: readonly WebPage[], typed: readonly string[], address: string, linked: boolean): { from: "person" | "search" | "link"; address: string } | undefined {
    const byPerson = formOf(typed, address);
    if (byPerson !== undefined) return { from: "person", address: byPerson };
    const found = formOf(pages.filter((page) => (page.from === "search" || page.from === "research") && page.address).map((page) => page.address), address);
    if (found !== undefined) return { from: "search", address: found };
    return linked ? { from: "link", address } : undefined;
  }

  return {
    maySearch(space, id, given) {
      // What the card shows and the checks see is what is sent.
      const words = searchWords(given);
      if (!words) return { ok: false, refuse: "There are no words to search for." };
      if (words.length > longestQuery) return { ok: false, refuse: `Use at most ${longestQuery} characters.` };
      if (looksSecret(words) || looksSecret(words.normalize("NFKC"))) return { ok: false, refuse: "That looks like a password or key, so it was not searched for." };
      const own = consentsOf(space, id).includes(furtherSearches.consent) ? "" : holdsOwn(space, id);
      if (!own) return goOn(space, id, "searches");
      const service = web.status(space.id).service || "the search service";
      return { ok: false, consent: furtherSearches.consent, ask: card("Search the web with these words?", words, `${own} The words go to ${service}.`, furtherSearches.remember) };
    },

    mayOpen(space, id, target, leadsTo) {
      const pages = web.pages.list(space, id);
      let address: string, linked = false, origin: WebPage | undefined;
      if ("number" in target) {
        const page = pages.find(({ number }) => number === target.number);
        if (!page) return { ok: false, refuse: `There is no web page ${target.number} in this conversation.` };
        if (!page.address) return { ok: false, refuse: page.problem || forgotten };
        // What was saved is read without the network.
        if (page.state === "read") return { ok: true, address: page.address, redirects: "same-host" };
        // One that could not be read is asked for once more, and that is as good a signal as the first time.
        address = page.address;
        linked = page.from === "link";
        origin = linked ? web.pages.linkedFrom(space, id, address) : undefined;
      } else if ("address" in target) address = target.address;
      else {
        // Looked for among the pages first, because a number of the model's can be one that the database does not take.
        origin = pages.find(({ number }) => number === target.page);
        const link = origin && web.pages.link(space, id, origin.number, target.link);
        if (link === undefined) return { ok: false, refuse: `There is no link ${target.link} on web page ${target.page}.` };
        address = link;
        linked = true;
      }

      const typed = addressesFromPerson(space, id);
      let is = known(space, id, pages, typed, address, linked);
      if (!is) return { ok: false, refuse: unknownAddress };
      const readable = readAddress(leadsTo ?? is.address);
      if (!readable.ok) return { ok: false, refuse: readable.problem };
      if (leadsTo !== undefined) {
        // Where a typed or found address leads is the site's choice, not the model's.
        if (is.from !== "link") return { ok: true, address: leadsTo, redirects: "all" };
        if (sameSite(leadsTo, is.address)) return { ok: true, address: leadsTo, redirects: "same-host" };
        // It is asked for as the site gave it, so that nothing goes back from https to http.
        is = { from: known(space, id, pages, typed, leadsTo, true)?.from ?? "link", address: leadsTo };
      }
      const redirects = is.from === "link" ? "same-host" as const : "all" as const;
      if (savedPage(pages, is.address)) return { ok: true, address: is.address, redirects };
      // A link that led on is one page together with where it led.
      const allowed = (): OpenAnswer => ({ ...(leadsTo === undefined ? goOn(space, id, "pages") : { ok: true as const }), address: is.address, redirects });
      const ask = (request: PermissionAsk, consent: string): OpenAnswer => ({ ok: false, ask: request, consent, address: is.address, redirects: "all" });
      const shown = visible(new URL(is.address).href);

      if (is.from === "person") return allowed();
      const consents = consentsOf(space, id), own = holdsOwn(space, id);
      if (is.from === "search") {
        if (!own || consents.includes(furtherSearches.consent)) return allowed();
        return ask(card("Open this page?", shown, `${own} The address comes from a search.`, furtherSearches.remember), furtherSearches.consent);
      }
      const host = hostOf(is.address), forPrivate = `web:private-links:${host}`, forLinks = `web:links:${host}`;
      if (consents.includes(forPrivate) || (!own && (consents.includes(forLinks) || typed.some((each) => hostOf(each) === host)))) return allowed();
      const place = origin ? `"${cardLine(origin.title || origin.site)}" (${cardLine(origin.site)})` : "a web page";
      const why = `${leadsTo === undefined ? `It stands on ${place}.` : `A link on ${place} leads on to this address.`} The site it leads to sees this server's address and the whole link.`;
      return ask(card(origin ? `Open a link from web page ${origin.number}?` : "Open a link from a web page?", shown, own ? `${own} ${why}` : why, `Also other links to ${host} in this conversation`), own ? forPrivate : forLinks);
    },

    spend: (space, id, what, more) => budget.spend(space, id, what, more),
  };
}
