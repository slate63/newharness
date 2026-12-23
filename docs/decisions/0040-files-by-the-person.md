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

**Writing in a file**, added on the same day:

- **Saved by a button, not by itself.** Programs read these files while they are being written. What is not saved is asked about before the person leaves the file, the panel or the page.
- **The question comes before the address changes, where that is possible.** A browser has gone to a link or back already when the page hears of it. The page then puts the old address into that entry of the history and asks. The price is that Back does nothing once after "Stay".
- **A file that changed meanwhile is never joined by the page itself.** Items in the side panel are, but a line that stands there twice breaks a program. Both texts are shown and the person chooses. Where the comparison does not fit side by side, two editors stand below each other, because the library's own view only works beside each other.
- **What is in a file is known by its hash.** "The assistant changed this file" is said only when the server told of a change by the assistant or by a command. Otherwise the page says that the file was changed, and not by whom.
- **One file at a time.** Its text is kept outside the editor, so it outlives a rename, a deletion and a session that ends. After a reload it is gone; the browser asks before.

Checked by `tests/e2e/file-editor.spec.ts`, `tests/e2e/workfiles.spec.ts` and `tests/unit/agents/workfiles.test.ts`.
