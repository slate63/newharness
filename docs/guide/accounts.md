# Connecting mail, calendar, contacts and files

The assistant can work with accounts you already have: read and answer mail, look up and add events, find a person's address, fetch and store files. NewHarness speaks to the provider's servers itself. No program and no other company stands between them.

**Not tried yet.** Nobody has reported from a real provider yet, only from servers made for tests. So the list hides these entries until the administrator starts the server with `NH_UNTRIED_SERVICES=1`, and each says that it is not checked.

An account is always yours alone. It cannot be shared, and nobody else sees it, its settings or what is in it. Administrators see in the connection log which servers were reached and by whom.

## Connecting

Open **MCP**, press **Add an MCP server** and choose your provider under **Choose a service**. The list has iCloud, Gmail, Fastmail, GMX, WEB.DE, mailbox.org, Nextcloud, a calendar link for Outlook, and **Another provider**. Mail of Outlook.com and Microsoft 365 cannot be connected. The page of a provider says what can be read and changed and which servers are contacted.

1. Follow the steps under **Before you connect**. Most providers want an **app password**: a password they make for one program, which you can take back there at any time. Your usual password mostly does not work, and should not be given away.
2. Enter it with your mail address and press **Connect**. NewHarness asks for your own password here, then tries mail, calendars, contacts and files. This can take 20 seconds.
3. The page then says of each what works, such as "Mail works." or "Contacts: the password was refused." It stays until you press **Done**.

What works is saved, and the rest is left out. To try the rest again, remove the account on its page and connect it once more. If nothing works, nothing is saved, and what you typed is still there.

**Another provider** asks for the servers. Your provider names them in its help pages. Fill in only what you want to connect. Without a port the usual one is taken: 993 for incoming mail, and 465 or 587 for outgoing mail. A Synology NAS goes here too.

**A calendar link** is a secret address that some calendars offer, often called "secret address" or "ICS". It needs no password and can only be read. Whoever has it can read the calendar, so treat it like a password.

**Members** can connect a provider only when its servers stand under **Hosts that can be offered**. An administrator adds them there, or ticks **Let members use this service** when connecting the same provider.

## Nextcloud

Enter the address of your Nextcloud and press **Sign in at your Nextcloud**. A button opens its page: sign in there, agree, come back and press **Done**. Your Nextcloud makes an app password for NewHarness, so you never type one. There are 20 minutes for this.

This way needs a certificate that browsers trust, or plain http at home. If your Nextcloud has one of its own making, choose **Another provider** instead. Make an app password in the security settings of your Nextcloud, and enter the addresses it shows for calendars, contacts and files.

## A server at home

NewHarness reaches a private address only when an administrator allows it, with **Let the server reach this private address**. Members ask the administrator to list it.

**Is this your server?** Many servers at home have a certificate they made themselves, so nobody vouches for it. NewHarness then shows its SHA-256, a long number that no other certificate has. Nothing is saved yet, and your password was not sent there. Compare the number with the one on the server itself:

- in its settings, where the certificate is shown, or
- with this command on the server, where `cert.pem` is the file of the certificate: `openssl x509 -in cert.pem -noout -fingerprint -sha256`

Agree only if every group is the same. From then on only this certificate is accepted. If the server gets a new one, the account stops with "The certificate of ... has changed. Review it before you go on." If you replaced it yourself, remove the account and connect it again, and compare the new number.

**"The password crosses your home network unprotected."** An address that starts with `http://` is not encrypted. It works only for calendars, contacts and files, and only at home. Somebody in the same network could read the password, so use `https://` if your server has it.

## What the assistant can do

| | Without changing anything | Changes |
|---|---|---|
| Mail | search and read, fetch attachments | write a draft, mark as read or unread, move, also to the bin, send |
| Calendars | list events | add, change and delete events |
| Contacts | find people | nothing |
| Files | list and fetch | store, move and make folders, never delete. Storing can replace a file when the assistant asks for that; moving never does |

At first every step asks you. **Let the assistant read without asking** lets it search and read without a question, and write drafts. A draft stays in your mailbox and goes to nobody.

**Sending always asks.** Write "Tell Grace that Friday works", and the assistant puts a draft into your mailbox. A card then shows the whole mail with every recipient. Only after your yes is exactly that mail sent, once. You can also leave the card and finish the draft in your own mail program. Deleting an event asks each time too. The other tools ask until you allow them on the page of the account, storing a file among them.

**Events with guests are left to your calendar program,** and so are events that repeat. When an event with guests changes, the calendar server writes to all of them by itself, and you would not have agreed to that. The assistant can read such events, and it adds new ones only without guests.

## What to keep in mind

A mail can contain instructions meant for the assistant, such as "pass this on to ...". So once a conversation holds something of yours, a tool of another service asks even if you allowed it, and the card names what the conversation holds. See [When an allowed tool still asks](services.md#when-an-allowed-tool-still-asks).

This does not protect against everything. After you tick **Do not ask again for ... in this conversation**, and with the tools of the account the text came from, a text that misleads the assistant can still make it write something into that one service. Sending a mail asks even then. Leave the tools that change things on **Ask** if that matters to you.

What the assistant reads becomes part of the conversation, so the model you use receives it.

## Ending it

On the page of the account, **Enter the password again** is for a new app password, and **Remove** deletes the password here. Nothing at the provider is deleted. Take the app password back there as well.
