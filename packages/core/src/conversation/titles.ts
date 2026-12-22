import { completeChat } from "@newharness/runtime";
import type { Connections, ResolvedModel } from "../models/connections.ts";
import { priority } from "../models/queue.ts";
import type { UserSpace } from "../users/space.ts";
import type { Engine } from "./engine.ts";
import type { StoredConversation } from "./store.ts";

/** Utility work goes to the utility model; without one it waits until the main model has nothing better to do. */
export async function utilityModel(connections: Connections, userId: string, fallback: ResolvedModel | undefined): Promise<ResolvedModel | undefined> {
  const { utility } = connections.roles();
  if (!utility) return fallback;
  return connections.resolve(userId, utility, "utility").catch(() => fallback);
}

export function fallbackTitle(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line || "New conversation";
}

export async function writeTitle(engine: Engine, connections: Connections, space: UserSpace, conversation: StoredConversation, main: ResolvedModel | undefined): Promise<void> {
  if (conversation.title) return;
  const path = space.storeFor(conversation.id).path(conversation.id);
  const first = path.find((event) => event.kind === "user");
  const answer = path.find((event) => event.kind === "assistant" && event.body.text);
  if (first?.kind !== "user" || answer?.kind !== "assistant") return;
  let title = fallbackTitle(first.body.text);
  const model = await utilityModel(connections, space.id, main);
  if (model) {
    const lease = await engine.queue(model.queueKey).acquire(space.id, priority.utility, AbortSignal.timeout(120_000)).catch(() => undefined);
    if (lease) {
      try {
        await engine.takeSlot(model, space, null, lease.changedUser);
        const reply = await completeChat(model.endpoint, {
          messages: [
            { role: "system", content: "[utility] You name conversations. Reply with a title of two to six words in the language of the conversation. No quotes, no full stop, nothing else." },
            { role: "user", content: `User: ${first.body.text.slice(0, 1500)}\n\nAssistant: ${answer.body.text.slice(0, 800)}\n\nTitle:` },
          ],
          maxTokens: 40, reasoning: "off", signal: AbortSignal.timeout(60_000),
        });
        const line = reply.message.content.split("\n").map((text) => text.replace(/^["'#*\s]+|["'*.\s]+$/g, "")).find(Boolean);
        if (line && line.length <= 80) title = line;
      } catch { /* the first words of the message will do */ } finally { lease.release(); }
    }
  }
  // The person may have named it, or deleted it, meanwhile.
  if (!space.storeFor(conversation.id).get(conversation.id).title) {
    space.storeFor(conversation.id).update(conversation.id, { title });
    engine.announce(space, conversation.id);
  }
}
