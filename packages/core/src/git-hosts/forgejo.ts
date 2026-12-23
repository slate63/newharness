import { z } from "zod";
import { answerOf, Commit, encoded, noCommit, noRef, perPage, read } from "./github.ts";
import type { HostAdapter, News } from "./types.ts";

/** Without these a commit comes with every file it changed. */
const brief = "stat=false&verification=false&files=false";
const lists: Record<Exclude<News["what"], "failed-runs">, (branch: string | null) => string> = {
  commits: (branch) => `commits?limit=${perPage}&${brief}${branch === null ? "" : `&sha=${encodeURIComponent(branch)}`}`,
  // Closed ones too, as at GitHub. The newest come first when no order is named.
  "pull-requests": () => `pulls?state=all&limit=${perPage}`,
  issues: () => `issues?state=all&type=issues&limit=${perPage}`,
  releases: () => `releases?draft=false&limit=${perPage}`,
};

/** Forgejo began as a copy of Gitea, and both are asked in the same way. */
function adapterOf(kind: "forgejo" | "gitea", name: string): HostAdapter {
  const adapter: HostAdapter = {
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
