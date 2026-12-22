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

Checked by `tests/unit/paste-sign-in.test.ts`, `tests/unit/changed-address.test.ts` and `tests/unit/connectors.test.ts`. Code: `packages/core/src/connectors/sign-in.ts`, `packages/core/src/connectors/manager.ts` and `packages/core/src/address/reach.ts`.
