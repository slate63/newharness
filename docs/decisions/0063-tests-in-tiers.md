# 0063: Tests in tiers

Date: 2026-12-25

Every push to a pull request ran every test, and whoever worked on it waited five to six minutes for the answer. The tests are now run in tiers, and only the first two have to be waited for while something is being written.

| Tier | What | When |
|---|---|---|
| On the computer | `pnpm test:fast`: lint, types, and the unit tests that the changes touch, up to the first failure | before each push |
| 1 | Lint, types and the build | every push to a pull request |
| 2 | Unit tests, in two shards | every push to a pull request, after tier 1 |
| 3 | Slow tests in three shards, browser tests, the image and its sandbox | a pull request to main that is no draft, the merge queue, main, tags and every night, after tier 1 |
| Night | Tier 1 to 3 on main, and the tests in quarantine | every night |

**Nothing was dropped.** What ran before a merge still does. A draft runs the first two tiers only. It cannot be merged, and it does not answer the check "All tests", so that check can only come from a run of everything.

**A test is slow by what it touches, not by how long it takes:** a real server, a database, a connection, or files throughout. Such a file has `@module-tag slow` in a comment at its top. `pnpm lint` fails for a test that uses the shared server, core, database or a listening socket and has no such tag.

**Shards are filled by time.** Vitest gives each shard the same number of files, which put most of the time into one of them. `tests/shards.ts` uses the seconds in `tests/times.json` instead. When that list is old, the shards are less even, and nothing else happens.

**A quarantine for tests that fail now and then.** `@module-tag quarantine`, or `{ tags: ["quarantine"] }` for one test, takes it out of the pull requests. It runs every night until it is repaired. None is in it.

**Documents alone run no tests.** These are `docs/`, `CONTRIBUTING.md`, `SECURITY.md`, `THIRD_PARTY_NOTICES.md` and `LICENSE`. `README.md` is not among them, because a test runs its commands, and neither are the skills.

**The image for the tests is built from cached layers on a pull request only.** Main, the merge queue and the nightly run build it anew with the newest system packages, and leave their layers for the pull requests. The published image never uses them. So a fault that comes from a newer system package is seen on main or at night, and no more in the pull request.

What is given up:

- A draft does not show that a slow test fails. Whoever works on what those tests cover runs `pnpm test:slow --changed origin/main`, or marks the pull request as ready.
- `pnpm test:fast` finds the tests by what they import. What they read from the disk is named in `vitest.config.ts`; a change there runs all of them.

