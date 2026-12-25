# 0038: Telling a person who has no page open

Date: 2026-12-23

Most servers stand at home, at a private address without a certificate. Browsers show no notifications there, and a phone in a pocket has no page open at all. So a question from the assistant could wait for hours. Record 0022 settles whether a person is told. This one is about how somebody is reached who is not at a page.

**Through ntfy or a webhook.** Both work without a certificate, need no account with anybody and no service of this project. Turned down: a relay run by the project, because it would see everyone's messages and every server would depend on it.

**Off until two people have agreed.** The administrator allows a host, and a person adds a device there with their password. An API key can do neither. A device is a way out that stays, so whoever got in for a moment must not be able to leave one behind. For the same reason all devices pause when all sessions of a person end at once, until that person tests them from a browser.

**A host allowed for notifications opens nothing else.** The list of private addresses for models counts for every purpose, and every member may save a model connection to what is on it. A phone's ntfy server beside a NAS would have become reachable for all of that. So notifications have a list of their own, with one host and one port in each entry. The network helper opens a private address on it for the purpose `notify` alone. The other way round, an address allowed for models is not open for notifications. The answer of a host is never shown, only its number, so that nobody can use a device to read another machine.

**The administrator can allow the host in the dialog** in which they add their own device, with a tick that names it. Otherwise the first thing they would see is a refusal. A private address needs a second tick. A tick belongs to the host it was given for and is gone when the address in the field changes. A member sees no ticks and no list. They learn yes or no for a host that they name.

**The text begins at "nothing".** A new device only says that something is waiting. The message is read by whoever runs the server that carries it, and it shows on a locked screen, which others see too. A person who wants the title or the beginning of the text chooses it, beside an example of each and a sentence that names who reads it. Saying more asks for the password, saying less does not. Incognito conversations stay at "nothing" whatever is chosen.

**Nothing is answered from a notification.** There are no buttons for yes and no. A locked screen proves nobody's identity, and a card has to be read before it is agreed to: it names the command, the host or the change. The message only leads to the conversation, where the usual rules hold.

**The topic of ntfy is shown once.** Whoever knows it can read along, so the server makes it from 24 random characters and never shows it again, like an API key.

**Through the browser itself where there is a safe address.** Browsers and installed apps can be told while their page is closed, through a push service of their maker: Google, Mozilla, Apple or Microsoft. There is no other way to reach them. So it is off until the administrator switches it on, and only those four can be reached, whatever address a page names. The text is encrypted for that one browser, and every message is filled up to the same length.

- *It belongs to a session.* Adding a browser asks for no password, because the page has to repair its push address by itself when the browser changes it. In return it ends with the session: signing out removes it, and a session that ends in another way gets one last sentence that says so and nothing about any chat. A phone that somebody else signs in to must not go on showing the news of the one before.
- *Every message shows something,* also one that cannot be read, because browsers take the permission away from an app that stays silent.
- *Safari shows the message without our script* where it can. The text has the form it knows, and other browsers get the same text through the service worker.
- *Without a new dependency.* The encryption is short, uses what Node has, and was compared byte for byte with the example of its standard.

**What is given up.**

- A message can come once too often after a restart of the server, and what happens in offline mode is not told later.
- The link in a message leads to the address at which the device was added. Away from home that address may not open.
- ntfy.sh, and Google and Apple behind its apps, can read what a person chose to send that way. The dialog says so before anything is saved.

**Not tried yet:** a real phone, the real push services, the real ntfy.sh and a real Gotify. The tests use a pretended server that takes the same requests.

Checked by "a browser whose page is closed" in `tests/unit/server/server.test.ts`. Code: `packages/core/src/notices/`, `apps/web/src/notices/`.
