# 0004: Two containers from one image

The sample Compose file starts two containers from the same image. `server` runs the core with `network_mode: none`. `network` runs the network helper, the only container attached to a network. They share a volume that holds only private sockets.

The spec preferred one container, with the core in a network namespace of its own, and named this layout as the fallback. That works (milestone 0 proved it), but only on hosts that let a container create user namespaces. Ubuntu blocks that by default, so `docker compose up -d` would have failed there. With two containers, Docker itself guarantees the core has no network, with no extra permission anywhere. Hosts that block user namespaces lose only the command sandbox, as the spec intends.

One container still works through `docker run`: the entry point then isolates the core itself, and refuses to start if it cannot.

Some hosts, such as NAS systems with an older kernel, give a container no user namespaces, and AppArmor can forbid them. There the entry point uses a system call filter instead (`apps/server/no-network.c`): the core and everything it starts can open private sockets only. A filter does not separate processes as a namespace does, so the ways round it are closed too: io_uring, tracing, and access to the memory of the processes that do have the network (`apps/server/keep-out.c`). PostgreSQL runs behind the filter as well wherever the container has a network, because it can start programs for the core. A kernel without such filters exists too, on a NAS we met. There the container's first program, `apps/server/launch.c`, does it as root if the container was given CAP_SYS_ADMIN: it starts the core in an empty network namespace and the helper beside it, and gives up root and every capability before either runs. That is the layout of the two containers inside one. Without that capability one container cannot keep the promise there and refuses to start; two containers can, because Docker gives the core no network, so nothing in that layout may depend on namespaces or filters. The command sandbox still needs namespaces, and without them commands are refused as before.

**Checked by** `tests/container/milestone-1.ts`: the core's container has only a loopback interface, cannot reach out, and a packet capture on the helper's container shows only the browser and the model connection.

## CPU-image memory rule

The spec's rule kept 4 GB for the server and 4 GB for saved prompt states. Measured, the server idles at about 200 MB, so a 10 GB container would have been told that no model fits. The rule is now: 2 GB for the server, a tenth of memory (at most 4 GB) for saved prompt states, the rest for the main model. Gemma 4 E4B with a 64k window then uses 6.7 GB of a 9.7 GB container and is labelled "tight", which is right.
