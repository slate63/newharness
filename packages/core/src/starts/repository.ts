import { isDeepStrictEqual } from "node:util";
import type { Start } from "@newharness/protocol";
import { portOf } from "../connectors/config.ts";
import { UserError } from "../errors.ts";
import { gitHosts, type LookState, type News as HostNews, type Repository } from "../git-hosts/index.ts";
import { WaitError } from "../git-hosts/request.ts";
import { readable } from "../online/characters.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import type { Looked, WatchSource } from "./watcher.ts";

type What = HostNews["what"];
type Needs = Pick<Services, "mayReach" | "settings" | "spaces">;

/** For everything one look asks. A host that answers slowly would hold up the looks of everybody. */
const longestMs = 120_000;
const leastWithout = 15;
const events: Record<What, string> = { commits: "New commit", "pull-requests": "New pull request", issues: "New issue", releases: "New release", "failed-runs": "Failed run" };
const names: Record<What, string> = { commits: "commits", "pull-requests": "pull requests", issues: "issues", releases: "releases", "failed-runs": "failed runs" };
const cannotTell = (host: string, kinds: readonly What[]) => new UserError("unavailable", `${host} cannot tell of ${kinds.map((kind) => names[kind]).join(", ")} in this repository.`);

/** Asks the host of a repository what is new there. `closing` ends what runs when the server stops. */
export function repositorySource(services: Needs, closing: AbortSignal): WatchSource {
  const hosts = gitHosts(services);
  const watchedBy = ({ when }: Pick<Start, "when">) => {
    if (when.kind !== "git") throw new Error("Not a repository.");
    const found = hosts.parse(when.repository);
    if (!found) throw new UserError("invalid", "That is not the address of a repository.");
    return { repository: found.repository, url: new URL(found.repository.address), what: when.what, branch: when.branch?.trim() || found.ref, everyMinutes: when.everyMinutes };
  };
  /** Why the host cannot be asked now, or nothing. */
  const heldBy = (space: UserSpace, url: URL): string | undefined => {
    if (services.settings().offline) return "The server's offline mode is on.";
    return services.mayReach(space.id, url.hostname, portOf(url)) ? undefined : `${url.hostname} is not on the administrator's list of hosts. Ask them to add it.`;
  };
  const ask = async (space: UserSpace, { repository, url, what, branch }: { repository: Repository; url: URL; what: What[]; branch: string | null }, hostId: string | null, state: LookState | null) => {
    const signal = AbortSignal.any([closing, AbortSignal.timeout(longestMs)]);
    try { return await hosts.look(space, repository, { kinds: what, branch, hostId }, state, signal); } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") throw new UserError("unavailable", `${url.hostname} did not answer in time.`);
      throw error;
    }
  };
  return {
    host: (start) => {
      const address = start.when.kind === "git" ? hosts.parse(start.when.repository)?.repository.address : undefined;
      return address === undefined ? null : new URL(address).host;
    },
    async refuse(space, start) {
      const its = watchedBy(start);
      // One that is switched off can be saved whatever has become of the repository.
      if (!start.enabled) return;
      const account = hosts.accountFor(space, its.repository);
      if (!account && its.everyMinutes < leastWithout) throw new UserError("invalid", `Without a saved sign-in for ${its.url.hostname}, it can be asked every ${leastWithout} minutes at most.`);
      if (services.settings().offline) return;
      try {
        const { unsupported } = await ask(space, its, account?.id ?? null, null);
        if (unsupported.length) throw cannotTell(its.url.hostname, unsupported);
      } catch (error) { if (!(error instanceof WaitError)) throw error; }
    },
    async look(space, start, kept): Promise<Looked> {
      const its = watchedBy(start), state = kept as LookState | null;
      // The same account signs in, so what was read with it is never taken for public.
      const account = hosts.accountFor(space, its.repository), same = { state, private: account !== undefined, news: [] };
      const held = heldBy(space, its.url);
      if (held !== undefined) return { ...same, held };
      try {
        const { news, state: next, waitMs, unsupported } = await ask(space, its, account?.id ?? null, state);
        // One kind can be switched off in the repository later, and the others go on.
        if (unsupported.length === new Set(its.what).size) throw cannotTell(its.url.hostname, unsupported);
        const { address, path } = its.repository;
        return {
          state: isDeepStrictEqual(next, state) ? state : next, private: same.private, waitMs,
          // What the person's own account did starts nothing, or work would start itself.
          news: news.filter(({ own }) => !own).map(({ key, what, title, author, address: page, text }) => ({ key: `${address}/${path} ${what} ${key}`, event: events[what], title: readable(title), author: readable(author), address: page, text: readable(text) })),
        };
      } catch (error) {
        if (error instanceof WaitError) return { ...same, held: error.message, waitMs: error.waitMs };
        throw error;
      }
    },
  };
}
