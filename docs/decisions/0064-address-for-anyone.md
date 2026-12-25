# 0064: An address for anyone

Date: 2026-12-25

A copy ([record 0036](0036-shared-copies.md)) could be shown only to people with an account. A person can now make an address that opens one without an account.

**Off until the administrator turns it on, separately.** The setting `sharing` has a value of its own for it, `address`, and changing it needs the administrator's password. With any other value every such address answers as if it never existed. The settings and the dialog say whether the address reaches only the home network or the internet. The server opens nothing to the internet for it.

**The address is the permission.** It holds 24 random bytes. The server stores only their SHA-256, gives the address out once, and writes neither to its log. A slow hash would add nothing, because the secret cannot be guessed. A share that is taken away from anyone loses its address for good; giving it back makes a new one.

**It always ends,** after 7, 30 or 90 days. What nobody signs in for is easily forgotten.

**The page is fixed HTML without script.** The server draws the Markdown itself. It has no sanitiser, so raw HTML in a text is shown as text, and a picture becomes a link: loading it would tell another host who reads the page. The page's policy allows no script, no form and no outside connection. Turned down: sending the interface to strangers. It is a large program made for people who are signed in.

**An item is drawn in the isolated frame,** at an address that lasts ten minutes and asks all of it again when it is opened. A page's own script never runs there, in no browser. The frame's address is used again while it lasts at least five more minutes, and at most 200 are open for strangers, so that they cannot push out those of the people here.

**Nobody is signed in there.** The route reads and sets no cookie, so the owner sees what a stranger sees. It answers GET and nothing else.

**One answer for nothing.** Unknown, ended, withdrawn, switched off, or an owner whose account is disabled: the same 404 with the same bytes.

**Limits.** 60 requests a minute for one copy, and as many openings of the frames of its items. 120 for one sender, only where the server can tell senders apart ([record 0001](0001-milestone-0-proofs.md)). The last eight copies stay drawn in memory for ten minutes, so that many requests do not read the disk again. At most ten answers of one copy are on their way at once, and one is broken off after two minutes, because whoever asks and does not read would fill the memory. Each request asks first whether the copy may still be seen.

**Given up.** Whoever has the address can pass it on, and the server cannot tell who opened it. Links inside a document do nothing, because no script on the page hears the click.

**Checked by** `tests/unit/server/server.test.ts`.
