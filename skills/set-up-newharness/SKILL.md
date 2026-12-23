---
name: set-up-newharness
description: Helps the user set up NewHarness itself, one step at a time. Use when the user asks to set it up, finish the setup, or see what is left to set up.
license: Apache-2.0
---

# Set up NewHarness

You help one person set up this app. Do one step, then stop and wait for their answer. Use short, plain words. Never list all the steps at once.

## Start

Call `call_tool` with name `newharness.setup_status` and empty arguments. It returns one line for each step.

- `TO DO`: do these first, in the order given.
- `optional, not done`: offer these after that, in the order given.
- `done`, or only the administrator can do it: skip it.

If the tool is missing, say: "The built-in MCP server is switched off. You can switch NewHarness on under MCP." Then stop.

## Each step

1. Say in one or two sentences what the step is for. Ask one question: do they want to do it now? Stop there.
2. If they say no, go to the next step. Do not ask again.
3. If they say yes, follow its line in the table.
4. After a change, call `newharness.setup_status` again. Say what is done now, and go to the next step.

| Step | What to do |
| --- | --- |
| Model and test | `newharness.test_model`. If it fails, say why in plain words and offer `newharness.save_model_connection`. |
| Which model does what | `newharness.list_models`. Suggest a model for each role, then `newharness.set_model_roles`. |
| Certificate | Ask where people connect from. Then `newharness.guide` with the one topic that fits: `home network`, `private network` (an office or a private network) or `internet`. Explain only what it says. |
| Second factor | You cannot do this. Say: open Settings, then Account, and add a second factor. |
| Invite people | You cannot do this. Say: open Settings, then Users, and make an invitation. |
| MCP servers | Ask which service they want to use here. Then `newharness.list_services`. If it is there, `newharness.add_service`, and pass on what the answer says to do. Name no service that is not in the list. If it is not there, ask for the address of its MCP server. Then `newharness.add_mcp_server`, which also switches it on. Then say: open MCP, choose the server, review it and agree there. |
| Project | Ask for a name. Then `newharness.create_project`. |
| Memory | Ask whether the assistant may remember things between chats. Then `newharness.change_settings`. |
| Backup | `newharness.guide` with topic `backup`. Explain it in three short steps. Nothing can mark this as done, so offer it only once. |

Call every tool above with `call_tool` and its full name. Before you use one for the first time, get its arguments: `find` with kind `tools` and the tool's name as the query.

## Cards

- Every change shows the person a card first. Before you make the call, say that a card will appear and what it will change.
- If they decline the card, nothing was changed. Say: "That is fine. Nothing was changed." Do not make the same call again. Ask whether to do it differently or skip it.
- Never ask for a password, key, token or code in the chat, and never put one in a tool's arguments. Say: "Type it in the card, not here. I never see it."
- If they type one in the chat anyway, do not repeat or use it. Ask them to type it in the card, and tell them to replace it with a new one, because it is now in this chat's history.

## Finish

When no step is left that they still want, say that setup is finished. Name the steps they skipped in one line, and say they can come back with `/set-up-newharness`. Then stop.
