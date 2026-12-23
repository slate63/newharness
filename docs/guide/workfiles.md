# Files of a workspace

You can look at the files of a workspace and change them yourself, beside what the assistant does.

- **On its own page:** open **Workspaces** and choose one. The files are under **Files**.
- **Beside agent work:** press **Workspace** at the top of the conversation. On a phone the files cover the page until you close them.

Both show the same files. What the assistant or another of your pages changes appears by itself.

## What you can do

The buttons above the list make a **new file** or a **new folder** and **add files** from your computer to the folder that is open. You can also drop files onto the list, or onto a folder in it.

The button with three dots beside a file or folder has the rest: **Open**, **Rename**, **Move**, **History**, **Download** and **Delete**. In a folder of the server's machine, single files can be downloaded but not whole folders, and if it is only for reading, nothing in it can be changed.

A link is shown with an arrow. It is not followed, and cannot be changed here.

## Undo

After you delete, rename or move something, a message with **Undo** stays for ten seconds.

Later, **History** in the menu of a file lists the changes that you and the assistant's file tools made to it, each with **Undo**. For a file that is gone, press **Deleted files** above the list, in the folder it was in, and give its name. Changes that commands make are not listed.

What a change replaced is kept for 30 days, also the contents of deleted files that hold passwords. Deleting the workspace removes it at once. If the file has changed since, the undo is refused, so that nothing newer is lost.

## When you are asked first

- **A folder that holds files:** the question says how many.
- **Too large to undo:** a file above 50 MB, or a folder with more than 10,000 files or 2 GB. It is deleted for good if you agree. The same is asked when the server has no room to keep it.
- **A file that can make programs run or change what the assistant is told,** such as `.mcp.json` or `AGENTS.md`.
- **A file that a helper is working on.**
- **Adding a file whose name is taken:** you can replace what is there.

## What is refused

- **The data of Git.** Nothing in `.git` can be changed by hand, and a folder with a repository in it can be neither deleted nor moved.
- **A file that acts later, while a command runs in the workspace.** Stop the command first.

## Limits

A file you add may have 200 MB, and you can add 500 at once. A folder shows its first 10,000 entries. A text is shown up to 3 MB; above that you can download it.
