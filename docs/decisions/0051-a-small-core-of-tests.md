# 0051: A small core of tests

Date: 2026-12-24

The tests had grown to 485 files. A run on GitHub took about 13 minutes with eleven jobs side by side, and over an hour of machine time. Every change waited for it, and most changes had to change tests too. The owner decided to cut the tests down to a small core and to keep them small.

## What stays

- **Types, lint and the build**, as before.
- **Unit tests** (`pnpm test`, one job): sign-in and its limits, that people stay apart, the server's start, the agent loop, memory that waits for a yes, the file tools, commands that ask, MCP servers, and what may leave to the web. Beside their source files: the protocol, the permission rules, passwords, secrets, a workspace's roots, private addresses, the network helper, the sandbox's arguments, skills, the built-in shell, one model adapter, one document reader, and the rendering of chat text.
- **Browser tests** (`pnpm test:e2e`, one job): `tests/e2e/chat.spec.ts`, which sets up, chats, shows that model output runs nothing, and asks for the password again.
- **Security tests in the image** (`pnpm test:security`): the sixteen files that took under ten seconds each: the sandbox, the network, files, offered folders, closed hosts, what leaves, the built-in MCP server, helpers' limits, web pages, mail, exports and large archives.
- **By hand, unchanged**: `pnpm conformance`, the scripts in `tests/container`, and the proofs in `tests/proofs` and `tests/browser-proofs`.

## What went

443 test files and the helpers only they used, the groups of unit tests with their check in `pnpm lint`, and `pnpm test:quick`. Among them are checks that guarded rules of safety and are not replaced:

- the hostile web pages (`tests/unit/hostile-pages/`, 4 to 5 minutes a file), which record [0027](0027-the-web.md) names as its proof;
- the attacks on the built-in shell from Python and from a program that was taken over (`tests/security/engine-attacks.test.ts`, 130 seconds);
- the built-in git in the image, Python's limits, and the scripts of the shipped skills.

All of it is in the history before this change. `git checkout <commit before this one> -- <path>` brings a file back. Earlier records that say "checked by" a test that is gone describe what was true when they were written.

## The rule from now on

A whole run should take about five minutes. A change to behaviour that a core test covers changes that test. Other changes need no new test, and a new test file is asked for first. "Write the test first" no longer holds. Before a release, the checks named above should be run once from the history, or the release notes should say that they were not.

This replaces the plan to make the tests faster. Its first step (pull request 4) was merged and is taken out again here; pull requests 5 and 6 were closed.
