# 0030: Mail, calendar, contacts and files in the server's own code

Date: 2026-12-23

People want the assistant to read their mail and calendar. MCP servers for that are mostly programs, and those need the command sandbox, which many home servers do not have. Signing in the way Google and Microsoft prefer needs an app registered with them. An app password needs neither. So the server speaks to these servers itself: IMAP and SMTP for mail, CalDAV, CardDAV and WebDAV for the rest.

This record covers the connections and what an account is on this server. People add one from the list of services, where an entry is shown once somebody has signed in with it and used it.

**Four libraries, none of which may connect.** The network helper is the only way out, so a library is used only if it works on a connection it is given. Before anything was built, `net.connect`, `tls.connect`, every name lookup, `fetch` and the function below them all were replaced by ones that throw. imapflow, nodemailer and tsdav logged in, searched, stored, moved, sent and listed calendars all the same. The tests keep running that way, and also show that the same libraries do trip the wire when they are left to connect by themselves. node-ical reads calendars and passed as well. Its function that fetches an address is already forbidden by `pnpm lint`, which also keeps the other three inside `packages/runtime/src/mail.ts` and `dav.ts`.

**We encrypt, not the libraries.** One function wraps a connection for mail and for the rest, and nobody may write before it has looked at the certificate. imapflow has a place for such a function. nodemailer has none: for STARTTLS it calls `tls.connect` itself on the connection it was given, and greets the server before anybody could compare the certificate. So the three lines before the encryption are spoken here, and nodemailer gets a connection that is already encrypted.

**The password.** Mail is always encrypted. With STARTTLS only a greeting and the request for it go out first. If the server does not offer it, refuses it, slips something in before it or claims that the person is signed in already, the connection ends and the password was not sent. For calendars and files the sign-in goes only to a host and port the person agreed to, with the same scheme as the address they gave.

**No redirect to another server,** not even to one that was agreed to. A calendar server may name an agreed second host in its list, as iCloud does. Being sent on in the middle of a request is a different matter: there the server alone would decide where the password goes. If a provider turns out to need it, this has to be looked at again. A redirect within the same server is followed for reading only.

**A home server's own certificate** is taken when its SHA-256 is the agreed one. Then it is the only one: a certificate from a public authority is refused in its place, because a change is what the person should hear about. Name, date and signer no longer count for it. Without an agreement the usual rules hold. Such an agreement is possible only for a server at a private address. It is refused when an account is saved without one, and looked at again for each connection: if an account has one server at home and one outside, the one outside needs a certificate that everybody trusts. A name is judged by itself, not by the address behind it, so a home server that is called `nas.example.com` needs a proper certificate or another name.

**A server may be hostile.** The libraries limit a single answer, at one gigabyte or more, and not how many come. So limits are set lower, and the bytes and the time of each thing asked for are counted below the encryption. Past them the connection is cut. Compression is off, because packed bytes would be counted before they grow. Mail: 50 MB, 200 parts, 100 KB of header lines, looked at before the mail is fetched. A mail beyond that still shows up in a search.

**A line break in a header field is refused,** in every field, also as one of the rarer characters some programs take for one. A comma that would turn one receiver into two is refused as well.

**Everyone or nobody.** If the outgoing server turns down one receiver, the mail goes to none. The usual way, sending to the rest, would differ from what the person agreed to. If the connection breaks after the whole mail was handed over, the answer is "uncertain", and nothing is tried again.

**Nothing removed by accident.** On an older mail server, removing one mail removes every mail marked for removal, also by other programs. There the mail is only marked.

**An account is a kind of connection.** It stands beside the MCP servers, is switched on, agreed to and removed as they are, and to the rest of the app it is one more of them, inside the server and without a process. So permissions, cards, history and rules about what may leave a conversation hold without a second version of each.

**An account is always one person's own.** It cannot be shared, by an administrator either, and only the list of services adds one. It cannot be edited: what it names was agreed to together with the password, so another server means another account. The password can be entered again. If the servers or the user name of a saved account change, its password is deleted first.

**Adding one tries it first.** Every part, that is mail, calendars, contacts and files, is signed in to at the same time and has 20 seconds. The parts that work are saved, and the answer says of each what was found or what is wrong. When none works, nothing is saved. Mail that can be read but not sent is saved for reading.

- *Open only for the trial.* The hosts, and a private address that an administrator ticked, are let through in the network helper's memory while the trial runs. They reach the saved lists only when the account is saved, and then only those of the parts that work.
- *An unknown certificate at home* comes back as a question with its SHA-256. The password was not sent. One account can have one such certificate. A public server never leads to that question.
- *The servers of a provider come from the list on this server,* never from the request. Only "Another provider" names its own. A calendar link has to lie at the provider it is given for.
- *Nextcloud* has a page of its own for this, where the person agrees and an app password is made. The addresses that it names have to be at the server that was asked, otherwise the person would be led elsewhere to sign in, or the password sent there. What it gave is kept in memory for 20 minutes at most, for the person who began, because it gives it only once.
- *Not sent without encryption* outside the home network, and at home only to a listed address. The screen says so before.

**The screen** says what the server said of each part, in its sentences, and keeps it there until the person closes it. It works out the servers from what is typed, so that they are named before anything is contacted, and asks for a private address before the server has to refuse it. That is only for convenience, and the server decides. An agreed certificate is sent again by itself only while the servers stay the same. A server at home with its own certificate cannot use the page of a Nextcloud, because that sign-in knows only certificates everybody trusts. Its person makes an app password there and takes "Another provider".

Not offered: calendars at GMX and WEB.DE and files at Fastmail and mailbox.org, whose addresses nobody has confirmed. Mail at Outlook.com and Microsoft 365 takes no app password, so only a published calendar can be read there.

**Each connection is compared with what this person agreed to.** The network helper keeps one list for everybody. If that were enough, an account of one person could reach a host that only another one opened. So the host and the port are looked at before anything is dialled. The account is looked up again for each use, so switching it off counts at once, also for a call that waited on a card.

**One mailbox connection for each account,** closed after a minute without use and never used for anybody else. Calls do not wait for each other, because a card can stay open for days.

**One card, not two.** A tool that always shows its own card, such as one that sends a mail, gets no other card before it. It cannot be set to "Allow", and only a person in a browser can answer.

**The password in what a server says.** A mail server can repeat what it was sent, and its words are shown to the person and to the model. So the password is taken out of every error first, also in the forms it travels in. The words of an unexpected error are not logged at all, only its kind and where it happened. This does not cover a server that changes the password before repeating it.

**A mail goes out only after the person agreed to exactly that mail.** The assistant writes a draft into the mailbox, where the person can also go on with it in their own program. Sending takes only the id of a draft, fetches it, and makes the card from those bytes. After the yes it is fetched again and compared, and then these bytes are sent, without the Bcc lines. The recipients the server is given are the ones on the card.

- *Our own reader for the draft.* Another program can have written it, and mail programs disagree about loosely written mails. Then one text could stand on the card and another reach the recipient. So this reader is strict: two subjects, a mark between parts that only begins like one, single line ends, an unknown encoding or a list of recipients that can be read in two ways, and the draft is not sent from here. The person is told to use their mail program. A library that makes the best of everything would be the wrong tool.
- *Everything is shown:* each text, the bare address of each recipient before the name, where replies go when that is somewhere else, every other part as a file, hidden text, text between the parts, invisible characters and header lines that nothing else speaks of. HTML and plain text are shown as one only when they say the same. A plain text that differs only by the marks for bold is shown twice, which is better than leaving one out. Not shown are the lines that say how the mail is built and which mails it belongs to. More than 100,000 characters cannot be agreed to here.
- *Addresses with letters outside of ASCII* are not sent to, because a letter of another alphabet can look like one of ours. The part after the @ is written in its ASCII form.
- *The copy in Sent keeps the Bcc lines,* because it is the person's own record. At Gmail none is made, since Gmail does that. If the copy fails, the draft stays.
- *A draft that is marked as deleted counts as gone.* On an older server a draft that was sent, or replaced by another program, stays there with that mark.

**The app can write to the person** at the account's own address, without a card, because there is no recipient to choose. Such a mail is marked, so that it starts no work here. If it is not certain that it arrived, it counts as sent and is not repeated.

**Files are listed, fetched, stored and moved, and never deleted.** A path is always below the address of the account: `.`, `..` and a slash in disguise are refused before anything is sent. Whether something is already at a place is looked up first, and the server is also told not to replace anything, because some file servers ignore that. Replacing a file has to be asked for by the assistant in so many words, and the card for handing over a file shows it. That card comes every time. So that nothing gets around it, a field marked for a file takes only the path of a file, for every MCP server, and not contents that the model wrote out itself. A folder is listed up to 500 names, and one whose list is longer than 2 MB not at all, because reading it would hold up everybody.

**Calendars.** The assistant can list, add, change and delete events.

- *Events with guests are left alone.* A calendar server writes to the guests by itself when such an event changes or goes, and nobody would have agreed to that. So the text of the event is looked at right before each change, also for a guest hidden behind a folded line, small letters or a single carriage return. Events that repeat are left alone too.
- *Only the version that was seen is changed.* An id holds a short mark of the version the assistant read, and the server is told which version it may replace. An id counts only for a file directly inside one of the person's calendars. Otherwise a wrong one could delete a whole calendar, because the password could.
- *Times* are written as UTC and whole days as dates. A time without a zone, or with one that nobody here knows, counts as the person's own, and the list says so for the second.
- *Reading happens in a process of its own,* with five seconds and 512 MB, as for web pages. That includes the server's list around the events. A series is worked out for the days asked for and at most 2,000 times.
- *node-ical* reads the events and works out series. It passed the test above, and it runs where no network can be reached. Changes are made to the lines of the event itself, so alarms, colours and whatever else this app does not know stay as they were.
- *A calendar that is only a link* can be read by anyone who has the address. So the address is a secret like the password: it is encrypted, taken out of every answer, and entered again rather than shown. What was agreed to and what is shown is only its server. It is fetched without a sign-in, follows no redirect to another server, and is kept in memory for 15 minutes.

**Contacts** can be found by name, address or company, and not changed. A small reader of our own takes names, addresses, numbers, company and birthday out of the cards, in the versions 2.1, 3.0 and 4.0. It runs in the same process apart as the calendar. The whole address book is fetched for each search and looked through here, because a server need not find "Müller" when asked for "Muller". Only the fields that are shown or searched are asked for. A server that ignores this sends the pictures as well, and an address book that is then larger than 10 MB cannot be read. At most 20 people are shown. Groups are left out.

**What the servers learn about us.** The name NewHarness for mailboxes. Not the name, system or version of the machine.

Turned down: `ical.js`, for its licence, and `webdav`, which brings its own connections.

Not shown yet: no real provider was contacted. The tests use small servers of their own.

Checked by `tests/e2e/services.spec.ts`, `apps/web/src/connectors/account.test.ts`, `tests/unit/connections/accounts.test.ts`, `tests/unit/connections/add-account.test.ts`, `tests/unit/connections/account-send.test.ts`, `packages/core/src/personal/read-draft.test.ts`, `tests/security/mail.test.ts`, `tests/unit/connections/account-files.test.ts`, `tests/unit/connections/account-calendar.test.ts`, `tests/unit/connections/account-contacts.test.ts`, `packages/runtime/src/mail.test.ts`, `packages/runtime/src/dav.test.ts`, `packages/runtime/src/fetch.test.ts` and `packages/nethelper/src/nethelper.test.ts`.
