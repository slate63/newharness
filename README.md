# NewHarness

NewHarness is an assistant for open-weight models that you run yourself. It is a server with a web interface: you and the people you let in sign in from a browser, and chat, tools, skills, projects, memory, connectors, agent work and scheduled jobs all run on your server. The model runs wherever you choose, normally in a model program on your own hardware.

There is no hosted service, no third-party account and no telemetry. NewHarness is a working title; the final name is not chosen yet.

**Status:** version 0.1.0, not released yet. No image has been published, so for now you build it yourself, as below.

## What it runs on

NewHarness is an ordinary Docker container, started with `docker compose`. The Docker image holds the program and what it needs. It is not a virtual machine or a disk image. The sample Compose file starts two small containers from that one image: one does the work and has no network at all, the other is the only one that can reach or be reached.

Records are kept in PostgreSQL. It runs inside the container unless you point the server at [your own](docs/administration.md#the-database) with `NH_DATABASE=external`. Files can be kept in [folders of your choice or on a NAS](docs/administration.md#folders-and-network-storage).

You need:

- Docker with Compose (tested with Docker 29 and Compose 5.8).
- A model: either a model program such as Ollama, LM Studio, llama.cpp or vLLM, or a small model that the server downloads and runs on its own processor.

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

On Ubuntu, Debian and other hosts with AppArmor, load one profile first or the assistant cannot run commands. It takes a minute: see [AppArmor](docs/administration.md#apparmor-ubuntu-debian-and-others). Everything else works without it.

Then:

1. Open <http://localhost:8080>.
2. Enter the setup code. It works for 10 minutes. If it has expired, reload the page and look at the log again for a new one.
3. Choose a username and a password of at least 10 characters. This is the administrator account.
4. Add a model, as below.

The server is published on this machine only. To use it from other devices, read [Reaching the server](docs/administration.md#reaching-the-server) first.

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

llama.cpp uses port 8080 unless told otherwise, which is also this server's port. Give one of them another port.

**On a Linux host** the model program must listen on more than `127.0.0.1`, because the container reaches it over Docker's network. For example, start Ollama with `OLLAMA_HOST=0.0.0.0`, llama.cpp with `--host 0.0.0.0`, or turn on LM Studio's option to serve on the local network. That can also open the program to the rest of your network, usually without a password, so use your firewall to limit who reaches it.

**Custom settings.** For an endpoint that differs from the usual, open **Custom settings** in the same form. Every kind except the built-in runtime has them:

- **API path**, when the API does not start at `/v1`.
- **Model names**, when the endpoint does not list its models.
- **Window, in tokens**, when the endpoint does not say how much text the model can take.
- **Extra request fields**, a JSON object added to every chat request.
- **Extra headers**, whose values are kept encrypted and never shown again.

**No model program?** Choose **See the models** on the first screen. The server downloads a model from Hugging Face and runs it on the processor. This suits small models only.

## What it does

- Chat with history, search, branches, attachments and incognito conversations.
- A meter for the model's window, with a warning before it fills. Earlier messages are summarised by themselves, at a share you choose, or when you type `/compact`.
- Projects with their own instructions, notes and reference files.
- A side panel for documents, pages, drawings and diagrams the model makes, shown in an isolated frame.
- Skills in the open Agent Skills format (`SKILL.md`), and connectors that speak MCP.
- Agent work: the model reads and edits files and runs commands in a workspace on the server, inside a sandbox, with permissions you set.
- Jobs that go on when the browser is closed, by hand or on a schedule.
- Memory across conversations, kept only with your agreement unless you change that.
- Several accounts on one server, by invitation, each with separate data.

## Limits to know about

- Open models are weaker than the best hosted ones. How good the answers are depends on the model you choose.
- Agent work is experimental. No model in the catalogue has been through the full agent test yet; the download screen shows which tests a model has passed.
- Whoever runs the server can read what is stored on it. Accounts are separated from each other, not from the operator.
- The command sandbox is a strong guard rail, not a guarantee against a determined attack.
- There has been no outside security review. A private network is a better choice than the open internet.
- One model serves one person at a time, so others wait their turn.
- The built-in runtime uses the processor only. For a graphics card, run the model in a model program and connect to it.
- Scripts in pages the model writes run only in Chromium-based browsers, version 161 or later. Elsewhere such pages are shown without scripts. The reason is in [decision record 0003](docs/decisions/0003-page-scripts.md).
- There is no web search, voice, desktop app or offline copy.

## Documentation

- [Administration](docs/administration.md): installing, reaching the server, accounts, backup, upgrading.
- [Privacy](docs/privacy.md): what can leave the server, and how to check it yourself.
- [Security](SECURITY.md): how to report a problem.
- [Contributing](CONTRIBUTING.md).
- [Decision records](docs/decisions/): why things are built the way they are.

## Licence

Apache-2.0, see [LICENSE](LICENSE). Other people's work used here is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Models have their own licences; the download screen shows them.
