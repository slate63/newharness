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

**The page in the main window can ask the app for seven things and no more.** It can hear which folders are linked, bring up the app's windows for choosing a folder, for connecting and for the list of folders, have a notification shown, have a file of a linked folder shown in the file manager, and take what was opened with the app. The first six give it no power and no content:

- Whatever links, allows, changes or connects is decided in a window of the app. The page hears only how it ended, and cannot give such a window any words.
- The app checks at every call, in its own program, that the window's own page asks and that it is the server's page at that moment. A frame is refused, and so is a page of the server that is shown without its rights.
- Each call takes exactly its arguments, and each is carried out only a few times a minute. Only one window that asks can be open for the page.
- The page never learns where a folder is. When something fails it gets one of five words, never the system's own message.
- A file is only shown in its folder. The app opens none, because that could run it.

The seventh is the only one that gives the page contents. It takes no name and no place, so the page cannot choose: it gets what the person opened with the app, or what a link brought, and otherwise nothing. The person did this so that the page gets it, and dropping the file on the page would give it the same.

What the page gets is checked in the page as well, since app and server can be of different versions.

**Notifications of the page are shown by the app.** The engine refuses the page's own, and at an address without a certificate it would have none. Signs that turn the direction of a text are taken out. On Linux "<" is replaced, because the system would read markup there and open a link in it without a question. They go away when the window comes to the front. After one that fails, no other is tried for a minute, and the page shows its own message instead.

**The address is asked for in a window too.** There is no switch for it on the command line, because whoever can start the app with words of their own, such as a link, could name another server. The same window says when the server cannot be reached.

### Links and files that open the app

**A link only brings something in front of the person.** Any web page and any mail can call a link that begins with `newharness:`. There are three: one shows a conversation, one brings a text of at most 4,000 characters for a new chat, and one asks whether to connect this computer. What is not exactly one of these does nothing, and does not bring the window to the front either.

- The text stands in the message box with the words that it came from a link. As long as some of it is there, Enter makes a new line and only the Send button sends, because the text can come while somebody types.
- It never takes the place of what the person wrote. It then waits beside the message box until they add or discard it. Only the last one waits.
- While the person writes, the page does not change what is before them. It offers to go there.
- Characters that cannot be seen are taken out of the text, and long gaps are cut, so that nobody sends what they did not see.
- A link that wants to connect the computer asks in a window of the app. It is refused when a server is connected, and after one question the next link has to wait a minute.
- Five links in a minute do something. Those beyond do nothing, and each of them makes the wait longer.

**Only the person names a file.** It comes from the icon or from "Open with", never from a link or the page. The app looks at it without opening it and takes regular files only: no folder, no link to a file, no device, no pipe. It reads each file once through one open handle, after it knows the size, and gives nothing when the file is not the one that was chosen or changes meanwhile. The page gets the bytes and the name, and never where the file lies. They go into a new chat and by the page's usual way to the server.

**What was opened waits in the app until the page takes it.** The app only says that something waits. The page takes it once somebody is signed in, one thing at a time. Each thing is given once and then forgotten. The app checks at every call that the server's page asks, and again after the reading, right before the bytes go. It answers 120 such calls a minute. At most 20 files wait, with 100 MB together, for ten minutes. What still waits is dropped when the person signs out, and does not go along to another server.

**A signed-out page does not ask.** The page asks only after the server has confirmed who is signed in and that no second factor is missing. An answer that comes after signing out is thrown away.

**A second start hands over what it was given, and nothing else.** On Windows and Linux links and files come as words of a new start. That start reads them itself and hands over one link or a list of paths. No switch goes along. Where anything stands beside a link, the start ends, because the link may have brought it.

**Two switches in the menu are off at first:** starting when the person signs in to the computer, and keeping it awake while something works on it. The page neither sees nor changes them.

**A server never has Electron.** The image leaves the package out of its install, and the package fetches its program only when somebody asks for it.

## A key from anywhere

A key that works in every program opens a small window with a message box and, after sending, the reply. The app does not read the screen, the clipboard or what is marked.

**There is no key until the person presses one,** in a window of the app. No page can set it, change it or read it. A letter or number needs two keys held with it, one of them Control or Command. Otherwise typing, copying and pasting would stop working everywhere. The rule holds for the kept file too. Keys that another program has are refused with one sentence, and the old ones stay. The key is given back when it is switched off and when the app ends.

**The small window is held by the same code as the main one:** the same session with its walls and permissions, the same settings of the engine and the same rules for leaving the server's address. It opens the server's page at `?view=quick`, which works in a browser as well.

**The page in the small window can ask the app for two things and no more.** It can have a notification shown, because the server tells only the page that was used last. It can also have a conversation shown in the main window. It names only the conversation, and only while its window is in front. The other calls belong to the main window and are refused here. That holds above all for taking what was opened with the app: the small window does not hear that something waits, and cannot take it or have it dropped. Links and files bring up the main window.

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
| Can a link do more than bring something in front of the person? | **No.** Some fifty hostile links gave nothing: other places, steps upwards, further fields, a line end, upper case, an address of another server. With a good one in the message box Enter sent nothing. 300 links in a row brought the window to the front once and opened no window |
| Can a file come along that the person did not choose? | **No.** Not beside a link in a second start, and not by a link to a file, a pipe or a device. A file that was swapped, or that changed while it was read, gave nothing. A second start with switches changed neither the address nor the rules of the one that ran |
| Who gets what was opened? | Only the server's page in the window itself. A page of another address, and one of the server without its rights, were refused and heard nothing. After signing out the page heard only that something waits. 99 MB arrived whole |
| Do links and files come from the system itself? | **Not shown.** That takes a packed app. The checks played the events of macOS. On both systems they used real second starts |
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
- On macOS the system brings the app to the front for each link, before the app can judge it.
- The app cannot tell whether somebody is signed in. The page knows, so an altered page of the server could take what waits without that. It could do as much once the person signs in.
- What was opened while no address of a server is known is lost on macOS, because the app starts again.
- Keeping the computer awake has no effect yet, because nothing works on it before it can be connected. Starting at sign-in is offered on macOS and Windows only.
- macOS lets two programs have the same keys and does not say so. There the app cannot tell that they are taken. On Linux with X11 it can tell. Wayland was not tried.
- Whoever ends the app and then chooses to stay, because of unsaved text in the main window, can lose what was written in the small one.
