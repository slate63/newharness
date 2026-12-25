import type { Connector, ConnectorDraft, MarketEntry, Service } from "@newharness/protocol";
import { strings } from "../strings.ts";

const words = strings.market;
type Category = Service["category"];
export const categories = Object.keys(strings.services.categories) as Category[];

/** Every word has to be somewhere in what is shown of it. */
export const fits = (query: string, ...shown: string[]): boolean => {
  const text = shown.join(" ").toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every((word) => text.includes(word));
};

export const hostOf = (draft: ConnectorDraft): string => (draft.transport.type === "remote" ? /^https?:\/\/([^/?#]+)/.exec(draft.transport.url)?.[1] ?? "" : "");
/** The ways to add one, in words. Two at the same place differ in whether they take a key. */
export function waysOf({ drafts }: MarketEntry): { id: string; title: string; draft: ConnectorDraft }[] {
  const place = (draft: ConnectorDraft): string => (draft.transport.type === "program" ? words.asProgram : words.at(hostOf(draft)));
  return drafts.map((draft, index) => {
    const title = place(draft), isTwice = drafts.filter((each) => place(each) === title).length > 1;
    return { id: String(index), draft, title: !isTwice ? title : draft.wanted.some(({ secret }) => secret) ? words.withKey(title) : words.withoutKey(title) };
  });
}

/** Whether the person has exactly this one already. */
export const isThere = (list: readonly Connector[], { drafts }: MarketEntry): boolean => list.some(({ transport }) => drafts.some((draft) => (
  transport.type === "remote" ? draft.transport.type === "remote" && draft.transport.url === transport.url
  : transport.type === "program" && draft.transport.type === "program" && draft.transport.command === transport.command && draft.transport.args.join("\n") === transport.args.join("\n"))));
