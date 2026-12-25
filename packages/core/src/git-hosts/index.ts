import type { GitHost } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { github } from "./github.ts";
import { gitlab } from "./gitlab.ts";
import { kindOf } from "./kinds.ts";
import { type HostPurpose, HostRequests, unknownRepository, type Waits, type Way } from "./request.ts";
import type { FullAdapter, HostRequest, LookState, News, Repository, SignIn } from "./types.ts";
import { type Look, lookAt } from "./watch.ts";

export type { HostAdapter, HostKind, HostRequest, LookState, News, Repository, SignIn } from "./types.ts";

const GitHubItself = "https://github.com", GitLabItself = "https://gitlab.com", mostKnown = 1000, longestAddress = 2000;
type Options = { purpose: HostPurpose; signal: AbortSignal };

const isName = (name: string) => name !== "" && !/^\.{1,2}$|[\\\p{Cc}]/u.test(name);
const isPath = (path: string) => path.split("/").every(isName);
/** Only what a host's own address consists of. */
export function hostOf(address: string): URL | undefined {
  const url = URL.parse(address);
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) return undefined;
  url.hostname = url.hostname.replace(/\.$/, "");
  return new URL(url.origin);
}
/** On GitHub a repository always has two names. */
const isRepository = (address: string, path: string) => { const names = path.split("/").length; return isPath(path) && (address === GitHubItself ? names === 2 : names >= 2); };

/** Everything the server asks a git host outside of git itself. Works without an account for public repositories. Each request looks anew whether this person may reach the host. */
export class GitHosts {
  readonly requests: HostRequests;
  /** By the address of the host, once it has answered as one. */
  readonly #known = new Map<string, FullAdapter>();
  /** The saved accounts of a person. */
  signIns: (space: UserSpace) => readonly SignIn[] = () => [];
  /** The account that would be used for a repository, without its token. */
  accountFor: (space: UserSpace, repository: Repository) => GitHost | undefined = () => undefined;
  constructor(services: ConstructorParameters<typeof HostRequests>[0], waits?: Partial<Waits>) { this.requests = new HostRequests(services, waits); }

  /** From https://host/owner/name, with `.git`, `#ref` or `/tree/<ref>/<folder>`. Undefined when it is no such address. */
  parse(address: string): { repository: Repository; ref: string | null; folder: string } | undefined {
    const url = address.length <= longestAddress ? URL.parse(address.trim()) : null, host = hostOf(address.trim())?.origin;
    if (!url || !host) return undefined;
    let names: string[], mark: string;
    try { [names, mark] = [url.pathname.replace(/^\/|\/+$/g, "").split("/").map(decodeURIComponent), decodeURIComponent(url.hash.slice(1))]; } catch { return undefined; }
    // A sign that was written in another way could otherwise make two names of one.
    if (names.some((name) => name.includes("/"))) return undefined;
    const tree = names.indexOf("tree", 2), isTree = tree > 0 && tree + 1 < names.length;
    // GitLab puts a "-" between a project and its pages.
    const path = (isTree ? names.slice(0, names[tree - 1] === "-" ? tree - 1 : tree) : names).join("/").replace(/\.git$/, "");
    const ref = isTree ? (names[tree + 1] ?? "") : mark, folder = isTree ? names.slice(tree + 2).join("/") : "";
    if (!isRepository(host, path) || (ref && !isPath(ref)) || (folder && !isPath(folder))) return undefined;
    return { repository: { address: host, path }, ref: ref || null, folder };
  }

  /** The full commit id a branch, tag or commit stands for now; null means the default branch. */
  async commitOf(space: UserSpace, repository: Repository, ref: string | null, options: Options): Promise<{ commit: string; ref: string }> {
    if (ref !== null && !isPath(ref)) throw new UserError("invalid", "That is not the name of a branch, a tag or a commit.");
    const { adapter, ask } = await this.connect(space, repository, options);
    return adapter.commitOf(ask, repository.path, ref);
  }

  /**
   * The files of one commit as a .zip with one top folder. Contents of a commit never change. Ends with an error above `mostBytes`.
   * The host is asked nothing else for this person until the archive is read, let go of, or has stood still for 30 seconds.
   */
  async archive(space: UserSpace, repository: Repository, commit: string, { mostBytes, ...options }: Options & { mostBytes: number }): Promise<AsyncIterable<Uint8Array>> {
    needCommit(commit);
    const { adapter, way } = await this.connect(space, repository, options);
    const { status, body, end } = await this.requests.send(way, adapter.archivePath(repository.path, commit), { mostBytes, anywhere: true });
    if (status === 200) return body;
    await end();
    throw unknownRepository();
  }

  /** One file of a commit, or undefined when it is not there. Ends with an error above `mostBytes`. */
  async file(space: UserSpace, repository: Repository, commit: string, path: string, { mostBytes, ...options }: Options & { mostBytes: number; hostId?: string }): Promise<Uint8Array | undefined> {
    needCommit(commit);
    if (!isPath(path)) throw new UserError("invalid", "That is not the path of a file.");
    const { adapter, ask } = await this.connect(space, repository, options);
    const { status, headers, body } = await ask(adapter.filePath(repository.path, commit, path), { accept: adapter.acceptFile, mostBytes });
    if (status === 404) return undefined;
    if (status !== 200) throw unknownRepository();
    // GitHub gives a list for a folder, whatever was asked for. A file that holds JSON comes with the type that was asked for.
    return adapter.kind === "github" && /^application\/json\b/i.test(headers.get("content-type") ?? "") ? undefined : body;
  }

  /**
   * Watching: what is new since `state`, newest last, at most 50 of each kind. Without a state nothing is new and only where things stand is noted.
   * `waitMs` is the least time to the next look: what the host asks for, and at least 5 minutes with a sign-in and 15 without. `own` lets the caller
   * leave out what the account itself did. `unsupported` names what this host cannot tell. The caller decides when to look again.
   */
  async look(space: UserSpace, repository: Repository, { kinds, branch, hostId }: { kinds: News["what"][]; branch: string | null; /** A saved host to sign in with; null for none. Left out: the one that fits. */ hostId?: string | null }, state: LookState | null, signal: AbortSignal): Promise<Look> {
    return lookAt(await this.connect(space, repository, { purpose: "git", signal, hostId }), { kinds, branch }, state);
  }

  /** What is needed to ask the host of a repository: its kind, and the way to it for this person. */
  async connect(space: UserSpace, given: Repository, { hostId, ...options }: Options & { hostId?: string | null | undefined }): Promise<{ adapter: FullAdapter; ask: HostRequest; way: Way; repository: Repository; signIn: SignIn | undefined }> {
    const address = hostOf(given.address);
    if (!address || !isRepository(address.origin, given.path)) throw new UserError("invalid", "That is not the address of a repository.");
    const signIn = this.#signIn(space, address, hostId);
    const way = { space, address, signIn, ...options }, adapter = await this.#adapter(way);
    const its = { ...way, adapter };
    return { adapter, ask: this.requests.ask(its), way: its, repository: { address: address.origin, path: given.path }, signIn };
  }
  /** The same for a host itself, with a sign-in that need not be saved yet. */
  async at(space: UserSpace, signIn: SignIn, signal: AbortSignal): Promise<{ adapter: FullAdapter; ask: HostRequest }> {
    const way = { space, address: new URL(signIn.address), signIn, purpose: "git" as const, signal }, adapter = await this.#adapter(way);
    return { adapter, ask: this.requests.ask({ ...way, adapter }) };
  }
  #signIn(space: UserSpace, address: URL, hostId: string | null | undefined): SignIn | undefined {
    if (hostId === null) return undefined;
    const fits = (each: SignIn) => hostOf(each.address)?.origin === address.origin;
    if (hostId === undefined) return this.signIns(space).find(fits);
    const chosen = this.signIns(space).find(({ id }) => id === hostId);
    if (!chosen || !fits(chosen)) throw new UserError("refused", "This sign-in belongs to another git host, or is gone.");
    return chosen;
  }
  /** The kind is found by asking, without the sign-in, because each kind takes it in another way. */
  async #adapter(way: Omit<Way, "adapter">): Promise<FullAdapter> {
    const { origin } = way.address, known = origin === GitHubItself ? github : origin === GitLabItself ? gitlab : this.#known.get(origin);
    if (known) return known;
    const found = await kindOf(this.requests, { ...way, signIn: undefined });
    if (this.#known.size >= mostKnown) this.#known.clear();
    this.#known.set(origin, found);
    return found;
  }
}
function needCommit(commit: string): void { if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new UserError("invalid", "That is not a full commit id."); }

/** Kept for each server, because several can run in one process. */
const made = new WeakMap<UserSpaces, GitHosts>();
export function provideGitHosts(services: Services): GitHosts {
  const hosts = new GitHosts(services);
  made.set(services.spaces, hosts);
  return hosts;
}
/** The git hosts of this server. */
export function gitHosts({ spaces }: Pick<Services, "spaces">): GitHosts {
  const hosts = made.get(spaces);
  if (!hosts) throw new Error("This server was built without git hosts.");
  return hosts;
}
