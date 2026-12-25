# 0055: Files of a folder on a person's own computer

Date: 2026-12-25

A folder can stay on a person's own computer while the server works on it. The part that carries out the server's calls there (`packages/holder`) decides by itself what may happen to the files. The server is not believed.

**The stricter mode holds,** of the folder's and the conversation's. "Plan" on either side means that nothing is changed. Deleting a file always asks, and so does reading or changing one that often holds secrets, such as `.env`, `*.pem` or `id_*`. A search passes over those and says how many it left out.

**A name counts for all it could mean.** Which disk a folder lies on is not known, so a name is compared as the most generous one reads it: without case, with other forms of letters made plain, without characters that cannot be seen. Where the disk still finds a file under a spelling that these rules did not foresee, the call is refused and told the real name.

**An opened folder is reached again by itself, not by its name.** On Linux that is its descriptor below `/proc`. A Mac has no path like that. `/.vol/<disk>/<number>` only looks like one: the system makes names of it again before it follows them, and a link that was put there in that moment was followed, in tests up to once in several hundred swaps. So on a Mac the process steps into the folder, makes sure by its number that it is the opened one, uses the bare name there, and steps back, without waiting in between. This was shown on macOS 15 and 26. Nothing older was tried. A link that is put in the place of a folder during a call therefore leads nowhere, for changes too. The linked folder itself is opened once for the length of a call, and not at all when a link stands anywhere on the way to it. A disk on a Mac that has no such numbers cannot be linked.

**On Windows a linked folder can only be read.** Windows has no such path that Node can use, and a change that went elsewhere could not be taken back. What was read counts only when no folder from the top of the disk down to it has changed meanwhile, by its number and times; otherwise it is thrown away and read again. A folder that changed in the last 50 milliseconds is waited for, because the clock of the disk goes in steps. Folders on other computers in the network cannot be linked there.

**What a question shows also goes to the server,** because it can be shown in the browser. So a question about a change to a file with secrets shows the new text and not the old one. A change that is too long to be shown whole is refused, because an answer counts only for what was shown.

What is given up:

- On a Mac the whole process steps into a folder for a moment, so nothing else in that process may count on where it stands. The main process of the desktop app never does this: there a linked folder could only be read, so its files belong to a process of their own.
- A process on a Mac can stand in only one folder, so a move goes up and down one folder at a time, each step a plain rename. Nothing is copied. If the computer stops in that moment, the thing lies whole in one of the folders on the way, under a name like `.nh-1a2b3c.tmp`.
- A search on a Mac runs in another thread and is watched as on Windows.
- A name with a joined emoji, or any other with a character that cannot be seen, can be read but not changed.
- A file over 64 MB cannot be fetched from a linked folder, and a text over 500,000 characters cannot be read as text.
- The rule for secrets goes by the name. A password in `notes.txt` is not noticed.
- On Windows a link that is put in the place of a file or folder in the very moment of a call can be opened before it is refused. Nothing of it is read or sent, but where it leads to another computer, that one can be asked.
- A program of the person's own that sets back the times of folders on Windows could hide a swap.
