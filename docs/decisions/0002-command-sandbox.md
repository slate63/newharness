# 0002: How commands are confined

**We call bubblewrap directly instead of using Anthropic's sandbox-runtime.** Its Linux read policy starts from "everything is readable" and denies paths. Ours must start from nothing and list what one user may see. A direct call is about a hundred lines and needs no other dependency.

**Commands have no `/proc`.** Docker masks parts of `/proc`, and the kernel then refuses to mount a fresh one without a wider grant (`systempaths=unconfined`). Sharing the container's `/proc` would let a command read the server's memory maps and environment. Python, Node, git and their child processes work without it. Shell process substitution (`<(...)`) does not.

**A syscall filter does what `--disable-userns` would.** It refuses new namespaces, mounts, ptrace, io_uring, BPF, key management and every socket family but Unix, IPv4, IPv6 and netlink.

**Protected paths are opened without following links, and their parent folders are pinned as mount points.** Without the first, a planted link could make the server mount a file from outside. Without the second, a command could rename `.git` and make its own.

**Hosts with AppArmor need one more step than the spec expected.** Docker's default AppArmor profile forbids mounts, and Ubuntu 24.04 also restricts user namespaces, so the seccomp profile alone is not enough there. The narrowest fix is our own profile, `apps/server/security/newharness.apparmor`, loaded on the host once and named in a Compose override. It is narrower than turning AppArmor off. Where it is not loaded, commands go to the built-in shell and everything else works.

**Servers without the sandbox have a second way.** There no program is started for the model. Its commands are interpreted by a process of their own, see [0031](0031-built-in-shell.md). The sandbox comes first wherever it works.

**On a person's own Mac there is a second sandbox, Seatbelt** (2026-12-25). The server never uses it. It is for commands in a folder of the person's computer, where there is no container and no bubblewrap. `packages/sandbox/src/seatbelt.ts` starts each command with macOS's own `sandbox-exec` and a profile of ours. Apple marks that program as deprecated but still ships it, and it needs no administrator rights. If it goes or changes, the self-test finds it and there are no commands on that computer. Nothing uses this yet.

- *The profile names what is allowed and refuses the rest.* A command reads its folders and the system's programs, and writes in its folders. Of the system's services it can ask only which user a number belongs to. The data of services installed with Homebrew, other disks and the home folder stay closed.
- *It is written in version 3 of the profile language, not version 1.* Version 1 leaves some things open whatever the rules say: with it, a command could read the environment of the person's other programs, tokens included, on every Mac tried, with Intel and Apple processors alike.
- *No network but one port.* The rule for the network helper's port is `(remote tcp4 "localhost:<port>")`. The system takes only the word "localhost" there, no address. With `tcp4` it means 127.0.0.1 alone; with `tcp` it also let a command reach another program at the same port of `::1`. Commands cannot listen or use Unix sockets either, so a test suite that starts a server of its own fails.
- *The system's certificate service is closed,* because it fetches addresses that a certificate names. Programs get the system's list of certificate authorities as a file instead.
- *Protected names and the folders above them cannot be made, moved or removed,* whether they are there or not. The command's folder itself cannot be moved either, because the rules go by path. So `git add` and `git commit` work, and `git init` fails.
- *Hard links and clones are refused everywhere.* Another name for a file would escape the rules for its first one. Git and package managers copy instead.
- *Names are compared as the disk compares them.* The system does this itself for upper and lower case and for letters that count as others. It does not for the invisible characters that HFS+ passes over, so a new name with one of them is refused beside a protected name.
- *Paths are handed over as parameters* and never stand in the profile's text, so a folder's name cannot be read as a rule.

What it does not do: a protected or secret file that already had a second hard link can be reached by that one; a secret that git has stored can be read from the repository; a repository inside a folder below the top one is not protected; and a command that leaves its group of processes goes on running, still confined, after the group is stopped.
