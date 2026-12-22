import type { ConversationStore } from "../conversation/store.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { rootOf } from "./root.ts";

export type Spent = "searches" | "pages";
type Count = Record<Spent, number> & { /** What it is counted for. */ since: string; /** How many times as much as at first is allowed. */ rounds: number };
const mostFor = { message: { searches: 5, pages: 8 }, job: { searches: 30, pages: 60 } };

/** How much is looked up for each message of the person, or in all of a job. Helpers count with the conversation they work for. In memory only. */
export class Budget {
  readonly #jobs: Pick<Services, "jobs">;
  /** An incognito chat has a store of its own, so its count goes with it. */
  readonly #counts = new WeakMap<ConversationStore, Map<string, Count>>();
  constructor(services: Pick<Services, "jobs">) { this.#jobs = services; }

  usedUp(space: UserSpace, conversationId: string, what: Spent): boolean {
    const { count, job } = this.#of(space, conversationId);
    return count[what] >= mostFor[job ? "job" : "message"][what] * count.rounds;
  }
  /** Counts one. With `more` the person agreed to go on, which allows as many of both again if there was nothing left. */
  spend(space: UserSpace, conversationId: string, what: Spent, more = false): void {
    const { count } = this.#of(space, conversationId);
    if (more && this.usedUp(space, conversationId, what)) count.rounds++;
    count[what]++;
  }
  /** What was used, in a sentence. */
  describe(space: UserSpace, conversationId: string): string {
    const { count: { searches, pages }, job } = this.#of(space, conversationId);
    return `${searches} ${searches === 1 ? "search" : "searches"} and ${pages} ${pages === 1 ? "page" : "pages"} were used for ${job ? "this job" : "your last message"}.`;
  }

  #of(space: UserSpace, conversationId: string): { count: Count; job: boolean } {
    const root = rootOf(space, conversationId), store = space.storeFor(root);
    const job = this.#jobs.jobs.forConversation(space, root) !== undefined;
    const since = job ? "job" : (store.path(root).findLast((event) => event.kind === "user")?.id ?? "");
    let counts = this.#counts.get(store);
    if (!counts) this.#counts.set(store, (counts = new Map()));
    let count = counts.get(root);
    if (count?.since !== since) {
      for (const id of counts.keys()) if (!store.has(id)) counts.delete(id);
      counts.set(root, (count = { since, rounds: 1, searches: 0, pages: 0 }));
    }
    return { count, job };
  }
}
