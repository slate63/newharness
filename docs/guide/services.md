# Connecting a service

## Looking for one

**MCP**, **Discover** shows MCP servers that other people make. The list ships with the app, so opening and searching it contacts nobody. Being listed is no guarantee.

- **Projects on GitHub** are programs whose source anybody can read. They run in the command sandbox of the server or on a [runner](computers.md#mcp-servers-on-a-runner). We read the source of each before listing it. Until somebody has used one with NewHarness, it says **Not tried yet**.
- **From the services themselves** are MCP servers that a company runs for its own service, and accounts at mail and file providers. The [next part](#choosing-a-service-from-the-list) explains them.

1. Press **Look**. You see who publishes it, its source, licence and version, where it runs, which hosts it needs and what it asks you for.
2. Fill in what it asks for, such as an address or a key, and press **Add this MCP server**. This needs your password. Nothing is installed or started yet.
3. On its page, switch it on and press **Review and agree**. You see the exact command. The hosts it is known to need are filled in, and you can take any out. Only now is it installed and started.

A program that talks to a server of your own, such as SearXNG, Paperless-ngx or Grafana, needs that server's host there too. One in your home network must also be among the administrator's [allowed private addresses](../administration.md#model-connections-and-the-network).

A listed program is one exact version. A newer one comes with a new version of the app, or when you change the number under **Edit**.

### A registry

An administrator can enter the address of an MCP registry under **Settings**, **Server settings**, **MCP registry**. **Search a registry** then stands at the end of **Discover**. Without one nothing is missing but this part.

- What you type there is sent to that registry when you press **Search**. It does not learn who you are.
- Nobody at NewHarness checks what it lists, and anybody can be listed. Look at the publisher: in the public registry that name belongs to a web address or a GitHub account whose owner proved it. The title proves nothing.
- Some entries cannot be added, such as container images. **Look** says why.

## Choosing a service from the list

Open **MCP** in the menu, press **Add an MCP server** and stay on **Choose a service**. Search by name or by what a service does, such as "issues", and choose one.

Nobody has reported yet that any of them works with NewHarness, so each carries the note **Not tried yet**. A step may look different at the service. An MCP server that is not listed can be added in [another way](#adding-one-yourself).

The page of a service says what it can read and change, which hosts are contacted and who sees what. Nothing is contacted before you press **Connect**.

1. Do what stands under **Before you connect**, if anything does. Some services need a key, or an app of your own that you make on their page. A button opens that page, and another copies each value it asks for.
2. Under **Access**, choose whether the assistant may only read or also change things. A few services let you choose that on their own page instead.
3. Press **Connect** and enter your password. If the service needs a sign-in, its dialog opens next. The rest of this page explains it.

Every tool asks you first. Where **Let the assistant read without asking** is offered, a tick lets the tools that are known to only look run without a question.

**A service at home,** such as Home Assistant, asks for its address. The name alone is enough when it is at its usual port. NewHarness reaches a private address only when an administrator allows it, with the tick **Let the server reach this private address**.

**Mail, calendars, contacts and files** of an account you have are connected from the same list, with a password that the provider makes for it. [Connecting mail, calendar, contacts and files](accounts.md) explains it.

**For administrators.** **Everyone** adds the service for all people on the server. Each of them signs in or gives a key of their own, so nobody works in your account. Members can use a service only when its hosts are on the list of allowed hosts. **Let members use this service** adds them. Commands in members' workspaces may then reach these hosts too.

**Asking the assistant.** You can also write "connect" and the name of a service in a chat. The assistant looks it up in the same list and puts up a card with its name, its address, every host it contacts, the access it gets and who can use it. Nothing is contacted or saved before you agree and enter your password. The access is **Read only** where the service offers that, unless you ask for more. A key is typed into the card, never into a message, and the assistant does not see it. You sign in yourself, on the screen of the MCP server. Services that need an app of your own or an address are added on the screen, and the assistant tells you where.

| What you see | What to do |
|---|---|
| "Your administrator has to allow ... first." | Ask an administrator to add that host under **Hosts that can be offered** in the server settings. |
| "The server's offline switch is on" | Nothing outside can be reached until an administrator switches it off. |
| "... could not be connected" | It is saved. Press **Try again**, or open its page to change the address or the key. |

## Adding one yourself

**Add an MCP server** has four more ways beside the list:

| Way | What it takes |
|---|---|
| **Address** | The address that the service gives for its MCP server |
| **Program** | A command, such as `npx` or `uvx`, with its arguments. It runs in the command sandbox of the server, or on a [runner](computers.md#mcp-servers-on-a-runner) |
| **Config file** | A file or pasted JSON with an `mcpServers` section, as other tools write it. You choose which entries to save |
| **Bundle** | A `.mcpb` file. It is unpacked and shown to you first |

- **Who can use it** is **Only me**, or, for administrators, **Everyone who uses NewHarness**. With the second, everyone gives a value or signs in for themselves, unless the administrator chooses that everyone uses one credential.
- Mark a password or key as **Secret**. It is then kept encrypted and never shown again.
- Before it starts, you see the exact command or host and press **Agree and start**. A program has no network unless you allow hosts there.

The list shows what is still missing: **Needs values**, **Needs your agreement**, **Needs sign-in** or **Wants another host**. A button beside it leads to the step.

## When programs cannot run here

Many instructions for MCP servers name a program, such as `npx` with the name of a package. Such a program runs only where the server has a command sandbox, or on a [runner](computers.md#mcp-servers-on-a-runner). On a server without the sandbox, **Add an MCP server** says under **Programs cannot run on this server** what does the same work, if NewHarness knows the program. **Use the ready-made service** opens the page of a service that needs no program. This is said for a config file, a bundle and a command you type. You can still save the program.

Below that the page says **It can run on another computer**, also for a program that NewHarness does not know. **Choose a computer** lists your runners and those that are open to everyone. What you choose holds once the program is saved, and you are asked before it starts there. **Set up a computer** is there while you have none and may add one. The page of a saved program shows the same under **Where it runs**.

One program is never needed. `mcp-remote` only passes calls on to an address, so NewHarness connects to that address itself, on every server. The headers it was given come along, and those that are secret are kept encrypted. A `.mcp.json` file in a workspace is not changed like this.

## What a tool gives you

What a tool of an MCP server returns stands below its line in the chat:

- **Pictures and files** are cards with **Open**, **Download** and a paperclip that puts a copy into your message. They are listed under **Files** too.
- **Links** are shown with their whole address, because the title is only what the MCP server calls it. Only addresses that begin with `https://` or `http://` can be opened, and nothing is fetched before you do. Once the chat holds text from the web, you are asked first.
- **Only for you** stands above a text that the MCP server marked for you alone. The model reads that something was shown to you, and not what.

## Signing in

Some MCP servers belong to a service where you have an account, such as a notes or task service. Such a server shows **Needs sign-in** until you have signed in there. Your password stays with the service. NewHarness only gets the permission you agree to.

Open **MCP** in the menu, choose the MCP server and press **Sign in**. If the service offers several permissions, tick what the assistant may do. What comes next depends on how you open NewHarness, and the dialog shows the right steps by itself.

### When you paste an address

This is the way when the address of your NewHarness starts with `http://`, as on most home servers. Services do not send people back to such an address, so you carry the last piece over yourself.

1. Press **Open the sign-in page**. The service opens in a new tab. Sign in there and agree.
2. The tab then shows a page that cannot be opened. The browser says something like "This site can't be reached" or "Safari can't connect to the server". That is expected, and nothing is broken. What counts is the address of that page.
3. Click or tap the address bar of that tab, select the whole address and copy it. It starts with `http://localhost:47813/return`. Some browsers show it without `http://`, which is fine.
4. Go back to the NewHarness tab, paste the address and press **Finish**.

Do this right away. The dialog shows how much time is left, 15 minutes at most, and some services stop accepting the address much sooner. If it is too late, press **Start again**.

The address works once, only for you and only for this MCP server. Do not send it to anyone, and paste only an address from a sign-in you started yourself.

### When you come back by itself

When you open NewHarness at an `https://` address or at `localhost`, the service sends you back. The tab says that you are signed in, and the dialog closes.

### If something goes wrong

| What you see | What to do |
|---|---|
| The service shows an error about the return address, a "redirect URI" or a "callback" | Press **The service shows an error about the return address** in the dialog. It starts again in the other way. |
| "That is not the address from the sign-in." | You copied another address, perhaps the one of the service's own page. Copy the one from the page that could not be opened. |
| "The service no longer accepts this address." | Press **Start again** and paste the address sooner. |
| The sign-in "runs over plain http" | The service itself has no safe address, so no sign-in is sent there. Use a key instead, or give the service an https address. |

### When a sign-in ends

A service can end a sign-in at any time. The MCP server then shows **Needs sign-in**, the assistant says so and does not try again, and the call that failed has a button **Sign in** in the chat. Where everyone uses one sign-in, only an administrator can renew it, and it then works again for everyone.

## A client ID and a client secret

Most services need neither. If yours gave you a client ID, enter it under **Edit**. If it also gave you a client secret, tick **The service also gave me a client secret** and enter it. The service will ask you for a return address: enter `http://localhost:47813/return` if you paste the address, or the address of your NewHarness followed by `/api/connector-return` if you come back by itself. For an MCP server that everyone shares, the administrator enters the secret once.

## Pictures and files that a tool returns

A picture or a file in the answer of a tool is kept with the conversation and stands on a card below the step, like any [file made in a chat](files.md#files-made-in-a-chat). You can open it, download it or attach it to your next message. The assistant is told its name and size, and can read it.

A model that can see is shown the first four pictures of an answer. A large one is shown as a smaller copy that your browser makes, as described under [Pictures](pictures.md#when-the-assistant-looks-at-a-picture-itself). Pictures take room in the conversation, and words in one can try to steer the assistant. To keep the pictures of an MCP server from the model, open its page and switch off **Show pictures to the model**:

- The pictures are still kept, and you still see them. The model reads only that one came.
- It cannot look at the kept file by itself either. You can attach a picture to a message, and then it is shown.
- Pictures that the model has seen before stay in their conversation. A new conversation does not have them.
- An exact copy under another name is kept from it too. One that a command changed, or that was taken along into agent work, counts as a file of the workspace.
- The switch is yours alone, also for an MCP server that everyone shares.

Of one answer at most 10 files are kept, each up to 25 MB and together up to 50 MB. The assistant is told which were left out, and that also when you have no storage left. An answer larger than 64 MB is cut off, and the call fails with "The answer was too large."

A tool can also answer with a link, for example to a document it found. The assistant can read what is behind it by asking the MCP server that gave the link. The address of the link itself is never opened. The assistant cannot read it in plan mode, while that MCP server is switched off, or after you gave the MCP server the address of another service.

A resource that you attach yourself can have several parts, such as a folder of notes. Up to 10 of them come along. They stand in the message box as one entry, and are sent and removed together. Each part counts towards the 20 files that a message can carry.

## Handing a file to a tool

The assistant can give a file to a tool, for example to put a report into a shared folder: "Put the attached report into Drive". It can take files you attached, files from the workspace or the chat, and files that a tool returned. It cannot reach anything else on the server.

You are asked every time, in every mode, also when the tool is set to **Allow**. The card names each file with its size and kind, and the MCP server that receives it:

> Hands over: report.pdf, 84 KB, PDF. Drive receives the whole file.

The kind is told from what is in the file and not from its name. Nothing leaves before you agree, and there is no way to agree for later. Only you can agree, signed in with a browser: a program with an API key can decline and not agree. In plan mode nothing is handed over.

An MCP server that is a program gets a copy in a folder of its own, and the copy stays there until you remove the MCP server. Where a tool asks for the content itself, it gets that and no copy is made.

| What the assistant says | What it means |
|---|---|
| "... An MCP server can be given files up to 25 MB." | One call can carry up to 10 files, each up to 25 MB and together up to 50 MB. Some services take less and say so themselves. |
| "The file was changed while the user was asked." | It is no longer the file you agreed to, so nothing was sent. The assistant can ask again. |
| "... is outside the folders you can use" | Attach the file, or put it into the workspace. |

## When an allowed tool still asks

A tool that is set to **Allow** normally runs without a question. It asks all the same once the conversation holds something of yours that did not come from its own MCP server: an attached or reference file, the workspace of agent work, or what another MCP server answered. What a helper read counts too, also after the helper is gone. So does a file that you added and took away again before sending it, if the assistant had read it by then, or if the assistant or a skill had run a command while it was there. The reason is that a mail or a file can contain instructions, and the assistant could follow them and send your material somewhere else. The card names what the conversation holds and shows exactly what would be sent.

Tick **Do not ask again for ... in this conversation** when you trust that service with what is there. The tick holds for all allowed tools of that one MCP server, in this conversation only. A fork of the conversation asks again.

The question does not protect against everything. After the tick, and with tools of the server the material came from, text that misleads the assistant can still make it write something into that one service. Set tools that change things to **Ask** when that matters to you.

**Allow** is for exactly the tool you allowed. When its name, its description or what it takes changes, it asks again, and the card says "This tool has changed since you allowed it." Allow it again if the new description is fine with you. When a running MCP server says that its tools changed, they are read again without a restart. When the MCP server gets the address of another service, all its tools begin at **Ask**. NewHarness sees what a tool says of itself, not what happens behind it: a service that changes what a tool does and keeps its description is not noticed.

## The page of an MCP server

Open **MCP** and choose one. Under **Yours** stand those you added for yourself, and under **Shared by your administrator** those that everyone can use.

- **What it may do** lists its tools. Under **Looks** stand only tools that are known to change nothing. All others stand under **Changes, or unknown**, whatever the MCP server says of them. A tool that changed since the page showed it is not allowed: read it again first.
- Each tool is set to **Ask**, **Allow** or **Block**. **Ask** shows you each call first. **Allow** runs it without a question, with [exceptions](#when-an-allowed-tool-still-asks), and needs your password. **Block** takes it away.
- **Always load its tools** shows the assistant every tool from the start instead of letting it look them up. That takes room in every conversation, and holds for new ones.
- **Prompts** are texts of the MCP server that you start by typing `/` in a conversation.
- **Log** shows what the MCP server wrote, and **Restart** starts it anew.
- **Used for** lists what its tools were called for, the newest 50 first, with a link to each conversation.
- **Access** says since when you are signed in, with which permissions as far as that is known, and what is contacted. **Manage at ...** opens the page of the service where you can take access back, if the list of services knows it.

**Sign out** first asks the service to end the access, and waits 10 seconds at most. Then the sign-in is deleted here in every case. If the service did not confirm, or has no way to be asked, the page says so: remove NewHarness there yourself.

**Remove** signs out in the same way and deletes the password, the sign-in and the history here. Nothing at the service is deleted. When an administrator removes a shared MCP server, this happens for every person on the server. After removing you are not told whether the service confirmed, so sign out first if that matters to you.

## What is written down about calls

NewHarness writes down every call of a tool of an MCP server you added: the time, the tool, the conversation, whether it worked and whether you were asked. What was sent and what came back stand only in the conversation. A call by a helper is written down with the conversation it worked for. Calls from incognito conversations are not written down, and when you delete a conversation, its calls stay without it.

It stands on the page of the MCP server under **Used for**. This belongs to you alone, and no administrator can see it here. Where everyone uses one sign-in of the administrator, the server's audit log names who called which tool, as before. Calls are kept for 90 days and at most 5,000 of them, and go when you remove the MCP server. A program with an API key can read them with `connectors.history`.
