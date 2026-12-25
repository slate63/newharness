# Architecture

This page shows how the parts fit together. It is for people who read or change the code. [CONTRIBUTING.md](../../CONTRIBUTING.md) says how to set up and how to propose a change.

The other pages here:

- [Protocol](protocol.md): the messages between the interface and the server, and how to add one
- [Storage](storage.md): tables, folders, secrets
- [Security model](security-model.md): what is trusted, what is checked, and where
- [Testing](testing.md): which test runs when
- [Extending](extending.md): adding a model program, a settings page, a skill, a service
- [Releasing](releasing.md): how the image is built and published

## The idea in short

- One server, run by its owner. People use it from a browser.
- The interface in `apps/web` knows nothing but the protocol. It has no other way to the server.
- The part that holds people's data, the core, has no network. Everything that enters or leaves goes through a small second process, the network helper.
- What a model writes is never run by the core. It runs in the command sandbox or is interpreted by the built-in shell.
- The server runs no model. It speaks to a model program that somebody runs ([record 0013](../decisions/0013-no-built-in-engine.md)).

## The processes

```mermaid
flowchart LR
  Browser --> Helper[Network helper]
  Helper --> Core
  Core --> Helper
  Core --> Database[PostgreSQL]
  Core --> Sandbox[Command sandbox]
  Core --> Shell[Built-in shell]
  Helper --> Outside[Model programs and hosts]
  Runner[Runner on another computer] --> Helper
```

| Process | Code | What it does | Network |
|---|---|---|---|
| Entry point | `apps/server/src/entry.ts` | Reads the settings, starts the others, confines them and stops them together. When one ends, all end, so that Docker starts the whole again | None of its own |
| Network helper | `packages/nethelper/src/main.ts` | Listens on the one port. Opens every connection to the outside, after checking it against the policy, and logs it | All of it |
| Core | `apps/server/src/core-main.ts`, `packages/core` | Accounts, conversations, tools, files, jobs, everything else | None |
| PostgreSQL | started by the entry point | Keeps the tables. Not started when the administrator uses a PostgreSQL server of their own | None, a private socket |
| Command sandbox | `packages/sandbox` | One confined process tree for each command, and for each MCP server that is a program | None, or a private socket to allowed hosts |
| Built-in shell | `packages/engine` | Interprets commands where the kernel cannot confine programs. Also the built-in git | None |

### Two containers or one

The sample Compose file starts two containers from the same image, with `NH_ROLE=core` and `NH_ROLE=network`. The core's container has `network_mode: none`. They share one volume with private sockets ([record 0004](../decisions/0004-two-containers.md)).

`docker run` starts one container without `NH_ROLE`, and the entry point starts both halves in it. Then it has to keep the core off the network itself. It tries, in this order:

1. a network namespace of its own, which is empty (`confinedCommand` in `confine.ts`);
2. a system call filter that refuses to open network connections (`no-network.c`);
3. neither. The server still starts and says so in its log. The core then keeps to the helper only because its code does.

Before all of this, `launch.c` runs as the first program. When it is started as root it finds the user the server should be and gives up root for good.

### The private sockets

They lie in the run folder, `/run/newharness` in the image.

| Socket | Who listens | For |
|---|---|---|
| `core.sock` | Core | Requests from browsers and programs, passed on by the helper |
| `control.sock` | Helper | The core sends the network policy; the helper sends back a record of each connection |
| `egress.sock` | Helper | A proxy. The core asks here for every connection to the outside |
| `database.sock` | Helper | The way to a PostgreSQL server outside, when there is one |
| `holder.sock` | Helper on a runner | The connection from a runner to its server |

The helper reaches nothing until the core has sent a policy, and closes again when the core goes away.

### A runner

A runner is a second computer on which the commands of a workspace can run ([guide](../guide/computers.md)). It is the same image with `NH_ROLE=runner`. It has two processes: a network helper, which listens nowhere and connects to the server, and the **holder** in `packages/holder`, which has no network. The holder takes calls from the server, checks each one and carries it out on its own copy of the workspace. What goes between server and holder is encrypted from end to end and both sides prove a key, because a server at home often has no certificate. A runner that cannot confine commands refuses to start.

### The desktop app

`apps/desktop` holds an unfinished desktop app. Work on it is on hold, and nothing of it is released or in the image. The idea is a window that shows the page of the person's own server and offers it a few fixed calls, and a holder for folders on that computer. Some shapes in the protocol and in `packages/holder` exist for it. [Record 0053](../decisions/0053-desktop-app.md) has the reasons. Please do not build on it without asking.

## The packages

| Folder | What it is |
|---|---|
| [`apps/web`](../../apps/web/README.md) | The interface, in React |
| [`apps/server`](../../apps/server/README.md) | The entry point, the settings from the environment, the Dockerfile and the Compose files |
| [`packages/core`](../../packages/core/README.md) | The server's own logic |
| [`packages/protocol`](../../packages/protocol/README.md) | Every message that crosses a boundary, as Zod schemas |
| [`packages/runtime`](../../packages/runtime/README.md) | Speaks to model programs, mail servers and calendars |
| [`packages/sandbox`](../../packages/sandbox/README.md) | Starts confined processes |
| [`packages/engine`](../../packages/engine/README.md) | The built-in shell and the built-in git |
| [`packages/documents`](../../packages/documents/README.md) | Reads Markdown, sheets and slides. Used by the interface and the core |
| [`packages/nethelper`](../../packages/nethelper/README.md) | The network helper |
| [`packages/holder`](../../packages/holder/README.md) | Carries out a server's calls on a runner |

TypeScript is run directly by Node, without a build. Only the interface and the built-in shell are bundled, by `pnpm build`.

### What may import what

`pnpm lint` runs `scripts/check-boundaries.ts`, which fails when one of these rules is broken. The file is the full list. The main rules:

- **`apps/web`** imports only `protocol` and `documents` from the packages, and nothing of Node. Only `protocol-client.ts` opens connections. The service worker and `viewer/preview.ts` have narrow exceptions of their own.
- **`protocol`** imports nothing of Node, except the encrypted channel in `holder-channel.ts`. The interface never gets the files about holders.
- **`documents`** imports only `marked`. It has no files, no network and no clock.
- **`core`, `runtime`, `sandbox`, `protocol` and `holder`** do not import Node's network modules. `runtime` has two small exceptions, for types and for passing a connection on that the helper opened.
- **`core`** never imports the interface, React or an app. It imports `sandbox` only below `src/workspace/`.
- **`engine`** imports only its own protocol file and the libraries that do the interpreting. Nobody imports `engine`: it is a program that the core starts.
- **`holder`** opens no connection, and uses only those parts of `core` that `core` exports by name.
- **The libraries for mail and calendars** are imported in `packages/runtime/src/mail.ts` and `dav.ts` only.

```mermaid
flowchart TD
  Web[apps/web] --> Protocol[protocol]
  Web --> Documents[documents]
  Server[apps/server] --> Core[core]
  Core --> Protocol
  Core --> Documents
  Core --> Runtime[runtime]
  Core --> SandboxPackage[sandbox]
  Core --> Nethelper[nethelper]
  Runtime --> Protocol
  Holder[holder] --> Core
  Holder --> SandboxPackage
  Holder --> Nethelper
  Holder --> Protocol
  Engine[engine] --> Protocol
```

`core` uses `nethelper` as a library, for the client side of its sockets. The helper itself runs as a process of its own.

## How the core is put together

`startCore` in `packages/core/src/core.ts` makes the lasting parts once: the database, the secrets, the accounts, the model connections, the workspaces, the skills, the MCP servers, the loop. They are passed around as `Services`.

Most of what people see as a function of the app is a **feature module**: an object with a name and a `create` function, listed in `packages/core/src/features.ts`. A feature can add:

- `handlers` for methods of the protocol, `routes` for plain HTTP, `uploads` and `upgrades`;
- `finds` and `reads`, so that the tools `find` and `read` can look at something new without a new tool;
- `hosts` that the network helper may reach, each for one purpose;
- `hooks` into the loop, such as "before each turn" or "after a tool";
- `outsideText` and `privateText`, which tell the permission checks what a conversation holds;
- `start`, `upkeep` (at the start and once a day), `remove` (for a person who deletes everything) and `close`.

`create` must not start or open anything. Two features that give the same method stop the server at its start. An error in a hook is logged and stops nothing, with one exception: when `beforeTool` fails, the call is refused.

## How a request travels

```mermaid
sequenceDiagram
  participant B as Browser
  participant H as Network helper
  participant C as Core
  participant D as Database
  B->>H: WebSocket message
  H->>C: over core.sock
  C->>C: session, access, role, shape
  C->>D: query in the person's own schema
  D-->>C: rows
  C-->>B: result with the same id
  C-->>B: events to every open page of the person
```

1. The helper checks the host name of the request and passes it to `core.sock`. It writes the address of the client itself, so a browser cannot claim another one.
2. `server/http.ts` finds the session from the cookie, or the API key.
3. `server/dispatch.ts` runs the method. It is the only way to run one, for browsers, for API keys and for the assistant. The checks and their order are in [Protocol](protocol.md#what-is-checked-and-in-which-order).
4. The handler gets the checked values and the caller. The caller holds the person's `UserSpace`, and a handler reaches personal data only through it.
5. What changed goes out as events. `users/bus.ts` sends an event to one person's pages, to those that have a certain conversation open, or to everybody.

## How a message travels

1. The page calls `conversations.send`.
2. The loop claims the conversation, so that two quick messages cannot both start. A message sent while the model works waits in line, up to 20 of them, and is read between two steps ([record 0020](../decisions/0020-send-while-working.md)).
3. When the conversation has no **prefix** yet, one is built: instructions, tool definitions, the list of skills, and background such as memories. It is written down word for word.
4. The message is saved as an event.
5. The loop renders the events into messages for the model and waits for its turn at the model.
6. The reply streams back through the helper. The page sees each piece as a `conversation.delta` event. The whole reply is saved as one event when it is complete.
7. If the reply holds tool calls, they are run one after the other, their results are saved as events, and the loop goes back to step 5.

One model serves one person at a time, with as many requests at once as its connection allows. Within a priority, whoever was served longest ago comes next: first chats, then jobs, then titles and other small work (`models/queue.ts`, [record 0016](../decisions/0016-requests-at-once.md)). Where a model program allows it, its cache is emptied when the person changes.

## The agent loop

The loop is `packages/core/src/conversation/engine.ts`. Chats, agent work, jobs and helpers all use the same one.

**The history decides.** `nextStep` in `render.ts` looks only at the events of the present branch and answers with one of four things: ask the model, run these tool calls, start a call that the person asked for, or done. Nothing about the state of a run has to be saved, so work can go on after a restart.

**The history only grows.** Events are added and never changed. A branch is a second event with the same parent. Adding an event never changes how the earlier ones are rendered. That keeps the cache of the model program valid, which matters a lot on hardware at home.

**The prefix is frozen.** It is replaced only for a stated reason, each with a name in the event: the model changed, the instructions changed when the person next speaks, the window or the way pictures are handled changed, commands moved to another computer, the web or helpers were switched on, the model could not call tools, or the conversation was compacted.

**Making room.** Tool results are cut at 5% of the window, at most 13,000 tokens, and the whole result is saved in a file that the model can read. Later, older results are collapsed to one line, except the newest five. When the window fills to the level the person set, 80% at first, the model writes a summary and a new prefix begins with it.

**When a model does badly.** These limits are in the code, not in the prompt:

| What happens | What the loop does |
|---|---|
| The arguments of a call do not fit | Tries to repair them, or tells the model what is wrong |
| Three failed calls within ten replies | Goes over to one shell command per reply, written as plain text, if there is a place for commands |
| The same call three times in a row | Refuses the next one |
| 40 steps that brought nothing new | Warns the model, and pauses ten steps later if that did not help |
| The limit of turns, 200 at first | Pauses and says so |
| An unfinished task list | Sends the model back to it, twice at most without progress |

**Tools.** There are 13, and this list is meant to stay short: `read`, `run`, `search`, `edit`, `write`, `todo`, `delegate`, `panel`, `call_tool`, `find`, `activate_skill`, `ask_user` and `note`. Not every conversation gets all of them. Each is made with `defineTool` in `packages/core/src/tools/`. Tools of MCP servers are reached through `find` and `call_tool`, so that a server with many tools does not fill the window.

**Permissions** are decided before a tool acts, in `packages/core/src/permissions/`. See [Security model](security-model.md#permissions).

## Where commands run

Everything a conversation does to files and commands goes through one interface, `Workspace` in `workspace/workspace.ts`. For commands it asks `Engines`, which takes the first place that can do it:

1. the runner the person chose for the workspace;
2. the command sandbox;
3. the built-in shell;
4. nowhere, with a reason that the person and the model are told.

A runner that is away stays chosen. The commands are not run somewhere else instead.

## Storage for each person

Each person has a schema of their own in the database and a folder of their own on the disk. No statement names a schema by hand: a `Database` object belongs to one schema. Incognito conversations live in a database in memory. [Storage](storage.md) has the details.
