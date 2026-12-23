# Files

## Files made in a chat

When the assistant runs a command in a chat and it makes files, they appear as cards below that step. Each card has **Open**, **Download** and a paperclip, **Attach to my message**, which puts a copy into the message you are writing. If a step made more than six, the rest fold away under the cards.

The button **Files** at the top of the chat lists them all, newest first, up to 500. **Download all** gives the listed files as one `.zip` with the name of the chat. The name of a file in a reply opens it too, when only one listed file has that name.

Text up to 1 MB opens beside the chat, as plain text. Everything else, pictures too, can be downloaded.

The files are deleted with the chat, or when you close an incognito one. **Keep** makes a copy somewhere else:

| Where | What happens |
|---|---|
| **A project** | It becomes a reference file for the chats of the project |
| **A folder of a workspace** | Agent work can use it there. A folder that does not exist is made |
| **The side panel** | For text up to 2 MB. It stays with the chat, and is deleted with it |

Nothing is replaced: where the name is taken, the copy becomes `report (2).csv`, and you are told its name.

A file that was deleted or renamed since stays in the list, with the words "This file is no longer there."

Commands need the command sandbox. On a server without it, chats make no files this way.

## Going on as agent work

**Continue as agent work** in the menu of a chat offers to copy its files into the workspace. They go into the folder `from-chat`. Without the tick they stay in the chat only.

## Files in agent work

A new file that the assistant writes with its own tool is listed too. It lies in the workspace, so it stays there when the conversation is deleted. What commands make in a workspace is not listed here. Where the server can take snapshots, **Changes** shows it.
