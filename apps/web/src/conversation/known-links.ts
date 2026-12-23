import { comparable, type Conversation, type ConversationEvent, copiedUpTo, typedAddresses } from "@newharness/protocol";
import { visiblePath } from "./history.ts";

/** Which links in the model's text may open at once. Once it has read the web, a page could have had it put words of the conversation into an address. */

/** What the person wrote: a message, or an answer that they typed. An option they only chose is the model's words. */
function writtenIn(event: ConversationEvent): string {
  if (event.kind === "user") return event.body.text;
  const typed = event.kind === "tool" && event.body.name === "ask_user" ? (event.body.detail as { typed?: unknown } | null | undefined)?.typed : undefined;
  return typeof typed === "string" ? typed : "";
}

/** The addresses on the branch that the person wrote, and those of the pages that its replies name. The task of a job counts as the assistant's, which may have written it. With `fromJob` it is the first message of all, whichever branch is shown. */
export function knownLinks(events: ConversationEvent[], head: string | null, isJob: boolean, fromJob = false): string[] {
  const copied = copiedUpTo(events), task = fromJob ? events.find((event) => event.kind === "user")?.id : undefined;
  return visiblePath(events, head).flatMap((event) => {
    if (event.kind === "assistant") return (event.body.webSources ?? []).flatMap(({ address }) => address || []);
    return isJob || event.seq <= copied || event.id === task ? [] : typedAddresses(writtenIn(event));
  });
}

const hashOf = (address: string): string => (URL.canParse(address) ? new URL(address).hash : "");

/** A part behind `#` has to be known too: no site is sent it, but the script of its page can read it. */
export function isKnownLink(known: readonly string[]): (address: string) => boolean {
  const pages = new Set(known.map(comparable)), whole = new Set(known.map((address) => comparable(address) + hashOf(address)));
  return (address) => pages.has(comparable(address)) && (!hashOf(address) || whole.has(comparable(address) + hashOf(address)));
}

/** Whether links are asked about here: the conversation holds text from the web, or helpers at work may bring some at any moment. */
export function asksBeforeLinks({ web, webText }: Pick<Conversation, "web" | "webText">, events: ConversationEvent[], head: string | null, helpersAtWork: boolean): boolean {
  if (webText || (web === "on" && helpersAtWork)) return true;
  return visiblePath(events, head).some((event) => event.kind === "tool" && Boolean((event.body.detail as { web?: unknown } | null | undefined)?.web));
}
