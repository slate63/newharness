# 0018: Where a session belongs and works

Date: 2026-12-22

A new chat or piece of agent work now shows, under the message box, where it belongs and works: its project, its location, and for agent work its workspace and git branch.

- **Location.** `Server` is the only one that can be chosen. `This computer` is listed and cannot be: whether it can is what the core answers for the host function `link-folder`, so the desktop app turns it on without a change to the interface. Nothing else of the desktop phase is built.
- **A project has a workspace of its own** (`projects.workspace_id`, may be empty). It is chosen when agent work is started in the project, and can be changed there. Deleting the workspace leaves the project.
- **A branch belongs to the workspace, not to the session.** Choosing one switches the workspace at once, for everything that works in it. One working copy for each session (git worktrees) stays a later item, as in the spec.
- **Switching never loses work.** It is refused while an agent works there or a background command still runs, while files git follows have changes that are not committed, and while there are commits that no branch holds. A new branch takes all of that along. Files git does not follow, ignored ones too, are never written over.
- **Work that starts during a switch waits for it,** as it does for a clone that is still running, so that no snapshot or edit mixes two branches.
- **The server's own git does it,** in the sandbox and without any network, as for the other git actions. Branches that are only on the git host are those of the last fetch. A server without the sandbox cannot switch or list branches, just as it cannot clone.
- **The repository's config is never written after the clone.** Its hash decides whether a person's git password is used, so nothing may have to be accepted as a change. A branch is taken to follow the one of its name on the host, and pull and push name both sides. Git is also told where its config is, because a `commondir` file in the repository could otherwise point it at one that a command wrote.
- **A repository inside the workspace is not deleted.** Git removes one, with everything only it holds, when the other branch has a file in its place. The switch is refused then.
- **A conversation is told.** Where git stood is written down beside the events of a conversation (`stands`): with every message, and whenever it is seen to have changed. All that follows is in `packages/core/src/server/session-place.ts` and goes by the path that is being read. A model whose earlier replies were about other files gets a notice, also in the middle of its work when another agent moved the branch. A snapshot is put back only over files it belongs to: git was on the same branch, or has put no other commit's files there since. Git's own log of moves tells the second, so a new branch made on the spot changes nothing for anyone.
