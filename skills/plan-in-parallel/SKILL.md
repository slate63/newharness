---
name: plan-in-parallel
description: Shares a big job out among agents that run in parallel. Use when the user asks for parallel work, agents or subagents, or for something big made of separate pieces. Not for quick tasks.
when_to_use: Do it in parallel, parallelize or parallelise it, do these at the same moment, simultaneously, concurrently or side by side. Use several subagents, split it up, divide it. Build a complete app or a full website. Refactor, convert, migrate or rewrite all, every or each of them, the whole or entire codebase. Research and compare many options.
license: Apache-2.0
---

# Plan in parallel

1. One or two steps, or all in the same file? Do it yourself, without helpers.
2. If you do not know the files or facts, look first or send one or two `scout` tasks. In plan mode, look yourself.
3. Split by result, not by phase: "search page with its test", not "all code, then all tests". One outcome per task, 12 at most.
4. Remove needs: agree names, shapes and formats now and copy them into every brief that uses them, so most tasks start at once.
5. Give each `builder` its own `files`; without them it runs alone. A file several would change goes to one `joiner`.
6. Give each task a `check`. A `checker` (runs things) or `reviewer` (reads) needs only the task it judges.
7. A helper sees only its brief: give the goal, full paths, agreed names and what to report.
8. Show the user a table (task, helper, needs, files) and what starts at once. In plan mode, stop here until the user approves.
9. Call `delegate` once with the whole list, with full briefs:

```json
{"tasks": [
  {"id": "api", "helper": "builder", "task": "In /workspace/api.js, ...", "files": ["api.js"], "check": "it returns the notes"},
  {"id": "test-api", "helper": "checker", "task": "Run /workspace/api.js ...", "needs": ["api"]}
]}
```

10. Check the files yourself; reports can be wrong. Repair with a short new list: the failed task and every task that used its result. `needs` can name only tasks in the same list, so copy facts from earlier reports into the briefs.
11. Tell the user what was done, what failed and what was not checked.

More tasks are not always faster: helpers run side by side only as far as the model program can.

No `delegate`, as in a chat? Make only the table, and offer to continue as agent work.

Whole examples in `/skills/plan-in-parallel/examples/`: `code.md`, and `research.md` for writing or research.
