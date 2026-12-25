# 0044: Skills that a helper does

Date: 2026-12-22

Skills written for other tools can say `context: fork`: run this apart from the conversation. The app read the line and did nothing with it. In agent work such a skill is now done by a helper.

- **The helper sees no history.** It gets the skill's instructions with the arguments filled in, and the person's last message. The skill's files are put into the helper's own `/skills`, and its commands for loading run there, after the same consent as before. All of that goes when the helper ends, and the conversation keeps only the report.
- **It is the same helper as any other.** It is run by `helpers/run-one.ts`, as those of `delegate` are, with the rights, rules and limits of the work that asked. There is no new tool: the call is still `activate_skill`.
- **`agent`, `model` and `effort` count for these skills only.** `explore` and `plan`, names that other tools use, give a scout. A name nobody knows gives a builder, because a skill must not fail over a word written for another tool. A model that is missing, switched off or not the person's to use is replaced by that of the work, and the report begins by saying so.
- **The report counts as text from outside, whoever made the skill,** because the helper read things of its own. A skill that did not come with the app also marks the helper's own conversation, since its instructions are somebody else's.
- **The skill does not count as active.** The conversation never had its instructions, so there is nothing to follow further, to carry across a summary or to close.
- **`/name` needs no choice by the model.** The person's message carries the call, and the server makes it before the model is asked. A skill that only a person may start works that way, and a call of it by the model is answered as if there were no such skill.
- **Where no helper can be used it runs in the conversation,** with a line before the instructions that says so: in a chat, in plan mode and in a helper.
- **Files attached to the message are named to the helper and not given to it.** A helper has no attachments of its own.

**A fork leaves such a call to the original.** A message can be copied while the call it asks for is still open. If the copy kept the call, its first message would make it again, and two helpers would do the same work on the same files at the same time. So the copy keeps the message and loses the call, as it loses any round of tools that has not ended. A call that has ended comes along with its report, and "Answer again" makes it again there.

**Steps a helper reports are those of its model.** A call that was started for it is not counted.

**What is given up.** The person sees that the skill is at work, but not the helper's single steps, as they do for `delegate`.

Checked by `tests/unit/agents/skill-apart.test.ts`, `tests/unit/agents/run-one.test.ts` and `packages/core/src/skills/skills.test.ts`.

## Helpers that people describe

A person can keep helpers of their own, each one file with its instructions. They belong to the person or to one of their projects. Files directly in `.agents/agents/` of a workspace are helpers too.

- **A helper in a workspace is a stranger's.** It is not read before the workspace is trusted, and then it is off. Switching it on is an agreement to exactly this file, kept with its hash. When one byte differs it is off until the person looks again. The hash that comes with the text is the one to send back, so nobody agrees to a file that changed while they read.
- **Files are compared by their bytes, and one that is not plain text is refused,** so that two files never look the same. A file with characters nobody sees gets a warning. Links are not followed.
- **One name, one helper.** A project's goes before the person's, that before a workspace's, then those of plugins and of the administrator. One that is switched off hides nobody. Of two files in one folder with the same name the first counts, and it is off if it is not the one that was agreed to.
- **What the person set stands apart from the file.** For a helper that lies elsewhere the server keeps only the switch, the pin and the notes. They go when the workspace or project is deleted, and the agreements with them.
- **There are limits:** 50 helpers in each place, and 20 at work in one conversation, pinned ones first.

Checked by `tests/unit/agents/own-helpers.test.ts`.

## Helpers that are not one of the five

Added 2026-12-23. A helper can have instructions, tools, a model and limits of its own. How it is kept and chosen is built separately; these are the rules for one that runs.

- **It never has more rights than the work.** Its mode is the stricter of its own and that of the work, worked out again when the work changes its mode. It gets no tool that a builder does not have, whatever its description names, and it never gets `delegate` or `ask_user`.
- **It runs by a copy.** Its conversation holds what it was when it started, so an edit or a deletion does not reach it.
- **What it names and cannot have does not stop it.** A model that is not available is replaced by that of the work. A skill that is missing or too long, and an MCP server that is not ready, are left out. Its report begins by saying so. Its skills may take 5,000 tokens together.
- **Naming MCP servers is a limit.** Others are not in its instructions, cannot be found or called, and are answered as if they were not there. That holds for the app's own MCP server and for links that another server gave the conversation.
- **Instructions from a workspace, a plugin, an offer or the administrator are a stranger's text.** They mark the helper's conversation from its first step, and cannot pass for the app's own notices.
- **It has a number of steps of its own,** besides the limit of the work.
- **Places are counted for each host.** A helper whose model runs on another computer works beside those on the main one, as many on each as "Requests at once" of its connection. In all, at most four of one conversation work at a time, or as many as the work's own connection takes when that is more.

Checked by `tests/unit/agents/skill-apart.test.ts`, `tests/unit/agents/own-helper.test.ts`, `packages/core/src/helpers/*.test.ts`, `tests/unit/agents/run-one.test.ts` and `packages/core/src/skills/skills.test.ts`.

## Notes of a helper

Added 2026-12-23. A helper whose file says `memory` can propose notes for its own next runs, with the tool `note`.

- **A note always waits for the person,** also when they let the assistant keep memories by itself. A memory is one fact among many, but a note is part of the helper's instructions in every later run, so a hostile page could steer all of them with one.
- **At most two in one run, of 500 characters each,** and nothing that looks like a password or key. The card stands in the conversation the helper works for, because the helper's own is deleted.
- **Notes stand with the helper, not among the memories.** They take at most 1,000 tokens. When they are full the proposal goes on waiting until the person shortens them. They are not part of the helper's file, and go when the helper does, with the proposals.
- **A note keeps the mark of what was read before it.** When the helper had read text from outside, every later run counts as holding such text from its first step. When it had read the web, MCP servers ask again in the run and in the work it helps. The person's consent to the words does not take the mark away, and neither does changing them. Emptying the notes does. Memories do not carry such a mark; notes do because they are given as instructions.
- **"Use memory" counts for notes too.** Where it is off, and in incognito conversations, a helper is given no notes and cannot propose any.

Checked by `tests/unit/agents/helper-notes.test.ts`.

## How the assistant knows them

Added 2026-12-23.

- **They are named where work is handed on.** The definition of `delegate` lists their names beside the five kinds, and a part "Helpers" of the instructions says in one line each what they are for. Only agent work has it, and only when there are any. Nothing changes for somebody without helpers.
- **The list is a snapshot, like that of the skills.** It is built with the beginning of a conversation and stays as it is, to the byte, until the beginning is built anew for another reason, such as a summary. A new helper alone never does that.
- **What counts is what holds now.** Each call looks the name up again. One that was switched off, deleted, or whose file changed since the person agreed to it is not started, although an older conversation still lists it. One that came later works.
- **Any name can be written in a call.** The tool itself answers a name nobody has, with the three nearest. A wrong name says nothing about whether the model can make calls, so it does not count as a broken one.
- **They take room from the skills, not from the person.** Lines and names have at most 600 tokens together, out of the 1,500 of the skill list. The definition of `delegate` stays within its 360 tokens, which is enough for about ten names of 12 letters. To make that room it does not state how long a text may be, but the limit counts as before. Pinned ones come first, then those whose words are nearest to the first message.
- **For the others there is a hint.** When a message fits a helper that the conversation was not told of, a notice names it, two at most.
- **`/helper:` and a name needs no choice by the model.** The server makes the call before the model is asked. What cannot start is refused before the message is written down, with the reason. In a chat there are no helpers.
- **An MCP server cannot be named `helper` any more.** One that has the name keeps it, and its prompts go first.
- **Agent work can be begun with a helper itself,** also from a text that is not kept yet, to try it. Such a conversation has the helper's instructions and tools. Its mode never goes above what the file allows, also when the person changes it, and a fork of it stays that helper.

Checked by `tests/unit/agents/choosing-helpers.test.ts`, `tests/unit/chats/prompt-budget.test.ts` and `tests/e2e/helper-command.spec.ts`.

## Whether one would be chosen

Added 2026-12-23. A helper is chosen by one sentence about it, and nobody can tell from reading that sentence whether a small model will. So the form can ask.

- **One request, the same as real work would send.** It is built by the same code from the same instructions, list, tools and hints, for a conversation that is never written down. A test compares the two to the byte. An imitation with a shorter prompt would be faster and would answer another question.
- **No call that comes back is run,** also not a harmless one. When the model wants to read a file first, the answer is that it chose no helper.
- **A call with a mistake in it counts as a choice,** because in real work the model is told of the mistake and corrects it. A name that no helper has does not count. When several are named, the person's own is given before the five.
- **Only what is saved can be asked about,** because the list is the real one. The button says when it saves first.
- **"Try it" is for the other question,** what the helper does once it is chosen. It opens agent work with the helper itself, with the model and effort its file names. One that is switched off is tried by its text, and has no notes there.

`pnpm conformance --tier agent --only helpers` measures the choice on a real model: eight helpers, twelve requests that fit one and eight that fit none. It passes with 16 of 20 right and at most one helper started where another or none belonged. It has not been run on a real model yet.

Checked by `tests/unit/agents/try-choice.test.ts` and `tests/e2e/helpers-of-ones-own.spec.ts`.

## Offering them to others

Added 2026-12-24. A person can offer a helper or a skill to the others on the server.

- **An offer is a copy in the server's own tables.** Nobody's request opens the tables or the folder of somebody else. It holds the file of the helper, or the files of the skill, and never the notes.
- **What is added is a copy again.** It stays when the offer ends or its owner is deleted, and changes only when the person takes the newer version after seeing what differs. A request to add names the hash of what was shown, so an offer that changed in between is refused and shown again.
- **It rests on the switch for sharing.** While that is off, members offer and find nothing. What an administrator offers to everybody is there all the same. It counts as offered to everybody only as long as its owner is an administrator.
- **A helper for everybody is listed without being added,** switched off, and is agreed to by its content like one from a workspace. A skill for everybody has to be added, because a skill has no such agreement: its files would change under the person's feet.
- **A copy of a helper cannot choose a connection.** Two people can have a connection of the same name that leads to different companies. The line becomes `inherit`, and the rest of the file stays as it was written.
- **A copy of a helper goes on being a stranger's text,** also after the person changed it. It marks the helper's conversation from its first step.
- **Only a person in a browser offers and withdraws,** as with shares. Adding a skill needs the password, because it can bring scripts.
- **Another skill or helper of the same name is never replaced** by adding an offer.

One person offers at most 100 things, 50 MB together, and 5 MB for one skill.
