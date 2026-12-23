# 0040: Files that a person changes themselves

Date: 2026-12-23

A person can make, add, rename, move and delete the files of a workspace, on the workspace's own page and beside agent work. Until now they could only look at them and download them.

- **One tree, two places.** The page of a workspace and the side panel draw the same component, and it keeps its place while the person goes back and forth. The files that a conversation made have a panel of their own, "Files", because they are another list; the tree is called "Workspace files".
- **Undo instead of a question.** Deleting or moving a file asks nothing. A message with "Undo" stays for ten seconds, and the history of a file keeps each change of the person and of the assistant's file tools for 30 days. What commands change is not in it.
- **A question only where an undo is not enough.** A folder that holds files, something too large to keep or without room to keep it, a file that a helper works on, and a file that acts later, such as `.mcp.json`. The server names the open question and the page sends the same request again with the answer. The page never decides by itself that a question is not needed.
- **For good is said each time.** The answer "also the files in it" does not stand for "also what cannot be undone". Where both are open, one question names both.
- **The person may change files that act later, the assistant may not.** It is their workspace, and `.mcp.json` must be editable somewhere. What git keeps in `.git` stays closed to both, and so does a folder with a repository in it. That is refused before anything is asked.
- **Questions belong to no panel.** Adding many files goes on when the panel is closed, so what has to be asked is shown over whatever screen is open. Files that need the same answer are asked about together, after the others are there.
- **Links are shown and left alone.** They are neither opened nor changed from here.
- **A deleted file is found by its name.** It stands in no list, and the server can only be asked for the history of a path. "Deleted files" asks for the name. A list of what was deleted would need a method of its own.

Checked by `tests/e2e/workfiles.spec.ts` and `tests/unit/agents/workfiles.test.ts`.
