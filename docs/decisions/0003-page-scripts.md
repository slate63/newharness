# 0003: Scripts in model-written pages run only in Chromium

A page in the side panel must not be able to send anything to another host. The content policy stops every route but one: WebRTC ignores it. The `webrtc 'block'` directive had no effect in any browser tested. Chromium honours a separate header, `Connection-Allowlist: (); webrtc=block`, including in nested frames. Firefox 162 and WebKit 27.2 do not.

The spec's rule is: "if a page can still reach another host, HTML pages are shown without script". So the server allows scripts in Chromium 161 and later, where the block was demonstrated, and shows pages without script elsewhere, with a note saying why. `tests/browser-proofs` checks all three.

Removing the WebRTC constructor from the page first was rejected: a page can get a fresh copy from a nested frame.

The session cookie is scoped to `/api`, so requests for side-panel items never carry it.
