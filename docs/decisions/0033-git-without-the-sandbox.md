# 0033: Git without the sandbox

Date: 2026-12-24

Git runs only in the command sandbox, because a repository can hold what makes git start other programs. Many NAS systems have no sandbox, so nothing could be cloned there. The server now has a small git of its own for them.

- **It is a second way, not a new one.** Where the sandbox works, the git program does everything as before. The two do and say the same, and tests compare them on the same repositories.
- **It reads repositories in the process of the built-in shell** ([0031](0031-built-in-shell.md)): no files of its own, no network, no programs, limits by the kernel. isomorphic-git reads and writes the objects. Lists, differences, switching and the talk with a git host are our own code, because the library differs from git there or needs more memory. It runs no hooks and no filters.
- **That process never sees an address or a sign-in.** It asks for one of four things: what the host has, or an exchange of objects, for fetching or for pushing. The server makes the address from the one the person entered, adds the sign-in and sends it through the network helper. It answers "pushing" only while a person's push runs, and "fetching" only during a clone, fetch or pull. Anything else ends the process.
- **One redirect at most,** on the first request, within the same scheme, host and port. With the token of a saved git host there is none.
- **The server writes `.git/config` itself** after the clone, when the process is gone. So nothing that came with a repository can stand in it, and it never changes afterwards. A changed config stops every action that would use the sign-in, as before.
- **A clone takes one branch and 50 commits,** without tags. All history comes when the person asks for it.
- **Limits:** 200 MB as the host sends it, 100,000 files, 10 minutes, and the size of a workspace. The whole answer is held in memory, so there is one exchange with a git host at a time on the whole server. Others wait and say so.
- **What it cannot do:** merge histories that have parted, rebase, sign, fetch Git LFS files, and fetch repositories inside a repository. Repositories that name their objects by SHA-256 are refused.
- **In the built-in shell nine commands of git work:** status, diff, log, show, add, commit, branch, switch and restore, with few options. Each runs in a process of its own with the files of that command. It gets no git host, may change neither what git runs later nor the names that are closed to the model, and a helper that may change only some files can put nothing forward or commit. Its commits have the author "Assistant", as in the sandbox.
- **Switching the built-in shell off does not switch it off.** That setting is about commands of the model. These are a person's own actions. The commands go with the shell.

Turned down: running the git program without a sandbox, and letting the library talk to the network itself.

**Not known yet:** whether the process works on the kernel of a real NAS. The self-check of the built-in shell decides there, for git too.

Checked by `packages/engine/src/git-words.test.ts`, `tests/unit/agents/git-same.test.ts`, `tests/unit/agents/git-online.test.ts`, `tests/unit/agents/git-http.test.ts`, `packages/core/src/workspace/engines/built-in.test.ts`, `tests/security/git-same.test.ts`, `tests/security/clone.test.ts`, `tests/security/git-words.test.ts` and `tests/e2e/clone.spec.ts`.
