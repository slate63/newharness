import { z } from "zod";
import { UserError } from "../errors.ts";
import { firstOf } from "../online/characters.ts";
import { answerOf, Commit, encoded, largestDiff, largestLog, linkOf, longestName, longestRemark, longestTitle, mostChecks, mostFiles, mostRemarkText, mostThreads, movedOn, noCommit, noRef, numberOf, perPage, read, wholeThread } from "./github.ts";
import { countOf, logOf, quietly, saidBy, taken, writing } from "./gitlab.ts";
import { unknownRepository } from "./request.ts";
import type { HostAdapter, HostReply, HostRequest, News, PullAdapter, PullCheck, PullFacts, PullFile, PullRemark, PullThread } from "./types.ts";

/** Without these a commit comes with every file it changed. */
const brief = "stat=false&verification=false&files=false";
const lists: Record<Exclude<News["what"], "failed-runs">, (branch: string | null) => string> = {
  commits: (branch) => `commits?limit=${perPage}&${brief}${branch === null ? "" : `&sha=${encodeURIComponent(branch)}`}`,
  // Closed ones too, as at GitHub. The newest come first when no order is named.
  "pull-requests": () => `pulls?state=all&limit=${perPage}`,
  issues: () => `issues?state=all&type=issues&limit=${perPage}`,
  releases: () => `releases?draft=false&limit=${perPage}`,
};

/** People whose right to write is asked for, each with a request of its own. The others count as strangers. */
const mostAuthors = 30;
/** Reviews whose remarks on lines are asked for, each with a request of its own. */
const mostReviews = 30;
/** What the host calls the right of somebody who may write to a repository. */
const writers = new Set(["owner", "admin", "write"]);
/** The beginning of a title by which these hosts know a draft, unless they are set up otherwise. */
const draftSign = /^\s*(?:\[wip\]|wip:)\s*/i;

const Login = z.object({ login: z.string() }).nullish();
const Side = z.object({ ref: z.string(), sha: z.string().nullish(), repo_id: z.number().int().nullish() });
const PullAnswer = z.object({
  number: z.number().int(), html_url: z.string(), title: z.string(), body: z.string().nullish(), user: Login, state: z.string(),
  draft: z.boolean().nullish(), merged: z.boolean().nullish(), mergeable: z.boolean().nullish(), base: Side, head: Side,
});
/** Of each name the newest. */
const Statuses = z.object({ statuses: z.array(z.object({ id: z.number().int(), context: z.string().nullish(), status: z.string().nullish(), target_url: z.string().nullish() })).nullish(), total_count: z.number().int().nullish() });
const Remark = z.object({ id: z.number().int(), user: Login, body: z.string().nullish(), created_at: z.string().nullish() });
const Reviews = z.array(Remark.extend({ state: z.string().nullish(), submitted_at: z.string().nullish(), comments_count: z.number().int().nullish() }));
/** `position` is the line in the new file, `original_position` the line in the old one. `resolver` is null as long as nobody resolved it. */
const LineRemarks = z.array(Remark.extend({ path: z.string().nullish(), position: z.number().int().nullish(), original_position: z.number().int().nullish(), resolver: z.unknown().optional() }));
/** Forgejo numbers the runs of a repository as `index_in_repo`, Gitea as `run_number`. */
const Run = z.object({ id: z.number().int(), run_number: z.number().int().nullish(), index_in_repo: z.number().int().nullish() });
const Job = z.object({ id: z.number().int(), html_url: z.string().nullish() });

/** A list that one of the two hosts gives as it is, and the other inside an object. Empty when the host has no such list. */
function listIn<Shape extends z.ZodType>(reply: HostReply | undefined, key: string, shape: Shape): z.infer<Shape>[] {
  if (reply?.status !== 200) return [];
  const said = saidBy(reply), list: unknown = Array.isArray(said) ? said : typeof said === "object" && said !== null ? (said as Record<string, unknown>)[key] : undefined;
  return z.array(shape).safeParse(list).data ?? [];
}

const states: Record<string, PullCheck["state"]> = { success: "passed", warning: "passed", failure: "failed", error: "failed", skipped: "skipped", pending: "running" };
/** The page of one job of a run, by the numbers the host shows. */
const jobPage = /\/actions\/runs\/(\d{1,15})\/jobs\/(\d{1,15})(?:\/attempt\/\d+)?\/?$/;
/**
 * The checks of a commit are its statuses: the host's own runs write one for each job, and other services write theirs.
 * A status of a job leads to the page of that job, and by the numbers in that address its log is found later.
 */
async function checksOf(ask: HostRequest, repository: string, commit: string, origin: string | undefined, host: string): Promise<Pick<PullFacts, "checks" | "checksPartial">> {
  const reply = Commit.safeParse(commit).success ? await ask(`/repos/${repository}/commits/${commit}/status?limit=${perPage}`) : undefined;
  if (!reply || reply.status === 404) return { checks: [], checksPartial: false };
  const { statuses, total_count } = answerOf(reply, Statuses, host), all = statuses ?? [];
  /** By name. The first one stays, and a later status has a higher number. */
  const checks = new Map<string, PullCheck>();
  for (const { id, context, status, target_url } of all.toSorted((first, other) => other.id - first.id)) {
    const title = firstOf(context || `Status ${id}`, longestName), state = states[status ?? ""] ?? "waiting";
    // The address may come without the host. It must never lead to this app's own pages.
    const page = target_url && origin ? URL.parse(target_url, origin) : null, [, run, job] = jobPage.exec(page?.pathname ?? "") ?? [];
    const ofJob = run !== undefined && job !== undefined && page?.origin === origin;
    if (!checks.has(title)) checks.set(title, { id: ofJob ? `job:${commit}:${run}:${job}` : `status:${id}`, name: title, state, address: linkOf(page?.href), log: ofJob && (state === "passed" || state === "failed") });
  }
  return { checks: [...checks.values()].reverse().slice(0, mostChecks), checksPartial: (total_count ?? 0) > all.length };
}

/** The remarks on lines as threads, and before them one thread of the remarks on the whole. */
async function threadsOf(ask: HostRequest, path: string, number: number, host: string): Promise<PullThread[]> {
  const repository = encoded(path), pull = `/repos/${repository}/pulls/${number}`, owner = path.split("/")[0]?.toLowerCase() ?? "";
  /** By the name of the account: whether it may write to the repository. */
  const known = new Map<string, boolean>();
  const isWriter = async (login: string | undefined): Promise<boolean> => {
    const key = login?.toLowerCase() ?? "", before = known.get(key);
    if (!login || before !== undefined) return before ?? false;
    let may = key === owner;
    if (!may && known.size < mostAuthors) {
      // The host tells an administrator of the repository about everybody, and anybody else only about themselves. Whoever it does not tell of counts as a stranger.
      const reply = await quietly(ask(`/repos/${repository}/collaborators/${encodeURIComponent(login)}/permission`));
      may = reply?.status === 200 && writers.has(z.object({ permission: z.string() }).safeParse(saidBy(reply)).data?.permission ?? "");
    }
    known.set(key, may);
    return may;
  };
  let left = mostRemarkText;
  const remark = async (id: string, { user, body }: z.infer<typeof Remark>, at: string | null | undefined): Promise<PullRemark> => {
    const text = firstOf(body ?? "", Math.min(longestRemark, left));
    left -= text.length;
    return { id, author: user?.login ?? "", trusted: await isWriter(user?.login), at: at ?? "", text };
  };
  const onWhole = answerOf(await ask(`/repos/${repository}/issues/${number}/comments`), z.array(Remark), host);
  // A review that is not handed in yet is seen by its author alone, and a request for a review says nothing.
  const reviews = answerOf(await ask(`${pull}/reviews?limit=${perPage}`), Reviews, host).filter(({ state }) => state !== "PENDING" && state !== "REQUEST_REVIEW");

  const whole: PullRemark[] = [];
  for (const each of onWhole) whole.push(await remark(`issue:${each.id}`, each, each.created_at));
  // A review can come with words of its own beside its remarks on lines.
  for (const each of reviews) if (each.body?.trim()) whole.push(await remark(`review:${each.id}`, each, each.submitted_at));
  whole.sort((first, other) => first.at.localeCompare(other.at));
  /** By file and line. The host shows the remarks on one line as one conversation, whichever review they came with, and gives a thread no number. */
  const threads = new Map<string, PullThread>();
  for (const review of reviews.filter(({ comments_count }) => comments_count !== 0).slice(0, mostReviews)) {
    const reply = await ask(`${pull}/reviews/${review.id}/comments`);
    if (reply.status === 404) continue;
    for (const each of answerOf(reply, LineRemarks, host)) {
      const line = each.position || each.original_position || null, place = `${each.position ? "" : "-"}${line ?? ""} ${each.path ?? ""}`;
      const said = await remark(String(each.id), each, each.created_at), begun = threads.get(place);
      const resolved = each.resolver === undefined ? null : each.resolver !== null;
      if (begun) {
        begun.comments.push(said);
        begun.resolved = begun.resolved === true || resolved === true ? true : (begun.resolved ?? resolved);
      } else threads.set(place, { id: `${review.id}:${each.id}`, path: each.path ?? "", line, resolved, outdated: false, comments: [said] });
    }
  }
  const first: PullThread[] = whole.length ? [{ id: wholeThread, path: "", line: null, resolved: null, outdated: false, comments: whole }] : [];
  return [...first, ...threads.values()].slice(0, mostThreads);
}

/** Whether it can be merged now. The host says only yes or no, and no also while it is still working that out. */
function mergingOf({ mergeable, base }: z.infer<typeof PullAnswer>, state: PullFacts["state"], draft: boolean, host: string): Pick<PullFacts, "mergeable" | "why"> {
  if (state !== "open") return { mergeable: "no", why: "" };
  if (draft) return { mergeable: "no", why: `This is a draft. Mark it as ready on ${host} before it is merged.` };
  if (mergeable === false) return { mergeable: "no", why: `${host} says this cannot be merged now. This branch and ${base.ref} may have changed the same lines.` };
  return { mergeable: mergeable === true ? "yes" : "unknown", why: "" };
}
function factsOf(pull: z.infer<typeof PullAnswer>, { checks, checksPartial }: Pick<PullFacts, "checks" | "checksPartial">, threads: PullThread[], host: string): PullFacts {
  const { number, html_url, title, body, user, base, head } = pull, draft = pull.draft ?? draftSign.test(title);
  const state: PullFacts["state"] = pull.merged ? "merged" : pull.state === "open" ? "open" : "closed";
  return {
    number, address: linkOf(html_url), title: firstOf(draft ? title.replace(draftSign, "") : title, longestTitle), body: firstOf(body ?? "", longestRemark), author: user?.login ?? "", state, draft,
    base: base.ref, head: head.ref, headCommit: head.sha ?? "",
    // The repository of a fork that was deleted has no number any more.
    fromFork: !head.repo_id || !base.repo_id || head.repo_id !== base.repo_id,
    ...mergingOf(pull, state, draft, host), checks, checksPartial, threads,
  };
}

const marks: Record<string, string> = { n: "\n", t: "\t", r: "\r" };
/** A name as git writes it: in quotes when it holds signs that would not show, and those as bytes in octal. */
function named(written: string): string {
  if (!written.startsWith("\"")) return written;
  return written.slice(1, written.endsWith("\"") ? -1 : undefined).replace(/((?:\\[0-7]{3})+)|\\(.)/g, (_all, bytes: string | undefined, sign: string | undefined) => (
    bytes === undefined ? (marks[sign ?? ""] ?? sign ?? "") : Buffer.from(bytes.split("\\").slice(1).map((each) => Number.parseInt(each, 8))).toString("utf8")
  ));
}
/** The files of a change that git wrote down as one text. At most 3,000 files and 5 MB of text: a file beyond that text comes without its lines. */
export function filesIn(text: string): PullFile[] {
  let left = largestDiff;
  return text.split(/^diff --git /m).slice(1, mostFiles + 1).map<PullFile>((part) => {
    const cut = part.search(/^(?:@@ |Binary files |GIT binary patch)/m), top = (cut < 0 ? part : part.slice(0, cut)).split("\n"), lines = cut < 0 ? "" : part.slice(cut);
    const told = (start: string) => { const line = top.find((each) => each.startsWith(start)); return line === undefined ? undefined : named(line.slice(start.length).replace(/\t$/, "")); };
    const side = (start: string) => { const file = told(start); return file === undefined || file === "/dev/null" ? undefined : file.slice(2); };
    // A file without lines of its own is named only at the beginning: twice, with a space between.
    const both = top[0] ?? "", half = (both.length - 1) / 2;
    const twice = Number.isInteger(half) && both.charAt(half) === " " ? named(both.slice(half + 1)).slice(2) : both.slice(both.lastIndexOf(" b/") + 3);
    const whole = `diff --git ${part}`, diff = whole.length <= left ? whole : "";
    left -= diff.length;
    return {
      path: side("+++ ") ?? told("rename to ") ?? side("--- ") ?? twice,
      status: top.some((each) => each.startsWith("new file mode ")) ? "added" : top.some((each) => each.startsWith("deleted file mode ")) ? "deleted" : "modified",
      ...countOf(lines), binary: cut >= 0 && !lines.startsWith("@@ "), diff,
    };
  });
}

/**
 * Pull requests at Forgejo and Gitea, as the description of the interface that each server gives at /api/swagger says: in the paths
 * /repos/{owner}/{repo}/pulls, /issues/{index}/comments, /commits/{ref}/status and /actions. Runs, jobs and their logs are known to newer versions only.
 */
function pullsOf(kind: "forgejo" | "gitea", name: string): PullAdapter {
  const made = z.object({ id: z.number().int() });
  return {
    async open(ask, path, { base, head, title, body, draft }) {
      writing(kind);
      const reply = await ask(`/repos/${encoded(path)}/pulls`, { method: "POST", body: { base, head, title: draft ? `WIP: ${title}` : title, body } });
      if (reply.status === 409) throw new UserError("conflict", `There is an open pull request from ${head} already.`);
      return { number: taken(reply, z.object({ number: z.number().int() }), `${name} did not open the pull request.`, name).number };
    },
    async list(ask, path) {
      // The newest come first when no order is named. One that cannot be loaded stands there as null.
      const reply = await ask(`/repos/${encoded(path)}/pulls?state=open&limit=${perPage}`);
      return answerOf(reply, z.array(PullAnswer.nullable()), name).flatMap((pull) => (pull ? [factsOf(pull, { checks: [], checksPartial: false }, [], name)] : []));
    },
    async read(ask, path, number) {
      const repository = encoded(path), pull = answerOf(await ask(`/repos/${repository}/pulls/${numberOf(number)}`), PullAnswer, name);
      return factsOf(pull, await checksOf(ask, repository, pull.head.sha ?? "", URL.parse(pull.html_url)?.origin, name), await threadsOf(ask, path, number, name), name);
    },
    async changes(ask, path, number) {
      // Four times the text that is passed on, so that the files beyond it still come with their names.
      const reply = await ask(`/repos/${encoded(path)}/pulls/${numberOf(number)}.diff`, { accept: "text/plain", mostBytes: largestDiff * 4 });
      if (reply.status === 404) throw unknownRepository();
      if (reply.status !== 200) throw new UserError("unavailable", `${name} gave an answer that cannot be used.`);
      return filesIn(Buffer.from(reply.body).toString("utf8"));
    },
    async log(ask, path, checkId) {
      const [, commit, run, index] = /^job:([0-9a-f]{40}|[0-9a-f]{64}):(\d{1,15}):(\d{1,15})$/.exec(checkId) ?? [];
      if (!commit || !run || !index) return null;
      // Only newer versions tell of runs and jobs. An older one does not know these addresses, and then the log is read on the host.
      const actions = `/repos/${encoded(path)}/actions`, runs = await quietly(ask(`${actions}/runs?head_sha=${commit}&limit=${perPage}`));
      const its = listIn(runs, "workflow_runs", Run).find(({ run_number, index_in_repo }) => (run_number ?? index_in_repo) === Number(run));
      if (!its) return null;
      // The job is the one whose page the status led to. Without such a one no log is given, because it could be another job's.
      const jobs = await quietly(ask(`${actions}/runs/${its.id}/jobs`));
      const job = listIn(jobs, "jobs", Job).find(({ html_url }) => { const [, itsRun, itsIndex] = jobPage.exec(URL.parse(html_url ?? "", "http://host")?.pathname ?? "") ?? []; return itsRun === run && itsIndex === index; });
      if (!job) return null;
      const reply = await quietly(ask(`${actions}/jobs/${job.id}/logs`, { accept: "text/plain", anywhere: true, mostBytes: largestLog, fromEnd: true }));
      return reply?.status === 200 ? logOf(reply.body) : null;
    },
    async reply(ask, path, number, threadId, text) {
      writing(kind);
      const repository = encoded(path), pull = `/repos/${repository}/pulls/${numberOf(number)}`, refused = `${name} did not take this remark.`;
      if (threadId === null || threadId === wholeThread) return void taken(await ask(`/repos/${repository}/issues/${numberOf(number)}/comments`, { method: "POST", body: { body: text } }), made, refused, name);
      const gone = () => new UserError("not-found", "The remark this answers is gone.");
      const [, review, first] = /^(\d{1,20}):(\d{1,20})$/.exec(threadId) ?? [];
      if (!review || !first) throw gone();
      const asked = await ask(`${pull}/reviews/${review}/comments`);
      if (asked.status === 404) throw gone();
      const begun = answerOf(asked, LineRemarks, name).find(({ id }) => id === Number(first));
      if (!begun?.path) throw gone();
      // An answer is a new remark on the same line, which the host shows in the same conversation.
      const comments = [{ path: begun.path, body: text, new_position: begun.position ?? 0, old_position: begun.original_position ?? 0 }];
      taken(await ask(`${pull}/reviews`, { method: "POST", body: { event: "COMMENT", body: "", comments } }), made, refused, name);
    },
    async review(ask, path, number, { commit, text, remarks }) {
      writing(kind);
      const comments = remarks.map(({ path: file, line, text: body }) => ({ path: file, body, new_position: line }));
      const reply = await ask(`/repos/${encoded(path)}/pulls/${numberOf(number)}/reviews`, { method: "POST", body: { event: "COMMENT", body: text, commit_id: commit, comments } });
      taken(reply, made, `${name} did not take this review. A remark may stand on a line that the change does not show.`, name);
    },
    async merge(ask, path, number, { headCommit, method }) {
      writing(kind);
      const pull = `/repos/${encoded(path)}/pulls/${numberOf(number)}`, its = answerOf(await ask(pull), PullAnswer, name);
      if (its.head.sha !== headCommit) throw movedOn();
      // The description of the interface names the way of merging `Do`. It is sent in small letters as well, for a server that reads it so.
      const reply = await ask(`${pull}/merge`, { method: "POST", body: { Do: method, do: method, head_commit_id: headCommit } });
      // The answer to a merge that was made is empty.
      if (reply.status >= 200 && reply.status < 300) return;
      if (reply.status === 409) {
        const said = saidBy(reply), words = typeof said === "object" && said !== null ? String((said as Record<string, unknown>).message ?? "") : "";
        // The host merges only when the head is still the commit that was named.
        throw /out of date/i.test(words) ? movedOn() : new UserError("conflict", `This branch and ${its.base.ref} changed the same lines. Bring ${its.base.ref} in first.`);
      }
      taken(reply, z.unknown(), `${name} did not merge this pull request.`, name);
    },
    headRef: (number) => `refs/pull/${numberOf(number)}/head`,
  };
}

/** Forgejo began as a copy of Gitea, and both are asked in the same way. */
function adapterOf(kind: "forgejo" | "gitea", name: string): HostAdapter & PullAdapter {
  const adapter: HostAdapter & PullAdapter = {
    ...pullsOf(kind, name),
    kind, name, acceptFile: "*/*",
    base: (address) => `${address}/api/v1`,
    headers: (token) => ({ accept: "*/*", ...(token ? { authorization: `token ${token}` } : {}) }),
    defaultBranch: async (ask, path) => answerOf(await ask(`/repos/${encoded(path)}`), z.object({ default_branch: z.string().min(1) }), name).default_branch,
    async commitOf(ask, path, ref) {
      const its = ref ?? (await adapter.defaultBranch(ask, path));
      const reply = await ask(`/repos/${encoded(path)}/commits?sha=${encodeURIComponent(its)}&limit=1&${brief}`);
      if (reply.status === 409) throw noCommit();
      if (reply.status === 404) {
        // The same answer stands for a repository that is not there.
        await adapter.defaultBranch(ask, path);
        throw noRef(its);
      }
      const [commit] = answerOf(reply, z.array(z.object({ sha: Commit })), name);
      if (!commit) throw noRef(its);
      return { commit: commit.sha, ref: its };
    },
    archivePath: (path, commit) => `/repos/${encoded(path)}/archive/${commit}.zip`,
    filePath: (path, commit, file) => `/repos/${encoded(path)}/raw/${encoded(file)}?ref=${commit}`,
    async look(ask, path, what, branch, tag) {
      if (what === "failed-runs") return "unsupported";
      const reply = await ask(`/repos/${encoded(path)}/${lists[what](branch)}`, tag ? { tag } : {});
      if (reply.status === 304) return "unchanged";
      if (what === "commits" && reply.status === 409) return { entries: [], isCut: false };
      if (reply.status === 404) {
        const its = await adapter.defaultBranch(ask, path);
        if (what === "commits") throw noRef(branch ?? its);
        // Issues, pull requests or releases are switched off in this repository.
        return "unsupported";
      }
      return read(reply, what, name);
    },
  };
  return adapter;
}
export const forgejo = adapterOf("forgejo", "Forgejo");
export const gitea = adapterOf("gitea", "Gitea");
