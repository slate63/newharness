import { z } from "zod";
import { UserError } from "../errors.ts";
import { unknownRepository } from "./request.ts";
import type { HostAdapter, HostEntry, HostList, HostReply, HostRequest, News } from "./types.ts";

const perPage = 50;
const Login = z.object({ login: z.string() }).nullish();
const Commit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const Commits = z.array(z.object({ sha: Commit, html_url: z.string(), commit: z.object({ message: z.string(), author: z.object({ name: z.string().nullish(), date: z.string().nullish() }).nullish() }), author: z.union([Login, z.object({}).strict()]) }));
/** Issues and pull requests look alike, and the list of issues holds both. */
const Numbered = z.array(z.object({ number: z.number().int(), title: z.string(), body: z.string().nullish(), user: Login, created_at: z.string(), html_url: z.string(), pull_request: z.unknown().optional() }));
const Releases = z.array(z.object({ id: z.number().int(), tag_name: z.string(), name: z.string().nullish(), body: z.string().nullish(), draft: z.boolean(), published_at: z.string().nullish(), author: Login, html_url: z.string() }));
const Runs = z.object({ workflow_runs: z.array(z.object({ id: z.number().int(), run_attempt: z.number().int().nullish(), name: z.string().nullish(), display_title: z.string().nullish(), head_branch: z.string().nullish(), actor: Login, updated_at: z.string(), html_url: z.string() })) });

const encoded = (path: string) => path.split("/").map(encodeURIComponent).join("/");
function answerOf<Shape extends z.ZodType>({ status, body }: HostReply, shape: Shape): z.infer<Shape> {
  if (status === 404) throw unknownRepository();
  let answer: unknown;
  try { answer = JSON.parse(Buffer.from(body).toString("utf8")); } catch { /* It fits no shape. */ }
  const read = shape.safeParse(answer);
  if (status !== 200 || !read.success) throw new UserError("unavailable", "GitHub gave an answer that cannot be used.");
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
function read(reply: HostReply, what: News["what"]): Omit<HostList, "tag"> {
  const of = <T>(all: T[], entry: (each: T) => Omit<HostEntry, "what"> | undefined): Omit<HostList, "tag"> => ({ entries: all.flatMap((each) => { const made = entry(each); return made ? [{ what, ...made }] : []; }), isCut: all.length >= perPage });
  if (what === "commits") {
    return of(answerOf(reply, Commits), ({ sha, html_url: address, commit: { message, author }, author: user }) => {
      const account = user && "login" in user ? user.login : null;
      return { key: sha, title: message.split("\n", 1)[0] ?? "", author: account ?? author?.name ?? "", account, address, at: author?.date ?? "", text: message };
    });
  }
  if (what === "releases") return of(answerOf(reply, Releases), ({ id, tag_name, name, body, draft, published_at: at, author, html_url: address }) => (draft ? undefined : { key: String(id), title: name || tag_name, ...by(author), address, at: at ?? "", text: body ?? "" }));
  if (what === "failed-runs") {
    // One that is run again and fails again is news.
    return of(answerOf(reply, Runs).workflow_runs, ({ id, run_attempt, name, display_title, head_branch, actor, updated_at: at, html_url: address }) => ({ key: `${id}/${run_attempt ?? 1}`, title: name || display_title || "", ...by(actor), address, at, text: [display_title, head_branch].filter(Boolean).join("\n") }));
  }
  return of(answerOf(reply, Numbered), ({ number, title, body, user, created_at: at, html_url: address, pull_request }) => (what === "issues" && pull_request ? undefined : { key: String(number), title: `#${number} ${title}`, ...by(user), address, at, text: body ?? "" }));
}

/** GitHub, and GitHub Enterprise on a server of one's own. */
export const github: HostAdapter = {
  kind: "github", name: "GitHub", acceptFile: "application/vnd.github.raw+json",
  base: (address) => (address === "https://github.com" ? "https://api.github.com" : `${address}/api/v3`),
  headers: (token) => ({ accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(token ? { authorization: `Bearer ${token}` } : {}) }),
  defaultBranch: async (ask, path) => answerOf(await ask(`/repos/${encoded(path)}`), z.object({ default_branch: z.string().min(1) })).default_branch,
  async commitOf(ask: HostRequest, path, ref) {
    const name = ref ?? (await github.defaultBranch(ask, path));
    // Without this type the answer holds the whole change.
    const { status, body } = await ask(`/repos/${encoded(path)}/commits/${encoded(ref ?? `heads/${name}`)}`, { accept: "application/vnd.github.sha" });
    if (status === 404) throw unknownRepository();
    if (status === 409) throw new UserError("not-found", "This repository holds no commit yet.");
    if (status === 422) throw new UserError("not-found", `This repository has no branch, tag or commit ${name}.`);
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
    const list = what === "commits" && reply.status === 409 ? { entries: [], isCut: false } : read(reply, what);
    const its = reply.headers.get("etag");
    return { ...list, ...(its && its.length <= 200 ? { tag: its } : {}) };
  },
};
