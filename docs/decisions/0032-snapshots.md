# 0032: Snapshots on every server

Date: 2026-12-23

Going back needed git, and git runs only in the command sandbox. On most NAS systems nothing could be undone. The server now saves the state of a workspace itself, before each message is answered, and needs no sandbox for it.

**One store for each person, by hash.** A file's content is stored once, under its SHA-256, and a state is a list of names and hashes. An incognito conversation has a store of its own in its own folder, which goes with it. Git in the sandbox was turned down as the only way, because it leaves out the servers that need this most.

**Nothing is replaced that was not stored first.** Before files are put back, all of them or one, the files as they are now are saved. That includes files that today's ignore rules leave out and that are about to be replaced. If it fails, or the workspace is too large, nothing is changed and the person reads why. Before, going back went ahead in a workspace that was too large.

**Nobody works there meanwhile.** Going back is refused while an agent of any conversation or a command works in the workspace, and nothing can begin until it is done. Only the background commands of the same conversation are stopped for it.

**One bad file does not stop the others.** A file whose content is missing or damaged stays as it is and is named. When the state itself is missing or damaged, or there is no room on the disk, nothing is changed.

**Kept for 30 days.** What nothing names any more is removed once a day. What was stored within the last hour always stays, because it may be about to be named. So the versions of a deleted workspace are gone after about an hour and not at once, and the screen says so. They count towards the person's storage. At the limit no state is saved, and the work goes on.

**Limits.** A workspace over 2 GB or 200,000 files gets no state. Folders of the server's machine get none either ([0048](0048-offered-folders.md)).

**A stop does not wait.** Whoever stops the work while the files are being saved gets no state for that message. It is saved when the message is answered after all.

**A fork can go back too.** It names the same states as the messages it copied. The fork of an incognito conversation gets a copy of the store.

**The older kind.** Snapshots made by git before this stay usable where the sandbox runs, until they are 30 days old. New ones are never made. Elsewhere the reason is shown, and their store is removed when the last of them is 30 days old.

**What is given up.** The export holds no snapshot. Permissions other than "can be run", owners and times are not saved.

Checked by `tests/unit/agents/undo.test.ts`, `tests/unit/agents/changes-overview.test.ts`, `tests/unit/agents/snapshot-store.test.ts`, `packages/core/src/snapshots/workspace.test.ts`, `tests/e2e/undo.spec.ts`, `tests/e2e/changes.spec.ts` and `tests/container/upkeep.ts`. Code: `packages/core/src/snapshots/` and `packages/core/src/server/checkpoints.ts`.
