# 0029: Signing in to a service from a server without https

Most servers here are opened at a home address such as `http://192.168.1.9:8080`. Services on the internet refuse to send a browser back to such an address, so signing in to an MCP server failed there.

**The way back is `http://localhost:47813/return`.** Services accept a way back over plain http only when it leads to the person's own computer. Nothing listens there. The browser shows a page that cannot be opened, the person copies its address, and gives it to NewHarness. The address never changes, because some services compare it exactly. Whoever sees the code in it can do nothing with it: the second half of the exchange stays on the server. With https, at `localhost`, or when the service's own sign-in server has https at a private address, the browser comes back by itself as before. A person can choose the other way.

Turned down: codes typed in on another device, which the large services do not offer for mail and files; a page on the internet that passes the code on, because nobody here runs one; and asking for https first, which is better but no condition.

**What a pasted address can do.** It counts once, within 15 minutes, for the person who started and for the MCP server they started it for. Offered for another MCP server or by another person it is refused, and still works for its own. It is not logged, and what a service answers is shown without it. An API key cannot hand one in, and the assistant has no tool for it.

**The app registers itself first.** A service that lets apps register gets a registration. The document at `/oauth-client.json` is named only to a service without registration, and only when the server has a public https address. A document has to be read by the service, and whether it can is a guess: a private network may have a name that looks public. Registering works in both cases, so a wrong guess does no harm. An https address counts as private when it is an address or name of a home network, and `/oauth-client.json` answers 404 there.

**Only a person's sign-in registers.** Switching an MCP server on finds out who signs people in and stops at "needs sign-in". Before, it registered the app with a way back that nobody might ever use, and a service that refused that way back left the MCP server at "failed".

**A sign-in under way is kept in memory,** with its own registration and its own half of the exchange, and is stored whole when it succeeds. Another tab, another person or a failing connection cannot change it. The sign-in before stays in use until then, and a connection that still works with the old one cannot overwrite the new one. A restart of the server ends what is under way.

**Codes are not sent over plain http.** When the token address of a service is plain http on another machine, this is said before any page opens. What was found out about the service is looked up again after such a refusal, so putting it right there is enough.

**A client ID with a secret.** The secret is a value like any other: asked for when missing, stored encrypted and never sent back. For a shared MCP server it belongs to the administrator's app at the service, so it is stored once, only an administrator can set it, and members are not asked for it. A client ID can hold `{origin}`, which stands for the address the browser uses. The one used at the sign-in is kept for renewing it.

**Another address is another service.** When the scheme, host or port of an MCP server changes, also through a value in its address, everything given for the old one is deleted for everyone who has it: sign-ins, the registered app and all values. Changing it back does not bring them back. Another name keeps the sign-in, and so does another path, unless the service gave the sign-in for that path only.

## The list of ready-made services

**What a request may say.** To add a service from the list, a request names the entry, the way to connect, the access and the person's values. Address, headers, hosts and permissions come from the list on the server. Otherwise a page or a key could name a well-known service and lead the person's key somewhere else. Only a service at home, or a GitLab of one's own, takes an address.

**One password, all or nothing.** Everything is looked at before anything is saved. When a later step fails, the MCP server, its values and what was added to the administrator's lists are removed again. Nothing is contacted before that, not even to show the list.

**A tool is allowed only by name.** "Read without asking" allows the tools that somebody saw to only look. What a service says about its own tools does not count, because the service could say anything. The app keeps a hash of the name, the description and the arguments of each allowed tool, taken when the MCP server is first ready or when the person allows it. A tool that differs from it asks again, so a harmless one cannot be exchanged for another under the same name.

**Nobody works in the administrator's account.** One added for everyone has each person sign in or give a key of their own. A Google project of the "personal" kind works for one account only, so those can only be added for oneself.

**Untried entries stay hidden.** Addresses, permissions and steps were read in the services' documentation and in what their sign-ins say in public. That does not prove that a sign-in works from here. An entry is shown once it names the day somebody used it, or with `NH_UNTRIED_SERVICES=1`. *Changed by [record 0065](0065-finding-mcp-servers.md): they are shown and say that nobody has tried them.*

**Left out.** Figma lets only programs from its own catalogue connect. Canva wants each program registered with it as a product. Microsoft 365 for work names itself differently in its sign-in data than the address it is found at, which the MCP library refuses, rightly, as a mix-up of sign-in servers. Outlook.com and OneDrive for private people have no address for this.

**Services that answer strangers.** Google's servers list their tools to anyone and want a sign-in only when a tool is called. An MCP server with a client ID therefore shows "Needs sign-in" until somebody has signed in, also when the service lets the connection through.

**A port in a list of hosts counts.** An MCP server at `nas.example:8123` needs `nas.example` or `nas.example:8123` on the administrator's list. Hosts agreed to for a sign-in can name a port as well. When a service leads a member's connection to another port, also at its own host, that port has to be listed too.

`scripts/check-services.ts` compares the list with what the services say in public now. It is run by hand and is no part of the tests, which contact none of them.

Checked by `tests/unit/connections/paste-sign-in.test.ts`, `tests/unit/connections/changed-address.test.ts`, `tests/unit/connections/services.test.ts` and `tests/unit/connections/connectors.test.ts`. Code: `packages/core/src/connectors/services.ts`, `packages/core/src/connectors/add-service.ts`, `packages/core/src/connectors/sign-in.ts`, `packages/core/src/connectors/manager.ts` and `packages/core/src/address/reach.ts`.
