# 0050: A goal for the work, and a wish for helpers

Date: 2026-12-24

Open-weight models stop early and seldom split work by themselves. The app already sends the assistant back to an unfinished list ([0049](0049-finishing-the-list.md)) and lets helpers work side by side ([0012](0012-helpers-in-parallel.md)). But the person could neither say where the work ends nor ask for helpers. Two commands in the message box now do that. At first they were for agent work only. Since 2026-12-25 they work in chats too, see "In chats" below. For agent work there is no new tool, and the beginning of a conversation does not change.

## `/goal`

`/goal` and a condition keeps the work going until the model says that the condition holds. `/goal` alone shows the goal. `/goal clear` and the button "Clear" take it away. While a goal stands, a line above the message box shows it.

- **The model judges, and gives its reason.** When a reply would end the work, the app asks whether the goal holds. The answer must begin with "Goal reached" or "Goal not reached". The person reads it in the conversation. Every question repeats the condition, so a summary cannot lose it.
- **Only "Goal reached" at the start of a reply ends it.** Spaces and the marks `*`, `_`, `#`, `>`, `` ` `` and quotation marks (`"` and `'`) before the words are skipped, and capitals do not matter. No other mark is: a reply that begins with the dash of a list counts as not reached. A reply that also calls a tool is no verdict. Anything else counts as not reached, so a wrong reading costs one more round and no more.
- **It ends by itself.** After two questions in a row without a tool result that worked, or ten in a chat, the work pauses and offers "Go on". The goal stays. The limits on steps and the look every 40 steps stay as they are.
- **The count begins anew** with "Go on", with a message from the person, and with a new goal. A goal that is set on paused work counts as "Go on", or the work would pause again at once.
- **A goal set while the assistant works** waits for the end of the round of tools, like a message. The line shows it at once, and a goal that is taken away is gone from it at once. On work that rests it starts the assistant.
- **The rest comes first.** A wish for helpers and an open list are dealt with before the goal is asked about.
- **Not in plan mode**, where nothing can be done for it yet. The goal stands and is asked about later. It is also asked about when commands are written as plain text, because the answer needs no tool.
- **Only the person sets or clears a goal, from a browser.** A request with an API key is refused, because a goal keeps work going by itself. Text from a file, a page or a tool cannot do it either.
- **The goal is read from the conversation's events** and stored nowhere else. A restart changes nothing, and a fork has the goal and a count of its own.
- **Answering again or editing keeps the goal as it stands now.** With "Regenerate", "Retry" and an edit of an earlier message, a goal that was set later stays, and one that was cleared or reached does not come back. The model is told with a notice after the message. The count begins anew. Switching to another branch shows that branch's goal.
- **A condition has at most 20,000 characters.** At first it was 2,000, which was too short for a goal that lists what must hold. Every check repeats the condition, so a long one fills the context sooner.
- **Not for every conversation.** Archived conversations and a helper that was handed its work by another conversation take no goal. Agent work that was begun with a helper of one's own does.
- **In a new conversation the condition is the first message,** and the goal is set right after it. At first `/goal` was refused there, which only made people type the same thing twice. If a file cannot be sent along, the message waits in the box and the person is told that the goal is not set.

## `/swarm`

`/swarm` and a task is sent as a message, with a notice: split this into tasks that do not change the same files, hand all of them over in one call of `delegate`, then check and join the reports. If it cannot be split, say why and do it yourself.

- **The assistant may look first,** because a split needs a look. If it would end without helpers, it is sent back once. A second time the work ends as it is.
- **It counts as handed on once helpers ran,** whatever became of them. Only a list that was refused does not count.
- **Not sent back when commands are written as plain text,** because the model cannot call `delegate` there, and not once plan mode is on.
- **Nothing else about helpers changes:** one to twelve tasks, the same rights, the same limits, the same live view.
- **It says when helpers cannot work side by side.** Where the connection takes one request at a time, a line under the message says so.
- **Refused** in plan mode, in work that cannot start helpers, and without a task. Then nothing is written to the conversation.
- **It is read on the server,** like `/helper:`, so it works with an API key too. It gives no right that `delegate` does not have.

## In chats

Added on 2026-12-25 at the owner's wish.

- **`/goal` works as in agent work, with ten checks in place of two.** In a chat the replies themselves are the work and seldom use a tool. With two checks the work paused after the second one, however well it went. What is given up: a model that is stuck writes up to ten replies before it pauses, unless the person stops it.
- **Every chat has `delegate` as its ninth tool,** so `/swarm` works there, and the model can start helpers unasked. The other way was to give it to a chat only with its first `/swarm`, which keeps other chats at eight tools. The owner chose every chat.
- **Helpers of a chat only look.** There are two kinds, scout and reviewer, and they have `read` and `find`. They run no commands, change no files and reach no MCP servers. A chat has no workspace whose files could be shared out, and nobody is asked for a consent on their behalf. The chat itself joins the reports. The person's own helpers and `/helper:` stay with agent work.
- **They see the chat's files,** its folder and its attachments, read-only, and the web where it is on in that chat. A file that waits in the message box counts as read by them, so that nothing leaves the chat unasked because of it.
- **A chat that began before this** gets the tool with its first `/swarm`. Its beginning is then built again, as when the web is switched on.

What is given up: a ninth definition takes room in every chat, and a weak model may choose its tools less well. That was not measured.

A skill or a prompt of an MCP server named `goal` or `swarm` goes first.

Turned down:

- **A request of its own that judges.** It would be less biased. But it is not in the model's cache, the person does not see the reason, and its state would have to be kept beside the conversation.
- **Two skills that come with the app.** Then nothing sends the model back, and a weak model stops as before.
- **A command that must succeed,** such as tests that pass. The owner chose the model's judgement.

What is given up:

- The model judges its own work, and can say "Goal reached" when it is not.
- "Regenerate" and "Retry" leave out the notice for helpers, so the model then sees only the message. Skills started by name have the same gap.
- A goal that is set while the work is being stopped starts nothing.
- A goal on the conversation of a job does not go through the job.
- A summary that is written in the middle of a check costs that check. It also costs the one sending back of a swarm, as with the task list.
- A goal that is set while the work rests comes to the model together with its first check.
- A long goal can be read in full only by pointing at it.
- With commands as plain text the wish for helpers is passed on, but cannot be met.
- A `delegate` call that was closed by a restart counts as not handed on, so the model may hand the same files on twice.
- A rewind of the conversation goes back to the goal as it stood at that point. A goal that was taken away or reached later can stand again, and one that was set later is gone. The line above the message box shows which.

**Not tried yet:** how well a real model keeps to the two beginnings. Unit tests, types and lint ran on the developer's machine for the first two steps only: the shapes of the messages, and reading a goal and a swarm from the events. Everything after that, the browser tests among it, ran on GitHub alone.

Checked by `packages/core/src/conversation/goal.test.ts`, `tests/unit/agents/goal.test.ts`, `tests/unit/agents/swarm.test.ts`, `apps/web/src/conversation/goal-command.test.ts`, `apps/web/src/conversation/goal-line.test.tsx`, `tests/e2e/goal.spec.ts` and `tests/e2e/swarm.spec.ts`.
