# 0011: A built-in MCP server, so that the assistant can help set up NewHarness

The owner asked for an MCP server inside NewHarness, over the same requests as the interface, with which the assistant can help set the server up. The danger is that a model reads text other people wrote, and that text can talk it into things. So the design starts from a model that has been tricked.

**What it is.** A real MCP server inside the core, reached over a transport in memory by the same client as every other MCP server. It opens no port. The assistant's tool list does not grow: it finds these tools with `find` and uses them with `call_tool`. It is on by default. Each person can switch it off, and an administrator can for everyone. Nobody can edit or remove it, and no other MCP server can take its name.

**Whose rights it has.** Those of the person in the conversation, and no more. Its tools go through `server/dispatch.ts`, the same door as every request of the interface, with a fixed list of methods it may use. Members are not shown the administrator's tools and cannot use them.

**Looking is free, changing never is.** Every change puts a card to the person with the old and new values, in every mode, in jobs and for helpers. There is no "always allow". In plan mode nothing changes. When the person agrees, the change is worked out again, and if it is no longer what the card showed, nothing is done. Characters that hide or turn text around are shown as codes. What changed is told to every open page of the person with `settings.changed`, so that no page writes an old value back. The card says so when the conversation contains text the person did not write. That warning goes along when such a conversation makes a job, a schedule, a project with instructions or standing instructions: the server keeps a fingerprint of the text, and knows it again wherever it is used. One check, `conversation/outside-text.ts`, decides this for the card, and also for the note tool and the memory review, whose proposals then wait for the person even with approval off. Its comment lists what counts. Among it are what a model program reported, unless it is only an ordinary model name, an instruction file in any workspace, and the reports a helper gets from other helpers.

**Passwords and keys** are typed into the card and go straight to the server. The model gets only the result. The model chooses the names of an MCP server's private values, so a name that could ask for the person's own password or code is refused, and every such field says where the value will be sent. An argument that looks like a password or key is refused, though it stays in the conversation because the model wrote it there. That check goes by names and shapes, so it cannot catch every secret.

**What it never offers:** passwords, the second factor, sessions, API keys, accounts, exports, deleting everything, the audit log, approval rules, tool permissions, answering its own cards, approving plans, auto-run, agreeing to an MCP server's command or address, accepting memories, installing skills, and anything about itself.

**Given up.** Someone who agrees to a card without reading it can still be misled. A setup of many steps means many cards.

**Also added:** the protocol method `setup.status`, which says what is set up and what is left. The interface can use it too. `@modelcontextprotocol/server`, until now used by tests only, is needed when the server runs. It opens no connection.

**Checked by** `tests/unit/built-in-mcp.test.ts`, `tests/unit/outside-text.test.ts`, `tests/unit/isolation.test.ts` and `tests/e2e/built-in-mcp.spec.ts`.
