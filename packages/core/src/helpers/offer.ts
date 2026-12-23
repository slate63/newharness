import type { PrefixPart } from "../conversation/prefix.ts";
import { quoteOutside } from "../conversation/source.ts";
import type { EventOf, StoredConversation } from "../conversation/store.ts";
import { estimateTokens } from "../conversation/tokens.ts";
import { decide } from "../permissions/permissions.ts";
import { lexicalScores, lowestScore } from "../search/rank.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { mayUse, type OwnCopy } from "./kinds.ts";
import { type FoundHelper, helpersOf } from "./own.ts";

/** The part of a conversation's beginning that lists a person's own helpers. */
export const helpersPart = "Helpers";
/** Tokens that the part and the names in the definition of `delegate` take together. */
const mostTokens = 600;
/** Characters that the names may take in that definition, so that it stays within its share of what all tools take. */
const mostNameCharacters = 150;
const longestLine = 140;
const heading = "# Helpers\n\nHelpers that the user described, beside the five kinds. Before you hand on work, check it against this list. If a line fits, use that name as helper in delegate.\n\n";

/** What a helper starts with, without what only the list needs. */
export function copyOf({ name: _name, description: _description, pinned: _pinned, ...copy }: FoundHelper): OwnCopy { return copy; }

type From = Pick<Services, "spaces">;
const nameTokens = (names: readonly string[]) => estimateTokens(JSON.stringify(names));
const describe = ({ name, description }: FoundHelper) => `${name.replace(/[-_:]/g, " ")} ${description}`;
function lineOf({ name, description, outside }: FoundHelper): string {
  const said = description.replace(/\s+/g, " ");
  const line = `- ${name}: ${outside ? quoteOutside(said) : said}`;
  return line.length > longestLine ? `${line.slice(0, longestLine - 1)}…` : line;
}
/** Whether this conversation can hand on work at all. In plan mode it can again later. */
const handsOn = (conversation: StoredConversation): boolean => conversation.kind === "agent" && mayUse(conversation, "delegate");

/**
 * The helpers that a beginning built now would name: pinned ones first, then those nearest to the first message, as many as there is room for.
 * It gives the same for the same message, because the list and the definition of `delegate` are built one after the other. `prepare` comes before it.
 */
export function offeredHelpers(s: From, space: UserSpace, conversation: StoredConversation, firstMessage: string): { name: string; text: string }[] {
  if (!handsOn(conversation)) return [];
  const usable = helpersOf(s).usable(space, conversation);
  const scores = lexicalScores(firstMessage, usable.map(describe));
  const order = usable.map((helper, index) => ({ helper, score: helper.pinned ? Infinity : (scores[index] ?? 0) })).sort((a, b) => (a.score === b.score ? 0 : b.score - a.score));
  const offered: { name: string; text: string }[] = [];
  for (const { helper } of order) {
    const next = [...offered, { name: helper.name, text: lineOf(helper) }];
    if (JSON.stringify(next.map(({ name }) => name)).length > mostNameCharacters || tokensOf(next) > mostTokens) break;
    offered.push(...next.slice(-1));
  }
  return offered;
}
const textOf = (offered: readonly { text: string }[]) => `${heading}${offered.map(({ text }) => text).join("\n")}`;
const tokensOf = (offered: readonly { name: string; text: string }[]) => (offered.length ? estimateTokens(textOf(offered)) + nameTokens(offered.map(({ name }) => name)) : 0);

export async function helperPart(s: From, space: UserSpace, conversation: StoredConversation, firstMessage: string): Promise<PrefixPart[]> {
  if (!handsOn(conversation)) return [];
  await helpersOf(s).prepare(space, conversation);
  const items = offeredHelpers(s, space, conversation, firstMessage);
  return items.length ? [{ name: helpersPart, text: textOf(items), items }] : [];
}
/** What the list of skills leaves to the helpers. */
export async function helperTokens(s: From, space: UserSpace, conversation: StoredConversation, firstMessage: string): Promise<number> {
  if (!handsOn(conversation)) return 0;
  await helpersOf(s).prepare(space, conversation);
  return tokensOf(offeredHelpers(s, space, conversation, firstMessage));
}

/** Names helpers that fit a message and that the conversation was not told of: they came later, or there was no room for them. */
export async function helperHint(s: From, space: UserSpace, conversation: StoredConversation, text: string): Promise<EventOf<"notice">["body"][]> {
  if (text.trim().length < 15 || !handsOn(conversation) || decide({ kind: "delegate" }, conversation.mode) === "block") return [];
  const store = space.storeFor(conversation.id);
  const beginning = store.path(conversation.id).findLast((event) => event.kind === "prefix");
  // Without tool calls no work can be handed on.
  if (beginning && !store.prefix(beginning.id).tools.length) return [];
  await helpersOf(s).prepare(space, conversation);
  const told = new Set((beginning ? store.prefix(beginning.id).parts.find((part) => part.name === helpersPart)?.items : offeredHelpers(s, space, conversation, text))?.map(({ name }) => name));
  const usable = helpersOf(s).usable(space, conversation);
  const near = lexicalScores(text, usable.map(describe)).map((score, index) => ({ score, name: usable[index]?.name as string }))
    .filter(({ score, name }) => score > lowestScore(1, usable.length) && !told.has(name)).sort((a, b) => b.score - a.score).slice(0, 2);
  return near.length ? [{ label: "hint", text: `Helpers that may fit this message: ${near.map(({ name }) => name).join(", ")}. To hand it on, use the name as helper in delegate. If none fits, ignore this.` }] : [];
}
