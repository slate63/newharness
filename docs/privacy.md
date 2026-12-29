# Privacy

This is about a NewHarness server that you or your group run. The project runs no service and receives nothing from your server: no usage data, no crash reports, no accounts.

## What is kept, and who can see it

Your conversations, projects, files, memories, skills, workspaces and settings are stored on the server, in tables and a folder of your own. The administrator chooses where the server keeps them: on its own disk, on storage in their network, or on a PostgreSQL server they name. Other people with accounts cannot see them, and the interface shows them to no administrator. There are two exceptions, both below: the files in a folder of the server's machine, and copies you share yourself.

**Whoever runs the server can read what is stored on it,** because they control the machine. The sign-in page says so too. If that matters to you, run your own.

- **Passwords** are stored only as Argon2id hashes. Saved keys, tokens and header values are encrypted, with a key kept on the same server.
- **API keys** let your own programs use the server as you. Only a hash of each is stored, with its name, when it was made and when it was last used.
- **Your earlier chats** can be searched and read by the assistant when you refer to one. What it finds becomes part of the present chat, so the model of that chat receives it. If that model runs outside your network, you are asked first, once in each chat and for each machine. Inside a project only chats of that project are found, and elsewhere only those in none. Incognito chats and chats with an attachment marked private are never found, and nothing is searched from an incognito chat. You can switch this off, on the Memory page or by asking the assistant.
- **Memories you bring over** are read on this server. Nothing is kept before you press Keep. Only if you press "Split into facts" does a model get the text, and the page names its machine first.
- **Pictures you attach** are kept as they are, with everything your camera noted in them, such as the place. Of a large one your browser makes a smaller copy without these notes, and the model is shown only that copy. A picture that is small already, or that your browser cannot copy, goes to the model as it is, with its notes. The copy is deleted together with the picture. A picture in the workspace that the assistant looks at goes to the model in the same way: a small PNG or JPEG as it is, with its notes, and any other as a copy that your open page makes.
- **Incognito conversations** are kept in memory, and their attachments in a temporary folder on the server. They never go into the database. They are wiped when you close them or the server restarts. The model still receives their text.
- **Model programs you share.** A model program that several people use through a connection keeps text it has read to answer faster, for everyone who uses it. This server empties the model's slot between people where the program allows it, and stops showing how much was read from the cache. Someone patient could still learn from the speed of an answer that a text had been read before. For your own llama.cpp server, `--cache-ram 0` keeps it from holding older prompts.
- **Folders of the server's machine.** The administrator can offer folders that are already on the machine or NAS to people they choose. Everyone chosen for a folder sees the same files in it, and changes are for all of them. Your conversations about them stay yours. What the assistant reads there becomes part of the conversation, so the model you use receives it. What your assistant replaces or deletes there is kept in your own data for 30 days, so that you can put it back, also if you may not use the folder any more. Deleting your account or everything of yours leaves the files in the folder where they are. The audit log says which folders were offered and to how many people, not what was read.
- **Copies you share.** Once the administrator allows it, you can show a copy of one item or one chat to people here. The copy is kept apart from your own data, counts towards your storage, and is deleted when you withdraw it, when it ends or when you delete what it came from. What others kept or copied meanwhile stays with them. If the administrator allows that too, you can make an address that opens a copy without an account. Whoever gets the address can read the copy, with your username, until it ends or you withdraw it. The server stores only a fingerprint of the address and leaves it out of its log. The audit log says that you shared an item or a chat and with how many people, or with anyone who has its address, not its title. The [guide](guide/shares.md) says what a copy leaves out.
- **Web pages the assistant read.** Their text is kept with the conversation and deleted with it. Results of Brave and Tavily are not stored, only the pages that were read. The connection log holds the sites that were opened, not the full addresses or the search words. The [guide](guide/web.md#what-is-protected-and-what-remains) says what a web page can still find out.
- **What MCP servers were used for.** For each call of a tool: the time, the tool, the conversation, whether it worked and whether you were asked. Only you see it, on the page of the MCP server. It is kept for 90 days, at most 5,000 calls, and not for incognito conversations. Where everyone uses one credential of the administrator, the audit log also records who called which tool. Removing an MCP server deletes its saved password, its sign-in and this list, and asks the service to end the access. What the service itself stored stays there.
- **Accounts for mail, calendar, contacts and files.** An account is always personal and cannot be shared. Nobody else sees the account, its settings or what is in it. Administrators see in the connection log which hosts were reached and by whom, as for everything. Its password, or the secret address of a calendar, is stored encrypted and deleted when you remove the account. What the assistant reads there becomes part of the conversation, so the model you use receives it.
- **Help with setup.** With the built-in MCP server the assistant can look up your settings, model connections, MCP servers and the names of your work, and for an administrator the server's settings. What it looks up becomes part of the conversation, so the model you use receives it. Passwords and keys are never included. You can switch it off.
- **Devices for notifications.** For each: its name, its kind and host, what it may tell, and when it last worked. Its full address, topic, token, header and keys are kept encrypted. For a device that is told by e-mail, which of your mail accounts it uses. A notification waits on the server until it is sent, with no more words than you chose for the device. What waits for a device goes away with it.
- **Computers you add.** For each: its name, its kind and version, what it can run, its public key, and when it was last connected. Nobody else sees it unless an administrator opens their own to everyone here. They are removed when all your sessions are ended.
- **Tokens for git hosts.** Kept encrypted, sent only to the host they belong to, and never shown again. The assistant does not get them.
- **Work that starts by itself.** For each start its last 100 runs, and for 30 days what started a run, such as the text of a mail or a call. Only you see it.
- **Reviews.** What a review of changed files found, for 90 days and at most 100 reviews.
- **Logs.** The audit log records sign-ins, administrator actions, devices for notifications that were added or removed, and lines for work orders that were saved or switched, with their name, and the numbers of orders whose brief was approved or for which a file was released, all with the username and, for sign-ins, the network address. The connection log records each connection the server made for you: time, purpose, host, port and amount of data, but not the content. Administrators can read both. They stay after an account is deleted.

You can export your data and delete it under **Storage**. What you delete is gone from the server at once. As in most databases, traces can stay in the database's own files and logs until that space is used again. Deleting does not reach backups the administrator made, or copies kept by a model program or another service you connected.

## What can leave the server

These are all the routes. Each is off until the person named turns it on. All of them go through one part of the server, the network helper, and appear in the connection log, except where the table says so. A [runner](guide/computers.md) has a network helper of its own, and its connections appear in the log too.

| Route | Turned on by | Who sees what |
|---|---|---|
| A model on another machine, including the machine that runs Docker | The administrator, or a member within the allowed addresses, by saving a connection and switching it on | That machine receives the conversation text and attached files. A model for listening receives what you say, one for speaking the text it reads aloud |
| Searching a registry of MCP servers | The administrator entering its address, then a person pressing **Search** | That registry sees the search words and the server's address, not who searched |
| Installing an MCP server's package | Someone adding an MCP server that needs one and agreeing to run it | The npm registry or the Python Package Index sees the package name and the address of your NewHarness server, or of the runner if it is installed there |
| An MCP server that runs as a program here and uses the network | Its user, by allowing hosts for it | Those hosts see whatever the program sends |
| A remote MCP server, and signing in to it | Someone adding it, switching it on and agreeing | That service sees what the assistant sends to its tools, and each file you agree to hand over |
| The mail, calendar, contact and file servers of an account | The person whose account it is, by adding it, switching it on and agreeing to its servers and ports | Those servers see your user name and password, the address of your NewHarness server, and what is read, changed or sent there |
| A host a command may reach | A person, for one workspace, from the administrator's list | That host sees whatever the command sends |
| Cloning, fetching, pulling or pushing a repository | A person entering its address and starting the action | That git host, including your token if you gave one or saved one for this host |
| Getting the newest commits for [work orders](decisions/0068-software-factory.md) | A person switching on a line for them, with their password. The server then gets the newest commits by itself before an order begins, and again every few minutes while an approved one waits, until the line is switched off. It only fetches | That git host, including your token if you gave one or saved one for this host |
| Looking at, opening, answering and merging pull requests, and posting a review | A person opening the list or a page of them, or pressing the button. With **Watch** the server asks again by itself until the pull request ends or nothing has changed for 14 days, and with **Keep going by yourself** it also pushes | That git host, including your token and what you send |
| Fetching a skill, a plugin or a list of them, and looking for newer versions | A person pressing the button or opening a list they added. A plugin is looked at once a week only if they switched that on | That git host sees the repository and the server's address, and your token if you saved one for this host |
| A message to an address at a [fixed point](guide/hooks.md#send-to-an-address) of the work | A person saving it with their password, or agreeing to one that a plugin or a workspace brings | That address sees the point, the tool, the title of the conversation and how it went. With **Send the content too** it also sees what the assistant reads and writes there |
| Files and commands on a [runner](guide/computers.md) | A person choosing it for a workspace or an MCP server. The runner calls the server, not the other way round, so the connection log does not show this one | Whoever runs that computer can read the files that commands use there. What the commands contact sees that computer's address |
| Asking a git host whose token it is and what it may do | A person saving or testing a git host in the settings, with their password when it is saved | That git host, including the token |
| Searching the web | The administrator choosing a search service, then a person switching the web on for a conversation or a job, or starting research | That service sees the search words and the server's address. With SearXNG, your own server passes the words on to the search engines it is set up with |
| Opening web pages | The administrator allowing it and a person switching it on. Then an address the person wrote, a search, or a yes on a card. Starting research also opens what its searches find | Each site sees the server's address, the page asked for and the language set for the web |
| Looking for something new in a feed | A person saving a start that watches it. The server then asks at the times chosen there, until the start is switched off | That site sees the address of the feed and the server's address |
| Looking for something new in a repository | A person saving a start that watches it. The server asks once when it is saved, and then at the times chosen there, until the start is switched off | That git host sees the name of the repository and the server's address, and your token if you saved one for this host |
| Looking for new mail | A person saving a start that watches a folder of their mail account. The server asks once when it is saved, and then at the times chosen there, until the start is switched off | The mail server of that account, as named above for accounts |
| A notification by e-mail | A person adding a device for one of their own mail accounts, with their password. Each device says no more than "Something is waiting for you." until its owner chooses more | The mail server of that account, as named above for accounts. The mail goes to the account's own address and to no other, with the text, a link with the address of your NewHarness server, and the time |
| A notification to a browser whose page is closed | The administrator switching on the push services of browser makers, then a person adding that browser. Each says no more than "Something is waiting for you." until its owner chooses more, with their password | The push service of the browser's maker (Google, Mozilla, Apple or Microsoft) sees when a message came, that it was urgent, a code that stands for the chat, and the address of your NewHarness server. The text is encrypted, and every message has the same length |
| A notification to a phone or a program | The administrator allowing a host, then a person adding a device there. Each device says no more than "Something is waiting for you." until its owner chooses more | That ntfy server or the receiver of the webhook sees the text, a link with the address of your NewHarness server, and when it came. With ntfy.sh, its maker keeps it for a time, and for the ntfy apps from the app stores Google or Apple carries the text. The [guide](guide/notifications.md#who-reads-what) says more |
| The database, if it is not inside the container | The administrator, with `NH_DATABASE=external` | That PostgreSQL server stores everything but files and incognito conversations, and whoever runs it can read that |
| A name and a certificate for the server at home | The administrator choosing that way under **Address**, with a name, a token and a tick for the terms | The name service (DuckDNS or Cloudflare) sees your server's public address, the token, the name, and the private address it leads to. Let's Encrypt sees the public address and the name, and the name then stays in public lists of certificates. Renewing asks both again. The [guide](guide/address.md#who-learns-what) compares the ways |
| Checking for a new version | The administrator answering yes | The host of the version file sees the server's address and version. No such file is published yet, so there is nothing to check |

Two rules apply to all of them:

- **Private addresses are refused** unless the administrator has listed them or named them as the database (notifications have a list of their own, and a runner has the list of whoever runs it), so nobody can use the server to look around the network it is in. Web pages at private addresses are never opened, also when they are listed.
- **Members can only use hosts the administrator has listed.** This does not hold for web pages: once the administrator allows them, any public site can be opened, apart from those named under **Never open these sites**. A git host may also send the server on to another public host for a download. Your token does not go along.

**Offline mode** stops every route of the server except models at private addresses the administrator has listed, and the database, without which nothing works. It holds on every connected [runner](guide/computers.md) too: commands and MCP servers there reach nothing, and the runner itself only this server. A connection that was already open there or on the server is not cut off. A runner that is away learns of the change when it connects again, and one that was not updated since 2026-12-25 does not know offline mode.

To find a host, the server's machine looks up its name, as every program does. Whoever runs its name service can see which names are looked up.

### Not part of the server itself

- **Network storage.** If the administrator keeps the folders on a NAS, the machine that runs Docker sends the files there. This does not go through the network helper or its log.
- **A SearXNG server** that you run beside NewHarness contacts search engines itself. This does not go through the network helper or its log.
- **Docker** contacts its registries when you build or pull an image.
- **The sample reverse proxy** in `compose.proxy.yaml` contacts a public certificate authority to get a certificate. The domain name then appears in public certificate lists. This does not go through the network helper or its log.
- **A proxy of your NAS or a private network** such as Tailscale, used for a safe address, follows its maker's rules. Its maker learns the name and more, as the [guide](guide/address.md#who-learns-what) says. The name of its certificate is public. This does not go through the network helper or its log.
- **The model program** you connect to follows its own rules. Check whether it keeps logs or contacts anyone.

### In the browser

Pages come only from your server. The interface loads nothing from other hosts, and pages the model writes are shown in a frame that may not contact any. If you follow a link, or sign in to an MCP server, your browser goes there itself.

**Installing the app on Android** is done by the browser. Chrome sends the name, the icons and the address of your NewHarness server to Google for it, and other browsers may send them to their makers. The page says so beside the button **Install**. Putting it on the home screen of an iPhone, or only a shortcut on Android, needs none of that. The [guide](guide/phone.md) says more.

**Read aloud** uses only voices that the browser says work on your device, so the text of the reply is sent to nobody. Only if you choose the server's voice does the text go to the model for speaking that the administrator chose. Voices that a browser marks as its maker's online ones are never used. The [guide](guide/voice.md#voices) says more.

**Dictate** sends what you say to the model for listening that the administrator chose, or to nobody when the browser recognises speech on the device itself. The settings name the machine. The server keeps neither the sound nor a record of it. What the program with the model keeps is up to that program.

## What comes in

One port. Without signing in, anyone who can reach it can load the sign-in page, a health page that shows the status and version, and, on a server with an https address, a small file that tells an MCP server's sign-in service what NewHarness is. If the administrator allows an address for anyone, a copy that somebody shared that way can be read by whoever has its address, which holds a random part of 32 characters. Side-panel items are fetched by a random address that works for a short time, because the frame that shows them carries no session. The description of the [API](api.md) can be read as well; it is the same for every server of a version. While an administrator tries a [safe address](guide/address.md), a page and a connection for the check answer to whoever has its link, which holds a random token, works for ten minutes and ends with one report. With a certificate authority of your own, its certificate can be downloaded; it holds the names and addresses you entered, and no key. What is sent to `/share`, where a phone brings what you share to the app, is thrown away there unread. The address of a [start that another program calls](guide/starts.md#when-another-program-calls) takes a call only with its secret, and a [runner](guide/computers.md) is let in only with its key. Everything else needs a signed-in session or an API key.

## Check it yourself

An administrator can watch what the server really sends. These commands are run on the machine with Docker, in `apps/server`, and need no changes to the server. The container names are those of the sample Compose file.

**1. The part that holds your data has no network.** This should print only `lo`, which leads nowhere:

```bash
docker compose exec server ls /sys/class/net
```

This should fail without printing a page:

```bash
docker compose exec server curl -sm4 https://example.com
```

**2. Watch the one container that has a network.** Build a small image with `tcpdump`. This downloads Alpine Linux and `tcpdump`:

```bash
docker build -t newharness-tcpdump -f ../../tests/container/tcpdump.Dockerfile ../../tests/container
```

Then start watching. This shows everything except visits from browsers and the container's own health check. If you changed `NH_PORT`, put your port in place of 8080:

```bash
docker run --rm --net container:newharness-network-1 newharness-tcpdump -nn -q -l -i any 'not host 127.0.0.1 and not port 8080'
```

Use the server as usual in the browser, then press Ctrl and C to stop. A chat with a model on the Docker machine looks like this:

```
eth0  Out IP 172.19.0.2.49468 > 192.168.5.2.8121: tcp 197
eth0  In  IP 192.168.5.2.8121 > 172.19.0.2.49468: tcp 221
```

The first address is the container. The second is the model program, with its port at the end. To see which address your model program has:

```bash
docker compose exec network getent hosts host.docker.internal
```

**3. Compare.** Every other address should belong to a route that somebody turned on. The connection log under **Privacy** lists the same connections by name; an entry appears when its connection closes. You may also see:

- lines with `ICMP6` or `ARP`, which are the network's own housekeeping,
- lines with port 53, which are name lookups. Depending on the host, Docker makes these itself and they do not show.

If your model program uses the same port as the server, the filter hides it. To see all traffic, leave out everything after `-i any`.

**4. Try it with everything off.** Turn on offline mode and watch again. Only a model at a listed private address should be left.

This was last tried on 2026-12-21, with Docker 29.5.2 in a virtual machine on a Mac, up to step 3. In a chat on a fresh server, the only traffic apart from the browser was with the model program, and one housekeeping line.
