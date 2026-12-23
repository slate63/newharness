import { firstOf } from "../online/characters.ts";
import { waitOf, WaitError } from "./request.ts";
import type { HostAdapter, HostEntry, HostList, HostReply, HostRequest, LookState, News, Repository, SignIn } from "./types.ts";

const mostOfEach = 50, longestTitle = 300, longestText = 10_000;
const leastWait = { signedIn: 300_000, without: 900_000 };

export type Look = { news: News[]; state: LookState; waitMs: number; unsupported: News["what"][] };

/** What was in a list: a sign for whether the host had older ones that were not, and then the keys. */
const noted = ({ entries, isCut }: HostList) => [isCut ? "+" : "=", ...entries.map(({ key }) => key)].join(" ");
/** The entries nobody has seen. When something is taken out of a list that was cut, older ones move up into it: those stand behind all that was seen. */
function unseen({ entries }: HostList, before: string): HostEntry[] {
  const [sign, ...keys] = before.split(" "), known = new Set(keys);
  const last = sign === "+" ? entries.findLastIndex(({ key }) => known.has(key)) : -1;
  return (last < 0 ? entries : entries.slice(0, last)).filter(({ key }) => !known.has(key));
}

/** Asks for each kind what is new since `state`. When the host asks to wait, what was learnt so far is given and the rest is left for the next time. */
export async function lookAt(
  { adapter, ask, repository, signIn }: { adapter: HostAdapter; ask: HostRequest; repository: Repository; signIn: SignIn | undefined },
  { kinds, branch }: { kinds: News["what"][]; branch: string | null }, state: LookState | null,
): Promise<Look> {
  const next: LookState = { seen: { ...state?.seen }, tags: { ...state?.tags } }, news: News[] = [], unsupported: News["what"][] = [];
  let waitMs = signIn ? leastWait.signedIn : leastWait.without;
  const listening: HostRequest = async (path, init) => {
    const reply: HostReply = await ask(path, init);
    waitMs = Math.max(waitMs, waitOf(reply.headers));
    return reply;
  };
  const page = `${repository.address}/${repository.path}`;
  for (const what of new Set(kinds)) {
    // Another branch has other commits and runs, which are not new because of that.
    const place = branch !== null && (what === "commits" || what === "failed-runs") ? `${what} ${branch}` : what;
    const before = next.seen[place];
    let list: HostList | "unchanged" | "unsupported";
    try { list = await adapter.look(listening, repository.path, what, branch, before === undefined ? undefined : next.tags[place], signIn?.userName); } catch (error) {
      if (!(error instanceof WaitError)) throw error;
      waitMs = Math.max(waitMs, error.waitMs);
      break;
    }
    if (list === "unsupported") { unsupported.push(what); continue; }
    if (list === "unchanged") continue;
    if (before !== undefined) {
      news.push(...unseen(list, before).slice(0, mostOfEach).reverse().map(({ account, title, text, address, ...entry }) => ({
        ...entry, title: firstOf(title, longestTitle), text: firstOf(text, longestText), own: signIn !== undefined && account?.toLowerCase() === signIn.userName.toLowerCase(),
        // It becomes a link, so it may only lead to where the repository is.
        address: URL.parse(address)?.origin === new URL(page).origin ? address : page,
      })));
    }
    next.seen[place] = noted(list);
    if (list.tag) next.tags[place] = list.tag; else delete next.tags[place];
  }
  return { news, state: next, waitMs, unsupported };
}
