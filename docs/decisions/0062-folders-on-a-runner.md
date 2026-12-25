# 0062: Folders on a runner

Date: 2026-12-25

Whoever runs a runner can mount folders of that computer below `/folders`. Each is offered to the person who added the runner, as a workspace whose files stay there. This record holds what was settled while that was built. What a linked folder is on the server stands in record 0058, its files in 0055, and its undo in 0061.

**Mounting is the consent.** A runner has no window. So the person who runs it says with the mount which folders are meant, and with `:ro` that nothing changes there. The mode of the conversation decides what is asked, and the questions are answered in the browser. A folder that cannot be written to is only read, whatever the reason is.

**A folder is known by its name.** The runner keeps an id for each name, also while the folder is away. Another folder mounted under the same name takes over the entry and its conversations. The paths of the machine cannot tell the two apart from inside a container, and an id written into the folder would be a file that nobody asked for.

**The runner looks every 5 seconds.** When all of `/folders` is one mount, a folder can come and go while the runner runs. When one is gone, the server is told, its calls and commands are ended, and a call for it is refused. Its id is of a form of its own, so that it is never taken for the copy of a workspace, in which a command would run in an empty folder. A link in the place of a folder is no folder.

**What holds the runner's own data is not offered.** The key of the runner lies there. As for the folders of the server's machine, the places on the disk are compared, because one folder can be mounted twice.

**After a command nothing is deleted.** In a workspace of the server a protected file that turns up during a command is removed, because only the command can have made it. In a person's own folder it can be theirs. So it is renamed to a name that no program reads by itself, and the output of the command says so. In a repository that was there before, this also holds for the files that lead git to other settings: `config`, `config.worktree`, `hooks`, `info`, `commondir` and `gitdir`. The sandbox itself is as it was.

**The page says what cannot be put back.** The undo covers what the file tools changed. The list of changes and the dialog for going back say that changes by commands are not listed and stay.

## What is given up

- Changes by commands cannot be undone. Snapshots of such a folder are not built.
- A command can read every file of the folder, also those that often hold secrets. For these only the file tools ask.
- A repository that a command makes keeps its hooks and settings, and so does one in a subfolder. A `.git` that is a file or a link can be replaced by a command. A person who uses git there afterwards uses those.
- A protected file that the person makes while a command runs is renamed too.
- Commands reach no host, and there are no terminals and no previews.
- The state of git is not shown, and the assistant is not told when somebody changes the branch.
- Instruction files in the folder are not read by themselves, because nobody can say on a runner that they are trusted.
- When one mounted folder lies in another, each has an undo of its own. What was changed through the one counts for the other as changed by somebody else.
- At most 20 folders are offered. Those that were offered before go first.

It was tried in real containers on Linux with Docker: files, commands, undo, protected names, a new container, a folder that was taken away, and other people on a shared runner. It was not tried on Docker Desktop, on a NAS or with a folder on a network disk.
