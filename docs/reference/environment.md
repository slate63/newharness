# Environment, ports and files

What can be set before a container starts: the variables, the Compose files, the ports, the volumes and what lies in them. Most settings are not here but in the web interface, see [All settings](settings.md). The [administration guide](../administration.md) explains how to install and run the server.

- [Where to write them](#where-to-write-them)
- [The server](#the-server)
- [The runner](#the-runner)
- [The Compose files](#the-compose-files)
- [Ports](#ports)
- [Volumes and files](#volumes-and-files)

## Where to write them

**With Compose**, write them into a file named `.env` beside `compose.yaml`, one on each line:

```bash
NH_PORT=8090
NH_MODEL_ADDRESS=http://host.docker.internal:11434
NH_MODEL_KIND=ollama
```

Then run `docker compose up -d` again. Compose makes new containers with the new values and keeps the volumes.

**With `docker run`**, give each with `-e`, such as `-e NH_PORT=8090`. For another value, remove the container and start it again with the whole command. The volumes stay.

An empty value counts as not set. A wrong value keeps the server from starting, and the log says why, see [The container restarts again and again](../troubleshooting.md#the-container-restarts-again-and-again).

## The server

### Image, port and user

| Variable | Meaning | Usual value | Example |
|---|---|---|---|
| `NH_IMAGE` | The Docker image. Compose only | `newharness-server` | `newharness-server` |
| `NH_PORT` | The port that people open | `8080` | `8090` |
| `NH_PUBLISH` | The address of the machine on which the port is opened. Compose only | `0.0.0.0`: every network the machine is on | `127.0.0.1`: only this machine |
| `NH_USER` | The user and group number that everything runs as. Two numbers that are not 0 | `10001:10001`. With `docker run`, whoever owns the `data` folder | `1026:100` |

With `docker run`, name the port twice: in `NH_PORT` and in `-p`.

### Address and certificate

You need these only if you give the server its address here. The page **Address** in the settings can do it too, see [A safe address](../guide/address.md). What is set here wins, and the page then says "This address is set where the container is started."

| Variable | Meaning | Usual value | Example |
|---|---|---|---|
| `NH_PUBLIC_URL` | The address that people type in the browser. Anything but `http://localhost` must start with `https://`, and needs a certificate or a trusted proxy | none: any address of your home network | `https://ai.example.com` |
| `NH_CERT_DIR` | A folder on the machine with the certificate and its key. The container sees it as `/certificates`. Compose only | `./certificates` | `/etc/newharness/certificates` |
| `NH_CERT_FILE`, `NH_KEY_FILE` | The two files, as the container sees them. Set both or neither | none | `/certificates/server.crt`, `/certificates/server.key` |
| `NH_TRUSTED_PROXY` | Addresses or ranges of proxies in front of the server, separated by commas. The server believes them about where a request came from | none | `192.168.1.20` |
| `NH_PANEL_URL` | A second address for items of the side panel, as an extra barrier. It must lead to the same port | the public address | `https://panel.example.com` |

See [Reaching the server](../administration.md#reaching-the-server).

### First start

The model program is added once, the first time the server starts with this address. The three limits count only when a new server starts for the first time. Afterwards, change all of them in the settings.

| Variable | Meaning | Usual value | Allowed |
|---|---|---|---|
| `NH_MODEL_ADDRESS` | A model program to connect to. Its address is put on the list of allowed private addresses | none | An address such as `http://host.docker.internal:11434` |
| `NH_MODEL_KIND` | Which program it is | `llamacpp` | `llamacpp`, `ollama`, `lmstudio`, `vllm`, `openai`, `anthropic` |
| `NH_JOB_TURNS` | **Steps in one task** | `200` | 1 to 500 |
| `NH_JOB_MINUTES` | **Minutes in one task** | `240` | 1 to 10000 |
| `NH_RUNNING_JOBS` | **Running jobs** of one person | `2` | 1 to 50 |

### Database

Leave these out to use the database inside the container. [The database](../administration.md#the-database) explains both ways.

| Variable | Meaning | Usual value | Allowed or example |
|---|---|---|---|
| `NH_DATABASE` | Where the database is | `internal` | `internal`, `external` |
| `NH_DATABASE_HOST` | Your PostgreSQL server. Needed with `external` | none | `nas.lan` |
| `NH_DATABASE_PORT` | Its port | `5432` | A port number |
| `NH_DATABASE_NAME`, `NH_DATABASE_USER` | The database and the user | `newharness` for both | |
| `NH_DATABASE_PASSWORD` | The password | none | |
| `NH_DATABASE_PASSWORD_FILE` | A file with the password. It wins over the line above | none | `/database-files/password` |
| `NH_DATABASE_TLS` | `on`: encrypted, and the certificate is checked. `unverified`: encrypted, whoever answers. `off`: not encrypted | `on` | `on`, `unverified`, `off` |
| `NH_DATABASE_CA_FILE` | A certificate authority to trust for it | the usual public ones | `/database-files/ca.pem` |
| `NH_DATABASE_FILES` | The folder on the machine that the container sees as `/database-files`. Compose only | `./database-files` | |

### Folders

Compose only. With `docker run`, name the folders with `-v`. See [Folders and network storage](../administration.md#folders-and-network-storage).

| Variable | Meaning | Usual value | Example |
|---|---|---|---|
| `NH_DATA_FOLDER` | The folder for `/data` | the volume `data` | `/volume1/newharness/data` |
| `NH_DATABASE_FOLDER` | The folder for `/database` | the volume `database` | `/volume1/newharness/database` |
| `NH_WORKSPACES_FOLDER` | The folder for `/workspaces` | the volume `workspaces` | `/volume1/newharness/workspaces` |

### Others

| Variable | Meaning | Usual value |
|---|---|---|
| `NH_UPDATE_URL` | The file that names the newest version. See [Update check](../administration.md#update-check) | none |
| `NH_SEED` | A number that makes the replies of a model repeatable. For tests | none |

`compose.yaml` does not pass on the next ones. A line in `.env` does nothing for them. Give them with `docker run -e`, or in a [`compose.override.yaml`](#a-file-of-your-own).

| Variable | Meaning | Usual value |
|---|---|---|
| `NH_UNTRIED_SERVICES` | `1`: the list of ready-made services also shows those that nobody has tried yet | only tried ones |
| `NH_RUNNER_IMAGE` | The image that stands in the command under **Add a runner**. Set it if you build or publish images of your own | `ghcr.io/slate63/newharness-server:edge` |
| `NH_OFFERED_DIR` | Where the container finds the [folders you can offer to people](../guide/folders.md) | `/offered` |
| `NH_BIND` | The address inside the container on which the server listens. Seldom needed | `0.0.0.0` |

## The runner

A runner is started with the command that **Settings**, **Computers**, **Add a runner** shows, or with `compose.runner.yaml`. See [A runner](../administration.md#a-runner).

| Variable | Meaning | Usual value | Example |
|---|---|---|---|
| `NH_ROLE` | `runner` makes the container a runner. `compose.runner.yaml` sets it | a server | `runner` |
| `NH_JOIN` | The text that adds it to your server. Needed at the first start only | none | copy it from the page |
| `NH_RUNNER_NAME` | The name that people see, up to 60 characters. Read when it is added. Later, press **Rename** in the settings | the number Docker gives the container | `workshop` |
| `NH_RUNNER_PRIVATE` | Private addresses that commands there may reach, separated by commas | none | `nas.lan,192.168.1.20:5432` |
| `NH_IMAGE`, `NH_USER`, `NH_DATA_FOLDER` | As for the server. Compose only | as for the server | |

## The Compose files

They lie in `apps/server`.

| File | What it is for |
|---|---|
| `compose.yaml` | The server. All others for the server are added to it |
| `compose.apparmor.yaml` | Hosts with [AppArmor](../administration.md#apparmor-ubuntu-debian-and-others), such as Ubuntu and Debian, so that commands can run |
| `compose.nfs.yaml` | Files and workspaces [on a NAS over NFS](../administration.md#straight-from-a-nas-over-nfs) |
| `compose.proxy.yaml` | A proxy with a certificate for a domain, to reach the server [from the internet](../administration.md#from-the-internet) |
| `compose.runner.yaml` | A [runner](../administration.md#a-runner-with-compose) on another computer. It stands alone |

To use several, name them in `.env`, in this order and with `:` between them. Then every `docker compose` command uses them:

```bash
COMPOSE_FILE=compose.yaml:compose.apparmor.yaml
```

**For `compose.nfs.yaml`:**

| Variable | Meaning | Usual value | Example |
|---|---|---|---|
| `NH_NFS_SERVER` | The address of the NAS. Required | none | `192.168.1.20` |
| `NH_NFS_PATH` | The shared folder. It must hold the folders `data` and `workspaces`. Required | none | `/volume1/newharness` |
| `NH_NFS_VERSION` | The version of NFS | `4` | `4` |

**For `compose.proxy.yaml`:**

| Variable | Meaning | Usual value | Example |
|---|---|---|---|
| `NH_DOMAIN` | The domain name. Required | none | `ai.example.com` |
| `NH_HTTP_PORT`, `NH_HTTPS_PORT` | The ports that are opened on the machine | `80`, `443` | |
| `NH_TLS` | One line for the settings of the proxy. `tls internal` makes a certificate that browsers warn about, so it is for tests | none | `tls internal` |

This file sets `NH_PUBLIC_URL` and `NH_TRUSTED_PROXY` itself and opens no port of the server.

### A file of your own

For changes that no variable covers, write a `compose.override.yaml` beside the others. Docker Compose reads it by itself, unless you set `COMPOSE_FILE`: then add its name there. This one offers a folder of the machine and shows untried services:

```yaml
services:
  server:
    environment:
      NH_UNTRIED_SERVICES: "1"
    volumes:
      - /volume1/papers:/offered/papers
```

## Ports

| Port | Who opens it | What for |
|---|---|---|
| `8080`, or `NH_PORT` | The server | The web interface and the [HTTP API](../api.md) |
| `80` and `443` | The proxy, only with `compose.proxy.yaml` | The same through https, and fetching the certificate |

The database opens no port, and a runner opens none either. `/health` on the port of the server answers without signing in, with the status and the version.

With Compose there are two containers. `server` holds the data and has no network. `network` is the only one that can be reached or can reach out.

## Volumes and files

| In the container | Volume | What it holds | In a backup |
|---|---|---|---|
| `/data` | `data` | Files that belong to people, keys and passwords | yes |
| `/database` | `database` | The database, unless yours is outside | yes |
| `/workspaces` | `workspaces` | The files of workspaces | yes |
| `/run/newharness` | `run` | The connection between the two containers | no |
| `/certificates` | a folder | Your certificate and its key, for reading only | your own |
| `/database-files` | a folder | A password file or certificate authority for your database, for reading only | your own |
| `/offered` | folders | Folders of the machine that you offer to people | your own |

Compose puts the name of the project in front, so the volume `data` is called `newharness_data`. With `compose.proxy.yaml` there is also `caddy`, with the certificate of the proxy.

In `/data`:

| Path | What it is |
|---|---|
| `keys/master.key` | The key that everything in `secrets` is encrypted with. Without it, no saved password or key can be read |
| `secrets/` | Saved passwords, keys and tokens, encrypted, in one file for each person |
| `users/` | A folder for each person, with the files of their conversations |
| `shares/` | Copies that people share |
| `incognito/` | Files of open incognito chats. Emptied when the server starts |

Do not change anything there by hand. Conversations, memories and settings are in the database. The files and the database belong together, so copy and restore them together: [Backup and restore](../administration.md#backup-and-restore).

On a runner, `/data` holds `runner/identity.json`, which is its key, `runner/folders.json`, which keeps the ids of the folders mounted there, and below `runner/servers` the copies of the files it works on and how files in those folders were before the assistant changed them. If you delete it, add the runner again.
