# Testing

[CONTRIBUTING.md](../../CONTRIBUTING.md) has the commands, and says where a new test goes and that you ask before adding a test file. This page explains what runs when and how the parts work. The reasons are in [record 0051](../decisions/0051-a-small-core-of-tests.md) and [record 0063](../decisions/0063-tests-in-tiers.md).

There are few tests on purpose. They guard the rules of safety, and check once that each part works.

## What runs when

| When | What | Where |
|---|---|---|
| While you work | `pnpm test:fast`: lint, types, and the quick unit tests that your changes touch. It stops at the first failure | Your computer |
| Each push to a draft pull request | Lint, types and build. Then all quick unit tests, in 2 parts | GitHub |
| A pull request that is ready, the merge queue, `main`, a tag, each night | All of that, the slow tests in 3 parts, the browser tests, and the image with the sandbox | GitHub |
| Each night | Also the tests in quarantine | GitHub |

A pull request that changes only documents runs no tests. Documents are what is in `docs/`, the licence, and `CONTRIBUTING.md`, `SECURITY.md` and `THIRD_PARTY_NOTICES.md`. The README files beside the code are not on that list.

A new push stops the run of the one before. The last job is named **Quick tests** on a draft and **All tests** otherwise. **All tests** is the one that a merge needs.

## The kinds of tests

| Kind | Where | Tool |
|---|---|---|
| Unit tests | Beside the file as `<name>.test.ts`, or in `tests/unit/<subject>/` | Vitest |
| Browser tests | `tests/e2e/` | Playwright |
| Sandbox tests | `tests/security/` | Vitest in a Linux container |
| Conformance of a model | `tests/conformance/` | Its own program, by hand |
| Whole server in containers | `tests/container/` | Scripts, by hand |
| Proofs about browsers | `tests/browser-proofs/` | Playwright |

## Tags

A test is slow by what it touches, not by how long it takes. A file that uses a real server, database, connection or many files has this at its top:

```ts
/**
 * A real server or core with its database.
 * @module-tag slow
 */
```

`pnpm lint` fails when a file uses the server, the harness or the database without the tag. Without this rule `pnpm test:fast` would grow slow again.

A test that sometimes fails for no reason gets the tag `quarantine`, on the file or on one test. It then runs only at night and blocks nobody. That is a place to wait for a repair, not to stay.

## Parts of equal length

GitHub runs the unit tests in parts, called shards. `tests/shards.ts` divides them by the times in `tests/times.json`: the longest file goes first, each to the part that has the least to do. A new file needs no entry. A slow one without an entry counts as the average.

If the parts drift apart, write the times anew. Run the tests with `--reporter=json --outputFile.json=report.json` to get a report, then:

```bash
node scripts/test-report.ts times <report>...
```

It prints the new content of `tests/times.json`. `node scripts/test-report.ts slowest <report>...` shows which files take longest.

## The scripted model

The automatic tests ask no real model, so each run is the same. `FakeModel` in `tests/fixtures/fake-model.ts` speaks the same HTTP as a model program. A test gives it a script: a function that gets the request and its number, and returns the reply.

```ts
const h = await createHarness((_request, i) => (i === 0 ? { calls: [{ name: "lookup", args: { n: 1 } }] } : { text: "Done." }), withLookup);
const { id } = h.create();
await h.say(id, "Look it up");
expect(h.model.requests).toHaveLength(2);
```

A reply can hold `text`, `reasoning`, `calls`, an `error`, a delay, or break off in the middle. What the loop sent is in `requests`. That is how a test shows, for example, that earlier messages were never changed.

## The two fixtures you need most

- **`createHarness`** in `tests/fixtures/harness.ts` puts the parts of the core together without a server, with a database in memory. Use it for the agent loop and the tools.
- **`startTestServer`** in `tests/fixtures/server.ts` starts a real network helper, the core and an embedded database. Use it for anything about requests, sign-in or people being kept apart. `server.administrator()` gives a signed-in client, and `stop()` ends it.

Others in that folder stand in for the web, a git host, a mail server and MCP servers.

## The isolation test

`tests/unit/server/isolation.test.ts` makes things as one person and then calls every method of the protocol as another. Its list must name every method. See [Adding a method](protocol.md#adding-a-method-step-by-step).

## The sandbox tests

```bash
pnpm test:security
```

This builds the image and a test image, and runs the tests in a container with the same restrictions as the sample Compose file: no capabilities, the seccomp profile, and the AppArmor profile where Docker has AppArmor. It needs Docker. The files run one after the other, because some of them measure the machine.

On GitHub the same job then follows the README in `tests/container/readme-commands.sh`: it runs the commands a new user would run, and checks that they work. So a change to those commands in the README is tested as well.

## The browser tests

`pnpm test:e2e` starts test servers and a real browser. `NH_BROWSER=firefox` or `NH_BROWSER=webkit` takes another browser than Chromium. When a test fails, its screenshots are in `test-results/e2e`.

## Conformance of a model

This is for people who want to know whether a model is good enough, and for changes to a model adapter. It asks a real model program and is never run by GitHub.

```bash
pnpm conformance --model my-model --address http://192.168.1.20:8080 --tier chat
```

| Option | Meaning | Without it |
|---|---|---|
| `--address` | The model program | `http://localhost:18080` |
| `--kind` | `llamacpp`, `ollama`, `lmstudio`, `vllm`, `openai` or `anthropic` | `llamacpp` |
| `--model` | The model's name | The first that the program lists |
| `--tier` | `chat`, `agent` or `research` | `chat` |
| `--only` | One part of the agent tier, such as `edits` | All parts |

Each line of the result has a number to reach. For the chat tier these are, among others, 20 of 20 single tool calls, 18 of 20 uses of a tool's result, and no reasoning in the visible text. The program ends with an error when a line is below its number.

## The container scripts

The scripts in `tests/container/` try a whole server in Docker. Each has its own Compose project, so it does not touch another one. They are run by hand, when a part they cover is changed. For example:

| Script | What it tries |
|---|---|
| `milestone-1.ts` to `milestone-8.ts` | What the first version was built to do, step by step. Some need the address of a real model |
| `database.ts` | A PostgreSQL server of one's own, and moving to it |
| `storage.ts` | Data folders on network storage |
| `offered-folders.ts` | Folders that an administrator offers |
| `backends.ts` | Real model programs |

The comment at the top of each file says what it needs. `readme-commands.sh` changes settings of the machine, so do not run it on your own computer.

## Reading a failure

```bash
gh run view <run>
```

This prints the failed tests and nothing else, because each job writes them as notes. The same list is on the page of the run, under its summary. The runs keep no files. For the screenshots of a failed browser test, run that test on your computer.

1. Look at the first failure. Later ones are often a result of it.
2. Run that one file on your computer: `pnpm vitest run <file>`.
3. If it is in `tests/security/`, it needs Linux. Use `pnpm test:security`.
4. If it passes for you, look for something that depends on time or order. Wait for a state, not for a number of milliseconds.

Never weaken a test of `tests/security/` or of conformance to make it pass.
