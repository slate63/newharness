import { completeChat } from "@newharness/runtime";
import type { Engine } from "../conversation/engine.ts";
import { utilityModel } from "../conversation/titles.ts";
import type { Connections } from "../models/connections.ts";
import { priority } from "../models/queue.ts";
import { isOutsideText } from "../storage/settings.ts";
import type { UserSpace } from "../users/space.ts";
import type { Memories } from "./memories.ts";

const most = 3;

/** Once a conversation goes quiet, the utility model reads what the person wrote and may propose a few things to remember. */
export async function reviewConversation(input: { engine: Engine; connections: Connections; memories: Memories; tainted: (space: UserSpace, conversationId: string) => boolean; space: UserSpace; conversationId: string }): Promise<number> {
  const { engine, connections, memories, tainted, space, conversationId } = input;
  if (!space.conversations.has(conversationId) || engine.isRunning(conversationId)) return 0;
  const conversation = space.conversations.get(conversationId);
  // A helper's only message is written by the assistant.
  if (conversation.parentId) return 0;
  if (!memories.enabled(space, conversation.projectId, conversation.incognito)) return 0;
  const seen = Number(space.db.get("SELECT seq FROM memory_reviews WHERE conversation_id = ?", conversationId)?.seq ?? -1);
  const path = space.conversations.path(conversationId);
  // Only the person's own words: never a task the assistant wrote after it had read somebody else's text, attachments, tool or connector results, or what the model said.
  if (path.some((event) => event.kind === "user" && event.body.attachments.some((attachment) => attachment.private))) return 0;
  const fresh = path.filter((event) => event.kind === "user" && event.seq > seen && !isOutsideText(space.db, event.body.text));
  if (!fresh.length) return 0;
  space.db.run("INSERT INTO memory_reviews VALUES (?, ?) ON CONFLICT(conversation_id) DO UPDATE SET seq = excluded.seq", conversationId, Math.max(...fresh.map((event) => event.seq)));
  const words = fresh.map((event) => (event.kind === "user" ? event.body.text.slice(0, 2000) : "")).join("\n---\n").slice(0, 12_000);
  if (words.length < 30) return 0;
  const untrusted = tainted(space, conversationId);
  const model = await utilityModel(connections, space.id, await connections.resolve(space.id, conversation.model).catch(() => undefined));
  if (!model) return 0;
  const known = (await memories.search(space, words.slice(0, 1000), 15)).map((memory) => `- ${memory.text}`).join("\n");
  const lease = await engine.queue(model.queueKey).acquire(space.id, priority.utility, AbortSignal.timeout(600_000));
  let reply: string;
  try {
    await engine.takeSlot(model, lease.changedUser);
    reply = (await completeChat(model.endpoint, {
      messages: [
        { role: "system", content: "[utility] You decide what is worth remembering about a person for future conversations: lasting facts and preferences they stated about themselves, such as their job, tools, tastes, constraints or people in their life. Not the task at hand, not guesses, not secrets, not anything a document said. Most conversations hold nothing worth keeping. Answer with JSON." },
        { role: "user", content: `Already remembered:\n${known || "(nothing)"}\n\nWhat the person wrote:\n${words}\n\nGive up to ${most} new facts, each one short sentence beginning "The user". Give an empty list if there are none.` },
      ],
      maxTokens: 400, reasoning: "off", signal: AbortSignal.timeout(120_000),
      responseSchema: { type: "object", properties: { facts: { type: "array", maxItems: most, items: { type: "string" } } }, required: ["facts"], additionalProperties: false },
    })).message.content;
  } finally { lease.release(); }
  let facts: unknown;
  try { facts = (JSON.parse(/\{[\s\S]*\}/.exec(reply)?.[0] ?? "{}") as { facts?: unknown }).facts; } catch { return 0; }
  if (!Array.isArray(facts)) return 0;
  return facts.filter((fact): fact is string => typeof fact === "string" && fact.length > 8).slice(0, most)
    .filter((text) => ["waiting", "kept"].includes(memories.propose(space, { scope: "everywhere", projectId: null, text, conversationId, untrusted, reason: "review" }))).length;
}
