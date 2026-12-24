# 0002: How commands are confined

**We call bubblewrap directly instead of using Anthropic's sandbox-runtime.** Its Linux read policy starts from "everything is readable" and denies paths. Ours must start from nothing and list what one user may see. A direct call is about a hundred lines and needs no other dependency.

**Commands have no `/proc`.** Docker masks parts of `/proc`, and the kernel then refuses to mount a fresh one without a wider grant (`systempaths=unconfined`). Sharing the container's `/proc` would let a command read the server's memory maps and environment. Python, Node, git and their child processes work without it. Shell process substitution (`<(...)`) does not.

**A syscall filter does what `--disable-userns` would.** It refuses new namespaces, mounts, ptrace, io_uring, BPF, key management and every socket family but Unix, IPv4, IPv6 and netlink.

**Protected paths are opened without following links, and their parent folders are pinned as mount points.** Without the first, a planted link could make the server mount a file from outside. Without the second, a command could rename `.git` and make its own.

**Hosts with AppArmor need one more step than the spec expected.** Docker's default AppArmor profile forbids mounts, and Ubuntu 24.04 also restricts user namespaces, so the seccomp profile alone is not enough there. The narrowest fix is our own profile, `apps/server/security/newharness.apparmor`, loaded on the host once and named in a Compose override. It is narrower than turning AppArmor off. Where it is not loaded, commands go to the built-in shell and everything else works.

**Servers without the sandbox have a second way.** There no program is started for the model. Its commands are interpreted by a process of their own, see [0031](0031-built-in-shell.md). The sandbox comes first wherever it works.
