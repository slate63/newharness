import { z } from "zod";
import { UserError } from "../errors.ts";
import { firstOf, readable } from "../online/characters.ts";
import { unknownRepository } from "./request.ts";
import type { HostAdapter, HostEntry, HostList, HostReply, HostRequest, News, PullAdapter, PullCheck, PullFacts, PullFile, PullRemark, PullThread } from "./types.ts";

/** Forgejo and Gitea give no more than this unless they are set up otherwise. */
export const perPage = 50;
const Login = z.object({ login: z.string() }).nullish();
export const Commit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const Commits = z.array(z.object({ sha: Commit, html_url: z.string(), commit: z.object({ message: z.string(), author: z.object({ name: z.string().nullish(), date: z.string().nullish() }).nullish() }), author: z.union([Login, z.object({}).strict()]) }));
/** Issues and pull requests look alike, and the list of issues holds both. */
const Numbered = z.array(z.object({ number: z.number().int(), title: z.string(), body: z.string().nullish(), user: Login, created_at: z.string(), html_url: z.string(), pull_request: z.unknown().optional() }).nullable());
const Releases = z.array(z.object({ id: z.number().int(), tag_name: z.string(), name: z.string().nullish(), body: z.string().nullish(), draft: z.boolean(), published_at: z.string().nullish(), author: Login, html_url: z.string() }));
const Runs = z.object({ workflow_runs: z.array(z.object({ id: z.number().int(), run_attempt: z.number().int().nullish(), name: z.string().nullish(), display_title: z.string().nullish(), head_branch: z.string().nullish(), actor: Login, updated_at: z.string(), html_url: z.string() })) });

export const noCommit = () => new UserError("not-found", "This repository holds no commit yet.");
export const noRef = (name: string) => new UserError("not-found", `This repository has no branch, tag or commit ${name}.`);
export const encoded = (path: string) => path.split("/").map(encodeURIComponent).join("/");
export function answerOf<Shape extends z.ZodType>({ status, body }: HostReply, shape: Shape, name = "GitHub"): z.infer<Shape> {
  if (status === 404) throw unknownRepository();
  let answer: unknown;
  try { answer = JSON.parse(Buffer.from(body).toString("utf8")); } catch { /* It fits no shape. */ }
  const read = shape.safeParse(answer);
  if (status !== 200 || !read.success) throw new UserError("unavailable", `${name} gave an answer that cannot be used.`);
  return read.data;
}
const by = (user: z.infer<typeof Login>) => ({ author: user?.login ?? "", account: user?.login ?? null });

const lists: Record<News["what"], (path: string, branch: string | null) => string> = {
  commits: (path, branch) => `/repos/${path}/commits?per_page=${perPage}${branch === null ? "" : `&sha=${encodeURIComponent(branch)}`}`,
  // Closed ones too: without them an old one would move up into the list when another is closed, and pass for new.
  "pull-requests": (path) => `/repos/${path}/pulls?state=all&sort=created&direction=desc&per_page=${perPage}`,
  issues: (path) => `/repos/${path}/issues?state=all&sort=created&direction=desc&per_page=${perPage}`,
  releases: (path) => `/repos/${path}/releases?per_page=${perPage}`,
  "failed-runs": (path, branch) => `/repos/${path}/actions/runs?status=failure&per_page=${perPage}${branch === null ? "" : `&branch=${encodeURIComponent(branch)}`}`,
};
/** The entries of one page. A host may give fewer than it was asked for and name a next page. */
export function listOf<T>({ headers }: HostReply, what: News["what"], all: T[], entry: (each: T) => Omit<HostEntry, "what"> | undefined): HostList {
  const tag = headers.get("etag"), entries = all.flatMap((each) => { const made = entry(each); return made ? [{ what, ...made }] : []; });
  return { entries, isCut: all.length >= perPage || /rel="?next\b/.test(headers.get("link") ?? ""), ...(tag && tag.length <= 200 ? { tag } : {}) };
}
/** Forgejo and Gitea answer in the shapes of GitHub. */
export function read(reply: HostReply, what: News["what"], name = "GitHub"): HostList {
  const of = <T>(all: T[], entry: (each: T) => Omit<HostEntry, "what"> | undefined) => listOf(reply, what, all, entry);
  if (what === "commits") {
    return of(answerOf(reply, Commits, name), ({ sha, html_url: address, commit: { message, author }, author: user }) => {
      const account = user && "login" in user ? user.login : null;
      return { key: sha, title: message.split("\n", 1)[0] ?? "", author: account ?? author?.name ?? "", account, address, at: author?.date ?? "", text: message };
    });
  }
  if (what === "releases") return of(answerOf(reply, Releases, name), ({ id, tag_name, name: title, body, draft, published_at: at, author, html_url: address }) => (draft ? undefined : { key: String(id), title: title || tag_name, ...by(author), address, at: at ?? "", text: body ?? "" }));
  if (what === "failed-runs") {
    // One that is run again and fails again is news.
    return of(answerOf(reply, Runs, name).workflow_runs, ({ id, run_attempt, name: workflow, display_title, head_branch, actor, updated_at: at, html_url: address }) => ({ key: `${id}/${run_attempt ?? 1}`, title: workflow || display_title || "", ...by(actor), address, at, text: [display_title, head_branch].filter(Boolean).join("\n") }));
  }
  return of(answerOf(reply, Numbered, name), (each) => {
    // Forgejo and Gitea give null for one that cannot be loaded.
    if (!each || (what === "issues" && each.pull_request)) return undefined;
    const { number, title, body, user, created_at: at, html_url: address } = each;
    return { key: String(number), title: `#${number} ${title}`, ...by(user), address, at, text: body ?? "" };
  });
}

export const mostChecks = 200, mostThreads = 500, mostFiles = 3000, eachPage = 100;
/** Workflows whose jobs are asked for, each with a request of its own. */
const mostWorkflows = 20;
/** Pages of remarks of one kind, 100 on each. */
const mostRemarkPages = 5;
export const longestTitle = 300, longestName = 200, longestRemark = 65_536, longestReason = 300;
/** Of all remarks of a pull request together, so that it fits into one message to a page. */
export const mostRemarkText = 2_000_000;
/** Of all files together, and of a log. */
export const largestDiff = 5_000_000, largestLog = 10_000_000;
/** The thread of the remarks on the whole pull request. */
export const wholeThread = "whole";
/** Who may write to the repository. */
const writers = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

const Repo = z.object({ id: z.number().int() }).nullish();
/** One of a list says neither `merged` nor `mergeable`. */
const PullAnswer = z.object({
  number: z.number().int(), html_url: z.string(), title: z.string(), body: z.string().nullish(), user: Login, state: z.string(),
  merged: z.boolean().nullish(), merged_at: z.string().nullish(), draft: z.boolean().nullish(),
  base: z.object({ ref: z.string(), repo: Repo }), head: z.object({ ref: z.string(), sha: Commit, repo: Repo }),
  mergeable: z.boolean().nullish(), mergeable_state: z.string().nullish(),
});
const HeadRuns = z.object({ workflow_runs: z.array(z.object({ id: z.number().int(), name: z.string().nullish(), workflow_id: z.number().int().nullish(), status: z.string().nullish(), conclusion: z.string().nullish(), html_url: z.string().nullish() })) });
const Jobs = z.object({ jobs: z.array(z.object({ id: z.number().int(), name: z.string(), status: z.string().nullish(), conclusion: z.string().nullish(), html_url: z.string().nullish() })) });
const Statuses = z.object({ statuses: z.array(z.object({ id: z.number().int(), context: z.string(), state: z.string(), target_url: z.string().nullish() })) });
const Remark = z.object({ id: z.number().int(), user: Login, author_association: z.string().nullish(), created_at: z.string().nullish(), body: z.string().nullish() });
const LineRemarks = z.array(Remark.extend({ in_reply_to_id: z.number().int().nullish(), path: z.string().nullish(), line: z.number().int().nullish(), original_line: z.number().int().nullish(), position: z.number().int().nullish(), subject_type: z.string().nullish() }));
/** A review that is not handed in yet has no time. */
const Reviews = z.array(Remark.extend({ submitted_at: z.string().nullish() }));
const Files = z.array(z.object({ filename: z.string(), previous_filename: z.string().nullish(), status: z.string(), additions: z.number().int(), deletions: z.number().int(), patch: z.string().nullish() }));
const Refusal = z.object({ message: z.string().nullish(), errors: z.array(z.union([z.string(), z.object({ field: z.string().nullish(), message: z.string().nullish() })])).nullish() });

export const movedOn = () => new UserError("conflict", "Someone added commits since you looked.");
/** Only an address of the web is passed on as one. */
export const linkOf = (address: string | null | undefined): string => { const url = URL.parse(address ?? ""); return url && /^https?:$/.test(url.protocol) ? url.href : ""; };
export const numberOf = (number: number): number => { if (!Number.isSafeInteger(number) || number < 1) throw new UserError("invalid", "That is not the number of a pull request."); return number; };
/** What GitHub says against a request, and the fields it names. */
function refusalOf({ body }: HostReply): { said: string; fields: string[] } {
  let answer: unknown;
  try { answer = JSON.parse(Buffer.from(body).toString("utf8")); } catch { /* It says nothing that can be read. */ }
  const { message, errors } = Refusal.safeParse(answer).data ?? {};
  const each = (errors ?? []).map((error) => (typeof error === "string" ? { message: error, field: undefined } : error));
  return { said: [message, ...each.map((error) => error.message)].filter(Boolean).join(" "), fields: each.flatMap(({ field }) => (field ? [field] : [])) };
}
/** GitHub's own words behind a sentence of ours, on one line. They are for the person and never for the model. */
function reasonOf(said: string): string {
  const reason = firstOf(readable(said).replace(/\s+/g, " ").trim(), longestReason);
  return reason ? ` GitHub says: ${reason}` : "";
}
/** An answer to something that was sent. GitHub answers 201 to what it made. */
function taken<Shape extends z.ZodType>(reply: HostReply, shape: Shape, refused: string): z.infer<Shape> {
  if ([405, 409, 410, 422].includes(reply.status)) throw new UserError("refused", `${refused}${reasonOf(refusalOf(reply).said)}`);
  return answerOf({ ...reply, status: reply.status === 201 ? 200 : reply.status }, shape);
}
/** All pages of a list, up to `mostPages`. */
export async function pagesOf<T>(ask: HostRequest, path: string, read: (reply: HostReply) => T[], mostPages: number): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; page <= mostPages; page++) {
    const reply = await ask(`${path}?per_page=${eachPage}&page=${page}`);
    all.push(...read(reply));
    if (!/rel="?next\b/.test(reply.headers.get("link") ?? "")) break;
  }
  return all;
}

function stateOf(status: string | null | undefined, conclusion: string | null | undefined): PullCheck["state"] {
  if (status === "in_progress") return "running";
  if (status !== "completed") return "waiting";
  if (conclusion === "skipped") return "skipped";
  return conclusion === "success" || conclusion === "neutral" ? "passed" : "failed";
}
/**
 * The checks of a commit: the jobs of its Actions runs, and its statuses. A fine-grained token cannot read the checks of other apps
 * (https://docs.github.com/en/rest/checks/runs), so those can be seen only on GitHub.
 */
async function checksOf(ask: HostRequest, repository: string, commit: string): Promise<PullCheck[]> {
  /** By name. The first one stays, so a newer run goes before an older one of the same workflow. */
  const checks = new Map<string, PullCheck>();
  const add = (check: PullCheck) => { const name = firstOf(check.name, longestName); if (!checks.has(name)) checks.set(name, { ...check, name }); };
  const asked = await ask(`/repos/${repository}/actions/runs?head_sha=${commit}&per_page=${eachPage}`);
  // Actions are switched off here.
  const runs = asked.status === 404 ? [] : answerOf(asked, HeadRuns).workflow_runs;
  const newest = new Map<string, (typeof runs)[number]>();
  // A later run has a higher number.
  for (const run of runs.toSorted((one, other) => other.id - one.id)) {
    const workflow = run.name || `Workflow ${run.workflow_id ?? run.id}`;
    if (!newest.has(workflow)) newest.set(workflow, run);
  }
  for (const [workflow, run] of [...newest].slice(0, mostWorkflows)) {
    // Of a run that was started again, the jobs of the last time.
    const reply = await ask(`/repos/${repository}/actions/runs/${run.id}/jobs?per_page=${eachPage}`);
    const jobs = reply.status === 404 ? [] : answerOf(reply, Jobs).jobs;
    if (!jobs.length) add({ id: `run:${run.id}`, name: workflow, state: stateOf(run.status, run.conclusion), address: linkOf(run.html_url), log: false });
    for (const job of jobs) {
      const state = stateOf(job.status, job.conclusion);
      // A log is there once the job has ended.
      add({ id: `job:${job.id}`, name: `${workflow} / ${job.name}`, state, address: linkOf(job.html_url ?? run.html_url), log: state === "passed" || state === "failed" });
    }
  }
  const told = await ask(`/repos/${repository}/commits/${commit}/status?per_page=${eachPage}`);
  if (told.status !== 404) {
    for (const { id, context, state, target_url } of answerOf(told, Statuses).statuses) {
      add({ id: `status:${id}`, name: context, state: state === "success" ? "passed" : state === "pending" ? "running" : "failed", address: linkOf(target_url), log: false });
    }
  }
  return [...checks.values()].slice(0, mostChecks);
}

/** The remarks on lines as threads, and before them one thread of the remarks on the whole. Whether a thread is resolved is not in these answers. */
async function threadsOf(ask: HostRequest, repository: string, number: number): Promise<PullThread[]> {
  let left = mostRemarkText;
  const remark = (id: string, { user, author_association, body }: z.infer<typeof Remark>, at: string | null | undefined): PullRemark => {
    const text = firstOf(body ?? "", Math.min(longestRemark, left));
    left -= text.length;
    return { id, author: user?.login ?? "", trusted: writers.has(author_association ?? ""), at: at ?? "", text };
  };
  const pull = `/repos/${repository}/pulls/${number}`;
  const onWhole = await pagesOf(ask, `/repos/${repository}/issues/${number}/comments`, (reply) => answerOf(reply, z.array(Remark)), mostRemarkPages);
  const reviews = await pagesOf(ask, `${pull}/reviews`, (reply) => answerOf(reply, Reviews), mostRemarkPages);
  const onLines = await pagesOf(ask, `${pull}/comments`, (reply) => answerOf(reply, LineRemarks), mostRemarkPages);

  const whole = [
    ...onWhole.map((each) => remark(`issue:${each.id}`, each, each.created_at)),
    // A review can come with words of its own beside its remarks on lines.
    ...reviews.filter(({ body, submitted_at }) => submitted_at && body?.trim()).map((each) => remark(`review:${each.id}`, each, each.submitted_at)),
  ].toSorted((one, other) => one.at.localeCompare(other.at));
  /** By the number of the first remark, which every answer to it names. */
  const threads = new Map<number, PullThread>();
  for (const each of onLines.toSorted((one, other) => one.id - other.id)) {
    const begun = threads.get(each.in_reply_to_id ?? each.id), said = remark(String(each.id), each, each.created_at);
    if (begun) begun.comments.push(said);
    // An answer whose first remark is not among these begins a thread by itself.
    else threads.set(each.id, { id: String(each.id), path: each.path ?? "", line: each.line ?? each.original_line ?? null, resolved: null, outdated: each.subject_type !== "file" && (each.position ?? each.line ?? null) === null, comments: [said] });
  }
  const first: PullThread[] = whole.length ? [{ id: wholeThread, path: "", line: null, resolved: null, outdated: false, comments: whole }] : [];
  return [...first, ...threads.values()].slice(0, mostThreads);
}

/** Whether it can be merged now, and if not, why. */
function mergingOf({ mergeable, mergeable_state: how, base }: z.infer<typeof PullAnswer>, state: PullFacts["state"], draft: boolean): Pick<PullFacts, "mergeable" | "why"> {
  if (state !== "open") return { mergeable: "no", why: "" };
  if (mergeable === false || how === "dirty") return { mergeable: "conflict", why: `This branch and ${base.ref} changed the same lines. Bring ${base.ref} in first.` };
  if (draft) return { mergeable: "no", why: "This is a draft. Mark it as ready on GitHub before it is merged." };
  // GitHub works it out after it was asked, and says so the next time.
  if (mergeable !== true) return { mergeable: "unknown", why: "" };
  if (how === "blocked") return { mergeable: "no", why: "The rules of this repository do not allow merging yet." };
  if (how === "behind") return { mergeable: "no", why: `This branch does not hold the newest ${base.ref}. Bring ${base.ref} in first.` };
  return { mergeable: "yes", why: "" };
}
function factsOf(pull: z.infer<typeof PullAnswer>, checks: PullCheck[], threads: PullThread[]): PullFacts {
  const { number, html_url, title, body, user, base, head } = pull, draft = pull.draft ?? false;
  const state: PullFacts["state"] = (pull.merged ?? Boolean(pull.merged_at)) ? "merged" : pull.state === "open" ? "open" : "closed";
  return {
    number, address: linkOf(html_url), title: firstOf(title, longestTitle), body: firstOf(body ?? "", longestRemark), author: user?.login ?? "", state, draft,
    base: base.ref, head: head.ref, headCommit: head.sha,
    // The repository of a fork that was deleted is null.
    fromFork: !head.repo || !base.repo || head.repo.id !== base.repo.id,
    ...mergingOf(pull, state, draft), checks, checksPartial: true, threads,
  };
}

/** The lines GitHub gives for a file, with the beginning git has for them. */
export function diffOf(path: string, before: string, status: PullFile["status"], patch: string): string {
  // A name with a line end in it would look like the next line.
  const name = (side: string, file: string) => (/[\p{Cc}"\\]/u.test(file) ? JSON.stringify(`${side}/${file}`) : `${side}/${file}`);
  return `${[`diff --git ${name("a", before)} ${name("b", path)}`, `--- ${status === "added" ? "/dev/null" : name("a", before)}`, `+++ ${status === "deleted" ? "/dev/null" : name("b", path)}`, patch].join("\n")}\n`;
}

/**
 * Pull requests at GitHub, as https://docs.github.com/en/rest/pulls, https://docs.github.com/en/rest/actions/workflow-runs,
 * https://docs.github.com/en/rest/actions/workflow-jobs and https://docs.github.com/en/rest/commits/statuses describe them.
 */
const pulls: PullAdapter = {
  async open(ask, path, { base, head, title, body, draft }) {
    const reply = await ask(`/repos/${encoded(path)}/pulls`, { method: "POST", body: { title, head, base, body, draft } });
    if (reply.status === 422) {
      const { said, fields } = refusalOf(reply);
      if (/no commits between/i.test(said)) throw new UserError("invalid", `There is nothing in ${head} that ${base} does not have.`);
      if (/already exists/i.test(said)) throw new UserError("conflict", `There is an open pull request from ${head} already.`);
      for (const [field, branch] of [["head", head], ["base", base]] as const) if (fields.includes(field)) throw new UserError("invalid", `GitHub has no branch ${branch} in this repository. Push it first.`);
    }
    return { number: taken(reply, z.object({ number: z.number().int() }), "GitHub did not open the pull request.").number };
  },
  async list(ask, path) {
    const reply = await ask(`/repos/${encoded(path)}/pulls?state=open&sort=created&direction=desc&per_page=${perPage}`);
    return answerOf(reply, z.array(PullAnswer)).map((pull) => factsOf(pull, [], []));
  },
  async read(ask, path, number) {
    const repository = encoded(path), pull = answerOf(await ask(`/repos/${repository}/pulls/${numberOf(number)}`), PullAnswer);
    return factsOf(pull, await checksOf(ask, repository, pull.head.sha), await threadsOf(ask, repository, number));
  },
  async changes(ask, path, number) {
    const files = await pagesOf(ask, `/repos/${encoded(path)}/pulls/${numberOf(number)}/files`, (reply) => answerOf(reply, Files), mostFiles / eachPage);
    let left = largestDiff;
    return files.slice(0, mostFiles).map<PullFile>(({ filename, previous_filename, status: how, additions, deletions, patch }) => {
      const status: PullFile["status"] = how === "added" || how === "copied" ? "added" : how === "removed" ? "deleted" : "modified";
      const whole = patch ? diffOf(filename, previous_filename ?? filename, status, patch) : "", diff = whole.length <= left ? whole : "";
      left -= diff.length;
      // GitHub gives no lines for a file that is no text, and none for a very large one. Only the first has nothing added and nothing removed. An empty file looks the same.
      return { path: filename, status, added: additions, removed: deletions, binary: !patch && additions === 0 && deletions === 0 && how !== "renamed" && how !== "unchanged", diff };
    });
  },
  async log(ask, path, checkId) {
    // Only a job has a log. A status is the word of another service.
    const [, job] = /^job:(\d{1,20})$/.exec(checkId) ?? [];
    if (!job) return null;
    // GitHub leads on to a storage host whose address changes, and which gets nothing of the sign-in.
    const { status, body } = await ask(`/repos/${encoded(path)}/actions/jobs/${job}/logs`, { anywhere: true, mostBytes: largestLog, fromEnd: true });
    // Logs are deleted after some time.
    if (status !== 200) return null;
    const text = Buffer.from(body).toString("utf8");
    // What was cut begins in the middle of a line.
    return body.length < largestLog ? text : text.slice(text.indexOf("\n") + 1);
  },
  async reply(ask, path, number, threadId, text) {
    const repository = encoded(path), refused = "GitHub did not take this remark.", made = z.object({ id: z.number().int() });
    if (threadId === null || threadId === wholeThread) return void taken(await ask(`/repos/${repository}/issues/${numberOf(number)}/comments`, { method: "POST", body: { body: text } }), made, refused);
    const gone = () => new UserError("not-found", "The remark this answers is gone.");
    if (!/^\d{1,20}$/.test(threadId)) throw gone();
    // GitHub takes an answer only to the first remark of a thread (https://docs.github.com/en/rest/pulls/comments).
    const asked = await ask(`/repos/${repository}/pulls/comments/${threadId}`);
    if (asked.status === 404) throw gone();
    const first = answerOf(asked, z.object({ in_reply_to_id: z.number().int().nullish() })).in_reply_to_id ?? threadId;
    const reply = await ask(`/repos/${repository}/pulls/${numberOf(number)}/comments/${first}/replies`, { method: "POST", body: { body: text } });
    if (reply.status === 404) throw gone();
    taken(reply, made, refused);
  },
  async review(ask, path, number, { commit, text, remarks }) {
    const comments = remarks.map(({ path: file, line, text: body }) => ({ path: file, line, side: "RIGHT", body }));
    const reply = await ask(`/repos/${encoded(path)}/pulls/${numberOf(number)}/reviews`, { method: "POST", body: { commit_id: commit, body: text, event: "COMMENT", comments } });
    taken(reply, z.object({ id: z.number().int() }), "GitHub did not take this review. A remark may stand on a line that the change does not show.");
  },
  async merge(ask, path, number, { headCommit, method }) {
    const reply = await ask(`/repos/${encoded(path)}/pulls/${numberOf(number)}/merge`, { method: "PUT", body: { sha: headCommit, merge_method: method } });
    // GitHub merges only when the head is still the commit that was named.
    if (reply.status === 409) throw movedOn();
    taken(reply, z.object({ merged: z.boolean().nullish() }), "GitHub did not merge this pull request.");
  },
  headRef: (number) => `refs/pull/${numberOf(number)}/head`,
};

/** GitHub, and GitHub Enterprise on a server of one's own. */
export const github: HostAdapter & PullAdapter = {
  ...pulls,
  kind: "github", name: "GitHub", acceptFile: "application/vnd.github.raw+json",
  base: (address) => (address === "https://github.com" ? "https://api.github.com" : `${address}/api/v3`),
  headers: (token) => ({ accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(token ? { authorization: `Bearer ${token}` } : {}) }),
  defaultBranch: async (ask, path) => answerOf(await ask(`/repos/${encoded(path)}`), z.object({ default_branch: z.string().min(1) })).default_branch,
  async commitOf(ask: HostRequest, path, ref) {
    const name = ref ?? (await github.defaultBranch(ask, path));
    // Without this type the answer holds the whole change.
    const { status, body } = await ask(`/repos/${encoded(path)}/commits/${encoded(ref ?? `heads/${name}`)}`, { accept: "application/vnd.github.sha" });
    if (status === 404) throw unknownRepository();
    if (status === 409) throw noCommit();
    if (status === 422) throw noRef(name);
    const commit = Commit.safeParse(Buffer.from(body).toString("utf8").trim());
    if (!commit.success) throw new UserError("unavailable", "GitHub gave an answer that cannot be used.");
    return { commit: commit.data, ref: name };
  },
  archivePath: (path, commit) => `/repos/${encoded(path)}/zipball/${commit}`,
  filePath: (path, commit, file) => `/repos/${encoded(path)}/contents/${encoded(file)}?ref=${commit}`,
  async look(ask, path, what, branch, tag) {
    const reply = await ask(lists[what](encoded(path), branch), tag ? { tag } : {});
    if (reply.status === 304) return "unchanged";
    // The list of issues is switched off in this repository.
    if (what === "issues" && reply.status === 410) return "unsupported";
    // A repository without a commit.
    return what === "commits" && reply.status === 409 ? { entries: [], isCut: false } : read(reply, what);
  },
};
