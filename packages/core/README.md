# The core

The server's own logic: accounts, conversations and the agent loop, tools, permissions, skills, MCP servers, workspaces, memory, jobs and storage.

**Entry points**

- `src/index.ts` exports `startCore`. `src/core.ts` puts the parts together.
- `src/features.ts` lists the feature modules, and `src/feature.ts` says what one can contain.
- `src/server/http.ts` is the only door for requests, and `src/server/dispatch.ts` the only way to run a method.
- `src/conversation/engine.ts` is the agent loop.
- `src/tools/` holds the tools of the model, `src/permissions/` decides what asks first.
- `src/workspace/` is the one way to files and commands.
- `src/storage/` and `migrations/` hold the database, the secrets and the tables.

**What it may not do**

- Open or accept a network connection. It asks the network helper.
- Take the person from a request. They come from the session or the key.
- Start a program for the model outside the sandbox.
- Import the interface, or `sandbox` outside `src/workspace/`.

More: [Architecture](../../docs/development/architecture.md), [Storage](../../docs/development/storage.md), [Security model](../../docs/development/security-model.md).
