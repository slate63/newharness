# 0054: MCP servers on a runner

Date: 2026-12-25

An MCP server that is a program can run on a runner. Four things in it differ from what was planned, or settle what was left open.

**A folder on the runner stands for one MCP server of one person.** The id of the MCP server alone would not do: an administrator can add one for everyone, on a runner that is open to everyone, and a folder there belongs to one person. So the id is made from both. Nobody shares a process, an installation or a key.

**Keys are in no command line.** `bwrap` got the environment of a program as arguments, which everybody on a computer can read in its list of processes. The variables of an MCP server now reach it through a pipe (`--args`). What the sandbox allows is the same as before. This holds on the server too. An MCP server whose command itself holds a key, as `${KEY}`, is refused on a runner.

**`program.install` says what it installed.** Only the runner has the package, and so only it knows which program an npm package brings. No runner that was given out knew that call, so nothing breaks.

**What was given for everyone stays on the server.** Where a shared MCP server uses the administrator's key, only an administrator can move it, and only for themselves. Other values that the administrator filled in are not sent to a member's computer either: the member is asked for their own.

What is given up:

- An MCP server of a workspace or a plugin runs on the server only, because its files are there. One on a runner cannot be given workspaces, and a file handed to one of its tools goes as its content.
- A program ends when the connection does. It starts again by itself when the runner is back, without what it had in memory.
- Another name for a runner asks everyone who uses it there to agree again, since the name is part of what they read.
- A host that a program on a runner is refused brings a card at once, while it goes on. On the server a program is still only refused.

Checked by `tests/unit/connections/connectors.test.ts`, `tests/unit/server/isolation.test.ts` and `packages/sandbox/src/bubblewrap.test.ts`. Code: `packages/core/src/connectors/runner-transport.ts` and `packages/holder/src/programs.ts`.
