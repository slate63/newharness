# The holder

Carries out a server's calls on a runner, which is a second computer for the commands of a workspace. It keeps a copy of the workspace there, runs commands in the sandbox and sends back what changed.

**Entry points**

- `src/main.ts` is the program that the image starts with `NH_ROLE=runner`, beside a network helper of its own.
- `src/holder.ts` takes the calls and checks each one.
- `src/pairing.ts` joins a server with a code and keeps the keys.
- `src/mirror.ts` keeps the copies of workspaces, `src/commands.ts` and `src/programs.ts` run things in them.

Some files, such as `src/undo.ts` and `src/folder-rules.ts`, also serve folders on a person's own computer. The desktop app that needed that was [taken out for now](../../docs/decisions/0067-desktop-app-taken-out.md). Folders on a runner use much of the same code.

**What it may not do**

- Open a connection. Its network helper does.
- Run a command that it cannot confine. It refuses to start instead.
- Do what the server says without checking it, or reach outside the folders it holds.
- Use other parts of `core` than those that `core` exports by name.

More: [Architecture](../../docs/development/architecture.md#a-runner), and for users [Other computers](../../docs/guide/computers.md).
