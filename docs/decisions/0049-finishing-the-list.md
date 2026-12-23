# 0049: The assistant finishes its own task list

Date: 2026-12-23

In agent work the model writes a list of tasks, which the person sees. A run used to end with the first reply that called no tool, also when half of the list was open. Open-weight models often stop like that, with "I will now do part 2" or "Shall I continue?". The instruction to keep going was not enough.

- **A list with open tasks sends the model back.** The app adds a notice, and the model goes on. The notice says how many tasks are left. It does not repeat their words, because those can come from a file or a page, and a notice speaks for the app.
- **It ends by itself.** When the model was sent back twice and has finished no task since, the work pauses, says how many tasks are left, and offers "Go on". The limits on steps and the look every 40 steps stay as they are.
- **Only the list of the work under way counts.** A question asked later is answered without returning to an old list. A message that comes in while the assistant works belongs to the same work.
- **Not in plan mode**, where the list is the result, **and not when commands are written as plain text**, because the model cannot change the list there. Helpers have no list.
- **The instructions ask for the whole list first.** For work of three steps or more the model writes all tasks down, does one after the other and does not ask whether to go on. Conversations that have begun keep the instructions they began with, but are sent back to their lists too.

Turned down: guessing from the words of a reply whether the model meant to go on. That would depend on the language and the model. A model that never writes a list is therefore not sent back.

**Not tried yet:** how much this helps with a real model.

Checked by `tests/unit/agents/finish-the-list.test.ts`.
