# Security model

This page says what the server trusts, what it does not, and which part of the code holds each line. [SECURITY.md](../../SECURITY.md) says what counts as a security problem and how to report one. [Privacy](../privacy.md) lists what can leave the server.

There has been no outside security review yet.

## Who is trusted with what

| Who | Trusted with | Not trusted with |
|---|---|---|
| The person who runs the machine | Everything. They can read what is stored | |
| An administrator in the app | Settings, accounts, shared connections, the audit log | Other people's conversations: no method of the protocol gives them |
| A signed-in person | Their own data | Anybody else's, and the server's settings |
| An API key | What its person may do, less what needs a browser | Passwords, keys, answers to permission cards |
| The model | Nothing | Its text is shown, its tool calls are checked, its commands are confined |
| Web pages, files, MCP servers | Nothing | Their text is data, also when it gives orders |
| A runner | The files of the workspaces that run there | What it sends back is checked like the work of a stranger |

The main idea is that **no protection rests on the model behaving well.** A model can be talked into anything by a text it reads. The instructions tell it to treat such text as data, but the walls below hold when it does not.

## The boundaries

```mermaid
flowchart LR
  Browser -->|session| Helper[Network helper]
  Helper --> Core
  Core -->|policy| Helper
  Helper -->|listed only| World[Other hosts]
  Core -->|own folders only| Commands[Sandbox or built-in shell]
  Commands -->|allowed hosts only| Helper
  Core -->|opaque frame| Pages[Pages the model wrote]
```

## The network helper

The helper in `packages/nethelper` is the only process that listens and the only one that connects. The core runs without a network where the system allows that. [Architecture](architecture.md#two-containers-or-one) says how, and what happens where it does not.

Each connection to the outside states a **purpose**, such as `model`, `connector`, `search` or `sandbox`, and the person it is for. The helper decides by the purpose:

- A purpose has its own list of hosts, sent by the core. Until the core has sent one, nothing is reachable.
- A host that is not on the list is refused before its name is looked up. So a made-up name cannot carry anything out through the name service.
- After the lookup, the decision is made again on the addresses found, and the connection goes to exactly those. A name cannot lead somewhere else a moment later.
- Every connection is logged, with the person, the purpose and the host.

**Private addresses,** such as those of devices at home, are blocked. An administrator can list one, for example for a model program. That never helps web pages, certificates and the browser window: for them private addresses stay closed even when listed. IPv4 addresses hidden inside IPv6 ones count as what they are.

**Offline mode** leaves only model programs at listed private addresses.

**Coming in,** the helper checks the host name of each request, which stops other sites from reaching the server through a name of their own (DNS rebinding). It overwrites the headers that say who the client is, and believes a proxy only when the administrator named it.

## Signing in

The code is in `packages/core/src/accounts/`.

- Passwords have at least 10 characters and are hashed with Argon2id: 64 MB of memory, 3 passes.
- An unknown name takes as long as a wrong password.
- After four wrong passwords there is a wait of 5 seconds, which doubles up to 15 minutes. It counts for each account name. It also counts for each address, but only behind a proxy that the administrator named, because otherwise all addresses may look the same.
- Sessions end after 7 days without use and after 30 days in any case. Only a hash of the token is stored.
- The cookie cannot be read by scripts (`HttpOnly`) and is not sent from other sites (`SameSite=Strict`). Signing in and the connection of a page are refused when they come from another site's page.
- Sensitive actions need the password again, and the second factor if there is one. The definition is `sensitive` beside the handler.
- A changed password ends the other sessions and the API keys.
- There is no open registration. Accounts come from the setup code in the server's log, which is good for 10 minutes, or from an invitation, which is good for 7 days.

## Keeping people apart

- Each person has a schema in the database, a folder in the data folder and a folder of workspaces.
- A handler gets the person from the session, never from the request. See [what is checked](protocol.md#what-is-checked-and-in-which-order).
- Each person has their own processes for MCP servers, with their own secrets.
- Where a model program allows it, its cache is emptied between two people, so that nobody can measure what another person wrote.
- `tests/unit/server/isolation.test.ts` calls every method of the protocol with another person's ids. A method that is missing there fails the test.

Below `/s/` a copy that its owner shares with anyone is shown without a session, as fixed HTML without script ([record 0064](../decisions/0064-address-for-anyone.md)).

There are two wanted exceptions: a copy that somebody shares, and a folder that an administrator offers to several people.

## Files

All file tools go through `Workspace`. A path is followed step by step, and a link that leads out of the allowed folders is refused. Some names are protected, and commands and tools cannot write them: the hooks and settings of git, start files of shells, and the settings folders of editors and assistants. A file there could make a program do something later, outside the sandbox.

## The command sandbox

`packages/sandbox` starts each command with bubblewrap ([record 0002](../decisions/0002-command-sandbox.md)). A command gets:

- its own namespaces, no rights, an empty environment and no `/proc`;
- the system's programs, readable only;
- the folders of its workspace or its chat, and nothing else of the server;
- a system call filter that refuses new namespaces, mounts, debugging of other processes, `io_uring` and unusual sockets;
- no network. If hosts are allowed for the workspace, there is one socket to a proxy that lets only those through.

Leaving the sandbox cannot be approved by anybody, in any mode.

At its start the server really runs a command in the sandbox to see whether it works. It does not guess from the version of the system.

End a sandboxed process only with `endSandboxed`. A plain `kill` can leave the command running.

## The built-in shell

Where the kernel cannot confine programs, there is no sandbox. Then no program is run for the model at all. The built-in shell interprets the commands ([record 0031](../decisions/0031-built-in-shell.md)). One process is started for each command, and it has several walls around it:

1. The interpreters themselves: a shell written in JavaScript and Python in WebAssembly.
2. Deno, without any permission.
3. Limits of the kernel: no open files, no new processes, no written files. The core reads them back before it sends anything of the person.
4. A system call filter, where the kernel has one. The settings say when it is missing.
5. The core, which answers only requests on a short list and checks each path.

This is a strong guard rail and not a guarantee. If somebody breaks out of the interpreter and of Deno, only the kernel's limits and the filter are left.

MCP servers that are programs do not run on such a server. They need the sandbox, here or on a [runner](../guide/computers.md).

## A runner

A runner joins with a code that works once and for an hour. After that both sides prove a key at each connection, and what they say is encrypted from end to end. The server trusts it with the files of the workspaces that run there, and with nothing else. File names, sizes and results from a runner are checked as if a stranger had sent them. A runner refuses to start when it cannot confine commands.

## Permissions

The person chooses a mode: plan, ask, accept edits or auto-run. `packages/core/src/permissions/` decides for each action. "Always allow" covers a program with its subcommand, in one workspace, and is never offered for shells and interpreters. Commands that destroy things ask in every mode.

Permissions are there for the person, so that they know what happens. They are not the wall. The list of destructive commands can be got around by writing a command differently, and that is acceptable only because the sandbox stands behind it.

## Text from outside

Anything the person did not write is **outside text**: web pages, results of tools, attached files, project files, instruction files in a workspace, reports of helpers.

- It is marked as a source for the model by `asSource` in `conversation/source.ts`, and cannot close that mark itself. Use this function whenever such a text goes to the model.
- When a conversation holds outside text, cards that ask for a change say so, and a memory waits for the person's yes.
- When it holds web text or something private, a call to an MCP server can need a card although it was allowed before (`permissions/leaving.ts`).
- The web tools open only addresses that the person wrote, that a search found, or that stand as a link on a page that was read. A link that leads to another site asks first, and so does more when the conversation holds something private. This holds in every mode, for helpers and for jobs. [What is protected, and what remains](../guide/web.md#what-is-protected-and-what-remains) has the details for users.
- A feature that brings in a new kind of text says so with `outsideText`, and with `privateText` when it is something of the person's. Forgetting that opens a hole, so look for it in a review.

Not covered: names of MCP tools, the short descriptions of skills, and memories and project notes that the person agreed to. The model sees those without a warning on later cards.

## What the browser runs

**The interface** runs only its own script. Its content policy allows none from elsewhere and none inside the page. Replies of the model are cleaned before they are shown, and pictures from other sites are not loaded.

**Items in the side panel** are shown in a frame with no origin. A page there cannot read the interface, has no cookies and may load only the libraries that come with the server.

Scripts of the model's pages run only in browsers based on Chromium 161 or later. The reason is WebRTC: it ignores the content policy, and only there has the block been shown to work ([record 0003](../decisions/0003-page-scripts.md)). Other browsers show the page without its script, and say why.

**Previews** of programs that run in a workspace come through an address with a random part, in a frame of the same kind ([record 0041](../decisions/0041-preview-and-terminal.md)).

## Secrets

They are encrypted on the disk and never sent to a browser. A command of the model does not get them, and an MCP server that is a program gets only its own. [Storage](storage.md#secrets) says how they are kept, and what that does not protect against.

## What is not protected

- **Against the person who runs the machine.** They can read the database, the files and the keys.
- **Against somebody with a copy of the whole data folder.** The key lies beside what it opens.
- **On the way through a home network without https.** Passwords and conversations then travel unencrypted. An administrator can set up a [safe address](../guide/address.md).
- **Against a fault in the kernel.** Sandbox and server share one.
- **Against hosts that were allowed.** A command that may reach a host can send it the files it sees.
- **Against what a person agrees to** on a card.
- **Against wrong answers.** A page can still mislead a model.
- **In the model program.** What it logs or keeps is up to it.
- **In development.** `pnpm dev:server` confines nothing. Do not use it for anything real.

## Before you change something here

A change to the sandbox, to the permission rules or to the list of destructive commands needs the maintainer's word first. Open an issue. Such a change comes with a test in `tests/security/` or a changed core test, and never with a weaker one. [Testing](testing.md) says how to run them.
