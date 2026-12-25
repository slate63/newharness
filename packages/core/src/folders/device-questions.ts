import type { PendingRequest } from "@newharness/protocol";
import { visible } from "../built-in/words.ts";
import type { Question } from "../devices/calls.ts";
import { devicesOf, type LinkedDevice } from "../devices/devices.ts";
import { UserError } from "../errors.ts";
import { asked } from "../notices/texts.ts";
import type { Services } from "../server/services.ts";
import { now } from "../storage/ids.ts";
import type { Ask } from "../tools/tool.ts";
import type { UserSpace } from "../users/space.ts";

/*
 * What a person's computer asks before it does what the work wants there. The question is the computer's, and so is the decision. Here it is only shown
 * in the conversation, to the one person the computer belongs to, for as long as it is open there.
 */

/** So long a question waits for somebody. */
const longestWait = 7 * 24 * 60 * 60 * 1000;
/** More than a computer may send, so only characters that were made visible can pass it. */
const mostShown = 400_000;
const over = "That question was already answered or is no longer needed.";

type Asking = NonNullable<Extract<PendingRequest, { kind: "device" }>["asking"]>;
/** One question as it is shown. Another question, or another way to answer it, is another card. */
type Card = { question: Question; asking: Asking; request: Ask; taken: AbortController };
type About = {
  /** Whose work it is for: a helper's own conversation, and the one that it works for. */
  conversationId: string; root: string;
  workspaceId: string; device: LinkedDevice; byPerson: boolean;
};
/** One call to the computer, about which it can ask. */
type During = About & {
  space: UserSpace; stop: AbortController; late: NodeJS.Timeout | undefined; card: Card | undefined;
  /** When each question came first, by its hash. After a lost connection the computer asks the same again. */
  since: Map<string, string>;
  /** Of these the person was told. */
  told: Set<string>;
  /** The cards that are not gone from the conversation yet. */
  shown: Set<Promise<unknown>>;
};

export class DeviceQuestions {
  readonly #s: Services;
  readonly #mayAnswer: (space: UserSpace, workspaceId: string) => boolean;
  readonly #during = new Set<During>();
  /** By what the page is shown, so that an answer can only ever mean the card it was given on. */
  readonly #cards = new WeakMap<Asking, { during: During; card: Card }>();
  /** `mayAnswer`: whether the person lets questions about this folder be answered in the browser now. */
  constructor(s: Services, mayAnswer: (space: UserSpace, workspaceId: string) => boolean) { this.#s = s; this.#mayAnswer = mayAnswer; }

  /** Shows what the computer asks during one call. The signal ends the call, and its reason says why. Call `end` when it is over. */
  during(space: UserSpace, about: About): { signal: AbortSignal; onQuestion: (question: Question | undefined) => void; end: () => Promise<void> } {
    const during: During = { ...about, space, stop: new AbortController(), late: undefined, card: undefined, since: new Map(), told: new Set(), shown: new Set() };
    this.#during.add(during);
    return {
      signal: during.stop.signal,
      onQuestion: (question) => { this.#show(during, question); },
      end: async () => {
        clearTimeout(during.late);
        this.#during.delete(during);
        this.#take(during);
        // A helper gave up its place while it asked, and goes on only when it has one again.
        await Promise.allSettled(during.shown);
      },
    };
  }

  #take(during: During): void {
    during.card?.taken.abort();
    during.card = undefined;
  }
  #show(during: During, question: Question | undefined): void {
    this.#take(during);
    if (!question || !this.#during.has(during)) return;
    const { space, conversationId, root, workspaceId, device, byPerson } = during;
    during.late ??= setTimeout(() => { during.stop.abort(new UserError("unavailable", `Nobody answered on ${device.name}.`)); }, longestWait).unref();
    const since = during.since.get(question.hash) ?? now();
    during.since.set(question.hash, since);
    const whole = visible(question.subject.replace(/\r\n/g, "\n"));
    const isWhole = whole.length <= mostShown;
    const asking: Asking = {
      subject: isWhole ? whole : `${whole.slice(0, mostShown)}\n[The rest is shown only on the computer.]`, subjectKind: question.subjectKind, since,
      answerable: question.answerable && isWhole && this.#mayAnswer(space, workspaceId),
    };
    const request: Ask = {
      kind: "device", title: visible(question.title).replace(/\n/g, "[U+000A]").replace(/\t/g, " "), device: { id: device.id, name: device.name }, command: "", here: null, asking,
    };
    const card: Card = { question, asking, request, taken: new AbortController() };
    during.card = card;
    this.#cards.set(asking, { during, card });
    const { engine } = this.#s;
    const { signal } = card.taken;
    const shown: Promise<unknown> = (byPerson || !engine.isRunning(conversationId) ? engine.askAside(space, root, request, signal) : engine.askFor(space, conversationId, request, signal))
      // It was answered, or taken back. What comes of it is the computer's to say.
      .finally(() => {
        during.shown.delete(shown);
        if (during.told.has(question.hash) && space.has(root) && !engine.pendingOf(root).length) engine.notices.seen(space, root);
      })
      .catch((error: unknown) => { if (!signal.aborted && this.#during.has(during)) this.#s.config.log(`A question of a computer could not be shown: ${String(error)}`); });
    during.shown.add(shown);
    this.#tell(during);
  }
  /** Somebody who sits at the computer sees the question there. */
  #tell({ space, root, device, card, told }: During): void {
    if (!card || told.has(card.question.hash) || device.person === "here" || !space.has(root)) return;
    told.add(card.question.hash);
    this.#s.engine.notices.tell(space, { ...asked(card.request), conversationId: root, title: space.conversation(root).title });
  }

  /** The person came to the computer, or left it. */
  personMoved(deviceId: string): void { for (const during of this.#during) if (during.device.id === deviceId) this.#tell(during); }
  /** Something about a folder is different, such as whether its questions can be answered in the browser. */
  lookAgain(space: UserSpace, workspaceId: string): void {
    for (const during of this.#during) {
      const { card } = during;
      if (!card || during.space !== space || during.workspaceId !== workspaceId) continue;
      if (card.asking.answerable !== (card.question.answerable && card.asking.subject.length <= mostShown && this.#mayAnswer(space, workspaceId))) this.#show(during, card.question);
    }
  }
  /** The conversation is deleted. The computer is told that nobody wants to know any more. */
  forget(conversationId: string): void {
    for (const during of this.#during) if (during.root === conversationId || during.conversationId === conversationId) during.stop.abort(new UserError("conflict", "Stopped."));
  }

  /** The answer of the person to exactly this card. It is sent only while the question is open there, and only if the computer takes answers from here. */
  answer(space: UserSpace, asking: Asking, allow: boolean, feedback: string): void {
    const found = this.#cards.get(asking);
    if (!found || found.during.space !== space || found.during.card !== found.card) throw new UserError("not-found", over);
    const { device, workspaceId } = found.during;
    // Whose computer it is and what its person allows is asked again now.
    const owned = devicesOf(this.#s).owned(space.id, device.id);
    if (!owned) throw new UserError("not-found", over);
    if (!asking.answerable || !this.#mayAnswer(space, workspaceId)) throw new UserError("refused", `Answer it on ${owned.name}.`);
    if (!found.card.question.answer(allow, feedback.trim())) throw new UserError("unavailable", `${owned.name} is not connected, so your answer did not reach it.`);
    found.during.card = undefined;
  }
}
