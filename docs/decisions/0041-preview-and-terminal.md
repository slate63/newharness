# 0041: Previews of a workspace's pages, and the terminal

Date: 2026-12-24

People want to see the page that the assistant writes, with its scripts, before they use it anywhere. The page is written by a model, or came with a repository, so it is treated as hostile.

**It is served by this server below `/preview/<token>/`, and shown in a frame without an origin.** A frame without an origin sends no cookie, so the address itself is the permission: 24 random bytes that belong to one person, session, workspace and folder. It is held in memory only. It is given to the browser that opened the preview and stands in no event, no log and no table. Turned down: a second port or host name for previews, because most home servers have one name and one port.

**The headers keep it in, not our script.** The content policy and the connection allowlist name the preview's own address and nothing else. `preview.js` only makes paths fit, gives the page a storage in memory, and says what went wrong. A page can undo all of that and gains nothing.

**Where no scripts run, what connects elsewhere is taken out of the page.** No header stops a bare connection to another host in WebKit, which tells that host that somebody is there. A `preconnect` link opens one by itself, and any link opens one when it is clicked, before the browser refuses to follow it. So for browsers without scripts the server leaves out links, forms and pages in a page that lead elsewhere. They lead nowhere in a preview anyway. In Chromium the connection allowlist does this.

**Shown by itself, a page is nothing.** In the interface a line above the page says never to type a password. A page opened by itself would stand without that line and could look like our sign-in. So the server refuses to open it outside a frame, and where a browser does not say how a page is opened, the script stops it. A browser that runs no scripts gets the line as the first element of the page.

**Scripts run only where it was shown that they cannot get out,** as record 0003 says for items. `tests/browser-proofs/preview.spec.ts` holds a page that tries every way out that is known, against the real server, in Chromium, Firefox and WebKit. It is run by hand before a release and when a browser changes. If a way out is found, the constant `previewsReady` in `packages/core/src/preview/previews.ts` switches previews off.

**What a page says is shown, never believed.** The interface reads at most 50 messages a second from the frame's own window, keeps the last 200 entries, and does nothing with them but show and pass them on. A path it names is used for going back only when it leads to a place below the same preview.

**The model hears of errors, not of the page.** With the next message it gets one line that says how many new errors there are and where to read them. The reports are given as text from outside, are kept in memory for the last ten previews of a person, and lose the preview's address before they are kept. Turned down: a picture of the page for the model, which needs a browser on the server.

**A program is shown through the same address.** A preview can also show what a program answers on a port: one that the assistant runs in the background, or one that the person started in a terminal. The server asks it over the door of its sandbox, see [0002](0002-command-sandbox.md), so nothing is dialled and no port of the sandbox is opened to anybody. It names a command by its conversation, because the handles are the same in every one, and a terminal by its own id. Turned down: passing a port through to the browser, where the program would set every header itself.

**What a program says is not passed on as it is.** Its page is as hostile as any, and a program also sets headers. So the headers of the preview stand over its own, and of its own only those pass that are on a list, and those that begin with `x-` and mean nothing to a browser. This is stricter than leaving out the bad ones, because browsers learn new headers. Its cookies stay in the server's memory and go back to it alone; in the browser they would lie beside the person's session. A redirect is followed by the server, at most five times and only on the same port. A kind of file that it does not name is guessed by the server and never by the browser. Kinds that a browser would show as a page without our script and our line, such as SVG and XML, are given as a download when they are opened as a page. Text is always given as UTF-8, so that what was read here is what the browser reads.

**What a program is told is only what is its own.** Not the session, not an `Authorization` header, not where the person sits or what the address of the preview is. It believes that it is asked at `localhost`, because servers for development refuse others.

**A program's preview ends with it,** and with what ends any preview. What is open then is cut at once. A session that only runs out is noticed within 20 seconds. One preview has 64 connections at a time, and an answer in which nothing moves for 60 seconds is given up, but for event streams and WebSockets.

**Programs have a switch of their own.** `programsReady` in `packages/core/src/workspace/door.ts` closes all doors when it is false, on the server and on every runner. `tests/browser-proofs/preview.spec.ts` runs a hostile program that sets every header we know of a use for, in the command sandbox where the machine has one, and says which of the two it did.

## The terminal

Date: 2026-12-25

People who work on code want to start a program, watch it and answer it, without a second way into the server.

**It is a shell inside the command sandbox, never one of the server.** It has the same walls as a command of the assistant: the workspace, the allowed hosts, no other person's files. Where the sandbox cannot start, the built-in shell takes its place, see below. Turned down: a shell in the container, which would see everybody's data.

**Without the sandbox it takes one line at a time.** The built-in shell has no programs and no terminal device, so there is one field for a line and the output above it. Each line is one command there, with the same walls as a command of the assistant. The server remembers the folder and the variables between lines. The output of a line is shown when the line is done: what Python prints meanwhile may be meant for a file or a pipe, and only the end tells.

**A small program of ours makes the screen.** `terminal.py` runs in the sandbox, starts the shell on a terminal device there, and speaks with the server in frames over its ordinary input and output. So the server needs no native library and holds no terminal device. The files a workspace or a person could plant to be read at the start of a shell are not read.

**The page is told only what it can draw.** The server keeps the newest part of the output and numbers it. A page says how far it has drawn, and a program whose output no page keeps up with waits. A page that lost its connection asks for what came after its last number.

**What is printed is not trusted.** The page answers no question that a program puts to the terminal, because the answer would arrive as if it had been typed. It gives no access to the clipboard. An address opens only after the person agreed, and only when it begins with `http://` or `https://`.

**Protected files are looked at too.** A shell could write settings that other tools obey later, such as `.vscode` or `.mcp.json`. Saving over one that exists is refused. New ones are taken away when the terminal ends, are kept in the history of the files, and the terminal says so. Files that the server itself brought with a pull or a switch of the branch stay. The same now holds for commands that the assistant leaves running in the background.

**The assistant has no part in it.** It neither sees a terminal nor types into one, and none of its commands is offered a port that was opened there. Ports are found only in what the terminal prints, because trying the usual ones would disturb a program that somebody watches; a person can also name one. A person can add a selection to a message. API keys and apps cannot open one either: a browser session is needed. The audit log says that a terminal was opened, never what was typed.

**Limits.** Four running for a person and twelve on the server. One that nobody used for twelve hours ends, and so do all when the person is signed out everywhere or the server restarts.

**Libraries.** `@xterm/xterm` and `@xterm/addon-fit` (MIT) draw the screen and are loaded when the first terminal is shown. The image gets `less`, so that long output can be read page by page.

## On a runner

Date: 2026-12-25

A server that cannot confine programs, such as many a NAS, has a real terminal and previews of programs only with a [runner](../guide/computers.md). Both work there as here, over the one connection that the runner holds to the server.

**A terminal on a runner is the same sandbox, the same two programs and the same limits.** The runner sends what `terminal.py` says in a stream. The server gives it to the page as the output of any terminal.

**A short break of the connection ends no terminal.** A stream does not outlive its connection. So each side counts the bytes it has got, keeps what the other has not confirmed, and sends the rest again on a new stream. Nothing is missing and nothing comes twice. After 30 seconds without the runner the server ends the terminal, and the runner ends one that nobody has asked for in 40 seconds. A runner that was started again has no terminal any more, and says so instead of opening another one in its place. The frames for this are in `packages/protocol/src/holder-terminal.ts`.

**Files come and go in rounds.** The terminal works on the copy of the workspace on the runner. The copy is brought up to date before the terminal opens. After that, whenever a program ends, 2 seconds after a line was entered, every 30 seconds and at the end, what changed there is taken, and then what changed here is brought. This is the exchange that commands use, with all its checks, so protected files are never taken. A change made on the server, by a person or by the assistant's file tools, starts a round half a second later while a terminal or a background command is open there, so a development server on a runner sees an edit as one here does. When both sides changed a file, the one on the server stays and the terminal says so. Turned down: watching the files, which finds no change that was made while the connection was away.

**A port on a runner is reached only through the door of one program.** The server names a command of a conversation or a terminal, and a port. The runner looks for that program under this person, this workspace and this conversation, and asks its door. It never dials, so a port of the runner itself or of its network cannot be reached this way. A program of somebody else on the same runner is not there, whatever is named. What comes back passes the proxy of any preview, with the same headers. The server finds ports itself, from what was printed, and believes no message that names one.

**What it costs.** Each connection of a preview is a call with a number of its own, but the runner writes only that number down. All connections share one connection to the server, so each may have only 64 KB on its way, and a runner has at most 128 at a time, 96 of them for one person.

**What is different there.** The hosts are those that were allowed when the terminal opened. Commits carry "Assistant", because the call that opens a terminal has no room for a name. A terminal waits for a command of the assistant that is running there before it opens, and is refused after 15 seconds.
