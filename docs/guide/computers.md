# Computers

A runner is a second copy of NewHarness on another computer. It is meant for a server that cannot confine programs, such as many a NAS: a Linux machine or a PC with Docker then does what the server cannot. It is optional, and everything else works without it.

The commands of agents can run there, and so can [MCP servers that are programs](#mcp-servers-on-a-runner).

## What the other computer needs

- **Docker,** and a processor of the x86-64 kind, as in most PCs. For a Mac with an Apple processor, see [Windows and Mac](#windows-and-mac).
- **A kernel that can confine programs.** Usual Linux systems can, and many NAS systems cannot. The runner tries it at its start and says so in its log.
- **A way to your server.** It opens one connection to the address your browser uses for NewHarness, and nothing has to reach it.
- **Room** for the image and for a copy of each workspace that uses it.

It should stay switched on while agents work. When it is off, commands [wait for it](#when-a-command-waits-for-it).

## Add a runner

Administrators can add one. Under **Settings**, **Server settings**, **Computers**, an administrator can also allow it for everyone, or for nobody.

1. Open NewHarness by an address that the other computer can reach, so not by `localhost`. When the server has [an address with https](address.md), that one is used in any case.
2. Open **Settings**, **Computers**, press **Add a runner** and enter your password.
3. Copy the command and run it on the other computer. It needs Docker there. The first time Docker loads the image, which can take a few minutes. On Ubuntu, Debian and other systems with AppArmor, do [one step more](#ubuntu-debian-and-others-with-apparmor) first. On Windows and on a Mac, read [this](#windows-and-mac) first.
4. The page says when the computer is connected, and shows six words. The same words stand in the log of the runner: `docker logs newharness-runner`. If they differ, remove it.

The command is good for one computer, once, for 60 minutes, and only while the session that made it lasts. Until it is used, whoever has it can add a computer in your name, so do not send it around.

The runner calls the server, never the other way round. No port has to be opened on that computer.

The runner is named after the computer. You can press **Rename** beside it later.

The command first saves a small file, `newharness-seccomp.json`, in the folder you are in. It is the list of system calls that Docker lets the runner make. You can delete it once the runner has started. The runner gets no extra right on that computer.

### Ubuntu, Debian and others with AppArmor

Without this step the log of the runner says `This computer cannot confine commands`, and it does not connect. The command is not used up by that.

1. Load the profile from the image, once on that computer:

   ```bash
   docker run --rm --entrypoint cat ghcr.io/slate63/newharness-server:edge /app/apps/server/security/newharness.apparmor | sudo tee /etc/apparmor.d/newharness > /dev/null && sudo apparmor_parser -r /etc/apparmor.d/newharness
   ```

2. In the command from the page, add `--security-opt apparmor=newharness` after `docker run -d`. If you ran it before, first remove what it left: `docker rm -f newharness-runner`.

### Windows and Mac

**Windows.** Install Docker Desktop, which brings a Linux kernel through WSL. In its settings, under **Resources**, **WSL integration**, switch your Linux system on. Then run the command in the terminal of that system, such as Ubuntu, and not in PowerShell, which would save the small file in a form that Docker cannot read. The step for AppArmor is not needed.

**A Mac with an Intel processor.** Install Docker Desktop, and run the command in Terminal. The step for AppArmor is not needed.

**A Mac with an Apple processor.** The published image is for x86-64. It starts on such a Mac, but cannot confine commands there. Build the image on the Mac, as the [quickstart](../../README.md#quickstart) shows, and put `newharness-server` in place of `ghcr.io/slate63/newharness-server:edge`, which stands in the command twice.

On both, the runner works only while Docker Desktop runs. The Linux kernel of WSL lets a runner start and connect. Docker Desktop itself has not been tried yet, neither on Windows nor on a Mac.

## Who may use it

A runner is yours alone at first. An administrator can open their own with **Everyone here**. The others then see its name, whether it is connected, and its words. Nobody sees a computer that somebody else added and did not open.

Whoever runs that computer can read the files that commands use, and the keys of MCP servers that run there. A folder that you [mount there](#work-in-a-folder-of-that-computer) is only for the person who added the runner, also when the runner is open to everyone.

## Choose it for a workspace

1. Open the page of the workspace. **Commands** stands there as soon as there is a runner you may use.
2. Under **Where commands run**, choose the runner. The page says what happens and asks once more.

Commands of every agent in that workspace then run on that computer, and so do your terminals. Chats never use one, and neither does a workspace that is a folder of the server's machine. Only you make this choice, in a browser. No assistant and no program with a key can, and nothing moves by itself.

While an agent works there, or a command still runs in the background or in a terminal, you cannot change it. A terminal in which nothing runs ends when you change it, and says why. Conversations that you have already begun are told at their next message. The model then reads the conversation again from the start, so that answer takes longer once.

In agent work, **Commands:** and the name of the runner stand beside the permissions. On a phone it stands in the menu of the permissions. The card that asks for a command says it too, and the step says "Ran on" with the name when you open it.

When you choose another place, the copy on the runner is deleted. **Clear the copy on** and its name, on the same page, deletes it without changing the place. The next command makes a new copy. That helps when something installed there is broken.

## What happens when commands run there

- **The files stay on the server.** Before each command the runner gets a copy of the workspace as it is now, and afterwards what the command changed is brought back. Only what differs is sent.
- **What git ignores stays there.** `node_modules` and the like are made on the runner and are there for the next command. They are not on the server.
- **When both sides changed a file**, the one on the server stays. The agent is told which files were not taken.
- **Protected files are not brought back**, such as `.envrc` and `.npmrc`. The agent is told that too.
- **Git's own settings and hooks are not part of the copy**, so `.git/config` and `.git/hooks` go neither way. Commits and branches do. A `git remote add` there changes nothing on the server, and the agent is not told.
- **`/tmp` is not the same.** What a command writes there stays on the runner, where the agent's file tools do not see it. Files that MCP servers handed over and those of plugins are not there either.
- **[Terminals](terminals.md#on-a-runner) and [previews of programs](previews.md#a-program-on-a-port)** of that workspace run there too.
- **Up to 2 GB or 200,000 files.** A larger workspace cannot run commands on a runner. A single file over 512 MB is not brought back.
- **When the connection breaks** while a command runs, the agent is told that nobody knows how it ended. Once the runner is back, what the command changed is taken before the next one begins.
- **When the runner is not connected**, a command waits, and nothing moves to the server by itself. See below.
- **When it was removed, or is no longer open to you**, commands run on the server again, and your conversations are told.

## When a command waits for it

A card in the conversation says that the runner is not connected. You can do one of three things:

- **Start the runner.** The command goes on by itself, a few seconds after the runner is connected.
- **Run here.** All commands of this workspace then run on the server from now on, as if you had chosen that on its page. The button is there only if the server can run commands itself.
- **Do not run it.** The agent is told that the runner is not connected.

A job waits as well, also one that began by itself. Its state is then **Waiting for a device**, and the waiting does not count towards its time limit. After 7 days it is paused, and you can resume it.

## Folders that lie on a computer

> On a runner you give a folder by mounting it: [Work in a folder of that computer](#work-in-a-folder-of-that-computer). An app that links folders in a window is not released yet. What is said below of choices made on the computer holds only for that app.

A computer can offer folders of its own. They belong to whoever added the computer, and nobody else sees or reaches them, administrators included. The files stay where they are: the server asks the computer for each file, and the computer decides and asks its person.

- **To work in one,** press **Agent**, then **Location**, and choose the computer with the name of the folder. That works from any browser. Beside the name stands whether it is connected, paused there or no longer linked.
- **When the computer is not connected,** a new message there is not sent. Start it and send it again. A job waits. Nothing runs on the server instead.
- **On the page of the folder** you can look at files and download single ones. Everything else you do on the computer.
- **Under Changes** you can put back what the assistant wrote with its file tools. The computer keeps how those files were for 30 days. What commands changed is not listed there and cannot be put back.
- **Remove** takes away only the entry. The files stay as they are, and the entry comes back when the folder was taken away on the computer and is offered there again.
- **An answer of the assistant cannot carry text from the folder elsewhere by itself.** Before it goes to a web address or an MCP server, you are asked.

### Work in a folder of that computer

Usually a runner works on a copy of a workspace. You can also give it a folder of that computer, and the assistant then works on the files themselves.

1. Choose a folder that holds only this work. The assistant can read everything in it, and what it reads goes to the model you use. Its commands can read also files such as `.env`, for which its file tools ask you. Make a copy of what you cannot lose, or keep it in git.
2. Mount it directly below `/folders`. With `docker run` add this after `docker run -d`, in the command from the page or in the one under [Update it](#update-it):

   ```
   -v /home/ada/project:/folders/project
   ```

   With Compose, put the line `- /home/ada/project:/folders/project` under `volumes` in `compose.runner.yaml` and start it again. The part after `/folders/` is the name you see. With `:ro` at the end the assistant can only read and plan there.
3. Look at the log: `docker logs newharness-runner`. It names the folders that are offered, and says why one is not.
4. In NewHarness press **Agent**, then **Location**, and choose the runner with the name of the folder.

**If the log says "only for reading"** or "may not read it", and you did not want that, the runner has no right to it. Everything in the runner works as one user, usually number 10001. Let it work as you: add `-e NH_USER="$(id -u):$(id -g)"` after `docker run -d`, each time you start a new container. For a runner that you added before, first give its data to you:

```bash
docker stop newharness-runner && docker rm newharness-runner
docker run --rm --user 0 --entrypoint chown -v newharness-runner:/data ghcr.io/slate63/newharness-server:edge -R "$(id -u):$(id -g)" /data
```

- **What the assistant may do** follows the mode of the conversation. In **Ask** you are asked before each change and command, in **Auto-run** you are not. Files that often hold secrets, and deleting with the file tools, are always asked about. That is so too when you put back a file that the assistant made, because it goes away then. The questions come in the conversation, because nobody sits at the runner.
- **Commands** run in the sandbox of the runner. They see this folder and no other one of that computer, and they reach no host.
- **Protected names** such as `.git/hooks`, `.envrc`, `.npmrc` or `.vscode` cannot be changed. When a command makes one that was not there, it is not deleted, because it could be yours. It gets another name, such as `.envrc.set-aside`, and the assistant is told. That can also happen to one that you make yourself while a command runs.
- **A command can still change files that you run later,** such as a script or `package.json`, and it can make a git repository of its own with hooks. Look at what changed before you run something from there.
- **The name counts.** Another folder that you mount under the same name takes the place of the first one in your conversations. Take a new name for another folder.
- **When you take the folder away** or rename it, it says **No longer linked**, and commands that still run there are ended. Under the same name it comes back.
- **Not offered** are links, names that begin with `.`, `@` or `#`, more than 20 folders, and a folder that holds the runner's own data.
- **Terminals and previews** do not work there, and the page does not show the state of git.

### When the computer asks

Before the assistant changes something in such a folder, the computer can ask you. How often it does is set there, for each folder. The question comes on the computer. Meanwhile a card in the conversation says **Asking on** with the name of the computer, what is to be changed, and since when it waits.

A runner has no window, so its questions can only be answered on the card, by you.

- **"Answer it there."** Only the computer takes the answer. The card goes away as soon as you gave it.
- **Allow** and **Do not allow** are on the card if you let questions about this folder be answered in the browser too. You choose that on the computer. Whoever is signed in as you can then allow changes in this folder. The computer can still keep single questions for itself.
- **A text that is too long to be shown whole** can be answered only on the computer.
- **When you are not at the computer,** or it is locked, you also get a [notification](notices.md). While you sit there you get none, because you see the question.
- **After 7 days** without an answer nothing is changed, and the assistant is told that nobody answered.
- **When the connection breaks,** the card goes away. It comes back if the computer is connected again within half a minute. After that the assistant is told that the connection was lost.

Characters that cannot be seen, or that turn the direction of a text, stand on the card as their number, such as `[U+202E]`. A question of a helper says which helper it is for. When a job is waiting for such an answer, its state is **Needs your permission**. No program with an API key can answer, and neither can work that began by itself.

## MCP servers on a runner

Open the page of an MCP server that is a program. Under **Where it runs**, choose the computer. Where the server cannot run programs, you can also choose it while you add the MCP server. Then press **Review and agree**: the first line of what you agree to is now the place. Another place asks you again, and so does another name for the computer.

- **It is yours alone there.** It has a process, a folder and keys of its own, also when the runner or the MCP server is open to everyone.
- **Its keys are sent at each start.** The runner keeps them in memory only. Whoever runs that computer can still read them.
- **A key must not stand in the command.** Others on that computer could see it. Give it in an environment variable.
- **A package is installed there once,** and only the registry can be reached meanwhile.
- **Hosts are allowed as on the server.** When it wants one that you have not allowed, its page shows **Review the host**. It starts anew once you allow it.
- **"The computer that runs this is not connected."** It starts again by itself when the computer is back. It never moves to the server by itself.
- **When the runner is removed, or is no longer open to you**, the program ends and its files there are deleted. The MCP server belongs on the server again, and asks before it starts there.
- **When all your sessions are ended**, your programs on runners end too, and their files there are deleted.

These run on the server only: an MCP server from a workspace's file or from a plugin, and for members one that uses a key of the administrator. On a runner an MCP server cannot be given workspaces.

## When it is not connected

The page says when the runner was last seen. It connects again by itself, also after the server or the runner was restarted.

- **"This join text is used up or older than 60 minutes."** Make a new command under **Settings**, **Computers**.
- **`This computer cannot confine commands`** in the log of the runner: on Ubuntu or Debian do the [step for AppArmor](#ubuntu-debian-and-others-with-apparmor). Otherwise the kernel of that computer cannot do it, and another computer is needed.
- **"runs an older version"** [Update it](#update-it).
- **"The server is older than this runner."** Update the server first.

## Update it

Update the server first and then the runner, so that both have the same version. Starting the old container again is not enough, because it keeps its image. Run this on that computer:

```bash
docker pull ghcr.io/slate63/newharness-server:edge
docker stop newharness-runner && docker rm newharness-runner
docker run --rm --entrypoint cat ghcr.io/slate63/newharness-server:edge /app/apps/server/security/seccomp.json > newharness-seccomp.json && docker run -d --name newharness-runner --restart unless-stopped --security-opt seccomp=newharness-seccomp.json -v newharness-runner:/data -e NH_ROLE=runner ghcr.io/slate63/newharness-server:edge
```

It needs no new command from the page. The runner's key, its copies and what was installed there are in its Docker volume and stay. On a system with AppArmor, load the [profile](#ubuntu-debian-and-others-with-apparmor) again after the first line, and add `--security-opt apparmor=newharness` after `docker run -d` as before. If the command from the page held `--add-host host.docker.internal:host-gateway`, add that there too.

## Remove one

**Remove** first deletes the copies of files on that computer, if it is connected. That can take up to half a minute. Then the connection ends. If the computer is away, its copies stay there. What the runner keeps for itself lies in its Docker volume. To delete all of it, run this on the computer:

```
docker rm -f newharness-runner
docker volume rm newharness-runner
```

When you change your password, or an administrator ends all your sessions, the computers you added are removed as well. Somebody who got into your account could have added one. Add yours again afterwards.

## For whoever runs the server

The command names the image `ghcr.io/slate63/newharness-server:edge`. If you use another, such as one you built, set `NH_RUNNER_IMAGE` for the server. The runner should have the same version as the server.

The connection is encrypted by itself, also when the address begins with `http://`. The runner knows the server by its key, which is part of the command, and the server knows the runner by its own. Wrong tries are slowed down as wrong passwords are.
