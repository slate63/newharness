# Previews

Look at a page of a workspace with its styles, pictures and scripts, while the assistant works on it.

## Open one

- In the files of a workspace, open an `.html` file and press **Preview**, or choose **Preview** in the menu of the file.
- Below a reply that wrote a page, press **Preview** with its name.

The page opens beside the conversation, or on a page of its own when no conversation of that workspace is open. **Full window** gives it the whole place. When a file in the folder of the page changes, the page is loaded anew by itself.

**Phone** and **Tablet** show the page at the width of such a device. Below the page stands how many errors it reported, and **Show** lists them.

When the preview was opened beside a conversation, the assistant hears with your next message that the page reported errors. It can read them, and the text that can be seen on the page, and repair what is wrong. It cannot see the page itself: attach a screenshot when it should.

A preview ends with **Stop**, when you sign out, ten minutes after the last page stopped showing it, and after twelve hours at the latest. It belongs to the browser that opened it. You can have ten at a time; the eleventh ends the oldest one.

## What a page can and cannot do

The line above the page is always there: the page was made by a program or a model, so never type a password into it.

A page reaches the files in its own folder and below, and nothing else: not the internet, not your account, not another preview. So a page that loads a library from another address does not find it. Put the library into the workspace. Files and folders whose name begins with a dot, links, and files above 50 MB are not given out.

Scripts run in Chromium-based browsers from version 161. Firefox and Safari show the page without its scripts, because they cannot yet keep a script from reaching other hosts. Links to other hosts are plain text there.

Paths that begin with `/` mean the folder of the page. The server makes them fit. A few things do not work:

- `location = "…"` in the middle of a script leads nowhere. `location.href = "…"` works.
- Workers that load further files by a path that begins with `/`.
- IndexedDB, service workers, and frames inside the page.
- What a page keeps in `localStorage` or in cookies lasts until it is loaded anew.

## A program on a port

A development server that the assistant runs in the background, or that you start in a [terminal](terminals.md), can be shown the same way. The server passes each request on to it, and what it may do in your browser is what any previewed page may do.

- When the program opens a port, **Preview: port 5173** appears: above the message box for a program of the assistant, above the terminal for one of yours. Press it.
- For a port that was not found, press **Preview a port** beside the command or in the terminal, and type its number. After you load the page of NewHarness anew, this is the way for all ports that were found before.

While nothing answers on the port, the preview says so and looks again every two seconds. When the program answers again after a pause, the page is loaded anew. When one of your files changes, a development server that can do so changes the page by itself. For any other, press **Reload**.

- The program has to listen on `localhost`, on a port from 1024 to 65535. Port 3128 is taken.
- The preview ends when the program stops, and then shows the last lines that it printed. For a program in a terminal that is when the terminal ends.
- A server that cannot run programs safely, such as many a NAS, shows the button switched off. It needs a [runner](computers.md): another computer that you add in **Settings**, **Computers**. For now programs on a runner cannot be previewed yet.
- WebSockets work, so a page can be loaded anew by the development server itself.
- To another port of the same program lead addresses that begin with `/~` and its number, such as `/~8080/api`. One written out, such as `http://localhost:8080/api`, is refused. Many development servers can pass requests on to another port themselves, and that works too.

It makes no difference whether the program runs on the server or on [another computer](computers.md) that you chose for the workspace. When that computer is away, its programs cannot be shown.

What does not work:

- A redirect to another host or port. The preview says so.
- An `Authorization` header that the page sets does not reach the program.
- The program keeps its cookies, but a script in the page cannot read them.
- Pictures that a program sends as an endless row of single ones.
