# Work in a copy

When two agents work in one workspace, each sees the half-made changes of the other. A copy keeps them apart. You compare it with the workspace and bring back what you want.

## Start work in a copy

Turn on **Work in a copy of its own** when you start agent work or a job. For work that starts by itself, the switch is below the workspace.

To go on from a conversation in a copy, rest on the send button and choose **Send in a fork with its own copy**.

The copy holds everything the workspace holds, also what git ignores. In a git repository the work gets a branch of its own. The first message waits until the copy is ready.

If another agent is working in the workspace, the page says so and suggests a copy. **Make a copy** on the page of the workspace makes one without starting any work.

A workspace can have five copies. They count towards your storage limit. A copy of a copy counts for the first workspace. A folder of the server's machine cannot be copied, and an incognito conversation cannot have a copy.

Which hosts and commands you allowed, and your sign-ins, are those of the workspace. They are not set anew for the copy.

## See what changed

Open **Workspaces**. Copies stand below their workspace, with the number of changed files. Press **Compare with** and the name of the workspace.

| What it says | What it means |
|---|---|
| Changed here only | It can be brought back as it is |
| Changed in both, joined by line | Both changes are kept, because they are in different lines |
| Changed in both | Choose a version, or both with marks to sort out yourself |
| Protected, stays here | A file that can make programs run, such as `.mcp.json`. It is not brought back |

Files that git ignores are left out.

## Bring it back

- **Bring back** writes the changes into the workspace. They are not committed. You can undo them there, in the history of a file.
- **Take over as a branch** is there for git repositories. It asks for your name and address for commits, commits everything in the copy under them, and gives the workspace the branch. It does not switch to it. Protected files are part of the branch, and the dialog names them.
- **Get the newest from** the workspace goes the other way. The agent in the copy is told which files changed in both places.

If something changed since you looked, nothing is written. Look again. If more than 2,000 files changed, only **Take over as a branch** works.

## When copies go away

A copy with nothing to bring back is deleted with its conversation, or seven days after it was last used. A copy with changes stays until you delete it. If you delete its conversation, you choose between **Keep the copy** and **Delete both**.

If you delete the workspace, its copies stay as workspaces of their own.

## Work that starts by itself

It keeps one copy for all its runs, and begins each run with the newest files. If the copy has changes you have not brought back, the next run is left out.

Work that another program, a feed or a mail starts can change files without asking only in a copy.
