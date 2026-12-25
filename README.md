# NewHarness

NewHarness is an assistant for open-weight models that you run yourself. It is a server with a web interface: you and the people you let in sign in from a browser, and chat, tools, skills, projects, memory, connections to MCP servers, agent work and scheduled jobs all run on your server. The model runs wherever you choose, normally in a model program on your own hardware.

There is no hosted service, no third-party account and no telemetry. NewHarness is a working title; the final name is not chosen yet.

**Status:** version 0.1.0, with no numbered release yet. The newest build is published as `ghcr.io/slate63/newharness-server:edge`, or you can build it yourself.

## What it runs on

NewHarness is an ordinary Docker container, started with `docker compose`. The Docker image holds the program and what it needs. It is not a virtual machine or a disk image. The sample Compose file starts two small containers from that one image: one does the work and has no network at all, the other is the only one that can reach or be reached.

Records are kept in PostgreSQL. It runs inside the container unless you point the server at [your own](docs/administration.md#the-database) with `NH_DATABASE=external`. Files can be kept in [folders of your choice or on a NAS](docs/administration.md#folders-and-network-storage).

You need:

- Docker with Compose (tested with Docker 29 and Compose 5.8).
- A model program, such as Ollama, LM Studio, llama.cpp or vLLM, on the same machine or another one. The server connects to it and does not run models itself.

x86-64 is the platform for published images. On an Apple Silicon Mac, build the image locally as shown here.

## Quickstart

```bash
git clone https://github.com/slate63/newharness.git newharness
cd newharness
docker build -f apps/server/Dockerfile -t newharness-server .
cd apps/server
docker compose up -d
docker compose logs server | grep "Setup code"
```

On x86-64 you can use the published image instead of building one: leave out `docker build`, and put `NH_IMAGE=ghcr.io/slate63/newharness-server:edge` in `apps/server/.env` before `docker compose up -d`.

On Ubuntu, Debian and other hosts with AppArmor, load one profile first or the assistant cannot run commands. It takes a minute: see [AppArmor](docs/administration.md#apparmor-ubuntu-debian-and-others). Without it, only the built-in shell and the built-in git are there. Everything else works.

Then:

1. Open `http://<address of the machine>:8080`, for example <http://192.168.1.20:8080>. On the machine itself, <http://localhost:8080> works too.
2. Enter the setup code. It works for 10 minutes. If it has expired, reload the page and look at the log again for a new one.
3. Choose a username and a password of at least 10 characters. This is the administrator account.
4. Add a model, as below.

The server is open to your home network, without encryption: someone on the same network who listens in could read passwords. Do not forward its port from the internet. [Reaching the server](docs/administration.md#reaching-the-server) shows how to open it to one machine only, and [A safe address](docs/guide/address.md) how to add one with https.

## Start it with `docker run`

One container and one command. The image is `ghcr.io/slate63/newharness-server:edge`, for x86-64. `edge` is the newest build of the main branch. No sign-in is needed. On an Apple Silicon Mac, build the image as in the quickstart and put `newharness-server` in place of `ghcr.io/slate63/newharness-server:edge`.

**With the database inside the container:**

```bash
docker run -d \
  --name newharness \
  --restart unless-stopped \
  -p 8080:8080 \
  -v newharness_data:/data \
  -v newharness_database:/database \
  -v newharness_workspaces:/workspaces \
  -e NH_DATABASE=internal \
  ghcr.io/slate63/newharness-server:edge
```

**With your own PostgreSQL server**, version 15 or later. Make a user and an empty database for it [first](docs/administration.md#on-your-own-postgresql-server):

```bash
docker run -d \
  --name newharness \
  --restart unless-stopped \
  -p 8080:8080 \
  -v newharness_data:/data \
  -v newharness_workspaces:/workspaces \
  -e NH_DATABASE=external \
  -e NH_DATABASE_HOST=postgres.lan \
  -e NH_DATABASE_PORT=5432 \
  -e NH_DATABASE_NAME=newharness \
  -e NH_DATABASE_USER=newharness \
  -e NH_DATABASE_PASSWORD=choose-a-password \
  ghcr.io/slate63/newharness-server:edge
```

The connection is encrypted and the certificate checked. Add `-e NH_DATABASE_TLS=unverified` for a certificate the database made itself, or `-e NH_DATABASE_TLS=off` for a database without encryption.

**To use another port,** change the first number only: `-p 9000:8080` opens the server at port 9000.

**With folders of your own**, put their paths in place of the volume names, as below. The server runs as whoever owns the `data` folder. It needs to be able to read and write the folders, and no more than that: NAS systems that show `rwxrwxrwx` for everything are fine. `-e NH_USER=1026:100` picks another user.

### On a NAS

```bash
docker run -d \
  --name newharness \
  --restart unless-stopped \
  -p 8080:8080 \
  -v /volume1/docker/newharness/data:/data \
  -v /volume1/docker/newharness/database:/database \
  -v /volume1/docker/newharness/workspaces:/workspaces \
  -e NH_DATABASE=internal \
  ghcr.io/slate63/newharness-server:edge
```

**To let the assistant work in a folder you already have,** add a line like this one below the other `-v` lines, or leave it out. Nobody can use the folder before you [offer it to people](docs/guide/folders.md) in the settings:

```bash
  -v /volume1/papers:/offered/papers \
```

On many NAS systems the kernel cannot confine programs, and the log says `Command sandbox: not available`. MCP servers that are programs do not run there. Commands and skill scripts run in a small [built-in shell](docs/administration.md#the-built-in-shell) with Python instead. Everything else works. A PC or another Linux machine with Docker can do the rest for it, as a [runner](docs/guide/computers.md).

**An extra protection, if the log mentions it.** The server sends everything through one logged way out. Normally the kernel enforces that as well, so that even a flaw in the server could not get round it. Many NAS kernels let only root set that up. Add `--cap-add SYS_ADMIN` to the command, and a [small program](apps/server/launch.c) uses that right once, to put the part that holds your data where there is no network. It gives up root and every right before the server starts.

### So that the assistant can run commands

Docker's usual rules stop the command sandbox. To allow it, run the command in the `apps/server` folder of this repository and add `--security-opt seccomp=security/seccomp.json`. On a host with AppArmor, such as Ubuntu and Debian, also load the [profile](docs/administration.md#apparmor-ubuntu-debian-and-others) and add `--security-opt apparmor=newharness`. With Compose the first of these is set already.

### Afterwards

Then get the setup code, and go on as in the quickstart:

```bash
docker logs newharness | grep "Setup code"
```

| To | Run |
|---|---|
| Watch the log | `docker logs -f newharness` |
| Stop and start | `docker stop newharness` and `docker start newharness` |
| Get the newest image | `docker pull ghcr.io/slate63/newharness-server:edge`, then the next line |
| Change a setting or the image | `docker stop newharness && docker rm newharness`, then `docker run` again. Your data stays in the volumes or folders |

All settings are in the [administration guide](docs/administration.md#settings-from-the-environment).

## Connect a model

On the first screen choose **Enter its address**, or later open **Settings**, **Models**, **Add a connection**.

From inside a container, the machine that runs Docker is called `host.docker.internal`, not `localhost`. Its address is private, so tick **Allow this private address**; the server refuses private addresses that nobody has listed.

| Model program | Kind to choose | Address when it runs on the Docker machine |
|---|---|---|
| Ollama | Ollama | `http://host.docker.internal:11434` |
| LM Studio | LM Studio | `http://host.docker.internal:1234` |
| llama.cpp (`llama-server`) | llama.cpp server | `http://host.docker.internal:8081`, when started with `--port 8081` |
| vLLM | vLLM | `http://host.docker.internal:8000` |
| Anything with OpenAI-style `/chat/completions` | OpenAI-compatible endpoint | Its address |
| Anything with Anthropic-style `/messages` | Anthropic-compatible endpoint | Its address |

The last two are formats that many local programs can serve. They do not mean those companies' services: conversations go only to the address you enter.

Whether a model can see pictures is taken from Ollama, LM Studio and llama.cpp (when the connection has one model to chat with). For other programs, turn on **This model can see images** under **Settings**, **Models**, **Adjust**. What you choose there always wins.

llama.cpp uses port 8080 unless told otherwise, which is also this server's port. Give one of them another port.

**On a Linux host** the model program must listen on more than `127.0.0.1`, because the container reaches it over Docker's network. For example, start Ollama with `OLLAMA_HOST=0.0.0.0`, llama.cpp with `--host 0.0.0.0`, or turn on LM Studio's option to serve on the local network. That can also open the program to the rest of your network, usually without a password, so use your firewall to limit who reaches it.

**Custom settings.** For an endpoint that differs from the usual, open **Custom settings** in the same form. Every kind has them:

- **API path**, when the API does not start at `/v1`.
- **Model names**, when the endpoint does not list its models.
- **Window, in tokens**, when the endpoint does not say how much text the model can take. Otherwise the server asks the program itself, and shows in Settings, Models what it said.
- **Extra request fields**, a JSON object added to every chat request.
- **Extra headers**, whose values are kept encrypted and never shown again.

**No model program yet?** Install one from the table, on this machine or another one on your network, and get a model in it. Ollama and LM Studio are the easiest to begin with. Then come back and enter its address.

## What it does

- Chat with history, search, branches, attachments and incognito conversations.
- A [model and a reasoning effort of your own](docs/guide/chats.md) for new chats, beside the main model the administrator chooses for everyone.
- Memories you can [bring over from another assistant](docs/guide/import.md), take back, and download as plain text.
- A meter for the model's window, with a warning before it fills. Auto-compact replaces earlier messages with a summary for the model at a level you choose in the meter, and `/compact` does it at once.
- `/goal` and a condition keeps the assistant at work until it says that the condition holds, and `/swarm` and a task hands the parts to helpers. Both work in chats and in agent work. The helpers of a chat only read and search.
- Projects with their own instructions, notes and reference files.
- A side panel for documents, pages, drawings and diagrams the model makes, shown in an isolated frame. You can [write in them yourself](docs/guide/items.md), and it saves as you type.
- [Skills](docs/guide/skills.md) in the open Agent Skills format (`SKILL.md`). A short list of good ones is in the app, and any repository of skills can be added by its address. You read a skill before you add it.
- MCP servers, which give the assistant tools through the open Model Context Protocol.
- [Web search and web pages](docs/guide/web.md), off until the administrator chooses a service and you press the globe. Answers name the pages they come from. Pages that try to give the assistant orders were the main concern in building it.
- [Research](docs/guide/research.md): a report on a larger question, made from up to 50 web pages while you do something else. You see the plan first, and statements that the pages do not support are taken out.
- Help with its own setup: once a model works, **Set up with the assistant** goes through the rest in a chat, one step at a time. The assistant has a built-in MCP server for NewHarness itself, and shows you every change before it makes it.
- Agent work: the model reads and edits files and runs commands in a workspace on the server, inside a sandbox, with permissions you set. When it splits work up between helpers, you can watch each of them and stop one without the others.
- Work in [folders you already have](docs/guide/folders.md) on your NAS or the server's machine, which the administrator offers to the people they choose.
- [Commands](docs/guide/commands.md), with Python for tables, charts and documents, also on a NAS whose kernel cannot confine programs.
- The [files of a workspace](docs/guide/workfiles.md), which you can write in, add, rename, move and delete yourself. What you delete can be brought back for 30 days, unless it was too large to keep.
- [Work in a copy](docs/guide/copies.md) of a workspace, so that several agents do not disturb each other. You compare it, and bring back what you want.
- A token for a [git host](docs/guide/pulls.md) saved once, for all repositories there. Neither the assistant nor its commands see it.
- [The terminal](docs/guide/terminals.md): a shell of your own in a workspace, in the browser and inside the command sandbox.
- [Previews](docs/guide/previews.md) of the pages in a workspace, beside the conversation that writes them. They are shown in a frame that reaches nothing but their own files.
- [Reviews](docs/guide/reviews.md) of what agent work changed. The model is asked about one small piece at a time, and the server checks whether what it names is really there.
- Jobs that go on when the browser is closed. You begin them by hand, or they [start by themselves](docs/guide/starts.md): at a time, when another program calls, or when something is new in a feed, a repository, a mail folder or a workspace.
- [Notifications on a phone](docs/guide/notifications.md) when no page is open: in the browser itself at a safe address, through ntfy, or in a program of yours through a webhook. Off until the administrator allows it.
- An icon on the [home screen of a phone](docs/guide/phone.md). An iPhone opens it as an app of its own. Android installs it only from an address with https, and otherwise keeps a shortcut.
- A [safe address](docs/guide/address.md) with https for a server at home, set up in the settings and checked on your phone. The server can get and renew the certificate itself. Nothing is opened to the internet.
- Replies [read aloud](docs/guide/voice.md) with the voices of your own phone or computer, for which the text does not leave the device, or with a model for speech that your group runs.
- [Dictating](docs/guide/voice.md#dictating) into the message box, with a model for speech that your group runs. The sound is never kept.
- Memory across conversations, kept only with your agreement unless you change that.
- Several accounts on one server, by invitation, each with separate data.
- [Helpers](docs/guide/helpers.md#offer-a-helper-to-others) and [skills](docs/guide/skills.md#offer-a-skill-to-others) that people offer to each other, once the administrator allows sharing.

## Limits to know about

- Open models are weaker than the best hosted ones. How good the answers are depends on the model you choose.
- Agent work is experimental. No model has been through the full agent test yet.
- Whoever runs the server can read what is stored on it. Accounts are separated from each other, not from the operator.
- In folders you already have, only single files can be put back, for 30 days, and commands can only read. The [guide](docs/guide/folders.md) says what else to know.
- The command sandbox and the built-in shell are strong guard rails, not a guarantee against a determined attack.
- There has been no outside security review. A private network is a better choice than the open internet.
- One model serves one person at a time, so others wait their turn.
- Nothing answers without a model program that is running and that the server can reach.
- Scripts in pages the model writes run only in Chromium-based browsers, version 161 or later. Elsewhere such pages are shown without scripts. The reason is in [decision record 0003](docs/decisions/0003-page-scripts.md).
- There is no dictation, spoken conversation, desktop app or offline copy.
- The ways to a safe address were tested with pretended services only, not yet with a real name service, certificate authority, router, NAS proxy or phone.
- The four services for searching the web were tested with pretended answers only, not yet with the real ones. What a web page can still bring about is in the [guide](docs/guide/web.md#what-is-protected-and-what-remains).
- Research was tested with a scripted model and pretended sites only. How good its reports are with a real model, and how long they take, is not measured yet.

## Documentation

- [Administration](docs/administration.md): installing, reaching the server, accounts, backup, upgrading.
- [Chats](docs/guide/chats.md): choosing a model of your own for new chats, and what happens when it is not there.
- [Connecting mail, calendar, contacts and files](docs/guide/accounts.md): app passwords, Nextcloud, servers at home, and what the assistant may do. Not tried with a real provider yet, so it is hidden at first.
- [Sharing a copy](docs/guide/shares.md): showing an item or a chat to others on the same server.
- [Documents, pages and code in the side panel](docs/guide/items.md): writing in them, and what happens when something cannot be saved.
- [Folders you already have](docs/guide/folders.md): letting the assistant work in a folder of your NAS, step by step.
- [Notifications](docs/guide/notices.md): what you are told, and where. [On a phone](docs/guide/notifications.md): setting up ntfy or a webhook, and who reads the text.
- [On the home screen of a phone](docs/guide/phone.md): iPhone, Android, and what needs an address with https.
- [Pictures](docs/guide/pictures.md): where they are shown, and what to do when one is not.
- [Speaking and listening](docs/guide/voice.md): reading aloud, dictating, and which programs have models for speech.
- [A safe address](docs/guide/address.md): four ways to https at home, who learns what, and what to do when a phone finds nothing.
- [Research](docs/guide/research.md): starting it, the plan, reading the report, and what leaves the server.
- [Work that starts by itself](docs/guide/starts.md): times, calls from other programs, feeds, repositories, mail and files, and what happens when nobody is there.
- [Computers](docs/guide/computers.md): adding a second computer to the server, for the commands of agents and for MCP servers that are programs.
- [The web](docs/guide/web.md): searching, reading pages, a search server of your own, and what remains a risk.
- [Privacy](docs/privacy.md): what can leave the server, and how to check it yourself.
- [The HTTP API](docs/api.md): using the server from your own programs.
- [Security](SECURITY.md): how to report a problem.
- [Contributing](CONTRIBUTING.md).
- [Decision records](docs/decisions/): why things are built the way they are.

## Licence

Apache-2.0, see [LICENSE](LICENSE). Other people's work used here is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Models have licences of their own.
