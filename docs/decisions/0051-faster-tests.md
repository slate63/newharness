# 0051: What was measured to make the tests faster, and what was left alone

Date: 2026-12-24

Seeing whether a change works took too long. Three things were done, cheapest first, and none makes a test check less. This record keeps the measurements, because the next step depends on them.

- **A quick run while writing.** `pnpm test:quick` runs the tests that reach what changed since the last quick run, and those that failed then; `pnpm test:watch` does so on every save. `slow` in `tests/groups.ts` names the files that take over 30 seconds alone (15 of them), which the quick run leaves out unless they were changed themselves. On a Mac with ten processors: nothing changed 0.5 s, a changed test file from a second to 1 min 17 s, a changed file of the core about 4 min, because about 120 test files start all of the core.
- **No waiting on GitHub.** A push to a pull request ends the run it replaces. The sandbox job builds the server image from cached layers: 29 s where it was 5 min. The whole job went from 10 to 14 min down to 9 min 27 s; the rest is the security suite itself, about 7.5 min, whose files run one at a time. The published image is still built from nothing, and so is the tested one on Mondays.
- **The test client waits for word of a change.** It used to ask for the whole conversation every 50 ms while a reply was being made. The whole unit suite went from 8 min 1 s to 7 min 40 s, with 6,520 tests in 357 files and no failure both times.

**What the time is spent on.** In one run of the whole suite the test processes waited on the embedded database for 56% of their time: 4.0 million requests. Five of them are over 60% of that wait: whether a conversation exists (978,000 times), `BEGIN` (77,000 times at 4 ms each), the list of all model connections (528,000), a conversation's head (519,000) and its row (446,000). One change to an item in the side panel asks about ten times whether its conversation exists. These requests are made by the core, not by the tests, and a server on PostgreSQL makes them too.

**What was left alone, and why.**

- **The core.** The owner decided on 2026-12-24 that this work changes tests only. Remembering within one request what was just read, and finding out why `BEGIN` costs 4 ms in the embedded database, is the largest gain still open, for the tests and for a real server.
- **The number of workers.** The same 116 files took 5 min 4 s with five workers, 4 min 17 s with seven and 4 min 16 s with ten. The tests compute; they do not only wait for each other.
- **The hostile-pages files.** 60% of their time is the database requests above. Each page still comes in by every way.
- **Tests that wait out a limit of the product**: ten seconds for a page that keeps its process busy, eight for a search, five for a ranking. They check that limit.
- **The security suite's one file at a time.** Running its files side by side would change how security tests run.

`pnpm test:times <report.json> [<earlier report>]` prints the slowest files of a run and fails when a file has fewer tests than in the earlier report. Times on one machine differ by more than a third with what else it is doing: the first run of this work took 13 min 26 s while other tests ran beside it.
