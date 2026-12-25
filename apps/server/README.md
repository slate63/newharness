# The server's entry point and image

This folder turns the packages into something that can be started: the first program, the settings from the environment, the Dockerfile and the Compose files. The server's logic is in [`packages/core`](../../packages/core/README.md).

**Entry points**

- `src/entry.ts` is what the image runs. `NH_ROLE` says which part: `core`, `network`, `runner`, or both halves of a server when it is not set.
- `src/core-main.ts` starts the core. `src/config.ts` reads and checks the settings.
- `src/dev.ts` is `pnpm dev:server`. It confines nothing and is for development only.
- `src/reset-password.ts` makes a reset code when nobody can sign in.
- `Dockerfile`, `compose.yaml` and the `compose.*.yaml` files for special cases.
- The `.c` files are small programs that give up rights before anything else runs. The comment at the top of each says what it is for.
- `security/` holds the seccomp and AppArmor profiles.

**What it may not do**

- Start the core with a network where the system can take it away.
- Go on in silence when something cannot be confined. It says so in the log, and a runner refuses to start.

More: [Architecture](../../docs/development/architecture.md#the-processes), [Releasing](../../docs/development/releasing.md), and for people who run a server [Administration](../../docs/administration.md).
