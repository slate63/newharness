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

To clone, fetch, pull and push, the rights for the contents of the repository are enough. The others are for pull requests, which NewHarness cannot open yet. Forgejo and Gitea need `user` in any case, because NewHarness asks whose token it is.

GitHub's fine-grained tokens, Forgejo and Gitea do not tell what a token may do. The page then says that it is not known until it is used.

## Where the token goes

- It is kept encrypted on the server and sent only to the address you entered: the same host, the same port, and `https` if you entered that. When the host leads somewhere else, the token does not go along.
- It is never shown again, also not to you. The assistant, its commands and MCP servers do not get it, and the export of your data leaves it out.
- Nobody else on the server can use it.
- With an address that begins with `http://`, the token travels where others in the network can read it. Use that only at home.

A sign-in that you entered for one workspace comes first there.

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
