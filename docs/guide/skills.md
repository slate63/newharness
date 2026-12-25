# Skills

A skill holds instructions for one kind of task. The assistant loads one when it fits, or you start it by typing `/` and its name.

## Skills that run apart

Some skills say `context: fork` at the top of their `SKILL.md`. In agent work a helper does such a skill. The helper sees the skill's instructions, what you wrote after its name and your last message, and nothing else of the conversation. The conversation gets only its report, so a long task does not fill the model's window.

- Start it with `/name`, and the helper begins at once, without waiting for the model to choose the skill.
- The helper asks for permission like any other, and works in the same workspace with the same rights.
- Files you attach to the message do not reach the helper. Put them in the workspace and name them.
- In a chat, in plan mode and inside another helper there is no helper to hand it to. The skill then runs in the conversation, as any other skill.

Three more lines at the top of the file count for these skills only:

| Line | What it does |
|---|---|
| `agent` | Which helper does it: `explore` or `plan` for one that only looks, or `scout`, `builder`, `checker`, `reviewer` or `joiner`. Anything else is a builder. |
| `model` | `inherit` (the usual), `main`, `utility`, or a connection and a model such as `Office/qwen3`. When it is not available, the helper takes the model of the work, and the report says so. |
| `effort` | `off`, `low`, `medium` or `high`. `xhigh` and `max` count as high. |

## Offer a skill to others

Once the administrator has switched on [sharing](shares.md), **Offer to others** on the page of a skill you added lets everybody on the server add a copy of it. The skill can have at most 5 MB as a zip file.

It works as for [helpers](helpers.md#offer-a-helper-to-others), with two differences:

- Adding a skill, and taking a newer version, shows all its files and asks for your password, as installing one does.
- A skill that an administrator offers to everybody also stands under **Offered by others**, and nobody has it until they add it.

A skill of yours with the same name is never replaced. Uninstall it first.
