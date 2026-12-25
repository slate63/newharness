# The protocol

Every message that crosses a boundary, defined once as a Zod schema: between the interface and the server, between a server and a runner, and between the core and the built-in shell.

**Entry points**

- `src/index.ts` is for the interface and the core. `src/methods.ts`, `src/entities.ts` and `src/areas/` hold the definitions.
- `src/api.ts` says what an API key needs for each method.
- `./holder` and `./holder-channel` are for runners, `./engine` is for the built-in shell. They are exported apart, so that the interface does not get them.

**What it may not do**

- Import anything of Node, except in `src/holder-channel.ts`.
- Contain logic of the server. It says what a message looks like, not what happens then.
- Change so that open pages or programs break, without asking first.

More: [Protocol](../../docs/development/protocol.md), with a method added step by step.
