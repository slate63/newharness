# 0041: Previews of a workspace's pages

Date: 2026-12-24

People want to see the page that the assistant writes, with its scripts, before they use it anywhere. The page is written by a model, or came with a repository, so it is treated as hostile.

**It is served by this server below `/preview/<token>/`, and shown in a frame without an origin.** A frame without an origin sends no cookie, so the address itself is the permission: 24 random bytes that belong to one person, session, workspace and folder. It is held in memory only. It is given to the browser that opened the preview and stands in no event, no log and no table. Turned down: a second port or host name for previews, because most home servers have one name and one port.

**The headers keep it in, not our script.** The content policy and the connection allowlist name the preview's own address and nothing else. `preview.js` only makes paths fit, gives the page a storage in memory, and says what went wrong. A page can undo all of that and gains nothing.

**Shown by itself, a page is nothing.** In the interface a line above the page says never to type a password. A page opened by itself would stand without that line and could look like our sign-in. So the server refuses to open it outside a frame, and where a browser does not say how a page is opened, the script stops it. A browser that runs no scripts gets the line as the first element of the page.

**Scripts run only where it was shown that they cannot get out,** as record 0003 says for items. `tests/browser-proofs/preview.spec.ts` holds a page that tries every way out that is known, against the real server, in Chromium, Firefox and WebKit. It is run by hand before a release and when a browser changes. If a way out is found, the constant `previewsReady` in `packages/core/src/preview/previews.ts` switches previews off.

**What a page says is shown, never believed.** The interface reads at most 50 messages a second from the frame's own window, keeps the last 200 entries, and does nothing with them but show and pass them on. A path it names is used for going back only when it leads to a place below the same preview.

**The model hears of errors, not of the page.** With the next message it gets one line that says how many new errors there are and where to read them. The reports are given as text from outside, are kept in memory for the last ten previews of a person, and lose the preview's address before they are kept. Turned down: a picture of the page for the model, which needs a browser on the server.

**Files only, for now.** A preview of a running program needs a way from the server into the command sandbox, which changes the sandbox. It is not part of this.
