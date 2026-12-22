# 0018: Where a session belongs and works

Date: 2026-12-22

A new chat or piece of agent work now shows, under the message box, where it belongs and works: its project, its location, and for agent work its workspace and git branch.

- **Location.** `Server` is the only one that can be chosen. `This computer` is listed and cannot be: whether it can is what the core answers for the host function `link-folder`, so the desktop app turns it on without a change to the interface. Nothing else of the desktop phase is built.
- **A project has a workspace of its own** (`projects.workspace_id`, may be empty). It is chosen when agent work is started in the project, and can be changed there. Deleting the workspace leaves the project.
- **A branch belongs to the workspace, not to the session.** Choosing one switches the workspace at once, for everything that works in it. One working copy for each session (git worktrees) stays a later item, as in the spec.
- **Switching never loses work.** It is refused while an agent works there, and while files git follows have changes that are not committed. A new branch takes such changes along. Files git does not follow are left to git, which refuses to write over them.
- **The server's own git does it,** in the sandbox and without any network, as for the other git actions. Branches that are only on the git host are those of the last fetch. A server without the sandbox cannot switch or list branches, just as it cannot clone.
- **A conversation is told.** Each remembers the branch it last worked on. When the user moved the workspace since, the next message carries a notice, and what counts as changed in the conversation starts again from there. Files of the earlier branch cannot be put back over the new one.
