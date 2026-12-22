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
- **A conversation is told.** Each remembers where git stood when it last worked (`place`) and since which of its events (`placeSince`). However its work goes on, a move since then is noticed in one place, `packages/core/src/server/session-place.ts`: the model gets a notice, what counts as changed starts again, and files of the earlier branch cannot be put back over the new one. A branch the agent changed to itself is not a move.
