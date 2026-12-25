# Helpers

The assistant can hand parts of a job to helpers. A helper begins with a fresh memory, does its one part, and gives back a report. Five are included:

| Helper | What it does | Where |
|---|---|---|
| `scout` | Finds things out and reads. Changes nothing | Agent work and chats |
| `reviewer` | Looks for mistakes with fresh eyes. Changes nothing | Agent work and chats |
| `builder` | Makes one change | Agent work |
| `checker` | Runs checks and reports what they printed | Agent work |
| `joiner` | Makes the pieces of other helpers fit together | Agent work |

You can also describe helpers of your own, under **Settings**, **Helpers**.

## Write a helper

1. Open **Settings**, **Helpers**, and press **New helper**.
2. Give it a name, such as `release-notes`. Capitals become small letters, and anything but letters and digits becomes a dash. It has at most 40 characters, and the names of the five included ones are taken.
3. Say in one sentence when it should be used.
4. Write its instructions: what to do, and what the report must hold. The helper sees nothing of the conversation.
5. Choose what it may do. **Look only** reads and searches. **Change files** also edits and writes files, but runs no commands. With **Choose tools** you tick each one.
6. Choose a model, an effort and the most steps if the usual ones do not fit, and press **Save**.

If you have projects, **Where it belongs** gives the helper to one of them.

## Use a helper

The assistant sees the names of your helpers and what they are for when agent work begins, and hands on a part when one fits. A helper you add later is used too, when your message fits it.

To choose one yourself, write `/helper:`, its name and the task in agent work, for example `/helper:release-notes for version 2`. Type `/` to see the names. This works for the five included ones as well.

To have a task split up, write `/swarm` and the task. The assistant then hands parts of it to several helpers that work at the same time, up to 12 in one go, and joins their reports. If the task cannot be split, it says why. Where the model connection takes one request at a time, the helpers work one after another, and a line says so. `/swarm` does not work in the mode **Plan**.

A helper never gets more rights than the work it helps.

**In a chat** helpers only look. They read the files of the chat and what you attached, and use the web if it is on there. They run no commands, change no files and reach no MCP servers. Your own helpers and `/helper:` work in agent work only.

## See whether it works

**Would it be chosen?** in the form asks for one sentence, written as you would begin agent work. The model then says which helper it would hand that to: yours, one of the included five, or none. It is asked once, with the instructions, the list of helpers and the tools that agent work begins with. Nothing is started and nothing is kept. If your helper is not chosen, say more clearly when it should be used. The model may choose otherwise the next time, and in real work it can look at files first and hand on a part later.

**Try it** opens new agent work with the helper itself, so you see at once what it does with a task. It sees only what you write there. A helper that is switched off can be tried too, but then it has no notes.

Both work with what is saved. If you changed something, the button says that it saves first.

## The file of a helper

Each helper is one Markdown file. **Edit as text** shows it, and **Add a file** takes one that you have, of at most 32 KB. The settings stand at the top between two lines of `---`, and the instructions below them:

```markdown
---
name: release-notes
description: To write release notes from the commits since a tag
tools: [read, search, find]
---

Read the commits since the last tag. Group them by what changes for a person.
```

| Setting | What it means |
|---|---|
| `name`, `description` | Needed. The description says when to use the helper. |
| `tools` | What it may use. Without this line it gets every tool that a helper can have. |
| `disallowedTools` | Tools it does not get. |
| `model` | `inherit` (the usual), `main`, `utility`, or a connection and a model such as `Office/qwen3`. |
| `effort` | `off`, `low`, `medium` or `high`. |
| `maxTurns` | The most steps, from 1 to 200. Without it, 40. |
| `permissionMode` | `plan`, `ask`, `accept-edits` or `auto-run`. If the work is stricter, the work counts. |
| `skills` | Up to 3 skills it begins with. |
| `mcpServers` | The only MCP servers it may use. |
| `memory` | `true` lets it keep notes. |

The tools are `read`, `search`, `find`, `edit`, `write`, `run`, `activate_skill` and `call_tool`, which is for MCP servers. No other can be given.

The instructions may be up to about 8,000 tokens long, and the notes about 1,000. From about 2,000 tokens on you see a warning, because long instructions leave less room for the work.

Files written for other tools can be added too. Settings that this app does not know change nothing. They stay in the file, and the list shows them as **Not used here**. The form changes only the lines you changed in it, so comments stay as well.

What you changed in the text has to be saved before the form can show it: press **Save and show the form**.

## Helpers in a workspace

Files that end in `.md` directly in the folder `.agents/agents/` of a workspace are helpers as well. They appear once you trust the workspace, and they are switched off, because you did not write them.

Switching one on shows its whole file first. You agree to exactly that text. When the file changes, for example after a pull, the helper is off again and says **Changed: look again**.

Such a helper cannot choose a connection. It takes the model of the work, the main model or the utility model. Only the first 50 files of the folder are read.

A [plugin](plugins.md) can bring helpers as well. They are switched off at first too.

## When two have the same name

The one of a project goes before yours. After yours come those from a workspace, from a plugin, and those offered to everyone. The other says that it is hidden by the one with the same name, and where that one is from. A helper that is switched off hides nobody.

There is room for 50 helpers of your own, and for 50 in each project. A small model chooses worse among more than 8, so switch off those you do not need. One conversation can use 20 at most. **Pin** puts a helper before the others, so that it is among them.

## Offer a helper to others

Once the administrator has switched on [sharing](shares.md), others on the server can add what you wrote.

- **Offer to others**, in the menu of a helper, shows everybody here a copy of it as it is now. Its notes stay with you. What you change later stays with you too, until you choose **Change the offer**.
- **Offered by others** lists what you can add. **Look at it** shows the whole file, and **Add a copy** makes one that is yours. It stays when the offer ends, and never changes by itself.
- When the offer changes, your copy says **A newer version is offered**. **See what differs** shows the changes, and only **Take the newer version** replaces your copy, also what you changed in it. Its notes stay.
- **What you offer** lists yours. It says so when you changed one since you offered it. **Withdraw** ends an offer. Copies that others added stay with them. You can offer up to 100 things, 50 MB together.

A copy cannot name a connection, because others may have a different one of the same name. It takes the model of the work, and you can choose another in the form. What a helper from somebody else reports, and the notes it proposes, are treated like text from outside.

An administrator can offer a helper to everybody, also while sharing is off. It then stands in everyone's list under **Offered to everyone**, switched off. Each person reads it before they switch it on, and when it changes it is off for them until they look again. When the administrator withdraws it, it disappears from everyone's list, with its notes.
