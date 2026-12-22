import type { ConversationEvent } from "@newharness/protocol";
import type { StoredConversation } from "./store.ts";

export function conversationJson(conversation: StoredConversation, events: ConversationEvent[], head: string | null): string {
  return JSON.stringify({ format: "newharness-conversation", formatVersion: 1, conversation, head, events }, null, 2);
}

const fence = (text: string, language = "") => {
  const ticks = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((match) => match[0].length + 1)));
  return `${ticks}${language}\n${text}\n${ticks}`;
};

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
  return `${lines.join("\n").trim()}\n`;
}
