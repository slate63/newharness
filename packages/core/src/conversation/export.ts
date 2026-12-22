import type { ConversationEvent } from "@newharness/protocol";
import type { StoredConversation } from "./store.ts";

export function conversationJson(conversation: StoredConversation, events: ConversationEvent[], head: string | null): string {
  return JSON.stringify({ format: "newharness-conversation", formatVersion: 1, conversation, head, events }, null, 2);
}

const fence = (text: string, language = "") => {
  const ticks = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((match) => match[0].length + 1)));
  return `${ticks}${language}\n${text}\n${ticks}`;
};

/** Words of a site on one line, without what would make them more than words in a document. */
const plain = (text: string) => text.replace(/\s+/g, " ").replace(/[\\`*_~<>[\]]/g, "\\$&");

/** The pages of the web that the replies name and that were read, by their numbers. */
function webPages(path: ConversationEvent[]): string[] {
  const named = path.flatMap((event) => (event.kind === "assistant" ? (event.body.webSources ?? []) : [])).filter(({ address, readAt }) => address && readAt);
  return [...new Map(named.map((page) => [page.number, page])).values()].sort((a, b) => a.number - b.number)
    .map(({ number, title, site, address, readAt }) => `[${number}] ${plain(title || site)}, ${address}, read on ${readAt.slice(0, 10)}`);
}

/** The branch the person is looking at, as a document. */
export function conversationMarkdown(conversation: StoredConversation, path: ConversationEvent[]): string {
  // The conversation names the model that answers now, which may have changed since.
  const first = path.find((event) => event.kind === "prefix");
  const lines = [`# ${conversation.title || "Conversation"}`, "", `Started ${conversation.createdAt} with ${(first?.body.model ?? conversation.model).model}.`, ""];
  for (const event of path) {
    if (event.kind === "user") {
      lines.push("## You", "", event.body.text, "");
      if (event.body.attachments.length) lines.push(`Attached: ${event.body.attachments.map((a) => a.name).join(", ")}`, "");
    } else if (event.kind === "assistant") {
      lines.push("## Assistant", "");
      if (event.body.reasoning) lines.push("<details><summary>Reasoning</summary>", "", event.body.reasoning, "", "</details>", "");
      if (event.body.text) lines.push(event.body.text, "");
      for (const call of event.body.toolCalls) lines.push(`Tool: ${call.name}`, "", fence(call.arguments, "json"), "");
      if (event.body.problem) lines.push(`> ${event.body.problem}`, "");
    } else if (event.kind === "tool") lines.push(`Result of ${event.body.name}:`, "", fence(event.body.text), "");
    else if (event.kind === "prefix" && event.body.reason === "compaction") lines.push("---", "", "Earlier messages were compacted here to make room.", "");
  }
  const pages = webPages(path);
  if (pages.length) lines.push("Sources:", "", ...pages);
  return `${lines.join("\n").trim()}\n`;
}
