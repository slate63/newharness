# 0042: Saved git hosts

Date: 2026-12-23

A sign-in for git belonged to one workspace, so a person typed the same token for every repository. Reading more than public repositories from a git host, and later pull requests, needs an account there as well. A person can now save a host once, under **Settings**, **Git hosts**.

**The server speaks to the host, not the assistant.** Turned down: the MCP server of each host, which brings dozens of tools and works for one host only, and a command-line client, whose token would lie beside the commands of the model. So no tool, no prompt and no sandbox for commands ever holds the token. The assistant's own MCP server offers nothing of it.

**A token belongs to one scheme, host and port.** It is used only when all three are those of the saved address, and there is one entry for each address, so that nobody has to guess which token is used. Another address needs a new token, and the old one is deleted before the new address is asked anything. If that then fails, the entry stays with a note that its token is gone.

**The host is asked before anything is saved.** Its kind is found without the token. Then the token is tried. When it is refused, nothing is saved and the dialog says so. A token that is refused later marks the entry.

**What a token may do is shown where the host tells it.** GitHub tells it for classic tokens and GitLab for personal ones. GitHub's fine-grained tokens, Forgejo and Gitea do not, so the page says that it is not known until it is used, and what is needed stands beside the field.

**Git uses it when the workspace has no sign-in of its own.** One that was entered for a workspace comes first, as before. With the token of a host, git follows no redirect at all, and only the port of the address is open. Some hosts lead on from an address without `.git`, so that is asked for with it. The repository's config keeps the address the person gave.

**Saving and removing need the password again** and stand in the audit log with the address. An API key can read the list and nothing more. The list, the events, the log and the export hold no token. An account name with the token in it is refused, because a host could send back what it was given.

**Also changed.** The administrator's list is now compared with the port of a repository's address. An entry such as `git.example.org:3000` lets members clone from there, and one for port 443 no longer opens other ports of that host.

**Given up.** Two accounts at one host. A repository that was renamed at the host is not followed with a saved token: it has to be cloned again from its new address.

**Not tried yet:** real hosts. Everything was tested with a pretended one. When a token ends is read from a header of GitHub that its reference pages do not describe. Without it, no date is shown.

Checked by `tests/unit/connections/saved-git-hosts.test.ts`, `packages/core/src/git-hosts/account.test.ts`, `packages/core/src/workspace/git/native.test.ts`, `tests/security/saved-git-hosts.test.ts`, `tests/unit/server/isolation.test.ts` and `tests/e2e/git-hosts.spec.ts`. Code: `packages/core/src/git-hosts/`.
