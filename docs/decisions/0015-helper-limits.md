# 0015: How helpers are held to their part

**The server enforces a helper's limits; the brief only explains them.** A helper is one of the five kinds or one that the user described (record 0044). Each has a list of tools that is fixed when it starts, checked again when a tool is called. A scout and a reviewer have no `run`. A builder or joiner may be given `files`, and then `edit` and `write` refuse every other path in the workspace.

**Commands get the same limit through mounts.** The workspace is mounted read-only, and only the helper's own files and folders are mounted writable over it. They are opened without following links first, so what is mounted is what was opened. A path that is protected for everyone stays protected, whatever `files` says. This only takes away: a helper without `files` sees what the main assistant sees.

**A file named by itself cannot be created, renamed or replaced by a command.** A mount needs something to be mounted on, and a mount point cannot be moved. The helper makes new files with `write`, and its brief says so. A model that has fallen back to commands as plain text has no tools, so a helper with `files` can then end its reply with a block marked `write` and a path. The server turns it into an ordinary `write` call, with the same checks and questions. Patterns such as `src/*.ts` give a command the files that exist when it starts, up to 200, found within half a second. Past that they stay read-only for commands, while `edit` and `write` still work.

**A checker sees the project read-only instead of through a throwaway layer.** A layer (overlayfs) would put more of the kernel within a command's reach, does not work on every host we support, and would lose the output of one command before the next. The checker can write in its private `/tmp`, which goes when it ends, and is told to copy the project there when a check has to write beside it.

**Names must match to the letter, but overlap is judged loosely.** `src/App.ts` does not give the right to change `src/app.ts`. Two helpers with those files are still not run together, because some disks keep them as one file.

**Connector tools are not covered by `files`.** A builder or joiner can use them as the main assistant can, with the same questions to the person. A connector that was given a workspace folder can change files there.
