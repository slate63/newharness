# Contributing

Read the conventions below first, and the [decision records](docs/decisions/) that touch what you are changing.

For a larger change, open an issue before you write code. For a security problem, follow [SECURITY.md](SECURITY.md) instead.

## Setup

You need Node 24.7 or later, pnpm (the build uses 12.30.1), and Docker for anything that involves the sandbox.

```bash
pnpm install
pnpm build
pnpm dev:server
```

`pnpm dev:server` runs the server on <http://localhost:8080> without a container and prints the setup code. Its data goes to `.data/dev`, or to the folder named in `NH_DEV_DIR`. It is not confined like the container, so use it for development only. On a Mac there is no command sandbox, so commands are refused there.

To work on the interface with live reload, run these two side by side. The server has to be told the address the browser uses, or it refuses to sign you in:

```bash
NH_PUBLIC_URL=http://localhost:5173 pnpm dev:server
```

```bash
pnpm dev:web
```

Then open <http://localhost:5173>.

## Commands

| Command | What it does |
|---|---|
| `pnpm build` | Builds the interface |
| `pnpm typecheck` | Checks types |
| `pnpm lint` | Lints, and checks the import rules between packages and that every unit test has its group |
| `pnpm test` | Unit tests, on a scripted model |
| `pnpm test --project chats` | One group of them. The groups are listed [below](#where-a-test-goes) |
| `pnpm test:security` | Builds the image and attacks the sandbox from inside it. Needs Docker, and on an AppArmor host the [AppArmor profile](docs/administration.md#apparmor-ubuntu-debian-and-others) |
| `pnpm test:e2e` | Browser tests. Run `pnpm build` first, and `pnpm exec playwright install chromium` once. `NH_BROWSER=firefox` or `webkit` picks another browser |
| `pnpm conformance --model <model name> --tier chat` | Tests a real model, named as its model program lists it. `--tier agent` runs the agent tests, `--tier research` three researches on saved pages. It looks for a llama.cpp server at `http://localhost:18080`; `--address` and `--kind` change that |
| `docker build -f apps/server/Dockerfile -t newharness-server .` | Builds the Docker image |
| `docker compose -f apps/server/compose.yaml up -d` | Starts it |

The scripts in `tests/container` check whole milestones against the sample Compose file. Each starts containers under a project name of its own and removes them. The comment at the top of each says how to run it.

GitHub Actions runs types, lint, unit tests, the build and the security suite on every pull request.

## Conventions

- TypeScript, strict, run directly by Node. No default exports, except where a tool requires one.
- A message that crosses a process or network boundary is defined once, in `packages/protocol`, and checked on receipt.
- Write the test first for behaviour. Tests of the agent loop use the scripted fake model, so they give the same result every time.
- Starting a server is the slowest part of most tests. Variations of one check that leave nothing behind share one, with `startForAll` of `tests/fixtures/assistant.ts` or a `beforeAll`. Each stays a test of its own.
- Only `packages/nethelper` opens or accepts network connections. `pnpm lint` checks this.
- Every request is checked against the signed-in person.
- Text that people see is plain English, in sentence case. An error says what happened and what to do. Interface text goes in `apps/web/src/strings/en/`, one file for each part of the interface; `apps/web/src/strings.ts` joins them.
- A new screen has a style file of its own in `apps/web/src/styles/`, imported by the component that draws it, not by `main.tsx`.
- A new dependency needs an entry in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Ask first if it uses the network or has a copyleft licence.
- Never add telemetry, open registration or third-party sign-in, and never run model-written commands outside the sandbox.
- Never commit secrets, model files or anyone's data.

## Where a test goes

1. It tests the functions of one source file: put it beside that file, as `<name>.test.ts`.
2. It needs a running server, or several parts together: put it into `tests/unit/<group>/`.
3. It needs a browser: `tests/e2e/`. Name a new file there in one of the two `browserGroups` of `tests/groups.ts`; each is a job on GitHub, and `pnpm test:e2e --project <group>` runs one. It attacks the sandbox inside the image: `tests/security/`.

| Group | What it covers |
|---|---|
| `chats` | Conversations, models, memory, past chats, pictures and attached files |
| `agents` | Agent work, helpers, jobs, skills, workspaces, permissions, the sandbox's rules and the built-in shell |
| `connections` | MCP servers, services, git hosts and signing in to them |
| `web` | Searching the web, reading pages, and what may leave the server |
| `hostile-pages` | Pages that try to misuse the assistant |
| `server` | Accounts, the HTTP interface, storage, upgrades, archives, notifications and the network helper |
| `interface` | The web interface's own logic and the reading of documents, without a browser |

A group has the same name as a folder, in `pnpm test --project <group>` and as a job on GitHub. The first place to look for a home is a file that already covers the subject: add to it before you start another. Name a new file after what it covers, not after a number or a task.

`tests/groups.ts` defines the groups, and says which source folders belong to each. A test in a new source folder needs that folder named there; `pnpm lint` says so if it is missing. What tests share is in `tests/fixtures/`.

## Decision records

When a change alters how the product is meant to work, or settles an open question, add a short record to `docs/decisions/` with the next number. Say what was decided, why, and what was measured. The existing records show the form.

## Pull requests

Before you send one, run:

```bash
pnpm typecheck && pnpm lint && pnpm test
```

Say what changed, why, and what you ran to check it, including anything that failed or that you could not test. Contributions are accepted under the project's licence, Apache-2.0.
