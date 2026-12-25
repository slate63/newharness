# 0003: Scripts in model-written pages run only in Chromium

A page in the side panel must not be able to send anything to another host. The content policy stops every route but one: WebRTC ignores it. The `webrtc 'block'` directive had no effect in any browser tested. Chromium honours a separate header, `Connection-Allowlist: (); webrtc=block`, including in nested frames. Firefox 162 and WebKit 27.2 do not.

The spec's rule is: "if a page can still reach another host, HTML pages are shown without script". So the server allows scripts in Chromium 161 and later, where the block was demonstrated, and shows pages without script elsewhere, with a note saying why. `tests/browser-proofs` checks all three.

Firefox is added when three things are true: a release has `security.connection_allowlists.enabled` on by default, its bug 2097582 is closed, and `tests/browser-proofs` passes there. WebKit does not know the header.

Where the script does not run, the note offers to ask the assistant for a sheet instead, which needs no script of a model.

A page whose script runs has no origin, so the browser gives it no `localStorage`. The app's file `page-storage.js` stands before everything else in it and takes its place. It hands what is entered to the page around the frame, which has it kept with the item, and hears of it when the item is changed elsewhere. This opens no way out: the frame says only names and values, the page around it knows itself which item they belong to, and they are stored and given back as data. A page that says more than 50 things in a second is not heard any more. What is entered in a page with a password field, or in an earlier version, is not kept.

Removing the WebRTC constructor from the page first was rejected: a page can get a fresh copy from a nested frame.

**In the desktop app such pages show without scripts for now.** Electron 45.8.2 has Chromium 156, which knows the header but does not carry it out well: a page that uses WebRTC in such a frame takes the whole window down with it, because the engine ends the process of the page. Chrome 156 by itself does the same, tried on 2026-12-25 with the checks of `tests/browser-proofs`. Without WebRTC the checks pass. So 161 stays the first version, and the app gets scripts with the first Electron whose Chromium is that new and passes.

The session cookie is scoped to `/api`, so requests for side-panel items never carry it.
