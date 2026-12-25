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

## Added 2026-12-24: pull requests

With a saved host, a person can see the pull requests of a cloned workspace, open one, answer remarks, push to its branch and merge it.

**Everything that others see is a click of the person in a browser.** Opening, pushing, answering and merging are refused to an API key, and the assistant has no tool for them. Merging stands in the audit log with the address of the pull request.

**Nothing happens beyond what was shown.** A merge names the commit the person saw and is refused when there is a newer one. A push commits exactly the files that were ticked, sends exactly the commit that was looked at, and is never forced. It goes only to the branch of the pull request, never to the first branch of the repository, and not at all when the pull request comes from a fork. Files that the host runs by itself are asked about first, as for any other push.

**Opening twice opens one.** Each step looks first whether it is done already, so a second try goes on where the first one stopped, and an open pull request from the same branch is taken.

**A pull request is looked at on a branch of its own,** `pull/<number>`. It moves along with the host's as long as it holds no other commits.

**What others write is data.** Comments that a page would hide and characters that nobody sees are shown to the person as marks. What the host said last is kept for 30 days after it was last looked at.
