# 0030: Mail, calendar, contacts and files in the server's own code

Date: 2026-12-23

People want the assistant to read their mail and calendar. MCP servers for that are mostly programs, and those need the command sandbox, which many home servers do not have. Signing in the way Google and Microsoft prefer needs an app registered with them. An app password needs neither. So the server speaks to these servers itself: IMAP and SMTP for mail, CalDAV, CardDAV and WebDAV for the rest.

This record covers the lowest layer, the connections. There is no account to set up yet, no screen and nothing the assistant can use.

**Four libraries, none of which may connect.** The network helper is the only way out, so a library is used only if it works on a connection it is given. Before anything was built, `net.connect`, `tls.connect`, every name lookup, `fetch` and the function below them all were replaced by ones that throw. imapflow, nodemailer and tsdav logged in, searched, stored, moved, sent and listed calendars all the same. The tests keep running that way, and also show that the same libraries do trip the wire when they are left to connect by themselves. node-ical, which will read calendars, comes with the code that needs it and has to pass too. Its function that fetches an address is already forbidden by `pnpm lint`, which also keeps the other three inside `packages/runtime/src/mail.ts` and `dav.ts`.

**We encrypt, not the libraries.** One function wraps a connection for mail and for the rest, and nobody may write before it has looked at the certificate. imapflow has a place for such a function. nodemailer has none: for STARTTLS it calls `tls.connect` itself on the connection it was given, and greets the server before anybody could compare the certificate. So the three lines before the encryption are spoken here, and nodemailer gets a connection that is already encrypted.

**The password.** Mail is always encrypted. With STARTTLS only a greeting and the request for it go out first. If the server does not offer it, refuses it, slips something in before it or claims that the person is signed in already, the connection ends and the password was not sent. For calendars and files the sign-in goes only to a host and port the person agreed to, with the same scheme as the address they gave.

**No redirect to another server,** not even to one that was agreed to. A calendar server may name an agreed second host in its list, as iCloud does. Being sent on in the middle of a request is a different matter: there the server alone would decide where the password goes. If a provider turns out to need it, this has to be looked at again. A redirect within the same server is followed for reading only.

**A home server's own certificate** is taken when its SHA-256 is the agreed one. Then it is the only one: a certificate from a public authority is refused in its place, because a change is what the person should hear about. Name, date and signer no longer count for it. Without an agreement the usual rules hold. Whether such an agreement is offered at all, only for private addresses, is decided where accounts are set up.

**A server may be hostile.** The libraries limit a single answer, at one gigabyte or more, and not how many come. So limits are set lower, and the bytes and the time of each thing asked for are counted below the encryption. Past them the connection is cut. Compression is off, because packed bytes would be counted before they grow. Mail: 50 MB, 200 parts, 100 KB of header lines, looked at before the mail is fetched. A mail beyond that still shows up in a search.

**A line break in a header field is refused,** in every field, also as one of the rarer characters some programs take for one. A comma that would turn one receiver into two is refused as well.

**Everyone or nobody.** If the outgoing server turns down one receiver, the mail goes to none. The usual way, sending to the rest, would differ from what the person agreed to. If the connection breaks after the whole mail was handed over, the answer is "uncertain", and nothing is tried again.

**Nothing removed by accident.** On an older mail server, removing one mail removes every mail marked for removal, also by other programs. There the mail is only marked.

**What the servers learn about us.** The name NewHarness for mailboxes. Not the name, system or version of the machine.

Turned down: `ical.js`, for its licence, and `webdav`, which brings its own connections.

Not shown yet: no real provider was contacted. The tests use small servers of their own.

Checked by `packages/runtime/src/mail.test.ts`, `packages/runtime/src/dav.test.ts`, `packages/runtime/src/fetch.test.ts` and `packages/nethelper/src/nethelper.test.ts`.
