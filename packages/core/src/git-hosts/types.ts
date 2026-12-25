export type HostKind = "github" | "gitlab" | "forgejo" | "gitea";
/** `address` is the host's own, such as https://github.com. `path` is owner/name, on GitLab also group/part/name. */
export type Repository = { address: string; path: string };
export type News = {
  key: string; what: "commits" | "pull-requests" | "issues" | "releases" | "failed-runs"; title: string; author: string;
  /** Done by the account the token belongs to. */
  own: boolean; address: string; at: string; text: string;
};
/** Kept by whoever watches and given back as it was. `seen` and `tags` say nothing to anybody else. */
export type LookState = { seen: Record<string, string>; tags: Record<string, string> };

/** A saved account at a git host. The token goes nowhere but to the interface of the host at this address. */
export type SignIn = { id: string; address: string; userName: string; token: string };

export type HostReply = { status: number; headers: Headers; body: Uint8Array };
/**
 * One request to a host's interface. `path` begins with a slash and follows the base address. Refusals of the host, waiting times and answers that
 * are too large are thrown as sentences for the person. Any status below 300 comes back, and 304, 404, 405, 409, 410 and 422.
 */
export type HostRequest = (path: string, init?: {
  method?: "GET" | "POST" | "PUT" | "PATCH"; body?: unknown; accept?: string;
  /** The `etag` of an earlier answer. */
  tag?: string;
  mostBytes?: number;
  /** Of an answer above `mostBytes` the end is given, and no error. Ten times as much is read at most. */
  fromEnd?: boolean;
  /** Follow to a storage host, without the sign-in. */
  anywhere?: boolean;
}) => Promise<HostReply>;

/** Something a host tells of. `account` is null when only a name without an account stands there. */
export type HostEntry = Omit<News, "own"> & { account: string | null };
/** What a host tells of one kind, newest first. `isCut`: it has older ones that are not in this list. */
export type HostList = { entries: HostEntry[]; isCut: boolean; tag?: string };

/** How one kind of host is asked. */
export interface HostAdapter {
  readonly kind: HostKind;
  /** For sentences to a person. */
  readonly name: string;
  /** Where the interface of the host at this address is. */
  base(address: string): string;
  /** Headers of every request to the interface. */
  headers(token: string | undefined): Record<string, string>;
  /** What a request for a file accepts. */
  readonly acceptFile: string;
  commitOf(ask: HostRequest, path: string, ref: string | null): Promise<{ commit: string; ref: string }>;
  archivePath(path: string, commit: string): string;
  filePath(path: string, commit: string, file: string): string;
  defaultBranch(ask: HostRequest, path: string): Promise<string>;
  /** `userName`: whose sign-in goes along, for a host that names no account with everything. */
  look(ask: HostRequest, path: string, kind: News["what"], branch: string | null, tag: string | undefined, userName: string | undefined): Promise<HostList | "unchanged" | "unsupported">;
}

/** One check of the head commit. `log`: its log can be asked for by this id. */
export type PullCheck = { id: string; name: string; state: "waiting" | "running" | "passed" | "failed" | "skipped"; address: string; log: boolean };
/** `trusted`: the author may write to the repository. The text is as the host gave it, with whatever it hides. */
export type PullRemark = { id: string; author: string; trusted: boolean; at: string; text: string };
export type PullThread = {
  id: string;
  /** Empty for the remarks on the whole. */
  path: string; line: number | null;
  /** Null when the host does not say. */
  resolved: boolean | null; outdated: boolean; comments: PullRemark[];
};
/** What a host says of one pull request. At most 200 checks and 500 threads. */
export type PullFacts = {
  number: number; address: string; title: string; body: string; author: string;
  state: "open" | "merged" | "closed"; draft: boolean; base: string; head: string; headCommit: string; fromFork: boolean;
  mergeable: "yes" | "no" | "conflict" | "unknown";
  /** Why it cannot be merged, as a sentence for the person, or empty. */
  why: string;
  checks: PullCheck[];
  /** Some checks can be seen only on the host. */
  checksPartial: boolean; threads: PullThread[];
};
/** One file of a change, in the shape the changes of a conversation have. */
export type PullFile = { path: string; status: "added" | "modified" | "deleted"; added: number; removed: number; binary: boolean; diff: string };

/** How one kind of host is asked about pull requests. Each call fails with a sentence for the person. */
export interface PullAdapter {
  open(ask: HostRequest, path: string, input: { base: string; head: string; title: string; body: string; draft: boolean }): Promise<{ number: number }>;
  /** The 50 newest open ones, without checks and remarks: `read` asks for those. */
  list(ask: HostRequest, path: string): Promise<PullFacts[]>;
  read(ask: HostRequest, path: string, number: number): Promise<PullFacts>;
  /** At most 3,000 files and 5 MB of text. A file beyond that text comes without its lines. */
  changes(ask: HostRequest, path: string, number: number): Promise<PullFile[]>;
  /** The end of a log, at most 10 MB of it. Null when the host does not give it. */
  log(ask: HostRequest, path: string, checkId: string): Promise<string | null>;
  /** `threadId` null: a remark on the whole. */
  reply(ask: HostRequest, path: string, number: number, threadId: string | null, text: string): Promise<void>;
  review(ask: HostRequest, path: string, number: number, input: { commit: string; text: string; remarks: { path: string; line: number; text: string }[] }): Promise<void>;
  /** Merges only while `headCommit` is still the head. */
  merge(ask: HostRequest, path: string, number: number, input: { headCommit: string; method: "merge" | "squash" | "rebase" }): Promise<void>;
  /** What to fetch for the head of a pull request. */
  headRef(number: number): string;
}
