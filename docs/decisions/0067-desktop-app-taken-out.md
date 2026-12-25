# 0067: The desktop app is taken out for now

Date: 2026-12-25

The owner put the desktop app on hold and then asked to take it out for now. It was unfinished: it could show a server's page, but not connect the computer or be packed. Every change still had to build it and keep to it.

**What is gone.** `apps/desktop` with Electron, its step on GitHub, and the part of the page that spoke with the app: linking a folder of this computer, showing a file in the file manager, notifications through the app, and links and files opened with it. The choice "This computer" under Location is gone too, because nothing could make it work.

**What stays.** The code in `packages/core/src/folders`, `packages/holder`, `packages/sandbox` and the protocol that was made for folders on a person's own computer. Folders on a runner ([0062](0062-folders-on-a-runner.md)) use much of it, and the rest is small and checked. The kind `desktop` of a computer stays in the protocol and in the database, so nothing stored has to change, and so do the rules that nobody else reaches such a computer.

**To bring it back.** Commit `0cd053f0` is the last one with the app. Reverting the change that added this record brings back the app and its part of the page. Records [0053](0053-desktop-app.md), [0055](0055-files-of-a-linked-folder.md), [0058](0058-linked-folder-on-the-server.md), [0059](0059-what-a-computer-asks.md) and [0061](0061-undo-on-the-computer.md) say how it was meant and what was proven.
