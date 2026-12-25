# 0065: Finding MCP servers

Date: 2026-12-25

An MCP server could be added only by somebody who already knew its address or command. **MCP**, **Discover** now shows what there is.

**Two lists that ship with the app.** Programs from GitHub are in `packages/core/src/market/picked.ts`, and the ready-made services ([record 0029](0029-services-and-sign-in.md)) stand below them. Showing, searching and looking contact nobody, so the app works the same without any outside list.

**Only projects of others, on GitHub.** Each picked program links to its repository, and its package names that repository as its source. We write none of them. An entry holds one exact version, the hosts the program needs, and our own words about it. We read the source before listing one.

**Untried is shown, and said.** This changes record 0029, which hid a service until somebody had signed in to it. Nobody can try what nobody sees. Each entry says **Not tried yet** until its `checked` names a day. The setting `NH_UNTRIED_SERVICES` is gone.

**A registry only if the administrator enters one.** Any address that speaks the open registry format (`/v0.1/servers`) will do, one's own included. Without it there is no outside source.

- The public registry is not entered for anybody. It lists tens of thousands of entries, checks hardly any, calls itself a preview, and asks apps not to depend on it directly. The field says so.
- The network helper opens the way to that host only while a search runs. The registry sees the search words and the server's address, not who asked. Offline mode closes it.
- Only a signed-in page can search, neither the assistant nor an API key. One person may search 30 times a minute.

**What a registry says is a stranger's text.** At most 2 MB and 60 entries are read, each checked on its own. Invisible characters and line breaks go, and lengths are cut. No picture is loaded, and the assistant is given none of it. Every entry says **Not checked by us** and names the publisher from its verified name, not from its title.

**What can be added from one.** An address at `https://` on the internet whose host is fixed, or an npm or Python package with an exact version from the usual place. Everything else is shown with the reason: container images, other package kinds, extra settings for the installer, private addresses. Values that a publisher calls optional are left out and named.

**Adding is unchanged.** An entry becomes the same draft as one from a config file. Saving needs the password, starts nothing, and the exact command or host is agreed to before the first start. For a picked program the dialog proposes the hosts it is known to need, whichever way it was added. The person can take any out, and the administrator's list still decides.

**Turned down.** Copying the whole registry to each server, because that is tens of megabytes of mostly unchecked entries, again and again. Ratings and counts, because they need a service that collects them.

**Given up.** A picked program gets a newer version only with a new version of the app, or when somebody edits it. None of the picked programs has run in the sandbox yet. Programs that open connections of their own, such as those for databases, are not listed, because the sandbox lets only web requests out. Programs that work on files are not listed either, because the interface cannot give them a folder.

**Checked by** `tests/unit/connections/connectors.test.ts`, `tests/unit/server/isolation.test.ts` and `packages/nethelper/src/nethelper.test.ts`.
