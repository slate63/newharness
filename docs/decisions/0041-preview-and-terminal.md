# 0041: Previews of a workspace's pages, and the terminal

Date: 2026-12-24

People want to see the page that the assistant writes, with its scripts, before they use it anywhere. The page is written by a model, or came with a repository, so it is treated as hostile.

**It is served by this server below `/preview/<token>/`, and shown in a frame without an origin.** A frame without an origin sends no cookie, so the address itself is the permission: 24 random bytes that belong to one person, session, workspace and folder. It is held in memory only. It is given to the browser that opened the preview and stands in no event, no log and no table. Turned down: a second port or host name for previews, because most home servers have one name and one port.

**The headers keep it in, not our script.** The content policy and the connection allowlist name the preview's own address and nothing else. `preview.js` only makes paths fit, gives the page a storage in memory, and says what went wrong. A page can undo all of that and gains nothing.

**Shown by itself, a page is nothing.** In the interface a line above the page says never to type a password. A page opened by itself would stand without that line and could look like our sign-in. So the server refuses to open it outside a frame, and where a browser does not say how a page is opened, the script stops it. A browser that runs no scripts gets the line as the first element of the page.

**Scripts run only where it was shown that they cannot get out,** as record 0003 says for items. `tests/browser-proofs/preview.spec.ts` holds a page that tries every way out that is known, against the real server, in Chromium, Firefox and WebKit. It is run by hand before a release and when a browser changes. If a way out is found, the constant `previewsReady` in `packages/core/src/preview/previews.ts` switches previews off.

**What a page says is shown, never believed.** The interface reads at most 50 messages a second from the frame's own window, keeps the last 200 entries, and does nothing with them but show and pass them on. A path it names is used for going back only when it leads to a place below the same preview.

**The model hears of errors, not of the page.** With the next message it gets one line that says how many new errors there are and where to read them. The reports are given as text from outside, are kept in memory for the last ten previews of a person, and lose the preview's address before they are kept. Turned down: a picture of the page for the model, which needs a browser on the server.

**Files only, for now.** A preview of a running program needs a way from the server into the command sandbox, which changes the sandbox. The way is built, see [0002](0002-command-sandbox.md), and is closed until such a preview was shown to hold against a hostile page.

## The terminal

Date: 2026-12-25

People who work on code want to start a program, watch it and answer it, without a second way into the server.

**It is a shell inside the command sandbox, never one of the server.** It has the same walls as a command of the assistant: the workspace, the allowed hosts, no other person's files. Where the sandbox cannot start, the built-in shell takes its place, see below. Turned down: a shell in the container, which would see everybody's data.

**Without the sandbox it takes one line at a time.** The built-in shell has no programs and no terminal device, so there is one field for a line and the output above it. Each line is one command there, with the same walls as a command of the assistant. The server remembers the folder and the variables between lines. The output of a line is shown when the line is done: what Python prints meanwhile may be meant for a file or a pipe, and only the end tells.

**A small program of ours makes the screen.** `terminal.py` runs in the sandbox, starts the shell on a terminal device there, and speaks with the server in frames over its ordinary input and output. So the server needs no native library and holds no terminal device. The files a workspace or a person could plant to be read at the start of a shell are not read.

**The page is told only what it can draw.** The server keeps the newest part of the output and numbers it. A page says how far it has drawn, and a program whose output no page keeps up with waits. A page that lost its connection asks for what came after its last number.

**What is printed is not trusted.** The page answers no question that a program puts to the terminal, because the answer would arrive as if it had been typed. It gives no access to the clipboard. An address opens only after the person agreed, and only when it begins with `http://` or `https://`.

**Protected files are looked at too.** A shell could write settings that other tools obey later, such as `.vscode` or `.mcp.json`. Saving over one that exists is refused. New ones are taken away when the terminal ends, are kept in the history of the files, and the terminal says so. Files that the server itself brought with a pull or a switch of the branch stay. The same now holds for commands that the assistant leaves running in the background.

**The assistant has no part in it.** It neither sees a terminal nor types into one. A person can add a selection to a message. API keys and apps cannot open one either: a browser session is needed. The audit log says that a terminal was opened, never what was typed.

**Limits.** Four running for a person and twelve on the server. One that nobody used for twelve hours ends, and so do all when the person is signed out everywhere or the server restarts.

**Libraries.** `@xterm/xterm` and `@xterm/addon-fit` (MIT) draw the screen and are loaded when the first terminal is shown. The image gets `less`, so that long output can be read page by page.
