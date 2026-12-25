import { z } from "zod";
import { UserError } from "../errors.ts";
import { firstOf, readable } from "../online/characters.ts";
import { answerOf, Commit, diffOf, eachPage, largestDiff, largestLog, linkOf, listOf, longestName, longestReason, longestRemark, longestTitle, mostChecks, mostFiles, mostRemarkText, mostThreads, movedOn, noCommit, noRef, numberOf, pagesOf, perPage, wholeThread } from "./github.ts";
import { WaitError } from "./request.ts";
import type { HostAdapter, HostList, HostReply, HostRequest, News, PullAdapter, PullCheck, PullFacts, PullFile, PullRemark, PullThread } from "./types.ts";

const name = "GitLab";
const Author = z.object({ username: z.string() }).nullish();
/** Missing or null as long as the repository is empty. */
const Project = z.object({ default_branch: z.string().nullish() });
const Commits = z.array(z.object({ id: Commit, title: z.string(), message: z.string().nullish(), author_name: z.string().nullish(), author_email: z.string().nullish(), committer_email: z.string().nullish(), created_at: z.string(), web_url: z.string() }));
const Numbered = z.array(z.object({ iid: z.number().int(), title: z.string(), description: z.string().nullish(), author: Author, created_at: z.string(), web_url: z.string() }));
const Releases = z.array(z.object({ tag_name: z.string(), name: z.string().nullish(), description: z.string().nullish(), released_at: z.string().nullish(), author: Author, upcoming_release: z.boolean().nullish(), _links: z.object({ self: z.string().nullish() }).nullish() }));
const Pipelines = z.array(z.object({ id: z.number().int(), name: z.string().nullish(), ref: z.string().nullish(), updated_at: z.string(), web_url: z.string() }));

const User = z.object({ id: z.number().int(), username: z.string(), email: z.string().nullish(), commit_email: z.string().nullish(), public_email: z.string().nullish() });
const Emails = z.array(z.object({ email: z.string(), confirmed_at: z.string().nullish() }));

/** A project is asked for by its whole path as one name. */
const at = (path: string) => `/projects/${encodeURIComponent(path)}`;
const projectOf = async (ask: HostRequest, path: string) => answerOf(await ask(at(path)), Project, name);
const by = (author: z.infer<typeof Author>) => ({ author: author?.username ?? "", account: author?.username ?? null });

const lists: Record<News["what"], (branch: string | null) => string> = {
  commits: (branch) => `repository/commits?per_page=${perPage}${branch === null ? "" : `&ref_name=${encodeURIComponent(branch)}`}`,
  // Closed ones too, as at GitHub.
  "pull-requests": () => `merge_requests?state=all&order_by=created_at&sort=desc&per_page=${perPage}`,
  issues: () => `issues?state=all&order_by=created_at&sort=desc&per_page=${perPage}`,
  releases: () => `releases?order_by=released_at&sort=desc&per_page=${perPage}`,
  "failed-runs": (branch) => `pipelines?status=failed&order_by=updated_at&sort=desc&per_page=${perPage}${branch === null ? "" : `&ref=${encodeURIComponent(branch)}`}`,
};
/** Whether a commit has an e-mail address of the account that is signed in. */
async function ownCommits(ask: HostRequest): Promise<(...emails: (string | null | undefined)[]) => boolean> {
  const user = answerOf(await ask("/user"), User, name);
  const more = answerOf(await ask("/user/emails"), Emails, name).filter((each) => each.confirmed_at).map(({ email }) => email);
  const its = new Set([user.email, user.commit_email, user.public_email, ...more].flatMap((email) => (email ? [email.toLowerCase()] : [])));
  // What GitLab writes instead when the person keeps the address to themselves.
  const hidden = `${user.id}-${user.username}@users.noreply.`.toLowerCase();
  return (...emails) => emails.some((email) => { const each = email?.toLowerCase(); return each !== undefined && (its.has(each) || each.startsWith(hidden)); });
}
async function read(ask: HostRequest, reply: HostReply, path: string, what: News["what"], branch: string | null, userName: string | undefined): Promise<HostList> {
  // A commit comes with a name and addresses, and no account.
  if (what === "commits") {
    const isOwn = userName === undefined ? () => false : await ownCommits(ask);
    return listOf(reply, what, answerOf(reply, Commits, name), ({ id, title, message, author_name, author_email, committer_email, created_at, web_url }) => ({ key: id, title, author: author_name ?? "", account: isOwn(author_email, committer_email) ? (userName ?? null) : null, address: web_url, at: created_at, text: message ?? title }));
  }
  // One with a date in the future is not out yet. A release has no number, and its tag is there only once.
  if (what === "releases") return listOf(reply, what, answerOf(reply, Releases, name), ({ tag_name, name: title, description, released_at, author, upcoming_release, _links }) => (upcoming_release ? undefined : { key: tag_name, title: title || tag_name, ...by(author), address: _links?.self ?? "", at: released_at ?? "", text: description ?? "" }));
  // One that is run again keeps its number, and is news when it fails again. The list does not say who started it, but can be asked for those of one account.
  if (what === "failed-runs") {
    const own = new Set(userName === undefined ? [] : answerOf(await ask(`${at(path)}/${lists[what](branch)}&username=${encodeURIComponent(userName)}`), Pipelines, name).map(({ id }) => id));
    return listOf(reply, what, answerOf(reply, Pipelines, name), ({ id, name: title, ref, updated_at, web_url }) => ({ key: `${id}/${updated_at}`, title: title || `Pipeline ${id}`, author: "", account: own.has(id) ? (userName ?? null) : null, address: web_url, at: updated_at, text: ref ?? "" }));
  }
  // GitLab itself writes ! before the number of a merge request.
  const sign = what === "pull-requests" ? "!" : "#";
  return listOf(reply, what, answerOf(reply, Numbered, name), ({ iid, title, description, author, created_at, web_url }) => ({ key: String(iid), title: `${sign}${iid} ${title}`, ...by(author), address: web_url, at: created_at, text: description ?? "" }));
}

/** Kinds of host on which writing was tried and did not work. Pull requests are only read there. */
export const readingOnly: Record<"gitlab" | "forgejo" | "gitea", boolean> = { gitlab: false, forgejo: false, gitea: false };
export function writing(kind: keyof typeof readingOnly): void {
  if (readingOnly[kind]) throw new UserError("refused", "This app can only read pull requests on this host.");
}
/** What an answer holds, or nothing when it cannot be read. */
export function saidBy({ body }: HostReply): unknown {
  try { return JSON.parse(Buffer.from(body).toString("utf8")); } catch { return undefined; }
}
/** The host's own words behind a sentence of ours, on one line. They are for the person and never for the model. */
function reasonOf(reply: HostReply, host: string): string {
  const answer = saidBy(reply), its = typeof answer === "object" && answer !== null ? (answer as Record<string, unknown>) : {};
  const said = [its.message, its.error].flatMap((each) => (typeof each === "string" ? [each] : Array.isArray(each) ? (each as unknown[]).filter((one): one is string => typeof one === "string") : []));
  const reason = firstOf(readable(said.join(" ")).replace(/\s+/g, " ").trim(), longestReason);
  return reason ? ` ${host} says: ${reason}` : "";
}
/** An answer to something that was sent. A host answers 201 to what it made. */
export function taken<Shape extends z.ZodType>(reply: HostReply, shape: Shape, refused: string, host: string): z.infer<Shape> {
  if ([405, 409, 410, 422].includes(reply.status)) throw new UserError("refused", `${refused}${reasonOf(reply, host)}`);
  return answerOf({ ...reply, status: reply.status === 201 ? 200 : reply.status }, shape, host);
}
/** An answer, or nothing when the host refuses this one request. A wait that the host asks for still ends the whole. */
export async function quietly(asked: Promise<HostReply>): Promise<HostReply | undefined> {
  try { return await asked; } catch (error) {
    if (error instanceof UserError && !(error instanceof WaitError)) return undefined;
    throw error;
  }
}
/** How many lines the hunks of one file add and remove. */
export function countOf(hunks: string): { added: number; removed: number } {
  let added = 0, removed = 0, isInside = false;
  for (const line of hunks.split("\n")) {
    if (line.startsWith("@@")) isInside = true;
    else if (isInside && line.startsWith("+")) added++;
    else if (isInside && line.startsWith("-")) removed++;
  }
  return { added, removed };
}
const colours = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, "g");
/** The end of a log as text, without the signs that colour it. What was cut begins in the middle of a line. */
export function logOf(body: Uint8Array): string {
  const text = Buffer.from(body).toString("utf8");
  return readable((body.length < largestLog ? text : text.slice(text.indexOf("\n") + 1)).replace(colours, ""));
}

/** People whose right to write is asked for, each with a request of its own. The others count as strangers. */
const mostAuthors = 30;
/** From this level on a member may push ("Developer"). */
const mayWrite = 30;
const mostNotes = 100;

const Member = z.object({ id: z.number().int().nullish(), username: z.string() }).nullish();
/** One of a list has no `head_pipeline`, `diff_refs` and `user`. */
const MergeRequest = z.object({
  iid: z.number().int(), project_id: z.number().int(), web_url: z.string(), title: z.string(), description: z.string().nullish(), author: Member, state: z.string(),
  draft: z.boolean().nullish(), work_in_progress: z.boolean().nullish(), source_branch: z.string(), target_branch: z.string(), sha: z.string().nullish(),
  source_project_id: z.number().int().nullish(), target_project_id: z.number().int().nullish(),
  has_conflicts: z.boolean().nullish(), detailed_merge_status: z.string().nullish(), merge_status: z.string().nullish(),
  head_pipeline: z.object({ id: z.number().int(), project_id: z.number().int().nullish(), status: z.string().nullish(), web_url: z.string().nullish() }).nullish(),
  diff_refs: z.object({ base_sha: z.string().nullish(), head_sha: z.string().nullish(), start_sha: z.string().nullish() }).nullish(),
  user: z.object({ can_merge: z.boolean().nullish() }).nullish(),
});
const Jobs = z.array(z.object({ id: z.number().int(), name: z.string(), status: z.string().nullish(), web_url: z.string().nullish() }));
const Note = z.object({
  id: z.number().int(), body: z.string().nullish(), author: Member, created_at: z.string().nullish(), system: z.boolean().nullish(), resolvable: z.boolean().nullish(), resolved: z.boolean().nullish(),
  position: z.object({ new_path: z.string().nullish(), old_path: z.string().nullish(), new_line: z.number().int().nullish(), old_line: z.number().int().nullish(), head_sha: z.string().nullish() }).nullish(),
});
const Discussions = z.array(z.object({ id: z.string().max(200), individual_note: z.boolean().nullish(), notes: z.array(Note) }));
const Diffs = z.array(z.object({ old_path: z.string(), new_path: z.string(), diff: z.string().nullish(), new_file: z.boolean().nullish(), deleted_file: z.boolean().nullish() }));

const requestOf = (path: string, number: number) => `${at(path)}/merge_requests/${numberOf(number)}`;
const one = async (ask: HostRequest, path: string, number: number) => answerOf(await ask(requestOf(path, number)), MergeRequest, name);
const diffsOf = (ask: HostRequest, path: string, number: number) => pagesOf(ask, `${requestOf(path, number)}/diffs`, (reply) => answerOf(reply, Diffs, name), mostFiles / eachPage);

/** What GitLab says stands in the way, apart from a conflict and a draft. */
const blocked: Record<string, string> = {
  ci_must_pass: "Its pipeline must pass first.", ci_still_running: "Its pipeline is still running.", status_checks_must_pass: "Its status checks must pass first.",
  discussions_not_resolved: "Its threads must be resolved first.", not_approved: "It is not approved yet.", requested_changes: "A reviewer asked for changes.",
  need_rebase: "It must be rebased on GitLab first.", merge_request_blocked: "Another merge request must be merged first.", commits_status: "Its branch is gone or holds no commits.",
};
/** Whether it can be merged now, and if not, why. Older versions say only `merge_status`. */
function mergingOf({ has_conflicts, detailed_merge_status: how, merge_status: before, target_branch: base }: z.infer<typeof MergeRequest>, state: PullFacts["state"], draft: boolean): Pick<PullFacts, "mergeable" | "why"> {
  if (state !== "open") return { mergeable: "no", why: "" };
  if (has_conflicts || how === "conflict" || (!how && before === "cannot_be_merged")) return { mergeable: "conflict", why: `This branch and ${base} changed the same lines. Bring ${base} in first.` };
  if (draft) return { mergeable: "no", why: "This is a draft. Mark it as ready on GitLab before it is merged." };
  if (how === "mergeable" || (!how && before === "can_be_merged")) return { mergeable: "yes", why: "" };
  // GitLab works it out after it was asked, and says so the next time.
  if (!how || ["checking", "unchecked", "preparing", "approvals_syncing"].includes(how)) return { mergeable: "unknown", why: "" };
  return { mergeable: "no", why: blocked[how] ?? "The rules of this project do not allow merging yet." };
}
function factsOf(its: z.infer<typeof MergeRequest>, { checks, checksPartial }: Pick<PullFacts, "checks" | "checksPartial">, threads: PullThread[]): PullFacts {
  const draft = its.draft ?? its.work_in_progress ?? false;
  const state: PullFacts["state"] = its.state === "merged" ? "merged" : its.state === "closed" ? "closed" : "open";
  return {
    number: its.iid, address: linkOf(its.web_url),
    // GitLab marks a draft by the beginning of its title.
    title: firstOf(draft ? its.title.replace(/^\s*(?:\[draft\]|\(draft\)|draft:)\s*/i, "") : its.title, longestTitle),
    body: firstOf(its.description ?? "", longestRemark), author: its.author?.username ?? "", state, draft,
    base: its.target_branch, head: its.source_branch, headCommit: its.sha ?? "",
    fromFork: (its.source_project_id ?? null) !== (its.target_project_id ?? null),
    ...mergingOf(its, state, draft), checks, checksPartial, threads,
  };
}

/** A job that waits for a click holds nothing up, as one that was left out. */
const states: Record<string, PullCheck["state"]> = { success: "passed", failed: "failed", running: "running", canceling: "running", skipped: "skipped", canceled: "skipped", manual: "skipped" };
/**
 * The checks of the head: the jobs of its newest pipeline, of each name the last try. Pipelines that a job starts in another project,
 * and what other services say about the commit, are not among the jobs.
 */
async function checksOf(ask: HostRequest, its: z.infer<typeof MergeRequest>): Promise<Pick<PullFacts, "checks" | "checksPartial">> {
  const pipeline = its.head_pipeline;
  if (!pipeline) return { checks: [], checksPartial: false };
  // The pipeline of a merge request from a fork runs in the fork, and may be closed to this account.
  const project = pipeline.project_id ?? its.project_id;
  const reply = await quietly(ask(`/projects/${project}/pipelines/${pipeline.id}/jobs?per_page=${eachPage}`));
  const jobs = reply?.status === 200 ? answerOf(reply, Jobs, name) : [];
  /** By name. The first one stays, and a later try has a higher number. */
  const checks = new Map<string, PullCheck>();
  for (const job of jobs.toSorted((first, other) => other.id - first.id)) {
    const title = firstOf(job.name, longestName), state = states[job.status ?? ""] ?? "waiting";
    // A log is there once the job has begun.
    if (!checks.has(title)) checks.set(title, { id: `job:${project}:${job.id}`, name: title, state, address: linkOf(job.web_url), log: state === "running" || state === "passed" || state === "failed" });
  }
  if (!checks.size) checks.set("Pipeline", { id: `pipeline:${pipeline.id}`, name: "Pipeline", state: states[pipeline.status ?? ""] ?? "waiting", address: linkOf(pipeline.web_url), log: false });
  return { checks: [...checks.values()].reverse().slice(0, mostChecks), checksPartial: reply?.status !== 200 || jobs.length >= eachPage };
}

/** The threads of a merge request, and before them one thread of the remarks that stand alone. */
async function threadsOf(ask: HostRequest, path: string, number: number, head: string): Promise<PullThread[]> {
  /** By the number of the account: whether it may write to the project. */
  const known = new Map<number, boolean>();
  const isWriter = async (author: z.infer<typeof Member>): Promise<boolean> => {
    const id = author?.id ?? null, before = id === null ? false : known.get(id);
    if (id === null || before !== undefined || known.size >= mostAuthors) return before ?? false;
    // Somebody who is no member is not known here: 404.
    const reply = await quietly(ask(`${at(path)}/members/all/${id}`));
    const level = reply?.status === 200 ? z.object({ access_level: z.number() }).safeParse(saidBy(reply)).data?.access_level : undefined;
    known.set(id, (level ?? 0) >= mayWrite);
    return (level ?? 0) >= mayWrite;
  };
  let left = mostRemarkText;
  const remark = async ({ id, author, created_at, body }: z.infer<typeof Note>): Promise<PullRemark> => {
    const text = firstOf(body ?? "", Math.min(longestRemark, left));
    left -= text.length;
    return { id: String(id), author: author?.username ?? "", trusted: await isWriter(author), at: created_at ?? "", text };
  };
  const discussions = await pagesOf(ask, `${requestOf(path, number)}/discussions`, (reply) => answerOf(reply, Discussions, name), mostThreads / eachPage);
  const whole: PullRemark[] = [], threads: PullThread[] = [];
  for (const { id, individual_note, notes } of discussions) {
    // What GitLab itself notes, such as "added 2 commits", is no remark.
    const said = notes.filter(({ system }) => !system).slice(0, mostNotes), [first] = said;
    if (!first) continue;
    const comments: PullRemark[] = [];
    for (const note of said) comments.push(await remark(note));
    // A remark that began no thread cannot be answered in one.
    if (individual_note) { whole.push(...comments); continue; }
    const place = first.position, open = said.filter(({ resolvable }) => resolvable);
    threads.push({
      id, path: place?.new_path ?? place?.old_path ?? "", line: place?.new_line ?? place?.old_line ?? null,
      resolved: open.length ? open.every(({ resolved }) => resolved === true) : null,
      // GitLab moves a remark along with its line. One that stayed behind stands on lines that are gone.
      outdated: Boolean(place?.head_sha && head && place.head_sha !== head), comments,
    });
  }
  const begin: PullThread[] = whole.length ? [{ id: wholeThread, path: "", line: null, resolved: null, outdated: false, comments: whole.toSorted((first, other) => first.at.localeCompare(other.at)) }] : [];
  return [...begin, ...threads].slice(0, mostThreads);
}

/** Where a line of the new file stands: added by the change, or unchanged, and then GitLab wants its number in the old file too. */
export function placeOf(hunks: string, line: number): { new_line: number; old_line?: number } {
  let before = 0, after = 0, isInside = false;
  for (const each of hunks.split("\n")) {
    const [, old, now] = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(each) ?? [];
    if (old !== undefined && now !== undefined) {
      // What stands before a hunk has moved by as much as the hunks above it added and removed.
      if (Number(now) > line) return { new_line: line, old_line: line - (after - before) };
      [before, after, isInside] = [Number(old), Number(now), true];
    } else if (!isInside || each.startsWith("\\")) continue;
    else if (each.startsWith("+")) {
      if (after === line) return { new_line: line };
      after++;
    } else if (each.startsWith("-")) before++;
    else {
      if (after === line) return { new_line: line, old_line: before };
      before++;
      after++;
    }
  }
  return { new_line: line, old_line: line - (after - before) };
}

/**
 * Merge requests at GitLab, as https://docs.gitlab.com/api/merge_requests/, https://docs.gitlab.com/api/discussions/,
 * https://docs.gitlab.com/api/jobs/ and https://docs.gitlab.com/api/members/ describe them.
 */
const pulls: PullAdapter = {
  async open(ask, path, { base, head, title, body, draft }) {
    writing("gitlab");
    const reply = await ask(`${at(path)}/merge_requests`, { method: "POST", body: { source_branch: head, target_branch: base, title: draft ? `Draft: ${title}` : title, description: body } });
    if (reply.status === 409) throw new UserError("conflict", `There is an open pull request from ${head} already.`);
    return { number: taken(reply, z.object({ iid: z.number().int() }), "GitLab did not open the merge request.", name).iid };
  },
  async list(ask, path) {
    const reply = await ask(`${at(path)}/merge_requests?state=opened&order_by=created_at&sort=desc&per_page=${perPage}`);
    return answerOf(reply, z.array(MergeRequest), name).map((each) => factsOf(each, { checks: [], checksPartial: false }, []));
  },
  async read(ask, path, number) {
    const its = await one(ask, path, number);
    return factsOf(its, await checksOf(ask, its), await threadsOf(ask, path, number, its.diff_refs?.head_sha ?? its.sha ?? ""));
  },
  async changes(ask, path, number) {
    const files = await diffsOf(ask, path, number);
    let left = largestDiff;
    return files.slice(0, mostFiles).map<PullFile>(({ old_path, new_path, diff: given, new_file, deleted_file }) => {
      // GitLab gives the hunks alone, and nothing for a file that is no text or is very large.
      const hunks = given ?? "", status: PullFile["status"] = new_file ? "added" : deleted_file ? "deleted" : "modified";
      const whole = hunks.startsWith("@@") ? diffOf(new_path, old_path, status, hunks.replace(/\n$/, "")) : "", diff = whole.length <= left ? whole : "";
      left -= diff.length;
      return { path: new_path, status, ...countOf(hunks), binary: hunks.startsWith("Binary files "), diff };
    });
  },
  async log(ask, _path, checkId) {
    // A job is known by the number of the project its pipeline ran in.
    const [, project, job] = /^job:(\d{1,20}):(\d{1,20})$/.exec(checkId) ?? [];
    if (!project || !job) return null;
    const reply = await quietly(ask(`/projects/${project}/jobs/${job}/trace`, { accept: "text/plain", anywhere: true, mostBytes: largestLog, fromEnd: true }));
    // A job that did not begin has none, and logs are deleted after some time.
    if (reply?.status !== 200) return null;
    // GitLab writes marks into a log where a part of it can be folded.
    return logOf(reply.body).replace(/section_(?:start|end):\d+:[\w.-]*(?:\[[^\]\n]*\])?\n?/g, "");
  },
  async reply(ask, path, number, threadId, text) {
    writing("gitlab");
    const request = requestOf(path, number), made = z.object({ id: z.number().int() }), refused = "GitLab did not take this remark.";
    if (threadId === null || threadId === wholeThread) return void taken(await ask(`${request}/notes`, { method: "POST", body: { body: text } }), made, refused, name);
    const gone = () => new UserError("not-found", "The remark this answers is gone.");
    if (!/^[0-9a-f]{1,64}$/.test(threadId)) throw gone();
    const reply = await ask(`${request}/discussions/${threadId}/notes`, { method: "POST", body: { body: text } });
    if (reply.status === 404) throw gone();
    taken(reply, made, refused, name);
  },
  /** GitLab takes no review as a whole: each remark begins a thread, and the words on the whole follow when all of them were taken. */
  async review(ask, path, number, { commit, text, remarks }) {
    writing("gitlab");
    const request = requestOf(path, number), its = await one(ask, path, number), { base_sha, head_sha, start_sha } = its.diff_refs ?? {};
    if (its.sha !== commit) throw movedOn();
    const files = remarks.length ? await diffsOf(ask, path, number) : [], made = z.object({ id: z.union([z.string(), z.number()]) });
    for (const remark of remarks) {
      const file = files.find(({ new_path }) => new_path === remark.path);
      if (!file || !base_sha || !head_sha || !start_sha) throw new UserError("invalid", `${remark.path} is not among the files this merge request changes.`);
      const position = { position_type: "text", base_sha, head_sha, start_sha, old_path: file.old_path, new_path: file.new_path, ...placeOf(file.diff ?? "", remark.line) };
      taken(await ask(`${request}/discussions`, { method: "POST", body: { body: remark.text, position } }), made, `GitLab did not take the remark on ${remark.path}, line ${remark.line}.`, name);
    }
    if (text.trim()) taken(await ask(`${request}/notes`, { method: "POST", body: { body: text } }), made, "GitLab did not take this review.", name);
  },
  async merge(ask, path, number, { headCommit, method }) {
    writing("gitlab");
    // How commits are joined is set for the whole project. A merge request can only ask to be squashed.
    if (method === "rebase") throw new UserError("invalid", "GitLab merges in the way the project is set up for. Choose merge or squash.");
    const its = await one(ask, path, number);
    if (its.sha !== headCommit) throw movedOn();
    // GitLab would answer as it does to a token that has ended.
    if (its.user?.can_merge === false) throw new UserError("refused", "This account may not merge in this project.");
    const reply = await ask(`${requestOf(path, number)}/merge`, { method: "PUT", body: { sha: headCommit, squash: method === "squash" } });
    // GitLab merges only when the head is still the commit that was named.
    if (reply.status === 409) throw movedOn();
    taken(reply, z.object({ iid: z.number().int() }), "GitLab did not merge this merge request.", name);
  },
  headRef: (number) => `refs/merge-requests/${numberOf(number)}/head`,
};

/** GitLab, at gitlab.com and on a server of one's own. */
export const gitlab: HostAdapter & PullAdapter = {
  ...pulls,
  kind: "gitlab", name, acceptFile: "*/*",
  base: (address) => `${address}/api/v4`,
  headers: (token) => ({ accept: "*/*", ...(token ? { "private-token": token } : {}) }),
  async defaultBranch(ask, path) {
    const { default_branch: branch } = await projectOf(ask, path);
    if (!branch) throw noCommit();
    return branch;
  },
  async commitOf(ask, path, ref) {
    const its = ref ?? (await gitlab.defaultBranch(ask, path));
    const reply = await ask(`${at(path)}/repository/commits/${encodeURIComponent(its)}?stats=false`);
    if (reply.status === 404) {
      // The same status stands for a project that is not there.
      if (ref !== null) await projectOf(ask, path);
      throw ref === null ? noCommit() : noRef(ref);
    }
    return { commit: answerOf(reply, z.object({ id: Commit }), name).id, ref: its };
  },
  archivePath: (path, commit) => `${at(path)}/repository/archive.zip?sha=${commit}`,
  // GitLab asks for dots to be encoded too.
  filePath: (path, commit, file) => `${at(path)}/repository/files/${encodeURIComponent(file).replaceAll(".", "%2E")}/raw?ref=${commit}`,
  async look(ask, path, what, branch, tag, userName) {
    const reply = await ask(`${at(path)}/${lists[what](branch)}`, tag ? { tag } : {});
    if (reply.status === 304) return "unchanged";
    if (reply.status === 404) {
      await projectOf(ask, path);
      // A project without a commit has no repository yet. Anything else is switched off.
      return what === "commits" ? { entries: [], isCut: false } : "unsupported";
    }
    return read(ask, reply, path, what, branch, userName);
  },
};
