import { z } from "zod";
import { answerOf, Commit, listOf, noCommit, noRef, perPage } from "./github.ts";
import type { HostAdapter, HostList, HostReply, HostRequest, News } from "./types.ts";

const name = "GitLab";
const Author = z.object({ username: z.string() }).nullish();
/** Missing or null as long as the repository is empty. */
const Project = z.object({ default_branch: z.string().nullish() });
const Commits = z.array(z.object({ id: Commit, title: z.string(), message: z.string().nullish(), author_name: z.string().nullish(), created_at: z.string(), web_url: z.string() }));
const Numbered = z.array(z.object({ iid: z.number().int(), title: z.string(), description: z.string().nullish(), author: Author, created_at: z.string(), web_url: z.string() }));
const Releases = z.array(z.object({ tag_name: z.string(), name: z.string().nullish(), description: z.string().nullish(), released_at: z.string().nullish(), author: Author, upcoming_release: z.boolean().nullish(), _links: z.object({ self: z.string().nullish() }).nullish() }));
const Pipelines = z.array(z.object({ id: z.number().int(), name: z.string().nullish(), ref: z.string().nullish(), updated_at: z.string(), web_url: z.string() }));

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
function read(reply: HostReply, what: News["what"]): HostList {
  // A commit comes with a name and no account.
  if (what === "commits") return listOf(reply, what, answerOf(reply, Commits, name), ({ id, title, message, author_name, created_at, web_url }) => ({ key: id, title, author: author_name ?? "", account: null, address: web_url, at: created_at, text: message ?? title }));
  // One with a date in the future is not out yet. A release has no number, and its tag is there only once.
  if (what === "releases") return listOf(reply, what, answerOf(reply, Releases, name), ({ tag_name, name: title, description, released_at, author, upcoming_release, _links }) => (upcoming_release ? undefined : { key: tag_name, title: title || tag_name, ...by(author), address: _links?.self ?? "", at: released_at ?? "", text: description ?? "" }));
  // One that is run again keeps its number, and is news when it fails again. The list does not say who started it.
  if (what === "failed-runs") return listOf(reply, what, answerOf(reply, Pipelines, name), ({ id, name: title, ref, updated_at, web_url }) => ({ key: `${id}/${updated_at}`, title: title || `Pipeline ${id}`, author: "", account: null, address: web_url, at: updated_at, text: ref ?? "" }));
  // GitLab itself writes ! before the number of a merge request.
  const sign = what === "pull-requests" ? "!" : "#";
  return listOf(reply, what, answerOf(reply, Numbered, name), ({ iid, title, description, author, created_at, web_url }) => ({ key: String(iid), title: `${sign}${iid} ${title}`, ...by(author), address: web_url, at: created_at, text: description ?? "" }));
}

/** GitLab, at gitlab.com and on a server of one's own. */
export const gitlab: HostAdapter = {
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
  async look(ask, path, what, branch, tag) {
    const reply = await ask(`${at(path)}/${lists[what](branch)}`, tag ? { tag } : {});
    if (reply.status === 304) return "unchanged";
    if (reply.status === 404) {
      await projectOf(ask, path);
      // A project without a commit has no repository yet. Anything else is switched off.
      return what === "commits" ? { entries: [], isCut: false } : "unsupported";
    }
    return read(reply, what);
  },
};
