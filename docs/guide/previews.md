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

Scripts run in Chromium-based browsers from version 161. Firefox and Safari show the page without its scripts, because they cannot yet keep a script from reaching other hosts.

Paths that begin with `/` mean the folder of the page. The server makes them fit. A few things do not work:

- `location = "…"` in the middle of a script leads nowhere. `location.href = "…"` works.
- Workers that load further files by a path that begins with `/`.
- IndexedDB, service workers, and frames inside the page.
- What a page keeps in `localStorage` or in cookies lasts until it is loaded anew.

A page that needs a program of its own, such as a development server, cannot be previewed yet.
