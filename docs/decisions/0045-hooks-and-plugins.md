# 0045: What happens at fixed points, and plugins

Date: 2026-12-24

A person can set something to happen at a certain point of the work, whatever the model decides. In the code this is a hook. It has one point and one action: a reminder, a refusal, a check by a helper, a command or a message to an address.

- **A hook only takes away.** It can refuse a call, give the model text or send it on. It can never approve a call, change its arguments or lift a limit. Files written for other tools can ask for that; the answer is passed over and the screen says so.
- **A refusal comes before the question.** Hooks run after the arguments were checked and before anybody is asked for a permission, so a person is never asked about something that is refused anyway. They hold for helpers too. If the code that asks them breaks, the call is refused.
- **A path is compared as the tool will use it,** and both paths count when a file is moved. For commands a refusal is only a reminder, and the screen says that.
- **A command goes through the workspace's own way of running commands** and gets no host, also where the workspace allows some. Otherwise it could carry everything out that the assistant reads, without a card.
- **An address gets facts only,** unless the person ticked the box for the content. Nothing but facts leaves an incognito conversation. It is reached through the network helper under the purpose `hook`, only the hosts of hooks that are switched on are open, and a redirect is not followed.
- **What the person wrote is the app's own word; everything else is quoted.** What a command, an address or a checking helper says is marked as a source and counts as text from outside for the rest of the conversation.
- **The person's own commands are ordinary ones.** `npm test` prints a lot and means nothing by it. So for a hook that the person made, output that is no JSON object is passed over, and exit code 2 refuses. A hook from a file is held to the form of its file.
- **A hook in a repository is a stranger's.** It is read only in a trusted workspace, and it is off until the person agreed to exactly its definition and all files that its command can use. The hash is worked out again before each run. Everything below `.agents/` counts, because a script can load another one.
- **What only the person sees never reaches the model.** Such a notice has a label that begins with `shown:`. It is in no request and in no summary, so the text sent before stays the same byte for byte.
- **A message is not held up.** Hooks for a message run when the work on it begins, not while it is sent. A mark in the conversation says that they have run, so a restart does not run them again.
- **A check cannot go round for ever.** It gets at most three rounds for each message, and a helper never starts one.

**What is given up.** Hooks cannot hold back a message of the person, and a failing one is skipped unless the person says otherwise. A check that never passes ends the work, with its report on the screen.

## Plugins

A plugin is an archive with skills, commands, helpers, hooks and MCP servers. It comes from a file, a repository or a list that the person added. No list is built in.

- **Looking comes first, and what was shown is installed.** The archive is unpacked beside everything else and read there. Its hash is worked out again when the person installs it. One link or one path outside refuses the whole archive.
- **What acts by itself stands first,** because one dangerous part is easily missed among many harmless ones. Each part is shown with its whole text.
- **Installing is not agreeing.** Hooks, helpers and MCP servers stay off until each person agreed to them. An agreement belongs to the content: after an update it stays only where nothing changed. An MCP server that runs a file of the plugin asks again after every update, since its entry can stay the same while the program changes.
- **Nothing updates itself.** The app looks for a newer version when asked, or once a week where the person wants that, and shows the difference.
- **A version is a folder that nobody changes,** named after its content. Going back is changing which one counts. The version before stays for 30 days, with what each person had agreed to in it.
- **For everyone means the files only.** Agreements, values and the switch are each person's own, so a plugin never shares one person's key with others.
- **The network is open for one host while something comes from it,** under the purpose `plugin`. An address without encryption is taken only where the administrator listed it as private.
- **Nothing is installed by running a program.** Entries of a list that need one are shown with that sentence.
- **Both layouts are read:** the neutral one of agent-plugins.org and the one that several coding tools share. Only the usual places count. What a manifest names elsewhere is listed as not used.

**What is given up.** Plugins that need another plugin only name it. Kinds of parts that this app has no place for, such as themes, do nothing.

Checked by `tests/unit/agents/commands-ask.test.ts` and `tests/unit/server/isolation.test.ts`.
