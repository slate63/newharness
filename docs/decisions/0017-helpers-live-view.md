# 0017: Watching helpers at work

A person can follow the helpers of a `delegate` call while they work: how far each task is, what it does now, and on opening one its brief, its steps, its latest text and its report. There is no new tool, and nothing the model receives is different.

**What is shown lives in memory.** The server keeps one board for each running call. It answers a browser that opens the conversation in the middle, so a reload and a second device are right at once. A call does not outlive the server, so neither does its board. After a restart there is none, and a call that was cut off is shown as "Cut short". The one line, the times and the newest steps of each helper are kept in the detail of the call's result, which the interface reads and the model never sees.

**A helper's conversation stays private to the server.** A browser names a helper by its conversation, call and task, and each request is checked against the signed-in person. It gets a digest made for reading, not the helper's own conversation, so there is nothing to send a message to.

**How much is sent.** A change of state goes to everyone who has the conversation open, at once. What helpers do now is sent at most twice a second, and names only the helpers that changed. The work of one helper goes only to browsers that have it open, about three times a second at most: the newest 40 steps in up to 120 characters for each text, only when they changed, and the last 4,000 characters of what it writes. A report is cut to 20,000 characters, as before. The output of tools is never sent; the summary says what came of it.

**Times are lengths, not moments.** The server says how long something has taken so far and the browser counts on from there, so a wrong clock on a phone does no harm.

**One helper can be stopped alone.** Its task ends as "stopped", what needs its report is "skipped", and the others go on. If it had asked for permission, the request goes away. The assistant reads the same words as when everything is stopped, and carries on with the reports it has. A task that has not started can be stopped too.

**Side by side** is said in words and drawn as bars on one scale of time. The bars are only decoration for those who see them.

**Checked by** `packages/core/src/helpers/board.test.ts`, `packages/core/src/helpers/schedule.test.ts`, `tests/unit/agents/delegate.test.ts`, `tests/unit/agents/helpers-in-parallel.test.ts`, `tests/unit/server/isolation.test.ts`, `apps/web/src/conversation/helper-rows.test.ts` and `tests/e2e/helpers-at-work.spec.ts`.
