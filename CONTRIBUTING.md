# Contributing

Read the conventions below first, and the [decision records](docs/decisions/) that touch what you are changing. How the parts fit together is in [Architecture](docs/development/architecture.md), and the other pages for developers are [listed here](docs/README.md#working-on-the-code).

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
| `pnpm build` | Builds the interface and the built-in shell |
| `pnpm typecheck` | Checks types |
| `pnpm lint` | Lints, and checks the import rules between packages |
| `pnpm test:fast` | Lint, types, and the unit tests that your changes touch, up to the first failure. Run it while you work, and push only once it passes |
| `pnpm test` | All unit tests, the slow ones too, on a scripted model |
| `pnpm test:slow` | Only the slow ones: those with a real server, database, connection or many files. `--changed origin/main` leaves out what your changes do not touch |
| `pnpm test:security` | Builds the image and runs the core security tests inside it. Needs Docker, and on an AppArmor host the [AppArmor profile](docs/administration.md#apparmor-ubuntu-debian-and-others) |
| `pnpm test:e2e` | The core browser tests. Run `pnpm build` first, and `pnpm exec playwright install chromium` once. `NH_BROWSER=firefox` or `webkit` picks another browser |
| `pnpm conformance --model <model name> --tier chat` | Tests a real model, named as its model program lists it. `--tier agent` runs the agent tests, `--tier research` three researches on saved pages. It looks for a llama.cpp server at `http://localhost:18080`; `--address` and `--kind` change that |
| `docker build -f apps/server/Dockerfile -t newharness-server .` | Builds the Docker image |
| `docker compose -f apps/server/compose.yaml up -d` | Starts it |

The scripts in `tests/container` check whole milestones against the sample Compose file. Each starts containers under a project name of its own and removes them. The comment at the top of each says how to run it.

GitHub Actions runs types, lint, the build and the unit tests on every push to a pull request. The slow tests, the browser tests and the tests in the image follow once it is no draft, and again on main and every night ([record 0063](docs/decisions/0063-tests-in-tiers.md)). So keep a pull request a draft while you work on it. A failed job lists the tests that failed in its summary, and `gh run view <run>` prints them. The scripts in `tests/container` and `pnpm conformance` are run by hand.

## Conventions

- TypeScript, strict, run directly by Node. No default exports, except where a tool requires one.
- A message that crosses a process or network boundary is defined once, in `packages/protocol`, and checked on receipt.
- The tests are a small core, kept small on purpose ([record 0051](docs/decisions/0051-a-small-core-of-tests.md)). Do not add a test file without asking. Tests of the agent loop use the scripted fake model, so they give the same result every time.
- Only `packages/nethelper` opens or accepts network connections. `pnpm lint` checks this.
- Every request is checked against the signed-in person.
- Text that people see is plain English, in sentence case. An error says what happened and what to do. Interface text goes in `apps/web/src/strings/en/`, one file for each part of the interface; `apps/web/src/strings.ts` joins them.
- A new screen has a style file of its own in `apps/web/src/styles/`, imported by the component that draws it, not by `main.tsx`.
- A new dependency needs an entry in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Ask first if it uses the network or has a copyleft licence.
- Never add telemetry, open registration or third-party sign-in, and never run model-written commands outside the sandbox.
- Never commit secrets, model files or anyone's data.

## Where a test goes

The tests are a small core: what guards a rule of safety, and one check that each part still works. A whole run on GitHub should take about five minutes. A change to behaviour that a core test covers changes that test. Other changes need no new test; ask before you add a test file.

1. It tests the functions of one source file: beside that file, as `<name>.test.ts`.
2. It needs a running server, or several parts together: `tests/unit/<subject>/`.
3. It needs a browser: `tests/e2e/`.
4. It needs the real image and its sandbox: `tests/security/`.

A test file that uses a real server, database, connection or many files begins with a comment that holds `@module-tag slow`; `pnpm lint` asks for it. A test that fails now and then for no reason in the code gets `{ tags: ["quarantine"] }`, and an issue. It then runs every night only.

What tests share is in `tests/fixtures/`. How the parts work, and how to read a failure, is in [Testing](docs/development/testing.md).

## Decision records

When a change alters how the product is meant to work, or settles an open question, add a short record to `docs/decisions/` with the next number. Say what was decided, why, and what was measured. The existing records show the form.

## Pull requests

Before each push, run:

```bash
pnpm test:fast
```

Say what changed, why, and what you ran to check it, including anything that failed or that you could not test. Contributions are accepted under the project's licence, Apache-2.0.
