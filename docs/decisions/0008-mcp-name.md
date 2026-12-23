# 0008: Connectors are called MCP servers

The spec calls the screen and the things on it Connectors. They have spoken MCP, the Model Context Protocol, from the start, and the owner decided that the interface should say so.

So everything a person reads says "MCP" for the screen and "MCP server" for one of them: the interface, error messages, the audit log, the connection log and the documents. The address of the screen is `#/mcp`, and the older `#/connectors` still opens it. "MCP server" is written in full wherever it could be confused with the NewHarness server.

Services and accounts stand on the MCP screen too (record 0029).

**What stays.** Names in code, protocol methods, database tables, HTTP paths and folders still say connector, so stored data and other clients keep working. So do the stored labels "Connector schemas" and "Connected services" in saved conversations; the interface translates them when it shows them. Audit entries written before the change keep their old words.

**Checked by** `apps/web/src/strings.test.ts`, `apps/web/src/state/open-conversation.test.ts`, `tests/unit/connections/connectors.test.ts` and `tests/e2e/connectors.spec.ts`.
