# Files and workspaces

## Files made in a chat

When the assistant runs a command in a chat and it makes files, they appear as cards below that step. Each card has **Open**, **Download** and a paperclip, **Attach to my message**, which puts a copy into the message you are writing. If a step made more than six, the rest fold away under the cards.

The button **Files** at the top of the chat lists them all, newest first, up to 500. **Download all** gives the listed files as one `.zip` with the name of the chat. The name of a file in a reply opens it too, when only one listed file has that name.

[Pictures](pictures.md) are shown on their cards and open beside the chat. Text up to 1 MB opens there too, as plain text. Everything else can be downloaded.

The files are deleted with the chat, or when you close an incognito one. **Keep** makes a copy somewhere else:

| Where | What happens |
|---|---|
| **A project** | It becomes a reference file for the chats of the project |
| **A folder of a workspace** | Agent work can use it there. A folder that does not exist is made |
| **The side panel** | For text up to 2 MB. It stays with the chat, and is deleted with it, unless you keep it in the library when you delete the chat |

Nothing is replaced: where the name is taken, the copy becomes `report (2).csv`, and you are told its name.

A file that was deleted or renamed since stays in the list, with the words "This file is no longer there."

Where commands run, and what works there, is in [Commands](commands.md). On a server where they cannot run, chats make no files this way.

## Going on as agent work

**Continue as agent work** in the menu of a chat offers to copy its files into the workspace. They go into the folder `from-chat`. Without the tick they stay in the chat only.

## Uploading a project

**Workspaces**, **Add a workspace**, **Upload** makes a workspace from a project on your device: a folder, or a `.zip`, `.tar`, `.tar.gz` or `.tgz` file. This works on every server. From a folder, what tools can build again, such as `node_modules`, is left out by itself. A folder may have 65,000 files and 1 GB; pack a larger one as `.tar.gz`. If everything lies in one folder, the workspace holds what is in that folder.

The workspace appears once everything is unpacked. If something goes wrong, nothing of it is kept, and you are told why:

| What you see | What it means |
|---|---|
| "This archive holds a file that would land outside the workspace" | A name in it leads to another place on the server. An honest program does not make such an archive |
| "This archive holds more than 100,000 files." | Leave out what tools can make again, such as `node_modules` |
| "Unpacked, that is larger than a workspace may be" | The administrator sets how large a workspace may be |
| "This .zip has a password. Unpack it and upload it without one." | Unpack it on your device, and upload the folder |
| "This server cannot open .tar.xz files." | These, and `.tar.bz2`, need the command sandbox |
| "The archive could not be unpacked: it is damaged or not complete." | Make it again, and look whether it opens on your device |
| "3 special files were left out." | The workspace is there. Devices, hard links and links that lead out of the project are not taken along |

Of the rights of a file only "executable" is kept.

## Downloading a workspace

**Workspaces**, choose one, **Download everything** gives it as one `.zip`, with its hidden files. Open a folder first and the button reads **Download this folder**. This works on every server. A single file is downloaded as it is.

Before anything is packed you see how much it is. Take a tick away to leave out what you do not need:

| Tick | What it stands for |
|---|---|
| **Git history** | Everything named `.git` |
| **Installed packages** | The folders `node_modules`, `.venv` and `__pycache__`, which tools can make again |

Counting ends after ten seconds. For a very large workspace you then read "At least" and a size. One archive holds up to 300,000 files, and one is packed for you at a time. If a download breaks off, start it again.

Links that stay inside the folder are kept. What could not be packed, such as a link that leads out of it or a file that the server cannot read, is listed in `left-out.txt` at the end of the archive.

## Taking everything with you

**Settings**, **Storage**, **Export everything** gives all that the server stores for you as one `.zip`. You see how much it is, choose the workspaces that go in, and enter your password.

| In the archive | What it holds |
|---|---|
| `conversations/` | Each conversation as text to read and as data |
| `items/` | Projects, memories, settings and other entries, as data |
| `files/` | Your files, those of projects and those of conversations, hidden ones too |
| `workspaces/` | A folder for each workspace, with its name and the first six letters of its id |
| `shares/` | The copies you show to others |
| `account.json` | Your username, and since when you have the account |
| `about.txt` | What is not in the archive, such as what others share with you |
| `left-out.txt` | What could not be packed. Without this file there was nothing |

Passwords and keys, private conversations, snapshots, temporary files and the sign-ins of MCP servers are never in it. [Folders of the server's machine](folders.md) are not either. An export cannot be loaded back in.

## Files in agent work

A new file that the assistant writes with its own tool is listed too. It lies in the workspace, so it stays there when the conversation is deleted. What commands make in a workspace is not listed here. [**Changes**](#what-the-assistant-changed) shows it.

Agent work can also happen in a folder that is already on the server's machine or your NAS. That has [a guide of its own](folders.md).

## Commands in the background

The assistant can leave a command running while the conversation goes on, such as a test run or a development server. While there is one, a line above the message box counts them. Open it to see each command:

- **Output** shows what it has printed so far, at most the last 200,000 characters. **Refresh** reads it again.
- **Stop** ends it.

A command that ended by itself stays in the list with its exit code, so that you can still read its output. The list is empty again after a restart of the server, which also ends the commands.

The assistant is told when a command has ended, with its exit code and the last 20 lines at most, or that you stopped it. It hears of it at its next step. If it has already answered, that is after your next message. In the conversation this stands as "News of background command".

## What the assistant changed

In agent work the button **Changes** at the top counts the files that were changed, and opens a list of them with the lines that were added and removed.

Before the assistant answers a message of yours, the server saves the state of the files, on every machine. So the list also holds what commands changed, and **Undo changes** below a file puts it back. **Go back to before this message**, under a message of yours, can put back all files, the conversation, or both. If saving takes longer than three seconds, a line above the message box says "Saving the state of the files".

- **How the files are now is saved first.** If that is not possible, for example because your storage is full, nothing is changed.
- **Nothing is put back while an agent or a command works in the workspace.** Stop it first.
- **Files that your ignore rules leave out stay as they are.**
- **A file whose earlier version is damaged stays as it is.** The others are put back, and you see its name.
- **Earlier versions are kept for 30 days,** also those of deleted files, and count towards your storage. Deleting the workspace deletes them too, within about an hour.
- **A fork can go back as well,** also to the messages it copied. It works on the same files as the original.

In [a folder of the server's machine](folders.md#putting-a-file-back) no state is saved, because others work there too. Each file that the assistant's own tools changed can be put back by itself.

Elsewhere, without a saved state the list holds what the assistant and its helpers wrote with their own file tools, and nothing in it can be undone. **Go back to before this message** then offers only the conversation, and the files stay as they are. A sentence above the list says why:

| What you see | What it means |
|---|---|
| "The workspace is larger than 2 GB or 200,000 files, so no state was saved." | Commands may have changed more than the list shows |
| "No state was saved then:" and a reason | The same. The reason is what the server knows. States from before an update of the server can be of an older kind, which needs [the command sandbox](../administration.md#the-command-sandbox) |
| "The state from then is over 30 days old and gone." | States are kept for 30 days. The list stays |
| "Since" and a day | An undo goes back to how the files were on that day, not to the beginning of the conversation |
| "Too large to show here." | The changes to this file are too much to send to the page. The counts are right |

## When the assistant deletes or moves a file

In agent work the assistant can delete a file or move it to another place with its own tools, one file at a time. It cannot delete a folder this way, and it never puts a file in the place of another one when it moves it.

| Mode | Deleting a file | Moving a file |
|---|---|---|
| **Ask** | You are asked, and see what the file holds | You are asked |
| **Accept edits** and **Auto-run** | Done without a question. You are asked first when the file cannot be kept for an undo | Done without a question |
| **Plan** | Not done | Not done |

A file cannot be kept when it is larger than 50 MB, when there is no room left for it, or when it lies outside the workspace. The question then says why.

What the assistant's file tools replace or delete in a workspace stays on the server for 30 days, also what a file like `.env` held. Deleting the workspace removes it earlier. What commands delete is not kept this way.

The same holds in [a folder of the server's machine](folders.md).

## Instructions that a workspace brings

A repository or an upload can have the files `AGENTS.md` and `CLAUDE.md`, which tell the assistant how to work there. They are read only after you trust the workspace. The question shows them, with every file they import, so that you know what you agree to.

You are asked again when a pull or another branch brings other instructions, also when a command of the assistant changed the branch. New work does not use them before you agree, and the MCP servers of the workspace stop until then. Instructions you agreed to once are remembered, so going back to an earlier branch asks nothing. What you or the assistant change in these files without changing the branch is used without a question.

In a folder of the server's machine you are asked after every change, whoever made it. See [Folders of the server's machine](folders.md).

## MCP servers that a workspace names

A repository can have a file `.mcp.json` in its top folder that names the MCP servers its people use. NewHarness reads that file only after you trust the workspace, and trusting it starts no new server.

Open **Workspaces**, choose the workspace and look under **MCP servers in this workspace**. Each server is shown with everything it would do: the full address and its headers, or the exact command and its variables. A value in the file that looks secret is shown as "a value from the file".

- **Add** asks for the values the server wants and for your password, and switches it on. Only work in this workspace can use it. A program runs in the sandbox and can read and change the workspace's files.
- **Not now** puts it aside until the file says something else about it.

If the file changes, for example after a pull, the server stops and is marked **Changed**. You see what was there before and what is there now, and add it again if you agree. Values you gave stay unless the file now names another host or port. For a secret that the file holds itself, the file's value is used again, so enter your own once more if you had given one.

If a server cannot be added, the page says why:

| What you see | What it means |
|---|---|
| "It runs a file from this workspace, which the assistant can change." | What runs could be something else tomorrow than what you agreed to. If you want it all the same, add it yourself under **MCP**. |
| "It sets NODE_OPTIONS, which can make it load other code." | The same, for a variable that loads other code. |
| "Programs cannot run on this server" | The server has no command sandbox. MCP servers with an address still work. |
| ".mcp.json is not valid JSON (line 12)." | None of its servers can be used until the file is repaired. |

Taking a server out of the file stops it. **Remove** then deletes its saved values too. Tool permissions, signing in and the log are under **MCP**, where the server names its workspace. What it runs or contacts can only be changed in the file.
