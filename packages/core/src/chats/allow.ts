import type { ModelRef } from "@newharness/protocol";
import type { StoredConversation } from "../conversation/store.ts";
import { rootOf } from "../online/root.ts";
import { cardLine, consentsOf } from "../permissions/leaving.ts";
import { looksPrivate } from "../server/model-handlers.ts";
import type { Services } from "../server/services.ts";
import type { ToolContext } from "../tools/tool.ts";
import type { UserSpace } from "../users/space.ts";

/** Kept in the conversation once the person agreed that text of earlier chats goes to a machine. It covers searching, reading and picked chats. */
const consentFor = (machine: string): string => `past-chats:${machine}`;

/** The machines outside the network that would get what is found, and to which the person has not agreed yet. */
export function outsideMachines(s: Pick<Services, "connections">, space: UserSpace, conversationId: string, refs: readonly ModelRef[]): string[] {
  const connections = s.connections.list(space.id), agreed = consentsOf(space, conversationId);
  const machines = refs.flatMap((ref) => connections.find((each) => each.id === ref.connectionId)?.machine ?? []);
  return [...new Set(machines)].filter((machine) => !looksPrivate(machine) && !agreed.includes(consentFor(machine)));
}

/** The models of a conversation and, for a helper, of those it works for: what it finds goes on to them in its report. */
function modelsUpTo(space: UserSpace, { id }: Pick<StoredConversation, "id">): ModelRef[] {
  const { model, parentId } = space.conversation(id);
  return [model, ...(parentId ? modelsUpTo(space, { id: parentId }) : [])];
}

export type Allowed = { ok: true } | { ok: false; text: string };

/** Asks once in each chat, and again for another machine. After a no nothing more is asked while the same message is answered. */
export class PastChatConsent {
  readonly #services: Services;
  /** By the conversation the helpers work for: the message during which the person said no, and what to answer. */
  readonly #refused = new Map<string, { during: string; text: string }>();
  /** Helpers work side by side, and one card is enough for all. */
  readonly #asking = new Map<string, Promise<void>>();

  constructor(services: Services) { this.#services = services; }

  async ask(space: UserSpace, context: ToolContext): Promise<Allowed> {
    const root = rootOf(space, context.conversation.id);
    const during = space.storeFor(root).path(root).findLast((event) => event.kind === "user")?.id ?? "";
    for (;;) {
      context.signal.throwIfAborted();
      const [machine] = outsideMachines(this.#services, space, root, modelsUpTo(space, context.conversation));
      if (machine === undefined) return { ok: true };
      const refused = this.#refused.get(root);
      if (refused?.during === during) return { ok: false, text: refused.text };
      const others = this.#asking.get(root);
      if (others) {
        const wait = () => new Promise<void>((resolve) => { void others.then(resolve); context.signal.addEventListener("abort", () => resolve(), { once: true }); });
        await (context.away ? context.away(wait) : wait());
        continue;
      }
      const mine = this.#card(space, root, machine, during, context);
      // Whoever waits looks again for themselves, also when this card was taken back.
      this.#asking.set(root, mine.then(() => undefined, () => undefined));
      try { await mine; } finally { this.#asking.delete(root); }
    }
  }

  async #card(space: UserSpace, root: string, machine: string, during: string, context: ToolContext): Promise<void> {
    const said = await context.ask({
      kind: "permission", tool: "conversations", title: "Let the assistant look through your earlier chats?",
      subject: `The model of this chat runs at ${cardLine(machine)}, outside your network. What is found is sent there.`, subjectKind: "text",
      reason: "You are asked once in each chat, and again when another machine answers.", rule: null, destructive: false,
    });
    if (said.kind === "permission" && said.allow) {
      this.#refused.delete(root);
      space.storeFor(root).update(root, { consents: [...new Set([...consentsOf(space, root), consentFor(machine)])] });
      return;
    }
    const comment = said.kind === "permission" && said.feedback ? ` They said: ${said.feedback}` : "";
    this.#refused.set(root, { during, text: `The user did not allow looking through earlier chats.${comment}` });
  }
}
