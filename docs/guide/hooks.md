# At fixed points

Some things should always happen, whatever the model decides: a reminder before the work ends, a file that is never touched, a check of what changed. Set them under **Settings**, **At fixed points**.

## Make one

1. Press **New** and give it a name.
2. Choose **When** it happens.
3. Choose **What** happens. The choices depend on the point.
4. Under **Where**, choose agent work, chats or both. At first it is agent work only.
5. Before or after a tool, tick the **Tools** it is for. With none ticked it holds for every tool. **Only for** narrows it further: a path such as `**/.env*`, the name of an MCP tool such as `mail.*`, or for a command a text in it. Empty means always.
6. Press **Save**, or **Save and try it** to see at once what it does. A command is tried in a workspace you trust. A check by a helper cannot be tried here.

It holds from the next point on, also in work that is already going on. If you have projects, **Where it belongs** gives it to one of them.

| When | What can happen |
|---|---|
| At the start | A reminder, a command, a message to an address |
| With each message | The same |
| Before a tool | A refusal, a command, a message to an address |
| After a tool | A reminder, a command, a message to an address |
| At the end of the work | A reminder, a check by a helper, a command, a message to an address |
| When it needs you | A message to an address |

There is room for 10 at each point.

## Remind the assistant

The assistant gets your text. At the end of the work it goes on once more with it for each of your messages, for example "Did you update the changelog?".

## Refuse

Tick the tools and write under **Only for** what it holds for. `**/.env*` is every file whose name begins with `.env`, in any folder. Capitals do not matter, and moving a file onto such a name is refused too. The assistant hears your reason, and you are not asked.

For files this is a lock. For commands it is only a reminder, because a command can be written in many ways.

## Have the work checked

When files changed in agent work, a helper looks at them before the work ends. If it finds something, the assistant gets the report and goes on. **Most rounds** says how often this may happen for each message: 3 times, unless you choose fewer. Then the work ends and you see the last report. This works in agent work only. A check that passed is one line in the conversation.

## Run a command

A command runs in the workspace like the assistant's own commands, but it never reaches the network. It works in agent work only, and not in the mode **Plan**. The server needs a [place where commands run](commands.md#where-they-run) for it. What happened stands on its standard input as JSON:

```json
{ "point": "after-tool", "hook": "lint", "conversation": { "id": "…", "title": "…" }, "tool": "edit", "state": "ok", "content": { "arguments": {}, "result": "…" } }
```

| Exit code | What it means |
|---|---|
| 0 | All is well. What it prints is not used, unless it is one of the answers below. |
| 2 | Before a tool: the tool is refused. After a tool or at the end: the assistant is told. The error output is the reason. At the start and with each message nothing is held back, so there it counts as failed. |
| Any other | It failed. It is skipped, and the conversation says so. |

An answer is one JSON object: `{"additional_context":"…"}` tells the assistant something, `{"decision":"deny","reason":"…"}` refuses a tool, and `{"decision":"continue","reason":"…"}` at the end sends the assistant on, at most 3 times for each message. Nothing can approve a tool or change what it is asked to do.

## Send to an address

The app sends the same JSON to an address, without `content`. Only facts leave: the point, the name you gave it, the tool, the id and title of the conversation and how it went. With **Send the content too** everything goes along that the assistant reads and writes with these tools, also text from your mail, files and MCP servers. From an incognito conversation neither the title nor any content is sent.

An address can answer with the same JSON. It has to answer with a status from 200 to 299. A redirect counts as failed, and in offline mode nothing is sent. A private address, such as another computer at home, works once your administrator has listed it. With a secret each message is signed as [Standard Webhooks](https://www.standardwebhooks.com/) describes.

## When it does not work

- It has 10 seconds around a tool and 60 elsewhere. You can set up to 120.
- One that fails is skipped. After three failures in a row it is paused in that conversation.
- With **Refuse the tool when this cannot run**, which is there before a tool, the tool is refused instead, and it is never paused.
- Trying one out takes at most 60 seconds.

Commands and addresses ask for your password when you save them.

## From a workspace

The file `.agents/hooks.json` of a workspace can bring some too. They appear once you trust the workspace, and nothing of them runs until you agreed. **Look and agree** shows the whole definition and every file that its command can use. You agree to exactly that, with your password. When one of them changes, it is off until you agree again, and the conversation says so. The files may be 200 at most and 1 MB together, without links, and `hooks.json` 256 KB.

A [plugin](plugins.md) can bring some as well, and you agree to them in the same way.

Two forms of this file are understood: that of [agent-plugins.org](https://agent-plugins.org/) and the one that several coding tools share. What this app cannot do is listed with the reason, or under **Not used here**.
