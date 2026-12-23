# Files of a workspace

You can look at the files of a workspace and change them yourself, beside what the assistant does.

- **On its own page:** open **Workspaces** and choose one. The files are under **Files**.
- **Beside agent work:** press **Workspace** at the top of the conversation. On a phone the files cover the page until you close them.

Both show the same files. What the assistant or another of your pages changes appears by itself.

## What you can do

The buttons above the list make a **new file** or a **new folder** and **add files** from your computer to the folder that is open. You can also drop files onto the list, or onto a folder in it.

The button with three dots beside a file or folder has the rest: **Open**, **Rename**, **Move**, **History**, **Download** and **Delete**. In a folder of the server's machine, single files can be downloaded but not whole folders, and if it is only for reading, nothing in it can be changed.

A link is shown with an arrow. It is not followed, and cannot be changed here.

## Write in a file

Open a text file and write in it. **Edited** at the top says that something is not saved. Press **Save**, or Ctrl+S (on a Mac Cmd+S). Nothing is saved by itself, because programs may read the file while you write. **Undo my changes** goes back to what was saved last.

If you leave the file, the panel or the page before that, you are asked first: **Leave** gives up what you wrote, **Stay** keeps it. If your session ends, your text waits on the page until you sign in again.

Beside a conversation you can also select lines and press **Comment**, to tell the assistant what should be different there. See [Comments on lines](comments.md).

Line ends and other marks of a file stay as they were. A file that mixes two kinds of line ends gets one kind when you save it, and the page says so before.

**If the file has changed meanwhile,** nothing is written. You see what the file holds now and your own text, side by side or, where there is little room, one below the other. The lines that differ are marked. You can go on writing in your own text, and side by side an arrow takes over single places. **Keep mine** then saves your text, and **Take theirs** drops it. If the file was deleted, **Save it again** puts it back with your text.

A file that is not UTF-8 text, or is longer than 1,000,000 characters, can be looked at and downloaded but not changed here.

## Undo

After you delete, rename or move something, a message with **Undo** stays for ten seconds.

Later, **History** in the menu of a file lists the changes that you and the assistant's file tools made to it, each with **Undo**. For a file that is gone, press **Deleted files** above the list, in the folder it was in, and give its name. Changes that commands make are not listed.

What a change replaced is kept for 30 days, also the contents of deleted files that hold passwords. Deleting the workspace removes it at once. If the file has changed since, the undo is refused, so that nothing newer is lost.

## When you are asked first

- **A folder that holds files:** the question says how many.
- **Too large to undo:** a file above 50 MB, or a folder with more than 10,000 files or 2 GB. It is deleted for good if you agree. The same is asked when the server has no room to keep it.
- **A file that can make programs run or change what the assistant is told,** such as `.mcp.json` or `AGENTS.md`. When you write in one, you are asked at the first save after opening it.
- **A file that a helper is working on.**
- **Adding a file whose name is taken:** you can replace what is there.

## What is refused

- **The data of Git.** Nothing in `.git` can be changed by hand, and a folder with a repository in it can be neither deleted nor moved.
- **A file that acts later, while a command runs in the workspace.** Stop the command first.

## Limits

A file you add may have 200 MB, and you can add 500 at once. A folder shows its first 10,000 entries. A text is shown up to 3 MB; above that you can download it.
