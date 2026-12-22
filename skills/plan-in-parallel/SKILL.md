---
name: plan-in-parallel
description: Splits a large job with several parts among helper agents that start at once. Use when the user wants it done in parallel, or by agents or subagents, or asks for many separate results. Skip trivial requests.
when_to_use: Requests such as do this in parallel, use agents or subagents, use several helpers, split this up, divide everything, handle the parts side by side, build a whole app with its pages, server and docs, migrate an entire codebase, rewrite every module, research and compare many options.
license: Apache-2.0
---

# Plan in parallel

A task starts the moment the reports it needs are in, so aim for a map where most tasks need nothing.

1. Decide if splitting pays. One or two steps, or steps that all change the same file: do the job yourself, without helpers.
2. Look before you split. If you do not know the files or facts, look yourself or send one or two `scout` tasks first. In plan mode, look yourself.
3. Split by result, not by phase: "search page, with its test", never "all code, then all tests". One clear outcome per task, 12 tasks at most.
4. Remove needs. Decide shared names, shapes and formats now and copy them into every brief that uses them. Then both sides can start at once.
5. Give every `builder` its own `files`; no two may share one. A file that several would change goes to one `joiner`. A builder without `files` runs alone.
6. Give every task a `check`. A `checker` runs things, a `reviewer` reads critically. Each needs only the task it judges, not all of them.
7. Write briefs that stand alone. A helper sees nothing of this conversation: give the goal, paths, agreed names and what to report.
8. Show the user the map as a short table (task, helper, needs, files) and say what starts at once. In plan mode, stop here until the user approves and plan mode is off.
9. Call `delegate` once with the whole list, as below.
10. Read each report and check the files yourself; a report can be wrong. For a failed or skipped task, send one small new task that says what went wrong. Do not start over.
11. Tell the user what was done, what failed and what was not checked.

Helpers run side by side only as far as the model program can, so more tasks are not always faster.

No `delegate` tool, as in a chat? Make only the table, and offer to continue as agent work.

## Example: a notes page

`api` and `page` start at once because the shape is agreed. `test-api` waits for `api` only.

```json
{"tasks": [
  {"id": "api", "helper": "builder", "task": "In /workspace/api.js, export listNotes(): it reads /workspace/notes.json and returns [{id, title}] in file order. Report what you exported.", "files": ["api.js"], "check": "listNotes() returns the saved notes"},
  {"id": "page", "helper": "builder", "task": "In /workspace/page.js, export showNotes(notes): it turns [{id, title}] into an HTML list and escapes titles. Report what you exported.", "files": ["page.js"], "check": "a title with < is shown as text"},
  {"id": "test-api", "helper": "checker", "task": "Call listNotes() from /workspace/api.js with node. It must return [{id, title}] in the order of notes.json. Test nothing else; others are still writing. Report the output.", "needs": ["api"], "check": "the output was compared with notes.json"},
  {"id": "join", "helper": "joiner", "task": "In /workspace/index.js, print showNotes(listNotes()), using page.js and api.js beside it. Report what it prints.", "needs": ["api", "page"], "files": ["index.js"], "check": "node index.js prints the list"}
]}
```

For writing or research, read `/skills/plan-in-parallel/examples/research.md`.
