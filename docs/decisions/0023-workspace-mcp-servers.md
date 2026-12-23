# 0023: MCP servers that a workspace's file names

Date: 2026-12-22

A cloned repository often has a file `.mcp.json` that names the MCP servers its people use. Until now only its name was shown. Reading it is useful, but whoever can write to the repository chooses what is in it: a command to run, or an address to send secrets to. A later pull can change it without anybody looking.

**Trust offers, adding starts.** The file is not read before the person trusts the workspace. After that each entry is listed with everything it would do, and none of them runs. "Add" takes the values it wants and the password, saves the server and switches it on. The server takes the entry from the file again at that moment and not from the page, because the page never gets the values that look secret. When the entry is another by then, nothing is added.

**The agreement is to the exact content.** It is a row of `agreements` with the SHA-256 of the whole entry, also of fields this app does not understand. Any change means that nobody has agreed. An agreement to the address alone, as for a server a person adds by hand, is not enough here: a pull could swap an argument or a header. "Not now" is a row of the same kind and holds until the entry changes. Other things that need an agreement to their exact content can use the same table.

**The check comes before every use.** Before a server is started, listed, called or signed in to, these have to hold: the workspace exists and is trusted, the file still has the entry, its hash is the one agreed to, and it would run no file from the workspace. If not, the server is held: it is stopped, shown as off with the reason, has no open host, and nothing starts it. It goes on by itself once the reason is gone. The file is read again only when its size, its times or its place on the disk differ. The time at which the system noted the last change is one of them, because a program can set the other one back.

**A program may not come from the workspace.** The assistant can write there, so an agreement to `node tools/server.js` would say nothing about what runs tomorrow. Such entries are blocked by what they say, also when the file does not exist yet, and so are shells and variables that load other code. This blocks some harmless ones too. A person can add those by hand on the MCP screen.

**It belongs to the workspace.** Only conversations of that workspace and their helpers have the server. Its secrets are its own. Work that begins there is told the names of its tools. A server that stops or changes later does not begin a conversation anew.

**Changing and removing.** Adding a changed entry keeps the server and the values it still wants. Values it no longer wants are deleted, the hosts allowed for a sign-in are forgotten, and at another address everything given for the old one goes, as in record 0029. An installation that still runs is ended first, because both would write into the same folder. Deleting the workspace removes its servers, their secrets and the agreements.

**What the screens and the assistant see of secrets.** A value in the file that looks secret is shown as "a value from the file" and is in no answer of the server, also not in the list of MCP servers or in a server's log line about its start.

Turned down: starting the servers of a trusted workspace without asking, one agreement for the whole file, and checking only when the workspace is opened.

Checked by `tests/unit/connections/workspace-servers-use.test.ts`, `tests/unit/connections/workspace-servers.test.ts`, `tests/unit/connections/workspace-scope.test.ts` and `tests/unit/chats/agreements.test.ts`. Code: `packages/core/src/agreements/` and `packages/core/src/connectors/manager.ts`.
