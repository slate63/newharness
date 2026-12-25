# Git hosts

Save a token for GitHub, GitLab, Forgejo or Gitea once, and NewHarness uses it for every repository there: to clone, fetch, pull and push. Public repositories can be cloned without one.

## Save a host

1. At the git host, open the settings of your account and make an access token. [What it needs](#what-the-token-needs) is below.
2. In NewHarness open **Settings**, **Git hosts**, and press **Add a git host**.
3. Enter the address of the host itself, such as `https://github.com`, and the token.
4. Press **Save** and enter your password. The host is asked at once. If it refuses the token, nothing is saved.

The page then shows whose token it is, when it ends if the host says so, and what it may do. **Test** asks again.

For a member, the host has to be on the administrator's list, **Hosts that can be offered** in the server settings. A host at home, at a private address, must also be allowed there by the administrator.

## What the token needs

| Host | Rights |
|---|---|
| GitHub, fine-grained token | Contents: write. Pull requests: write. Commit statuses: read. Actions: read. Issues: write, to comment on a whole pull request. Workflows: write, only to change workflow files |
| GitHub, classic token | `repo`. Also `workflow`, only to change workflow files |
| GitLab | `api` |
| Forgejo, Gitea | `repository` write, `issue` write, `user` read |

To clone, fetch, pull and push, the rights for the contents of the repository are enough. The others are for [pull requests](#pull-requests). Forgejo and Gitea need `user` in any case, because NewHarness asks whose token it is.

GitHub's fine-grained tokens, Forgejo and Gitea do not tell what a token may do. The page then says that it is not known until it is used.

## Where the token goes

- It is kept encrypted on the server and sent only to the address you entered: the same host, the same port, and `https` if you entered that. When the host leads somewhere else, the token does not go along.
- It is never shown again, also not to you. The assistant, its commands and MCP servers do not get it, and the export of your data leaves it out.
- Nobody else on the server can use it.
- With an address that begins with `http://`, the token travels where others in the network can read it. Use that only at home.

A sign-in that you entered for one workspace comes first there.

## Commit and push

**Commit** is in the **Git** part of a workspace and in **Changes** beside agent work, whenever git finds changed files.

1. Tick the files the commit should hold. Everything is ticked at first. What you leave out stays changed.
2. Write the message. A model suggests one from the changes. If none answers within 20 seconds, the field stays empty. **Suggest a message** asks again for the files that are ticked.
3. The first time, enter your name and email address. Every commit you make carries them, and whoever can read the repository sees them. They are kept in your settings, and **Change** in the dialog replaces them.

A commit cannot be made while an agent or a command works in the workspace. No hook of the repository runs, and nothing is signed.

Commits that the assistant makes with a command say `Assistant <assistant@localhost>`. With **Use my name for the assistant's commits too** they carry your name from the next command on.

**Push** sends the commits to the git host. When commits that are not pushed yet change a file that the host runs by itself (`.gitlab-ci.yml`, a file below `.gitlab/ci`, or below `workflows` or `actions` in `.github`, `.forgejo` or `.gitea`), you are shown these files first: such a file runs on the host with the repository's secrets. A program with an API key cannot push.

## Pull requests

A workspace that was cloned from a host you saved shows the open pull requests of its repository. On GitLab they are called merge requests, and they work the same way. Beside agent work you find them in **Changes**.

**Open pull request** pushes the branch the workspace stands on and opens a pull request from it. On the first branch of the repository, such as `main`, a new branch is made before that, named after the title. Commit first: files that are not committed do not go along.

Tick **Draft** to show others that it is not finished. A draft cannot be merged yet.

The page of a pull request shows:

- **Checks**: what the host runs for the newest commit, with the end of the log where the host gives it.
- **Remarks**: what people wrote, on the whole and on single lines. **Not a member of this repository** stands beside a remark whose author may not write to it. What you answer is sent in your name.
- **Changes**: every file with its lines, at most 3,000 files.

**Switch to this branch** brings its newest commits into the workspace. **Commit and push** adds your changes to it. New files that may hold a key, such as `.env` or `id_rsa`, are not ticked there. A pull request from a fork can be looked at and tried out, but not pushed to.

**Look again** asks the host at once, and **Open at the host** leads to the page there.

**Merge** lets you choose how: **Keep all commits, and add one that joins them**, **Make one commit of all**, or **Put the commits on top, one by one**. The host can refuse a way that the repository does not allow. The dialog names the commit it merges. When somebody has pushed a newer one meanwhile, nothing is merged, and you look at it again first.

**Watch** tells you when a check fails, when all have passed, when somebody else remarks on it, and when it is merged or closed. NewHarness asks the host for that: every 20 seconds while you look at the page, every minute while checks run, else every 5 minutes, and every half hour after a day without change. It ends by itself when the pull request is merged or closed, or after 14 days without change. You can watch 20 at a time. Every phone or program you added under **Phone and notifications** is told; there is no switch for this kind of news.

**Let the agent fix this** gives the failed checks, with the last 150 lines of their logs, to agent work in the workspace. **Send to the agent** does the same with remarks. A remark by somebody who is not a member of the repository goes along only when you send that one. The agent changes files in the workspace, and nothing is pushed: look at the changes, then press **Commit and push**, on the page or in the conversation.

**Keep going by yourself** lets the agent do that without you, for this pull request only. It needs your password. When a check fails, the agent works on it, and NewHarness commits and pushes to the branch of the pull request without asking. The checks on the host then run what the agent wrote, with the secrets those checks may use. It stops, and tells you why, when:

- the same check still fails after three tries, or comes back twice with the same failure, or after ten rounds in all;
- a workflow file would change, or a new file may hold a key;
- you stopped it, wrote to it, or changed files while it worked, or the server was started again;
- the workspace had changes that were not committed, or did not stand at the newest commit;
- the conversation holds something else of yours, such as an attached file or the answer of an MCP server.

Nothing is pushed in the round that ends this way.

When the host does not answer, the page shows how it was when it last did, and when that was.

## Change or remove it

**Change** takes a new token. For another address you need a new token too, and the old one is deleted before the new address is asked anything.

**Remove** deletes the token from NewHarness. It still works at the git host until you end it there. Your workspaces stay.

## When something is wrong

| What you see | What to do |
|---|---|
| "The git host refused the token. It may have ended. Enter a new one." | Make a new token at the host, press **Change** and enter it |
| "The token lacks: ..." | Make a token with that right, and enter it under **Change** |
| "... is not on the administrator's list of hosts. Ask them to add it." | An administrator adds it under **Hosts that can be offered** |
| "... is a private address the administrator has not listed." | An administrator allows the address in the server settings |
| "You have saved ... already. Change that entry." | There is one entry for each host. Press **Change** beside it |
| "The git host sends this repository on to another address" | The repository was moved or renamed. Clone it again from its new address |
| "An agent is working in this workspace. Wait until it is done, or stop it first." | A commit waits until nothing else changes the files |
| "This changes what runs on the host with the repository's secrets." | Other workflow files were committed since you were asked. Press **Push** again and look at the list |
