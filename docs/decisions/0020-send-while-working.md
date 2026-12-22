# 0020: A message can be sent to work that is under way

The owner asked that sending also works for tasks that are already running.

- **When it is read.** The message waits for the step under way and becomes part of the history before the next one. A round of tool calls is always finished first, because nothing may stand between a call and its result. If it arrives during the last reply, the work goes on instead of ending.
- **It is in sight while it waits,** and can be taken back until it is read. With an open question or permission card it waits for that answer.
- **A stop or a failure does not lose it.** It then stands in the history unanswered, and can be answered from there. Messages that wait are held in memory only, so a server that is killed loses them; one that is stopped in the usual way writes them down.
- **Jobs take messages too.** A job keeps to its limit of steps and time. For other work the count of steps begins anew, as after any message.
- **What still waits for the end:** editing an earlier message, answering again, commands such as `/compact`, and a message during a compaction the person asked for.
- **At most 20 messages** wait at once.

Code: `addToRun` and `#takeIn` in `packages/core/src/conversation/engine.ts`. Checked by `tests/unit/send-while-working.test.ts` and `tests/e2e/send-while-working.spec.ts`.
