# Agent work

In agent work the assistant carries out a longer task by itself: it reads files, changes them, runs commands and checks the result. You say what should be done, decide how much it may do without asking, and look at the changes.

It works in a **workspace**, which is a folder on the server. It cannot get at files outside it.

How well this goes depends very much on the model. Small models lose the thread in long tasks, or say that something is done when it is not. Begin with small tasks, and look at the changes before you use them.

## Get a workspace

You need not prepare one. If you choose nothing, a new empty workspace is made when the work starts.

To work on something you have, open **Settings**, **Workspaces**, and press **Add a workspace**:

- **Clone a repository** fetches a git repository from an https address. Its host must be on the administrator's list.
- **Upload** takes a folder, or a `.zip` or `.tar.gz` file. See [Uploading a project](files.md#uploading-a-project).
- **Empty** makes an empty one.

Only you see your workspaces. The exception is a folder of the server's machine that the administrator offers to several people. See [Folders you already have](folders.md).

After cloning or uploading you may be asked **Do you trust what is in this workspace?** Say yes only if you know who wrote it, because the assistant follows the instructions in it as if they were yours. See [Instructions that a workspace brings](files.md#instructions-that-a-workspace-brings).

Two conversations in one workspace see each other's half-made changes. [Work in a copy](copies.md) keeps them apart.

## Start

1. Press **Agent** in the menu at the side.
2. Write what should be done. Say how one can tell that it is finished, for example "The tests pass" or "Every page has a title".
3. Below the message box, choose the **Workspace** and, in a git repository, the **Branch**. Everything that works in this workspace is on the same branch.
4. Choose the **Permissions**.
5. Send it.

The work goes on when you close the page. You can be told when it is finished or needs you. See [Notifications](notices.md).

## How much it may do

You can change **Permissions** in the message box at any time.

| Permissions | Files | Commands |
|---|---|---|
| **Ask** | You approve every change | You approve every command that does more than look |
| **Accept edits** | Change without asking | You approve every command that does more than look |
| **Auto-run** | Change without asking | Run without asking, with the exceptions below |
| **Plan** | Are only read | None. You get a [plan](#plan-first) to approve |

New work begins with **Ask**. **Auto-run** needs your password.

Commands that only look, such as listing a folder or searching in files, run without asking, except in **Plan**.

**Also in Auto-run you are asked before:**

- a command that can destroy data, such as deleting a folder, throwing away changes in git, rewriting its history or publishing a package,
- the deletion of a file that could not be put back. See [When the assistant deletes or moves a file](files.md#when-the-assistant-deletes-or-moves-a-file),
- a command that could send out something of yours, when the conversation holds for example an attached file and commands may reach the network,
- a command that wants to reach a new host.

The app recognises dangerous commands by how they are written. It cannot recognise all of them, because a program or script can do anything inside. What protects everything outside the workspace is the closed place in which commands run. See [Commands](commands.md#where-they-run).

**Tools of MCP servers** have settings of their own, which hold whatever you choose here. In **Plan** they are not used. See [When an allowed tool still asks](services.md#when-an-allowed-tool-still-asks).

## When it asks for permission

The card **The assistant needs your permission** shows the command or the change, and under **Why** the reason the model gave. Read the command itself, not only the reason. **This can destroy data** marks the dangerous ones.

| Your answer | What it means |
|---|---|
| **Allow** or **Allow once** | This one time |
| **Always allow** and the beginning of a command | Commands that begin like this no longer ask in this workspace. Needs your password |
| **Do not allow** | It is not done. The assistant is told so, and told not to try it another way |

Before you refuse, you can write a line under **Tell the assistant why**. "Use the test database instead" helps it more than a bare no.

A card waits until you answer. The work stands still meanwhile, except for helpers that can go on.

### Rules you have saved

**Always allow** makes a rule such as `npm test`. It holds for you, in this one workspace and its copies.

It is not offered for everything: not for dangerous commands, not for several commands joined in one line, and not for programs that can run anything, such as `bash` or `python`.

You find your rules in **Settings**, under **Permissions**. **Remove** beside a rule makes it ask again.

### Hosts on the network

Commands have no network at first. You allow hosts for a workspace on its page, under **Hosts its commands may reach**, or on a card when a command needs one. Both need your password, and only hosts on the administrator's list can be chosen. What you allow holds for the whole workspace from then on.

## Plan first

For anything large, start with **Plan**. The assistant reads and thinks but changes nothing, and replies with a plan. Then the card **Carry out this plan?** appears.

- **To change the plan,** write a message, or [comment on a part of it](comments.md#writing-one-on-a-plan).
- **To go ahead,** choose **Ask**, **Accept edits** or **Auto-run**, and press **Approve plan**. **Auto-run** needs your password here too.

## While it works

**You can write to it.** The assistant reads your message as soon as the step it is on is done. Until then it says **Waiting for the step under way**, and **Take back** withdraws it. Up to 20 messages can wait. If a card is open, answer that first. Waiting messages are lost if the server restarts.

**It keeps a task list.** For work of several steps, a line such as "2 of 5 tasks done" stands above the message box. Press it to see the tasks. The model ticks them off itself, so a tick is what it says and not a proof.

**It asks you something.** Choose one of the answers on the card, or write your own under **Your answer** and press **Send answer**.

**It runs something in the background,** such as a program that serves a page. See [Commands in the background](files.md#commands-in-the-background).

**It stops by itself** in some cases, and says why:

- it left tasks open twice without finishing one,
- its last steps brought nothing new,
- it reached the most steps for one message. That is 200, unless the administrator changed it.

Press **Go on**, or write what it should do differently. If it stopped because nothing moved, a hint from you helps more than **Go on**.

**Stop** ends the work at once. Changes that were made already stay.

By default, three of your open conversations can work at the same time. Others wait. The administrator can change this number.

## Look at the changes

**Changes** opens the list of files that are different since the work began, with every line. You can undo them file by file, or [comment on a line](comments.md#writing-a-comment-on-a-change) and send that back. See [What the assistant changed](files.md#what-the-assistant-changed).

For fresh eyes, write `/review`. See [Reviews](reviews.md). To bring the work to a git host, see [Pull requests](pulls.md).

## Going back

If the work took a wrong turn:

1. Find your message from before that, and press **Go back to before this message** below it.
2. Choose **Files and conversation**, **Files only** or **Conversation only**.
3. Press **Go back**.

When the conversation goes back, the text of your message returns to the message box, so that you can change it and send it again.

**This does not bring back everything:**

- files that git is told to ignore,
- anything in a workspace of more than 2 GB or 200,000 files,
- what happened outside the workspace, such as something that was sent or pushed,
- anything older than 30 days.

In a folder of the server's machine, files are put back one at a time. See [Putting a file back](folders.md#putting-a-file-back).

This is no backup. Keep a copy elsewhere of what you cannot lose.

## Work until something holds: /goal

`/goal` and a condition keeps the assistant working until the condition is met. For example:

```
/goal every file in the folder "reports" has a summary at the top
```

It works in chats and in agent work. In a new one your condition is sent as the first message. Your condition can have up to 20,000 characters and stands above the message box as **Goal:**.

When the assistant wants to finish, the app asks it whether the goal is reached. If not, it goes on.

- `/goal` alone shows the goal. `/goal clear` or **Clear** takes it away.
- **The model judges this itself, and can be wrong.** Choose something it can check with a command, such as "the tests pass", rather than "the text is good".
- After two checks in a row without a step that worked in between, it pauses and says so. In a chat it is ten checks, because there the replies themselves are the work. Write what to do differently, or choose **Go on**.
- In **Plan** the goal is not checked.
- A goal gives no new rights. You are asked for permission as before, so nothing moves while a card waits.

## Several at once: /swarm

`/swarm` and a task tells the assistant to split the task between helpers, and to join what they report. For example:

```
/swarm check every page of the manual for outdated prices
```

It works in chats and in agent work, also as the first message. There can be up to 12 parts. It suits work whose parts do not depend on each other. If a task cannot be split, the assistant should say why.

- **It takes more of the model's time** than doing the work in one go.
- **It is not always faster.** If the model takes one request at a time, the helpers work one after another, and the page says so.
- **In a chat the helpers only look.** They read files of the chat, and the web if it is on. They change nothing and run no commands.
- In **Plan** it is refused.
- One helper can be stopped without the others.

[Helpers](helpers.md) says how to describe helpers of your own for agent work.

## When a conversation gets long

A model can hold only so much text at once. The meter in the message box shows how full it is. Press it to see what takes the room.

When it gets full, earlier messages are replaced by a summary, for the model only. You still see all of them. Details can get lost in this, so repeat what matters, or put it in a file.

- **Compact now** does it at once. `/compact` and a few words, such as `/compact keep the list of open questions`, says what the summary must hold.
- **Auto-compact at** sets how full it may get before, from 30% to 90%. This holds for all your conversations.
- With **Off**, nothing is summarised by itself. When there is no more room, replies stop.

For a new task, a new conversation is often better than a long one.

## What agent work cannot do

- Get at files outside its workspace, or leave the closed place its commands run in. No card allows that.
- Reach a host that the administrator has not listed.
- Use the sign-in you saved for a git host. Pushing is something you do. See [Pull requests](pulls.md).
- Undo what left the workspace.
- Run every program. If the server has no command sandbox, only a small built-in shell is there. See [What the built-in shell can do](commands.md#what-the-built-in-shell-can-do).
- Know that its work is right. Look at it before you rely on it.
