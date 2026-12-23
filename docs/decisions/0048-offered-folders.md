# 0048: Folders of the server's machine

Date: 2026-12-22

People keep their files on the same NAS that runs the server. Until now agent work could only happen in a workspace that the server made itself, so files had to be uploaded and taken back. On a NAS without the command sandbox not even an upload works. An administrator can now offer folders of the machine to people, and agent work happens in the files themselves.

**Whoever starts the container decides what can be seen at all.** Each folder is a mount directly below `/offered`. The container needs no further right for it. Turned down: a field for a path in the settings, because a slip would open the server's own data, and speaking SMB or WebDAV from inside, because that needs saved passwords and is slower.

**A mount alone gives nobody access.** The administrator names the people and the right, with the password. Being an administrator is not enough to use a folder. Whether a person is on the list and the folder is there is checked at every call, so taking somebody off counts at once, also for work that runs. Somebody who is not on the list gets the same answer as for a folder that does not exist.

**This is the one place where people share files.** Everyone who is named for a folder sees and changes the same files. Conversations, memories and everything else stay apart. A person's workspace is only their own entry for the folder.

**The server's own data cannot be offered.** The same folder of the machine can be mounted twice under two names, so comparing names inside the container is not enough. The device and the real path of each mount are compared, also of what is mounted further down. The key and password files that the settings name count as the server's own. It is checked at each save and at each start.

**Nothing in the app deletes such a folder or what is in it.** Deleting the entry, the project, the conversation or the account leaves every file. The server keeps nothing of its own there: no marker and no snapshots. A temporary file exists while a file is written. It is noted in the server's data first, so that one left by a crash is known for certain and removed at a later start.

**Undo is by single file.** A snapshot of the whole folder would put back the work of other people and programs too, so none is taken, and going back to a message offers only the conversation. What the assistant's file tools replace or delete is kept in the data of the person it works for, as in any workspace, and so it may delete and move single files. "Changes" lists what this one conversation and its helpers did. A file goes back only while it is exactly what they left, and no further than to what somebody else wrote between two of their changes. When somebody changed it since, the list shows only what the conversation itself had written down, not the other's text. A file that was moved goes back together with its other name. Commands can read the folder but not write in it, because what a command changes could not be put back.

**One conversation changes files at a time.** The others wait up to ten minutes. A file that changed since it was read, for example because somebody saved it from an editor, is not written over.

**A file is replaced and not written into.** So a full disk or a crash never leaves half a file. The price is that a changed file belongs to the server's user afterwards. Its permissions stay. The right to the folder decides, so a file marked as read-only can be replaced too. The guide says both.

**Trust holds for the instructions a person saw.** `AGENTS.md`, `CLAUDE.md` and what they import are hashed before the beginning of every conversation. When the hash is not one this person agreed to, their trust is taken back, their MCP servers of this folder stop, and they are asked again. Otherwise one person, or their agent, could give orders to the agent of another. Trust that was given before this check existed counts for what is in the folder when the server starts with it for the first time.

**What is given up.**

- Sizes are not counted, and there is no download as a whole and no export of these folders.
- Git's fetch, pull, push and switching of branches are refused there.
- MCP servers that are programs do not get such a folder, and no copy is made of it.
- A person who changes the instruction files of a folder themselves is asked about them again, like after a change by anybody else. The server cannot tell who wrote a file there.

**Not tried yet:** a real NAS. Open are whether a NAS with access lists of its own shows the mounts in a way that lets the server recognise its own data, and whether an account of the NAS can open, change and delete a file that the server made. If it cannot, files in these folders would have to be written in place, which keeps the owner and loses the safety of replacing.

Checked by `tests/unit/agents/offered-folders.test.ts`, `tests/unit/agents/offered-workspace.test.ts`, `tests/unit/agents/offered-delete.test.ts`, `tests/unit/agents/offered-undo.test.ts`, `tests/unit/agents/offered-turns.test.ts`, `tests/unit/agents/instructions-trust.test.ts`, `packages/core/src/folders/mounts.test.ts`, `tests/security/offered.test.ts`, `tests/e2e/offered-folders.spec.ts` and `tests/container/readme-commands.sh`. Code: `packages/core/src/folders/`.
