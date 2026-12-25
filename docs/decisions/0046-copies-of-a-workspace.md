# 0046: Work in a copy of a workspace

Date: 2026-12-24

Several agents could work in one workspace, and each saw the half-made changes of the others. New agent work, a fork, a job and work that starts by itself can now have a copy of the workspace. The person compares the copy with the workspace and brings back what they want.

- **A copy is the whole folder, not a git worktree.** It also holds what git ignores and what was installed, it works without git, and nothing in it points into the original. A command in the copy cannot reach the original's repository. It costs the room of the whole folder, so a workspace can have five, and they count towards the person's storage limit.
- **It is a workspace of its own.** Everything that holds for a workspace holds for it. Hosts, rules for commands and the sign-in for git stay those of the original, so a copy never has more rights. It is trusted only while both are.
- **Only a person asks for one.** The box is off. One exception: work that something from outside starts can change files unasked only in a copy.
- **The first message waits for the copy.** The conversation is there at once and notes that it wants a copy. It gets into the copy before anything is read for the model, so a conversation never moves between folders in the middle of its work. After a restart a job goes on by itself. In a chat the copy is made when the message is sent again.
- **What changed is measured from a saved state.** The files as they were at copying are kept as long as the copy is. Without that state there is no copy, because nothing could be brought back safely.
- **Bringing back never overwrites newer work.** The person agrees to one comparison. If either side is another by then, nothing is written. A file that both changed is joined by line, and where that fails the person chooses. What was written can be undone in the workspace, and stands there uncommitted. A link that takes the place of a file, or the reverse, is a second step of that undo.
- **Protected files stay in the copy.** `.mcp.json`, `.agents/` and git's own folder can make programs run. A branch carries them in its history, so the screen names them, and the workspace does not switch to the branch.
- **A branch is taken from folder to folder.** The server's git fetches it from the copy, which is mounted only to be read, and has no network. The built-in git copies the commits itself.
- **The server deletes only what holds nothing.** A copy without changes goes with its conversation, or seven days after its last use. One with changes stays until the person deletes it. A conversation whose empty copy went works in the workspace itself again, and its model is told.
- **Deleting the original sets its copies free.** They get its hosts, rules, sign-in and what was agreed to, and are ordinary workspaces from then on.
- **Work that starts by itself keeps one copy for all its runs.** Each run begins with the newest files. While the copy has changes that were not brought back, the next run is left out, and the person is told once.

**What is given up.** A folder of the server's machine has no copies, because it can be a whole disk. A copy taken while an agent works can hold half-made changes, and says so.

Checked by `tests/unit/server/isolation.test.ts`. Joining by line uses node-diff3 4.0.0 (MIT).
