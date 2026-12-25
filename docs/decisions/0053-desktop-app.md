# 0053: A small desktop app that shows the server's page

Date: 2026-12-25

The owner wants a small app for the Mac, and later for other systems. It shows the page of the server the person uses. It runs no model, keeps no copy of the conversations and is not signed. This record covers its window.

**Electron opens the server's own page.** The interface stays one, `apps/web`, and is always the one that fits the server. The app brings an engine that is known, so what holds a page back can be tested once.

**The page gets no more than in a browser, and less.** It is sandboxed and separate from the app's own code, without Node. It gets no permission but putting text on the clipboard, and from the app only the few calls named below. It cannot open windows or leave the server's address. An address elsewhere opens in the person's browser, after a question that shows it in full.

**Three walls hold the page to the server's address and that of its side panel.** The filter of requests is the first and knows ports and paths. It does not see everything the engine sends, so there are two more:

- Everything but the server's own ports goes to a proxy that does not exist. That stops connections made ahead of time, WebRTC over TCP and WebTransport.
- No name but the server's can be looked up. That stops a page from hiding a message in a name, and it holds for the engine's own services too.

**The side panel's address needs a yes.** The server names it with its page. On plain HTTP somebody on the way could name another one and so open a way out. The app shows the address, asks once and starts again with it.

**Names in place of addresses are off for WebRTC.** With them a page could make the engine join a group on the local network. The window lets WebRTC find no address, so there is nothing to hide.

**Nothing else connects.** There is no updater, no sending of crashes and no fetching of dictionaries. `scripts/check-boundaries.ts` refuses code in the app that connects by itself.

**What the app asks, it asks in windows of its own.** They are made from files packed with the app and lie in a session that reaches nothing. The server's page cannot open, read, cover or answer them. What they show may come from a server or a model that lies, so four things hold:

- A text from outside is only text. Characters that cannot be seen, that look like a space or that turn the direction are shown as codes, and long gaps and rows of empty lines as their number.
- "Allow" is never chosen beforehand, and Enter never presses it. It takes a click, or going to it and pressing Space.
- A window takes no key and no click in its first half second, and waits as long again after each that came too early. A key that was held since before does not count.
- One question is asked at a time. Each is a new window with a wait of its own, and what it shows does not change.

**The page in the main window can ask the app for six things and no more.** It can hear which folders are linked, bring up the app's windows for choosing a folder, for connecting and for the list of folders, have a notification shown, and have a file of a linked folder shown in the file manager. It gets no power by that:

- Whatever links, allows, changes or connects is decided in a window of the app. The page hears only how it ended, and cannot give such a window any words.
- The app checks at every call, in its own program, that the window's own page asks and that it is the server's page at that moment. A frame is refused, and so is a page of the server that is shown without its rights.
- Each call takes exactly its arguments, and each is carried out only a few times a minute. Only one window that asks can be open for the page.
- The page never learns where a folder is. When something fails it gets one of five words, never the system's own message.
- A file is only shown in its folder. The app opens none, because that could run it.

What the page gets is checked in the page as well, since app and server can be of different versions.

**Notifications of the page are shown by the app.** The engine refuses the page's own, and at an address without a certificate it would have none. Signs that turn the direction of a text are taken out. On Linux "<" is replaced, because the system would read markup there and open a link in it without a question. They go away when the window comes to the front. After one that fails, no other is tried for a minute, and the page shows its own message instead.

**The address is asked for in a window too.** There is no switch for it on the command line, because whoever can start the app with words of their own, such as a link, could name another server. The same window says when the server cannot be reached.

**A server never has Electron.** The image leaves the package out of its install, and the package fetches its program only when somebody asks for it.

## A key from anywhere

A key that works in every program opens a small window with a message box and, after sending, the reply. The app does not read the screen, the clipboard or what is marked.

**There is no key until the person presses one,** in a window of the app. No page can set it, change it or read it. A letter or number needs two keys held with it, one of them Control or Command. Otherwise typing, copying and pasting would stop working everywhere. The rule holds for the kept file too. Keys that another program has are refused with one sentence, and the old ones stay. The key is given back when it is switched off and when the app ends.

**The small window is held by the same code as the main one:** the same session with its walls and permissions, the same settings of the engine and the same rules for leaving the server's address. It opens the server's page at `?view=quick`, which works in a browser as well.

**Its page gets two calls, not all.** It can have a notification shown, because the server tells only the page that was used last. It can also have a conversation shown in the main window. It names only the conversation, and only while its window is in front. Folders, connecting and showing files belong to the main window.

**Two windows get no more than one.** One place answers both. The limits per minute, the one window that asks and the question about an address elsewhere are shared.

**What stays while the window is hidden:** the text and the chat. The app itself hides the window on Escape, so a page cannot prevent it. The window is never above all others, so a question of the app stays in front of it. When the session ends, the page forgets everything, also while it is hidden. If somebody else is signed in when it comes back from a lost connection, it loads anew. When the server cannot be reached at the first press, the main window says so. Closing the main window ends the app, and the small one with it.

## What was tested

Electron 45.8.2, with Chromium 156, on GitHub's machines with macOS and Ubuntu. The checks were taken out again, as record 0051 wants it.

| Question | Result |
|---|---|
| Can a hostile page reach anybody but the server? | **No.** It tried some forty ways, among them frames, workers, a service worker, redirects through the server, WebRTC over UDP and TCP and WebTransport, to another port of the same machine, another address and a name. Nothing arrived. In Electron without the app's rules most of it did |
| Is each wall needed? | Without the proxy rule a connection to another port of the server's machine got out. Without the filter of requests the other two still held |
| Can it leave the server's address? | No. Of eight ways only `about:blank` works, which is empty, and the app brings the server's page back |
| Does the page work over plain HTTP? | **Yes:** set up, sign in, chat, attach, side panel, download, and still signed in after a restart. Also with the side panel at an address of its own |
| Do pages of the model run their scripts? | **No.** See record 0003. They show without scripts |
| Does the engine contact anybody by itself? | **No.** On Linux, ten minutes at the first page and ten signed in, and then the hostile page: every packet went to the server. Plain Electron wrote to many addresses in two minutes. On macOS the same was heard of the app's own processes |
| Can keys or clicks that were meant for something else allow something? | **No.** Enter twenty times in the first second and later, a key held since before, somebody who goes on typing, a double click on two questions in a row, a question taken back and replaced right before the click: none was a yes. On Linux also with keys from the system itself |
| Can a page open, read, cover or answer a question? | **No.** It tried to load the window's address in six ways, and to come to the front, to grow and to fill the screen while the question stood there. The question stayed in front and kept the keyboard |
| Does a text from outside stay a text? | **Yes.** Markup is shown letter for letter. Turned and unseen characters, 5,000 spaces, 400 empty lines and 300 marks on one letter are shown as codes. With 200,000 characters the buttons stay in view |
| Does a window of the app reach anything? | **No.** Its own script could load, open and connect to nothing, and could not write markup |
| Can a page get more out of the six calls than they give? | **No.** Every call with some fifty missing, huge, wrong and nested arguments: refused, in a build without the checks on the page's side too. Every call 100 times a second: a few were carried out, one window that asks opened, and the app answered within milliseconds. No folder was linked. The part of the app was played by a stand-in, since the app cannot link yet |
| Who may call? | Only the server's page in the window itself. Frames of the same and of another address, a page of another address in the window, and a page of the server without its rights were refused. Back at the server's page the same calls worked |
| Can the page change what the app gave it, or see more? | **No.** It is frozen, nothing of Electron or Node is in sight, and with the page's basic functions replaced the answers stayed the same |
| Does the system show a notification? | **Not shown.** GitHub's machines show none: on both the app noticed and told the page. A click on one was played |
| Does the key work in every program? | **Yes.** Pressed through the system while another program had the keyboard, on macOS and on Linux with X11. Escape gave the keyboard back to that program, and the text was there again at the next press. Before a key was chosen, nothing was taken from the system |
| Can a page in the small window do more than in the main one? | **No.** The same forty ways reached nobody. It was refused the other calls, everything about the key, and a conversation while it was hidden. Hidden, it could not come to the front, ask or be seen, and it could not stop Escape. Both windows together got ten notifications a minute and one question |
| Does the small window keep anything for the next person? | **No.** Signed out in the main window, while it was hidden and while it was in sight: question, reply and unsent text were gone from the page before anybody looked, and also after somebody else signed in |

## What is given up

- A server with a certificate that the computer does not trust cannot be opened. There is no way to say yes to it.
- Dictating does not work in the window yet, because that permission is refused.
- macOS shows notifications only of a signed app. In one that is not signed they appear in the page.
- The page cannot take a notification back. When the server signs somebody out while the window is behind others, those that stand stay until it comes to the front.
- The app does not connect as a computer yet. It says so when it is asked for a folder, for connecting or for a file.
- Another address of the server means that the app starts again.
- macOS lets two programs have the same keys and does not say so. There the app cannot tell that they are taken. On Linux with X11 it can tell. Wayland was not tried.
- Whoever ends the app and then chooses to stay, because of unsaved text in the main window, can lose what was written in the small one.
