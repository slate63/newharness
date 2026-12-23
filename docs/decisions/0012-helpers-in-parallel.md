# 0012: Helpers that work side by side

The spec has `delegate` run one subtask in a fresh context, so helpers worked one after another. The owner approved on 2026-12-21 that work is split into a map of small tasks, and that the server starts each one the moment nothing blocks it. There is still one tool: agent work keeps its thirteen.

**What changed.** `delegate` takes a list of 1 to 12 tasks, each with an id, a kind of helper, the ids it needs, the files it may change and how to tell that it is done. The form with one `task` still works, as one builder. A list that cannot work (unknown or repeated ids, circles, too many tasks, files outside the workspace) is refused before anything starts, with everything to put right in one message.

**Order.** There are no phases. A task starts when the reports it needs are there, a place is free, and no helper at work could change the same files. The files are compared by the server, whether or not the list says that one task needs the other. A builder that names no files, and every joiner, run with no other writer. How many work at once comes from the engine's hook `helpersAtOnce`, which gives the number set on the model connection (record 0016), 1 unless a person changed it. The order was tested with 1, 2 and 4.

**Waiting.** The parent does not hold the model while its helpers work, so they cannot block each other. A helper that waits for the person gives up its place, but not its files, and gets a place back before new work starts. Requests appear in the parent conversation with the helper's id and kind.

**Failing and stopping.** A task that fails takes only those that need it with it. Stopping the parent or its job stops every helper; the result still holds the reports that were finished. If the server crashes, the next start removes what helpers left and closes the open call with the words that it may have been done in part.

**Rights.** A helper gets the parent's mode, rules and incognito setting, and follows a change of mode while it works. It cannot hand on work or ask questions. In plan mode nothing is handed on.

**Limits.** The turns of a job's helpers count towards the job's own limit, and its time limit stops them with it. In other conversations each helper has the usual turn limit, as before. The snapshot taken at the user's message comes before the whole call; helpers take none, so the changes panel and rewind cover all of them.

**What is given up.** Two tasks whose patterns might overlap wait for each other even when they would not have touched the same file. A crash loses the reports of helpers that had finished in that call.

**Checked by** `packages/core/src/helpers/*.test.ts`, `tests/unit/agents/delegate.test.ts`, `tests/unit/agents/helpers-in-parallel.test.ts`, `tests/e2e/helpers-at-work.spec.ts` and, for snapshots, `tests/container/milestone-6.ts`.
