# Folders you already have

The assistant can work in a folder that is already on your NAS or on the machine that runs NewHarness, such as `papers` or `recipes`. It then reads and changes the files where they are. Nothing is copied.

**A file that the assistant changed can be put back for 30 days, as long as nobody changed it since.** This is no backup, so keep a copy of what matters. Begin with a folder that holds copies of a few files, until you know how it works on your system.

- [What you need](#what-you-need)
- [1. Add the folder to the container](#1-add-the-folder-to-the-container)
- [2. Give the server the right to it](#2-give-the-server-the-right-to-it)
- [3. Choose who may use it](#3-choose-who-may-use-it)
- [4. Work in it](#4-work-in-it)
- [What the assistant can do there](#what-the-assistant-can-do-there)
- [Putting a file back](#putting-a-file-back)
- [When several people use one folder](#when-several-people-use-one-folder)
- [Taking a folder away](#taking-a-folder-away)
- [When something is wrong](#when-something-is-wrong)

## What you need

- NewHarness running in a container, for example as in [On a NAS](../../README.md#on-a-nas).
- A way to type commands on that machine. On a NAS this is usually SSH, which you switch on in its settings.
- An administrator account in NewHarness.

The command sandbox is not needed. It is missing on many NAS systems, and the assistant can still read, search and change files.

## 1. Add the folder to the container

The container sees only the folders that its start command names. Add one line for each folder, below the other lines that begin with `-v`:

```bash
  -v /volume1/papers:/offered/papers \
```

- Before the colon stands the real path on your NAS. Yours may begin differently, for example with `/share`.
- After the colon stands `/offered/` and the name that people will see. Each folder goes directly below `/offered`.
- If the path has a space in it, put quotes around the whole: `-v "/volume1/My papers:/offered/My papers"`.
- For a folder in which nothing may ever be changed, add `:ro` at the end: `-v /volume1/papers:/offered/papers:ro`.

A container that exists cannot be given a new folder. Remove it and start it again, with all the lines you used before and the new one:

```bash
docker stop newharness && docker rm newharness
```

Then type your whole `docker run` command. Your conversations and settings stay, because they are in the volumes or folders that the other `-v` lines name.

**Look at the path twice.** If it is wrong, Docker usually makes a new, empty folder there and says nothing.

With Docker Compose, see [Folders of the server's machine](../administration.md#folders-of-the-servers-machine).

## 2. Give the server the right to it

The server is a user of your NAS like any other, and it can do only what that user may do. To see which one it is:

```bash
docker exec newharness grep -E '^(Uid|Gid)' /proc/1/status
```

With Compose it is `docker compose exec server` in place of `docker exec newharness`, typed in `apps/server`. The first number after `Uid:` is the user, the first after `Gid:` the group. This is what that user or group needs at the least:

| What the assistant should do | The folder and each folder in it | The files |
|---|---|---|
| Only read | Read and open: `r-x` | Read: `r--` |
| Read and change | Read, write and open: `rwx` | Read: `r--` |

`ls -lan /volume1/papers` shows the rights and the numbers of the owners. The line that ends in a single dot is the folder itself. Nothing has to be open to everybody, and the server never needs to be root.

The simplest way is to let the server be the NAS account that owns the files. The server is whoever owns its `data` folder, unless `-e NH_USER=1026:100` in the start command names another. On a server that already has data, its own folders have to change hands as well. If you started it as in [On a NAS](../../README.md#on-a-nas), stop the container, type this with the numbers of that account and the folder that holds `data`, `database` and `workspaces`, and start the container again:

```bash
sudo chown -R 1026:100 /volume1/docker/newharness
```

With Docker volumes, see [Changing the user](../administration.md#changing-the-user). Or keep the server's user, and give it the right to the folder in the settings of your NAS.

Two things to know:

- **Other groups do not count.** The server has the one group that is shown, also if its account on the NAS is in more of them.
- **Marking a file as read-only does not protect it.** The server puts a new file in the place of the old one, and for that the right to the folder is enough. To protect files, choose **Read only** in the next step or use `:ro`.

## 3. Choose who may use it

Until now nobody can use the folder, not even you. As an administrator:

1. Open **Settings**, **Server settings**, and go to **Folders of the server's machine**.
2. Beside the folder's name, choose **Read only** or **May change** in place of **Off**.
3. Under **Who may use it**, tick the people. Tick yourself too if you want to use it.
4. Press **Save** and enter your password.

If something is missing, the page says what. [When something is wrong](#when-something-is-wrong) explains the messages.

## 4. Work in it

1. Press **Agent** at the side.
2. Press **Location**, and choose **On the server:** with the name of the folder.
3. The first time you are asked whether you trust what is in it. This is about `AGENTS.md`, `CLAUDE.md` and `.mcp.json`, files with which a folder can give the assistant instructions or name MCP servers. You can open the instructions there and read them. If you do not know them, you need not agree: the work goes on without them.
4. Write what should be done, for example "Correct the spelling in letter.md".

With **Ask**, which is chosen at first, you see each change before it is made and allow it or not. With **Accept edits** and **Auto-run**, files are changed, moved and deleted without a question. You are still asked before a file is deleted that is too large to keep for an undo.

A job can work in the folder as well, once you have chosen it here: pick it under **Workspace** when you start the job. An ordinary chat cannot.

## What the assistant can do there

| | |
|---|---|
| Read text files, such as `.txt`, `.md` or `.csv` | Yes |
| Find files by name, and lines by what is in them | Yes. Folders named `@eaDir`, `#recycle` and `#snapshot` are passed over, and lines are not looked for in files above 2 MB |
| Change text files, and make new files and folders | Yes, with **May change** |
| Read PDF, Word or Excel files and pictures with its file tools | No |
| Change text in an old encoding, not UTF-8 | No. It says so and leaves the file alone |
| Delete, rename or move files | Yes, with **May change**, one file at a time. It cannot delete a folder |
| Undo a change | Yes, file by file. See [Putting a file back](#putting-a-file-back) |
| Run commands | Only where the [command sandbox](../administration.md#the-command-sandbox) works. They can read the folder and cannot write in it |
| Follow links to somewhere else | No |

Good to know:

- **What the assistant reads goes to the model you use.** If that runs on another machine, the text goes there.
- **A changed file belongs to the server's user afterwards.** Who may read and write it stays as it was, but for the new owner and the new group. Rights that your NAS keeps in a list for that one file can be lost.
- **A new file can be read by everybody who can open the folder, and changed only by the server's user** (`rw-r--r--`). If your NAS keeps lists of its own, they may decide otherwise.
- **A few names are closed to it,** such as `.mcp.json`, `.vscode` and everything in `.git`, because they can make programs run.
- **If you save a file while the assistant is about to change it,** yours stays. The assistant is told to read it again.
- **Git:** fetching, pulling, pushing and switching branches are not possible here. Use git on the machine where the folder is kept.
- **An MCP server that is a program** cannot be given the folder.
- The folder does not count towards the storage you may use. **Export** leaves its files out, and only single files can be downloaded. The backup of the server does not hold them either, so the folder needs a backup of its own.

## Putting a file back

**Changes** at the top of the conversation lists each file that this conversation and its helpers changed. **Put back** below a file brings back what it was before. A new file goes away again, a deleted one is there again, and one that was moved goes back to its old place. This changes the file for everybody who uses the folder.

- **What others wrote stays.** If anybody saved the file after the assistant, it is not put back, and you read "This file has changed since. Undo would lose that." If somebody wrote between two changes of the assistant, the file goes back to what they wrote and no further.
- **You see only your own conversation there,** not what others or your other conversations changed.
- **Only single files go back.** **Go back to before this message** offers only the conversation, because putting back the whole folder would undo the work of others too.
- **What was there before is kept for 30 days** in your own data on the server, and counts towards your storage. When there is no room for it, the file is not changed.
- A folder that the assistant made for a new file stays, also when it is empty.

## When several people use one folder

Everybody you ticked sees the same files, and what one of them changes is changed for all. Conversations and memories stay apart.

Only one conversation changes files in a folder at a time. Another waits, and says "Other work is changing files here. This waits until it has finished." It waits also while the first one has a question open that nobody answers. After ten minutes it gives up, changes nothing and says so. Reading and searching never wait.

**Trust only a folder whose people you trust.** You agree to the instructions in `AGENTS.md` and `CLAUDE.md`, and in the files they import, exactly as they are shown to you. They are compared before each new conversation and with each message you send. When anybody has changed them, also you or your own assistant, they are not used until you have looked at them and agreed again: the page says "The instructions for the assistant in this folder changed." Each person agrees for themselves. All other files in the folder can change without a question, and the assistant reads them as they are.

## Taking a folder away

- **For one person:** take away the tick in the settings and save. It counts from the next step on, also for work that is running.
- **For everybody:** choose **Off** and save.
- **From the container as well:** start it again without the line.

NewHarness never deletes the files with any of this. **Remove** on the page of the folder under **Workspaces**, deleting an account and **Delete everything** leave them where they are too.

## When something is wrong

| What you see | What to do |
|---|---|
| "No folder is mounted yet." | The container was started without the line, or the part after the colon does not begin with `/offered/`. See [step 1](#1-add-the-folder-to-the-container) |
| The folder is not in the list | Its name begins with `.`, `@` or `#`, or it lies deeper than directly below `/offered` |
| "This folder is empty. If that is wrong, check the path in the command that starts the container." | The path before the colon is wrong, and Docker made an empty folder there. Start the container again with the right path, then delete the empty folder |
| "The server may not read this folder." | The message names the user and group that need the right. See [step 2](#2-give-the-server-the-right-to-it) |
| "The server may not write here. Check the folder's rights." | The same for writing. Or the line ends in `:ro`, or the disk is read-only |
| "The server has no right to read" and a file's name | The folder is fine, and that one file is closed to the server's user |
| "The folder is not there. Is it still mounted?" | The container was started without the line for this folder, or with another name after the colon. Start it again with the right line, as in [step 1](#1-add-the-folder-to-the-container). Or the disk is away: when it is back, type `docker restart newharness` |
| "This folder holds the server's own data, or lies in it. Mount another one." | The folder contains NewHarness's own folders, with its keys and everybody's conversations. Choose a smaller one: `/volume1/papers`, not `/volume1` |
| "That folder no longer exists." | You are not, or no longer, among the people who may use it. Ask the administrator |
| "This file has changed since. Undo would lose that." | Somebody saved the file after the assistant. It stays as they left it. To have the old text all the same, ask the assistant to change it |
| "The file changed since it was read. Read it again." | Somebody else saved it meanwhile, and nothing was lost. Ask the assistant to try again |
