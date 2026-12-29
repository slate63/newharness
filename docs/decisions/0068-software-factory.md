# 0068: A bug report becomes a checked repair

Date: 2026-12-28

The app could start work, keep it in a copy and review it. But "done" meant that the model said so. The factory takes a bug report about a cloned repository and ends with a repair that programs have checked, committed in a copy of its own. A workspace gets a **line** with its checks and test commands. Each bug is a **work order** on it.

**The server leads, and programs judge.** The steps are fixed in code. The model writes a brief, and the person approves exactly that text. The model then writes one test that shows the bug, and then the repair. After each of these the server runs the person's checks and all tests, and reads the test report. What the model says counts for nothing, with two exceptions: it can say that a report is no bug or too large, and it can ask the person for a locked file. An order that cannot go on stops with a reason. It has two tries for the test and three for the repair. Turned down: a skill with a goal and hooks, because there the model decides what comes next and when it is done.

**What this departs from.** Record [0050](0050-goal-and-swarm.md) turned down a command that must succeed as the end of a goal, and chose the model's judgement. That stays so for goals. In the factory alone commands decide. Record [0046](0046-copies-of-a-workspace.md) says that only a person asks for a copy. Here each order gets one by itself, and further ones for the clean check. Two places for copies have to be free before an order begins.

**A job can belong to a feature.** Each step of the model is a job with a conversation of its own. The factory hears when it ends, and the person gets no notification of the job. After a restart the same job goes on. What comes next is decided from the tables, and never from the message that a job ended, so nothing is lost when the server stops between two steps.

**The model works alone.** The brief is written in plan mode in the line's own workspace: the model reads and searches files there, and runs no command, changes no file and uses no MCP server. For the test and the repair it works in the order's copy, where its commands run without a question. In no step does a command reach a host, and what would ask somebody is answered with no. The checks have no network either.

**What changed is read from saved states of the files, not from git.** The model can commit, and it can set marks that make git pass over a file. The saved states compare contents. They follow git's own rules for ignored files and no other list.

**What judges the work is locked.** Tests, their helpers, package files, the configuration of tools and instructions stay as they were, and the new test too once it has shown the bug. The person can release one file at a time, for this order only. A repair that changes only the test is none.

**The clean check uses three fresh copies, one after the other.** In the first the new test runs alone, without the repair, and must fail again. Otherwise something that git ignores showed the bug, such as a changed package, and not the code. In the second the repair is added and everything runs. Afterwards only the files of the repair may differ from the base. The commit is made in the third, in which nothing ever ran: code that runs in a repository can change what git says and commits there. That copy becomes the order's. The one the model worked in is deleted, unless somebody else changed files in it. Then it stays.

**Nothing is pushed.** The factory pushes nothing and opens no pull request. It does fetch by itself, with the saved sign-in: once a line is on, the server gets the newest commits of the host before an order begins, and again every few minutes while an approved order waits, because it can compare the packages only after that. A model on another machine receives the report and the code, as in all other work. An API key can read lines and orders and make an order. Everything else needs the person in a browser.

## What is given up

- **A false test report is possible.** Tests load the code of the model, and a test process can write its own report. Such code could say that everything passed. The locked files, the exit code and the clean check make that hard, not impossible. So read the change before you use it.
- **Some mistakes look like a shown bug.** A hook that fails in Vitest's `beforeEach` or `afterEach`, or a `describe` of Node whose body throws, is reported like a failed test. The bug can then count as shown although the test never reached it. Read the new test as well.
- **Ignored files are not compared.** If tests change a folder such as `node_modules` in the clean copy while they run, nobody notices. Only that one run could be misled, because the commit is made elsewhere and holds no ignored file.
- **A file that git tracks and ignores at once is not seen as changed.** A repair of such a file does not pass, at the latest in the clean check, and the order stops in the end. It is also missing when the server looks for package files and tests: a change of such a package file does not make orders wait, and such a test file is not found when the checks are tried. Take the file out of the ignore rules first.
- **Copies hold keys too.** A copy has what git ignores, such as `.env`, and the commands of the model can read it. The page of the line names files that may hold a key. It does not search installed packages, so a key kept there is not named.
- **Packages are the person's part.** An order that needs a new package cannot install it. When the package files on the host change, except those that git also ignores, orders wait until the packages were installed and the checks tried again.
- **A try of the checks cannot be stopped.** It runs until its commands end or their time is up, and the workspace is busy until then.
- **One order at a time.** For each person one order is built at a time, over all their lines, and a line has one brief written at a time. At most ten briefs wait, and three orders of a line can hold a copy. A stopped order holds its copy until it is turned down. So a long order holds up the others.
- **Not on other computers.** A line needs the command sandbox of the server itself. A [runner](../guide/computers.md) keeps installed packages for each workspace, and a new copy there would have none.

**Checked by** `tests/unit/factory/`, `tests/unit/server/isolation.test.ts`, and in the server image with real git and the sandbox `tests/security/factory.test.ts`. That one takes a report the whole way with a scripted model, through a restart in the middle of the repair. The whole way with a real model has not been measured yet.
