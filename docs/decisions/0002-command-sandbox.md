# 0002: How commands are confined

**We call bubblewrap directly instead of using Anthropic's sandbox-runtime.** Its Linux read policy starts from "everything is readable" and denies paths. Ours must start from nothing and list what one user may see. A direct call is about a hundred lines and needs no other dependency.

**Commands have no `/proc`.** Docker masks parts of `/proc`, and the kernel then refuses to mount a fresh one without a wider grant (`systempaths=unconfined`). Sharing the container's `/proc` would let a command read the server's memory maps and environment. Python, Node, git and their child processes work without it. Shell process substitution (`<(...)`) does not.

**A syscall filter does what `--disable-userns` would.** It refuses new namespaces, mounts, ptrace, io_uring, BPF, key management and every socket family but Unix, IPv4, IPv6 and netlink.

**Protected paths are opened without following links, and their parent folders are pinned as mount points.** Without the first, a planted link could make the server mount a file from outside. Without the second, a command could rename `.git` and make its own.

**There is a way in, for previews.** A preview of a running program needs a connection from the server to a port in the sandbox. A command can then get one more file, `/run/door.sock`: a socket the server listens on, one for each command, outside every folder that commands write to. A small program of ours in the sandbox calls it and waits; when the server wants a port it says so on that connection. So the server never opens a path that a command could have replaced, and never dials. With the door come a list of hosts that knows only `localhost`, and `NO_PROXY` for it, so that a request to the sandbox itself does not go to the way out. Without a door the options of the sandbox are what they were before. No setting switches doors on or off. The constant `programsReady` does, see [0041](0041-preview-and-terminal.md).

**A door belongs to one command, and its ports to one conversation.** Through its own socket a command reaches only ports that a command of the same conversation opened, from 1024 up, that were found before it began. All else is refused by the server, whatever is asked. Each socket has 80 connections at most, 8 of them waiting, and one that does not say what it wants within 5 seconds is closed. A terminal has a door of its own, and shares its ports with nothing. Commands without a network and those of chats get no door. Turned down: a shared network for the commands of a conversation, which needs a process that holds it and more rights for the container.

**Hosts with AppArmor need one more step than the spec expected.** Docker's default AppArmor profile forbids mounts, and Ubuntu 24.04 also restricts user namespaces, so the seccomp profile alone is not enough there. The narrowest fix is our own profile, `apps/server/security/newharness.apparmor`, loaded on the host once and named in a Compose override. It is narrower than turning AppArmor off. Where it is not loaded, commands go to the built-in shell and everything else works.

**Servers without the sandbox have a second way.** There no program is started for the model. Its commands are interpreted by a process of their own, see [0031](0031-built-in-shell.md). The sandbox comes first wherever it works.
