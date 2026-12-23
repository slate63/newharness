# Files and workspaces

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

Agent work can also happen in a folder that is already on the server's machine or your NAS. That has [a guide of its own](folders.md).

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
