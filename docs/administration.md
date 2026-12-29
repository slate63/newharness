# Administration

For the person who runs the server. All `docker compose` commands here are run in `apps/server`, the folder with `compose.yaml`.

- [Install](#install)
- [AppArmor](#apparmor-ubuntu-debian-and-others)
- [Settings from the environment](#settings-from-the-environment)
- [The database](#the-database)
- [Folders and network storage](#folders-and-network-storage)
- [Folders of the server's machine](#folders-of-the-servers-machine)
- [Reaching the server](#reaching-the-server)
- [Wrong passwords and the proxy](#wrong-passwords-and-the-proxy)
- [Accounts](#accounts)
- [Letting the assistant help with setup](#letting-the-assistant-help-with-setup)
- [Model connections and the network](#model-connections-and-the-network)
- [Notifications to phones and programs](#notifications-to-phones-and-programs)
- [The web](#the-web)
- [Limits](#limits)
- [Backup and restore](#backup-and-restore)
- [Upgrade](#upgrade)
- [Update check](#update-check)
- [Diagnostics and logs](#diagnostics-and-logs)
- [Disk encryption](#disk-encryption)
- [The command sandbox](#the-command-sandbox)
- [The built-in shell](#the-built-in-shell)
- [A runner](#a-runner)
- [Publishing the image](#publishing-the-image)

## Install

NewHarness is an ordinary Docker container. The sample Compose file starts two containers from one Docker image:

- `server` does the work and keeps the data. It has no network at all.
- `network` is the only container that can be reached or reach out. It keeps no data.

Follow the [quickstart](../README.md#quickstart), which builds the image on your machine. To use a published image instead, see [Using a published image](#using-a-published-image).

Keep your settings in a file named `.env` beside `compose.yaml`. Compose reads it by itself, and git ignores it. Example:

```
COMPOSE_FILE=compose.yaml:compose.apparmor.yaml
NH_MODEL_ADDRESS=http://host.docker.internal:11434
NH_MODEL_KIND=ollama
```

`COMPOSE_FILE` names the Compose files to use, so you do not have to repeat `-f` on every command. After a change to `.env`, run `docker compose up -d` again.

Data is in three Docker volumes:

| Volume | Holds |
|---|---|
| `newharness_database` | The PostgreSQL database: accounts, conversations, memories, settings, logs. Not used with a database of your own |
| `newharness_data` | Files, skills and keys |
| `newharness_workspaces` | The folders agent work happens in |

To keep them in folders of your own or on a NAS, see [Folders and network storage](#folders-and-network-storage). To use your own PostgreSQL server, see [The database](#the-database).

One more volume, `newharness_run`, holds only the private sockets between the two containers.

Models are not kept here. They belong to the model program you [connect](../README.md#connect-a-model).

## AppArmor (Ubuntu, Debian and others)

Docker's usual AppArmor profile stops the command sandbox from starting. Commands then run only in the [built-in shell](#the-built-in-shell), and the rest works. The profile that ships beside the Compose file allows what the sandbox needs, and is narrower than turning AppArmor off.

Check whether the host has AppArmor:

```bash
docker info --format '{{.SecurityOptions}}'
```

If the answer contains `name=apparmor`, load the profile once on the host:

```bash
sudo install -m 644 security/newharness.apparmor /etc/apparmor.d/newharness && sudo apparmor_parser -r /etc/apparmor.d/newharness
```

Then start with the extra Compose file, either by the `COMPOSE_FILE` line above or like this:

```bash
docker compose -f compose.yaml -f compose.apparmor.yaml up -d
```

The log should say `Command sandbox: ready`:

```bash
docker compose logs server | grep "Command sandbox"
```

When Docker runs in a virtual machine, the host is that virtual machine. Load the profile again when an upgrade changes it.

## Settings from the environment

Most settings are in the web interface, under **Settings**, **Server settings**. These are for what has to be known before the server starts. Leave out any you do not need.

| Variable | Meaning | Usual value |
|---|---|---|
| `NH_IMAGE` | The Docker image to run | `newharness-server` |
| `NH_PORT` | The port, inside and outside the container | `8080` |
| `NH_PUBLISH` | The address on this machine where the port is opened | `0.0.0.0`, every network this machine is on |
| `NH_PUBLIC_URL` | The address people type in the browser, with the port if it is not the standard one | none: any address of your home network |
| `NH_CERT_DIR` | A folder on this machine with a certificate and key | `./certificates` |
| `NH_CERT_FILE`, `NH_KEY_FILE` | Their paths as the container sees them, under `/certificates`. Set both or neither | none |
| `NH_TRUSTED_PROXY` | Addresses or ranges of proxies in front of the server, separated by commas | none |
| `NH_PANEL_URL` | A second address for side-panel items, as an extra barrier. It must lead to the same port, and the certificate or proxy must cover it. The sample proxy does not | the public address |
| `NH_MODEL_ADDRESS` | A model program to connect to. Used once, the first time the server starts with it. Its address is listed as allowed | none |
| `NH_MODEL_KIND` | Its kind: `llamacpp`, `ollama`, `lmstudio`, `vllm`, `openai` or `anthropic` | `llamacpp` |
| `NH_JOB_TURNS` | Steps in one task, 1 to 500 | `200` |
| `NH_JOB_MINUTES` | Minutes in one task, 1 to 10000 | `240` |
| `NH_RUNNING_JOBS` | Jobs one person can have running, 1 to 50 | `2` |
| `NH_RUNNER_IMAGE` | The image named in the command that **Add a runner** shows | `ghcr.io/slate63/newharness-server:edge` |
| `NH_UPDATE_URL` | The file that names the newest version. See [Update check](#update-check) | none |
| `NH_DATABASE` | `internal`: PostgreSQL runs inside the container. `external`: it is a server of yours. See [The database](#the-database) | `internal` |
| `NH_DATABASE_HOST`, `NH_DATABASE_PORT` | Where your PostgreSQL server is | none, `5432` |
| `NH_DATABASE_NAME`, `NH_DATABASE_USER` | The database and the user | `newharness` for both |
| `NH_DATABASE_PASSWORD` or `NH_DATABASE_PASSWORD_FILE` | The password, or a file that holds it, such as `/database-files/password` | none |
| `NH_DATABASE_TLS` | `on`: encrypted, and the certificate must be valid for the host. `unverified`: encrypted, whoever answers. `off`: not encrypted | `on` |
| `NH_DATABASE_CA_FILE` | A certificate authority to trust for it, such as `/database-files/ca.pem` | the usual public ones |
| `NH_DATABASE_FILES` | The folder on this machine that the container sees as `/database-files` | `./database-files` |
| `NH_DATA_FOLDER`, `NH_DATABASE_FOLDER`, `NH_WORKSPACES_FOLDER` | Folders on this machine to use in place of Docker volumes. See [Folders and network storage](#folders-and-network-storage) | Docker volumes |
| `NH_USER` | The user and group number everything runs as | `10001:10001`. With `docker run`, whoever owns the `data` folder |
| `NH_OFFERED_DIR` | Where the container finds the [folders you can offer to people](#folders-of-the-servers-machine). Seldom needed | `/offered` |
| `NH_SEED` | A number that makes a model's replies repeatable. For tests | none |

The three limits apply only when a new server starts for the first time. After that, change them in Server settings.

With `compose.proxy.yaml` there are also:

| Variable | Meaning | Usual value |
|---|---|---|
| `NH_DOMAIN` | The domain name. Required | none |
| `NH_HTTP_PORT`, `NH_HTTPS_PORT` | The ports opened on this machine | `80`, `443` |
| `NH_TLS` | One line for the proxy's configuration. `tls internal` makes a certificate of its own, which browsers warn about, so it is for tests | none |

The image reads a few more that the Compose file sets or that suit only a different setup: `NH_ROLE` (`core`, `network`, or both when unset; `runner` makes it [something else](#a-runner)), `NH_BIND`, `NH_DATA_DIR`, `NH_DATABASE_DIR`, `NH_POSTGRES_PROGRAMS`, `NH_WORKSPACES_DIR` and `NH_RUN_DIR`.

## The database

Everything that is not a file is in PostgreSQL. You choose where it runs with `NH_DATABASE`.

### Inside the container

This is the default, `NH_DATABASE=internal`, and there is nothing to set up. PostgreSQL runs beside the server, in the same container, and is reached over a private socket. It listens on no network address. Its files are in the `database` volume.

### On your own PostgreSQL server

Use PostgreSQL 15 or later. Make a user and an empty database that the user owns:

```sql
CREATE ROLE newharness LOGIN PASSWORD 'choose-a-password';
CREATE DATABASE newharness OWNER newharness;
```

Put this in `.env`, then run `docker compose up -d`:

```
NH_DATABASE=external
NH_DATABASE_HOST=postgres.lan
NH_DATABASE_PASSWORD=choose-a-password
```

- **Encryption** is on, and the server's certificate is checked. If your own authority signed it, put the authority's certificate in `database-files` and set `NH_DATABASE_CA_FILE=/database-files/ca.pem`. For a server in your own network with a certificate it made itself, set `NH_DATABASE_TLS=unverified`. For one without encryption, set `NH_DATABASE_TLS=off`; what people write then crosses your network in the clear.
- **The machine that runs Docker** is called `host.docker.internal`, not `localhost`.
- **The connection goes through the network helper,** to that one address, and shows in the connection log. It is not affected by offline mode, because nothing works without the database. Only the `server` container is given the password.
- **One server for each database.** A second one on the same database does not start.
- **Connect directly,** not through a pooler such as PgBouncer in transaction mode.
- **Keep it near.** The server waits for each answer, so a database far away makes everything slow. The same local network is fine.
- If the server's machine loses power, the database may think the old connection is still open. The server then waits up to about two minutes at its next start.
- Nobody can delete an account while a backup of the external database is running. They are told to try again later.
- When the database goes away for a while, people see a message that says so. The server goes on by itself when it is back.
- Files are not in the database. The `data` and `workspaces` folders belong with it, so back them up together.

Without Compose, the same settings go on the command line with `-e`. See [Start it with `docker run`](../README.md#start-it-with-docker-run).

### Moving from one to the other

The setting alone moves nothing: with an empty database the server starts as a new one. To take everything along from the database inside the container, first make the user and the empty database as above. Then stop anyone from changing things, and copy:

```bash
docker compose stop network
docker compose exec -T server pg_dump -h /tmp/newharness-database -U newharness --no-owner newharness | grep -v '^SET transaction_timeout' > newharness.sql
```

Load the file into your server with `psql`, as the new user. It stops at the first problem:

```bash
psql -v ON_ERROR_STOP=1 -h postgres.lan -U newharness -d newharness -f newharness.sql
```

Then change `.env` and run `docker compose up -d`. Keep the `data` and `workspaces` volumes as they are. Delete `newharness.sql` afterwards: it holds everything people wrote.

## Folders and network storage

Each kind of data has its own folder in the container, so each can be kept where it suits:

| In the container | Setting | Holds | On a NAS |
|---|---|---|---|
| `/data` | `NH_DATA_FOLDER` | One folder for each person with attachments, side-panel items, skills and snapshots; also the server's keys | NFS |
| `/workspaces` | `NH_WORKSPACES_FOLDER` | One folder for each person with the workspaces agent work happens in | NFS |
| `/database` | `NH_DATABASE_FOLDER` | The database inside the container | Better on a local disk, or on [your own PostgreSQL server](#on-your-own-postgresql-server). A folder on the NAS itself works when Docker runs there, and NFS works if it is mounted with `hard` |

### Folders of your own

Name them in `.env`. A path that starts with `/` is a folder on the machine that runs Docker, which may be a NAS share you have mounted there. Any you leave out stay Docker volumes.

```
NH_DATA_FOLDER=/mnt/nas/newharness/data
NH_WORKSPACES_FOLDER=/mnt/nas/newharness/workspaces
NH_USER=1026:100
```

Make the folders first. `NH_USER` is the user and group number that owns them; `ls -ln` shows it. Everything the server writes then belongs to that user, so you can open and back up the files from the NAS as usual. The server checks at the start that it can write to each folder, and says so in the log if it cannot. Being able to read and write is all it needs: no particular permissions have to be set.

If the share is not mounted when Docker starts, Docker uses an empty folder in its place and the server looks new. Make the mount a condition for Docker's start, or use the next way, where Docker does the mounting.

### Straight from a NAS over NFS

With `compose.nfs.yaml`, Docker mounts the share itself. Make the folders `data` and `workspaces` in the share, let the user in `NH_USER` write to them, and put this in `.env`:

```
COMPOSE_FILE=compose.yaml:compose.nfs.yaml
NH_NFS_SERVER=192.168.1.20
NH_NFS_PATH=/volume1/newharness
NH_USER=1026:100
```

`NH_NFS_VERSION` is `4` unless you set it. The database stays in a Docker volume on this machine, or on your own server with `NH_DATABASE=external`.

Docker remembers a volume's address. To change it later, remove the volume first with `docker volume rm newharness_data`; that forgets the address and leaves the files on the NAS alone.

### Changing the user

If you set `NH_USER` on a server that already has data, change the owner of what is there as well, or the server cannot use it. For Docker volumes, with the server stopped and your own numbers in place of `1026:100`:

```bash
docker run --rm --user 0 --entrypoint chown -v newharness_data:/data -v newharness_database:/database -v newharness_workspaces:/workspaces -v newharness_run:/run/newharness newharness-server -R 1026:100 /data /database /workspaces /run/newharness
```

Leave out what is on a NAS that decides about owners itself.

### What to know about network storage

- **Windows shares (SMB) are not suitable.** They have no real Unix owners, permissions or links, which PostgreSQL, git and many programs need.
- **NAS systems with access lists of their own** show `rwxrwxrwx`, often with a `+`, whatever is set. The server works there, the database included, and says in the log that it cannot make the database private. Who can open the folders is then up to the NAS, so allow only the right accounts: `data` holds the server's keys and `database` everything people wrote.
- **When the NAS goes away,** work waits for it and goes on when it is back.
- **Agent work with very many small files,** such as installing packages, is slower than on a local disk. Then keep `workspaces` local.
- **NFS does not encrypt.** Use it only on a network you trust.
- **One server for each set of folders.** Never let two use the same ones.

## Folders of the server's machine

Agent work can happen in folders that are already on the machine, for example on a NAS. They are not copied: files are changed where they are. The [guide](guide/folders.md) goes through it step by step and says what the assistant can do there. In short:

1. Mount each folder directly below `/offered`. With `docker run` that is one more line for each, `-v /volume1/papers:/offered/papers`. With `:ro` at the end nothing can ever be changed in it. With Compose, make a file `compose.override.yaml` beside `compose.yaml`. Only `server` gets the folder, never `network`:

   ```yaml
   services:
     server:
       volumes:
         - /volume1/papers:/offered/papers
   ```

   Compose reads this file by itself. If you start with `-f` or `COMPOSE_FILE`, name it there too. Then run `docker compose up -d`.
2. Under **Settings**, **Server settings**, **Folders of the server's machine**, choose **Read only** or **May change** for the folder and tick who may use it. This needs your password. Until then nobody can use it, administrators included.

What to know:

- **Only single files can be put back,** for 30 days and only while nobody changed them since. What a file held before lies in the data of the person whose assistant changed it, and counts towards their storage. Snapshots of the folder are never taken. This is no backup.
- **If the path is wrong, Docker usually makes an empty folder** and says nothing. The settings say when a folder is empty.
- **The rights on the machine decide.** Everything runs as one user, the one in `NH_USER` or, with `docker run`, whoever owns the `data` folder. To read, it needs `r-x` on the folder and each folder in it, and `r--` on the files. To change files it needs `rwx` on the folders. Other groups that this user belongs to on the machine do not count.
- **A changed file is a new file in the old one's place.** It keeps its permissions and then belongs to the server's user and group. Read-only files are replaced too, so protect files with **Read only** or `:ro`. A new file gets `rw-r--r--`.
- **The command sandbox is not needed** to read, search and change files. Where it works, commands can read the folder and cannot write in it.
- **The server's own folders and key files cannot be offered,** nor a folder that holds them or lies in them. This is checked when you save and at every start. A folder that turns out to be one of these is switched off, and the log says so.
- **Nothing deletes what is in the folder** when an entry, an account or an offer goes away.
- **It is not in your backup** and does not count towards anyone's storage. Back it up yourself.
- Links, and names that begin with `.`, `@` or `#`, are not listed, and at most 50 folders are.
- The audit log says when a folder was offered or not any more, by whom, with which right and to how many people.

## Reaching the server

Without any settings the server is open to your home network over plain HTTP. It then answers to private addresses such as `192.168.1.20`, to `localhost`, to bare names such as `nas`, and to names that end in `.local`, `.lan`, `.home`, `.internal` or `.home.arpa`. Any other name gets "This server does not answer to that address.", which stops web pages elsewhere from reaching it through your browser.

An administrator can add an address with https while the server runs, see [A safe address at home](#a-safe-address-at-home).

With `NH_PUBLIC_URL` set it answers only to that address, which needs a certificate or a named proxy unless it is `http://localhost`.

### From your home network

Nothing to do. Open `http://<address of the machine>:8080`. With `docker run`, `-p 9000:8080` opens it at port 9000 instead.

The connection is not encrypted. Someone on the same network who listens in could read passwords and conversations, so use this only on a network you trust, and never forward the port from the internet. **Settings**, **Address** adds an address with https beside this one, without a new container. Browsers also show notifications only from an address with a certificate. Signing in to an MCP server works too: the service sends your browser to an address that cannot be opened, and you paste that address into NewHarness.

To open it to this machine only, use `-p 127.0.0.1:8080:8080`, or `NH_PUBLISH=127.0.0.1` with Compose.

### A safe address at home

**Settings**, **Address** offers four ways to an https address: a name with a certificate that the server gets and renews itself, the proxy of a NAS, a private network such as Tailscale, or a certificate authority of your own. None opens the server to the internet. The [guide](guide/address.md) has the steps, who learns what, and what to do when a phone finds nothing. It also says what was not tried on real devices yet.

- It needs no change to the container. The same port answers http and https.
- The plain address goes on working. In the first and the last way it can be switched off, and it answers again by itself when the certificate has ended.
- The page can be used only on a server that was started without `NH_PUBLIC_URL`, `NH_PANEL_URL`, `NH_TRUSTED_PROXY` and a certificate. With any of them, the address is set where the container is started, as described below.
- The certificate is kept in the database, and its key encrypted in the `data` volume. A [backup](#backup-and-restore) holds both.

### With a certificate, for an office or private network

You need a name for the server and a certificate that your browsers trust for that name. A private network such as Tailscale or WireGuard is the safest choice, and some of them can give you a certificate. Do not teach people to click through a browser warning: it looks the same when someone is listening in.

Put the certificate and key in a folder, and add to `.env`:

```
NH_PUBLIC_URL=https://assistant.example.com:8080
NH_CERT_DIR=/etc/newharness
NH_CERT_FILE=/certificates/fullchain.pem
NH_KEY_FILE=/certificates/key.pem
```

The port is opened on every network this machine is on. To open it on one only, put this machine's address there in `NH_PUBLISH`.

The container runs as user 10001, which must be able to read the key. On Linux:

```bash
sudo chown 10001 /etc/newharness/key.pem && sudo chmod 400 /etc/newharness/key.pem
```

The certificate is read at start. After renewing it, run `docker compose restart network`.

### From the internet

Think twice. A private network does the same job with far less exposure, and there has been no outside security review. If you go ahead:

1. Turn on **Require a second factor** in Server settings.
2. Point a domain name at this machine and open ports 80 and 443 to it.
3. Add to `.env`:

   ```
   COMPOSE_FILE=compose.yaml:compose.apparmor.yaml:compose.proxy.yaml
   NH_DOMAIN=assistant.example.com
   ```

   Leave out `compose.apparmor.yaml` on a host without AppArmor.
4. Run `docker compose up -d`.

This adds a third container with [Caddy](https://caddyserver.com), a reverse proxy, which gets a certificate for the domain and renews it. To do that it contacts a public certificate authority, which can see the domain name. The server's own port is no longer opened, so the proxy is the only way in. The proxy uses the fixed private range 172.31.250.0/29; if that clashes with a network of yours, change it in `compose.proxy.yaml` and `proxy/Caddyfile`.

### With a proxy of your own

Set `NH_PUBLIC_URL` to the https address and `NH_TRUSTED_PROXY` to the address the proxy comes from, as the `network` container sees it. The proxy must:

- pass on the original `Host` header and WebSocket connections,
- replace any `X-Forwarded-For` header it receives with the caller's real address,
- not hold back replies, which are streamed.

The server then takes plain HTTP from the proxy, so nobody else may be able to reach its port. Docker often shows every connection through an opened port as coming from its own gateway. If you name that gateway as the proxy, anyone who can reach the port is believed about who they are. Keep the port on `127.0.0.1`, or put the proxy on the same Docker network as in `compose.proxy.yaml`.

## Wrong passwords and the proxy

After five wrong passwords in a row the server makes people wait: 5 seconds, then twice as long after each further failure, up to 15 minutes. There is no permanent lock, because a stranger could use it to lock someone out. The count is forgotten after 24 hours without a failure, or when the person signs in. The same applies to setup, invitation and reset codes, and to wrong API keys, whose count ends when the right key is used. Programs that start work by calling an address wait only after wrong calls: a call with the right secret is always let in, so a stranger who knows the address cannot keep it out.

Without a trusted proxy the waits count per account only, because Docker can make every caller look the same. A stranger who keeps guessing can then make the real person wait too. With a trusted proxy, named in `NH_TRUSTED_PROXY`, they also count per address. A proxy that was ticked on the page **Address** does not change this.

These protections cannot be turned off.

## Accounts

**The first account.** While there is no administrator, the server writes a setup code to its log on each start, and a new one when the setup page is opened after the last has expired. A code works for 10 minutes.

```bash
docker compose logs server | grep "Setup code"
```

**Adding people.** Under **Settings**, **Users**:

- **Invite someone** makes a code that works once, within 7 days. The person chooses **I have an invitation code** on the sign-in page and picks their own username and password. Send it to them yourself; the server sends no email.
- **Create an account** lets you set the username and password.

Nobody can register without one of these.

**Roles.** Administrators manage accounts, shared models and MCP servers, and the settings of NewHarness. The interface gives them no view of anyone else's conversations, memories or files. Members have their own things only. There is always at least one administrator.

**Leaving.** **Disable** signs a person out and keeps their data. **Delete account** removes their data, including from the copies the server keeps from before an upgrade. Log entries with their username stay, and so do backups you made yourself.

**A lost password.** Choose **Make a password reset code** for the person. They choose **I have a reset code** on the sign-in page. The code works for 24 hours, and their old password works until they use it.

**A lost administrator password.** If another administrator can sign in, they can make the code. Otherwise make one inside the container:

```bash
docker compose exec server node apps/server/src/reset-password.ts <username>
```

**Second factor.** Each person can add one under **Account and sessions**, with an authenticator app. **Require a second factor** in Server settings makes everyone do it: until they have, they can do nothing else.

**A lost second factor.** An administrator can remove someone else's under **Users**, in the menu beside their name. They are signed out everywhere and sign in with their password alone until they add a new one, so be sure who is asking. A password reset code does not remove it. If you are the only administrator and have lost your own, run this beside the server. It removes the factor and prints a password reset code:

```bash
docker compose exec server node apps/server/src/reset-password.ts <username> --remove-second-factor
```

**Sessions** end after 7 days without use, and after 30 days in any case. People see and end their own under **Account and sessions**. You can end all of someone's under Users.

**Sharing copies** is off at first. **People can share copies** in Server settings has three choices, and changing it needs your password. **With others who have an account here** lets everyone show copies of single items and chats to them. Nothing leaves the server, and nobody without an account can open a copy. **Also with anyone, by an address** lets people make an address that opens a copy without an account. The setting says whether such an address works only where your server can be reached, normally at home, or from the whole internet. Going back to the second choice closes all these addresses at once. **No** hides all copies at once; they are kept and work again when you switch it on. [Sharing a copy](guide/shares.md) says what people see.

**API keys** let a person's own programs use the server as them, with their role and nothing more. Each person makes and removes their own under **Settings**, **API**; see [The HTTP API](api.md). You cannot see them, but the audit log says when one is made or removed. Ending all of someone's sessions, or disabling their account, ends their keys too.

**The audit log** lists sign-ins, failed sign-ins and administrator actions. It also says when somebody saved or switched a line for work orders, approved a brief or released a locked file.

## Letting the assistant help with setup

NewHarness has an MCP server of its own, listed as **Built in** among the MCP servers. With it you can ask in a conversation what is left to set up, or ask the assistant to add a model connection, connect a service from the list of ready-made ones, change a setting, or make a project, workspace, job or schedule.

- It has the rights of the person who is asking. Members cannot reach the server's settings with it.
- It looks things up without asking. Before every change it shows a card with the old and the new values, also in auto-run and in jobs, and a job waits for the answer. This cannot be turned off.
- Passwords and keys are typed into the card, never into a message. The assistant does not see them. The card says where a key will be sent. Your NewHarness password belongs only in the field **Your password**.
- It cannot touch accounts, passwords, second factors, permissions or itself, and it cannot agree to run an MCP server for you. A service from the list is connected when you agree to a card that names its address, every host it contacts and the access it gets.

Each person can switch it off for themselves. To switch it off for everyone, open it in the list and turn off **Available on this server**. Changes it made for the whole server are in the audit log.

## Model connections and the network

The server contacts another machine only by the routes in [privacy.md](privacy.md). Four settings under Server settings and one list beside them control them:

- **Allowed private addresses.** The server refuses loopback, private and link-local addresses unless they are listed, so nobody can use it to look around your network. One per line, such as `host.docker.internal:11434`. When you add a connection, ticking **Allow this private address** adds it here. Members cannot do that.
- **Hosts that can be offered.** The hosts that members may use for their own model connections, MCP servers, repositories and commands. One per line, such as `github.com`. `*.example.com` covers every name under it. Administrators can use hosts that are not listed, except that a command in agent work can only ever be offered a listed one. An MCP server that the `.mcp.json` of a workspace names follows the same list: a member can add it only when its host is on it. See [MCP servers that a workspace names](guide/files.md#mcp-servers-that-a-workspace-names).
  Accounts for [mail, calendar, contacts and files](guide/accounts.md) follow both lists: a member needs each server of the provider among the hosts that can be offered, and a server at home among the allowed private addresses too. The page where you connect an account adds them when you tick it, each with its port, such as `imap.example.com:993`.
- **What notifications may use.** The hosts for notifications to phones and programs. This list has a place of its own, under **Phone and notifications**, see [below](#notifications-to-phones-and-programs).
- **MCP registry.** The address of a list in which people may look for MCP servers. Empty at first. The server contacts it only while somebody searches. See [Discover](guide/services.md#a-registry).
- **Offline mode.** Stops every route of the server except connections to models at listed private addresses, and to a [database of your own](#on-your-own-postgresql-server). A model program on your own network therefore keeps working. It also holds on every connected [runner](#a-runner): commands and MCP servers there reach nothing until it is switched off, not even private addresses that the runner lists. Connections that are already open are not cut off. [Update](guide/computers.md#update-it) runners from before 2026-12-25, which do not know offline mode.

Everything the server sent, or refused to send, is in the connection log under **Privacy**. Members see their own entries, administrators all of them.

Whichever machine runs the model receives the text of the conversations that use it, and may keep logs of its own.

**Requests at once.** A connection works on one request at a time. To let helpers, or several jobs of one person, run side by side, edit the connection, open **Custom settings** and raise **Requests at once**, up to 16.

- If the model program says how many it offers, as llama.cpp does, that number is shown next to the field. The server never uses more than that, and never raises the number by itself.
- It is only faster if the program can really work on several at once. On a small machine, each reply may just get slower.
- On a llama.cpp server, set the number with `--parallel`. The window given with `--ctx-size` is then split among the slots, so make it larger too: `--parallel 4 --ctx-size 131072` gives each request 32,768 tokens.
- Jobs run side by side up to this number, and up to the limit **Running jobs**. While another person's job waits for the same model program, nobody gets a second place on it.
- Requests of two people never run together on one model. When another person's turn comes, the running requests end first. A llama.cpp server is then also told to empty all its slots, which it only does if it was started with `--slot-save-path`.

## Notifications to phones and programs

People can be told in their browser, through an ntfy server, a webhook or by e-mail when they are not at a page of NewHarness. For ntfy and a webhook you have to allow the host first. For the browser you switch on **Push services of browser makers**, which is off at first. For e-mail there is nothing to allow: it goes through a mail account that the person connected. The [guide](guide/notifications.md) has the steps for them and for you.

- The list stands in **Settings**, **Phone and notifications**, under **What notifications may use**. An entry is one host with one port, such as `192.168.1.20:8090`. Without a port it is 443. There are no entries for a whole domain.
- **This is in my home network** lets the server reach a private address there. A host in this list is open for notifications alone: nobody can use it for a model connection or an MCP server. The other way round, a host under **Allowed private addresses** is not open for notifications.
- Every member can add devices at the hosts you allow. A member who names another one is told that it is not on the list.
- A change of the list needs your password and is in the audit log. So is every device that somebody adds or removes, with its kind and host, but not its topic or its full address.
- When all sessions of a person end at once, for example after a new password, their devices pause until that person presses **Test** in a browser.
- **Offline mode** stops notifications. What comes up meanwhile is not sent later.

## The web

**The web** under Server settings decides whether the assistant may open web pages and search, and with which service. It is off on a new server and after an upgrade. The [guide](guide/web.md) compares the levels and services, and shows how to run a search server of your own with SearXNG.

- A change needs your password and is written to the audit log. A key is kept encrypted and never shown again.
- The four search services were tested with pretended answers only. Press **Save and test** to see whether yours works.
- **Hosts that can be offered** does not apply to web pages. Use **Never open these sites** to block some.
- Web pages at private addresses are never opened, also when the address is listed under **Allowed private addresses**. A SearXNG server at a private address needs to be listed; the tick **Allow this private address** does it.
- You see in the connection log which sites were opened and by whom, and people are told so when they switch the web on.
- **Offline mode** stops searches and pages.

## Limits

Under **Limits for each person** in Server settings:

| Limit | At first |
|---|---|
| **Open chats**: conversations working at the same time | 3 |
| **Running jobs**: jobs running at the same time | 2 |
| Steps in one task | 200 |
| Minutes in one task | 240 |
| Size of one workspace | 5 GB |
| Storage for one person | 50 GB |

One step is one answer of the model. After every 40 steps the server also looks at whether the work moves: whether most calls fail, whether the same call keeps giving the same result, or whether nothing new comes at all. If so, the model is told once, and if the next 10 steps are no better, the work is paused. **Go on** in the conversation, or **Resume** for a job, lets it continue and starts the count again. A server that still had the earlier limit of 40 steps gets 200 once, when it first starts with this version, and so do schedules with 40. A 40 that you choose afterwards stays, and so does one from `NH_JOB_TURNS`.

The assistant also works through its own task list. When a reply would end the work while tasks on the list are open, the server sends the model back to it. After two times without a finished task the work pauses, says how many tasks are left, and offers **Go on**.

At the storage limit, new files and workspaces are refused until the person deletes something. The state of a workspace is then not saved either, so later changes cannot be undone. Only saved states are cleared without being asked, 30 days after they were made. The states of a deleted workspace go within about an hour.

The audit log and connection log are never shortened.

Docker sets no memory limit on the containers unless you do.

## Backup and restore

A backup is a copy of the `data`, `database` and `workspaces` volumes, made together while the server is stopped. Models are not in it; they are kept by your model program. If your image has another name, use it in place of `newharness-server`.

```bash
docker compose stop
(umask 077; docker run --rm --user 0 --entrypoint tar -v newharness_data:/data:ro -v newharness_database:/database:ro -v newharness_workspaces:/workspaces:ro newharness-server -czf - -C / data database workspaces > newharness-backup.tar.gz)
docker compose start
```

With folders of your own, put their paths in place of the volume names. With `NH_DATABASE=external`, leave out `database` and make a copy of your database at the same moment, for example with `pg_dump`. The files and the database refer to each other, so a pair from different days does not fit together.

[Folders of the server's machine](#folders-of-the-servers-machine) that you offer to people are not in it.

**The copy contains the server's keys.** Whoever has it can read everything, including saved passwords for other services. Keep it as safe as the server, and encrypt it if it leaves the machine.

To restore, begin with empty volumes. **The first command deletes everything the server has now:**

```bash
docker compose down -v
docker compose create
docker run --rm -i --user 0 --entrypoint tar -v newharness_data:/data -v newharness_database:/database -v newharness_workspaces:/workspaces newharness-server -xzf - -C / --numeric-owner < newharness-backup.tar.gz
docker compose up -d
```

Try a restore before you need one. It works on another machine too. The settings in `.env` are not in the backup, so copy that file as well.

People can also export their own things under **Storage**, with their workspaces. That is for taking data away; it cannot be loaded back in.

## Upgrade

1. Make a backup.
2. Get the new files, because the Compose file and security profiles belong to the version: `git pull`.
3. Get the new image. With a published image, set its new tag in `.env` and run `docker compose pull`. Otherwise build it again, from the top folder: `docker build -f apps/server/Dockerfile -t newharness-server .`
4. Run `docker compose up -d`.

The server brings its database up to date by itself, each step whole or not at all. Older versions may not be able to use the new one, so to go back, restore the backup and use the old image.

The image now has PostgreSQL 18. If a later image has a newer one, it does not start on the old files, and says so. Before that upgrade, save the database inside the container with `docker compose exec -T server pg_dump -h /tmp/newharness-database -U newharness newharness > newharness.sql`. A database of your own is not affected.

### From a version with a built-in engine

Earlier builds could download a model and run it inside the server. That engine is gone, and the server now only connects to model programs. An upgraded server starts as usual and does the following by itself:

- It removes the engine's connection and what the engine had stored in the `data` volume. Other connections stay as they are.
- If the engine ran the server's main model, a model from another connection takes its place if there is one. Otherwise [connect a model program](../README.md#connect-a-model).
- Conversations and jobs that used the engine keep their history and go on with the server's main model. Without one, the server asks for a model to be chosen.

Your model files are left alone, but nothing uses the `models` volume or folder any more. You can leave its `-v` option and `NH_MODELS_FOLDER` out; the server also starts with them. To use the files in a model program, copy them out first. This writes them to `models.tar`:

```bash
docker run --rm --user 0 --entrypoint tar -v newharness_models:/models:ro newharness-server -cf - -C / models > models.tar
```

To free the space, delete the volume. **This deletes the model files in it:**

```bash
docker volume rm newharness_models
```

## Update check

There is nothing to check yet: no version file is published, so the setting does not appear.

The server can read a small file that names the newest version. For that, `NH_UPDATE_URL` has to hold the file's address. The administrator is then asked whether to check, and nothing is requested until they say yes. The check runs at start and once a day, sends nothing but the server's version, and installs nothing. The file looks like this:

```json
{ "version": "1.2.3", "notes": "What changed." }
```

If you publish images for your group, you can host such a file yourself. If its address is private, add it to the allowed private addresses.

## Diagnostics and logs

- `docker compose logs server` and `docker compose logs network` show what the containers wrote. The setup code is in there, so do not post the log as it is.
- `docker compose ps` shows whether both are healthy. `/health` answers with the status and version, without signing in.
- **Export diagnostics** in Server settings saves a file with versions, settings and a short form of the recent log: when something went wrong, in which request, what kind of error and where in the code. The error's own words are left out, because they can quote names, addresses or keys; the container log has them. It goes nowhere by itself: read it before you share it.

Common problems:

| What you see | What to do |
|---|---|
| `The server will not start: …` in the log | It says which setting is wrong |
| "This server does not answer to that address." | The browser's address differs from `NH_PUBLIC_URL` |
| "That request did not come from this server's own page." | The same, or the port or `https` differs |
| The model program cannot be reached | Use `host.docker.internal`, not `localhost`. On Linux the program must listen on more than `127.0.0.1`, and the firewall must let Docker's network in |
| "Command sandbox: not available" | See [The command sandbox](#the-command-sandbox) |

## Disk encryption

What is stored is protected by the encryption of the disk under Docker, if there is any. The server cannot check it. Turn on full-disk encryption on the host, such as LUKS on Linux.

The server encrypts saved keys, tokens and header values itself, with a key kept in the `data` volume. That helps when one file leaks. It does not help when the whole disk does. Conversations and files are stored as they are. Whoever runs the server can read them.

## The command sandbox

Commands the model writes run in a sandbox inside the `server` container. A command:

- sees only the folders of the person and conversation it works for, and can only read a [folder of the server's machine](#folders-of-the-servers-machine),
- has no network, unless the person allowed a host from your list for that workspace,
- cannot see the server's data, other people's folders or other processes.

The container is a second wall: it runs without root, extra capabilities or access to Docker, and its own files are read-only. The sandbox is a strong guard rail, not a guarantee against a determined attack.

**When it is not available,** commands and the scripts of skills run in the [built-in shell](#the-built-in-shell) instead. The server's own [built-in git](guide/commands.md#git-without-the-sandbox) clones repositories and does the other git actions in workspaces. MCP servers that are programs are refused, unless a person runs them on a [runner](#a-runner). Projects can still be uploaded, except as `.tar.xz` or `.tar.bz2`, and downloaded. Nothing runs unprotected. Chat, the file tools and remote MCP servers keep working, and changes in workspaces can be undone. Only states that were saved before the server had its own store need the sandbox, and they are gone 30 days after they were made. Server settings shows the reason, and so does the log. The usual causes:

- The [AppArmor profile](#apparmor-ubuntu-debian-and-others) is not loaded, or `compose.apparmor.yaml` is not in use. The log then says something like `bwrap: Failed to make / slave: Permission denied`.
- The host does not let ordinary programs make user namespaces.
- The container was started without the seccomp profile in `security/seccomp.json`, for example by a tool that ignores that part of the Compose file.

Do not work around it with `privileged` or by turning AppArmor off. That removes the wall instead of mending it.

## The built-in shell

Many NAS systems have a kernel that cannot confine programs. There the server does not start programs for the model at all. It interprets the commands instead, in a small shell of its own, which knows the usual text and file commands, `sqlite3`, archives, and Python 3 with numpy, pandas, matplotlib and libraries for Word, Excel, PowerPoint and PDF files. What works and what does not is in the [guide](guide/commands.md).

It is used only where the command sandbox does not work.

Each command gets a process of its own that has no permission to open files, to use the network or to start programs. It asks the server for each file, and the server gives it only the files of that conversation. The kernel sets limits on the process from outside. It is a strong guard rail, not a guarantee against a determined attack, and a weaker one where the kernel has no system call filter. **Server settings**, **Commands** then says so.

- **Switch it off** under **Server settings**, **Commands**. Commands are then refused. The git buttons of workspaces keep working. Conversations that have begun are told that it is switched off.
- **Memory.** A command may take up to 1.5 GB, and half of that on a server with 2 GB or less. Two commands run at the same time on the whole server, or one where there are four processor cores or fewer. Others wait for up to a minute.
- **It tries itself out** when the server starts. If that fails, the log says `Built-in shell: not available` with the reason, and commands are refused.

## A runner

A runner is a second copy of the image on another computer. It is no server: it has no database, no accounts and no web page, and it listens nowhere. It connects to your server and carries out commands for it in the command sandbox of that computer. It is meant for a server whose own kernel cannot confine programs, such as a NAS.

**Who may add computers** under **Server settings**, **Computers** is **Nobody**, **Administrators** or **Everyone**. At first it is **Administrators**. Computers that are there already stay.

A person chooses it for a workspace. The commands of agents in that workspace then run there, on a copy of its files, and so do the person's terminals. The person chooses it on the page of the workspace, in a browser. A program with a key cannot. While the runner is away, commands wait for it, and a job is paused after 7 days. Chats never use a runner. An MCP server that is a program can run there too, which each person chooses on its page ([guide](guide/computers.md#mcp-servers-on-a-runner)).

It is started with `NH_ROLE=runner` and a join text, which works once. **Settings**, **Computers**, **Add a runner** shows the whole command:

```bash
docker run --rm --entrypoint cat <image> /app/apps/server/security/seccomp.json > newharness-seccomp.json && docker run -d --name newharness-runner --restart unless-stopped --security-opt seccomp=newharness-seccomp.json -v newharness-runner:/data -e NH_ROLE=runner -e NH_RUNNER_NAME="$(hostname)" -e NH_JOIN=<text> <image>
```

The first half takes the list of allowed system calls out of the image, the same one that the Compose file of the server uses. Docker's own list stops the command sandbox. Docker keeps a copy, so the file can be deleted afterwards. The runner gets no extra right.

**On a host with AppArmor**, such as Ubuntu and Debian, Docker's usual profile stops the sandbox too. Load the one from the image, once:

```bash
docker run --rm --entrypoint cat <image> /app/apps/server/security/newharness.apparmor | sudo tee /etc/apparmor.d/newharness > /dev/null && sudo apparmor_parser -r /etc/apparmor.d/newharness
```

Then add `--security-opt apparmor=newharness` after `docker run -d` in the command.

| Variable | Meaning | Usual value |
|---|---|---|
| `NH_JOIN` | The join text. Needed at the first start only; it does no harm later | none |
| `NH_RUNNER_NAME` | The name people see. Read when it is added; later it can be changed in the settings | the number Docker gives the container |
| `NH_RUNNER_PRIVATE` | Private addresses that commands may reach, each as `nas.lan` or `nas.lan:5432`, separated by commas | none |

- **Its key** is made when it is added and stays in the volume, in `/data/runner/identity.json`. Whoever has this file can pass for the runner. The server proves its own key as well, and the runner sends nothing to a server with another one. All that the two say to each other is encrypted, also over plain HTTP.
- **What it reaches.** Its own network helper is its only way out. That opens the server's address for this connection alone, and for a command the hosts it was allowed. It refuses private addresses whatever the server says, unless they are in `NH_RUNNER_PRIVATE`.
- **Without a working sandbox** it does not connect. The log then says `This computer cannot confine commands:` and the reason.
- **Ports of programs.** When a person previews a program that runs there, the server asks the runner for one port of that one program. The runner reaches it only inside the sandbox of the program, never on itself or in its network.
- **No command runs twice.** The runner writes each call down before it begins. If it is stopped in the middle, it says afterwards that the result is unknown.
- **What lies there.** For each workspace a copy of its files and what its commands made, such as `node_modules`, and for each conversation its attachments, its skills, its saved long output and its `/tmp`. A copy is deleted when its workspace or account is deleted, when another place is chosen for the commands, when the runner is no longer open to everyone (all but those of its owner), and when the runner is removed. If the runner is away then, it is told as soon as it is back, before anything else. A runner that was removed while it was away keeps its copies: delete its volume.
- **Folders of that computer.** Each folder mounted directly below `/folders` is offered to the person who added the runner, and to nobody else, also not to administrators or when the runner is open to everyone ([guide](guide/computers.md#work-in-a-folder-of-that-computer)). The work happens in the folder itself. The path on the computer is never sent, only the name. Which name has which id stands in `/data/runner/folders.json`, and how files were before the assistant changed them below `/data/runner/servers`, up to 2 GB for each folder. With the volume both are gone.
- **MCP servers there.** Each one of each person has a folder of its own, with its home and the installed package. Its keys come with each start and are written to no file and no command line. The folder is deleted when the MCP server is removed or runs elsewhere, when the runner is removed or no longer open to that person, and when all sessions of that person end.
- **What it can change on the server.** Only files of the workspace that a command ran for, and only those that nobody changed on the server meanwhile. It cannot change protected files, such as `.git/hooks`, `.envrc` or `.npmrc`. The connections of its commands stand in the connection log with `on` and its name.
- **Without a connection** it tries again after 1, 2, 4, 8 and 16 seconds, and then every 30. A command that runs goes on for 60 seconds, and one in the background for 10 minutes.
- **`docker ps` calls it healthy** while it is connected.
- **When the join text is refused** the log says so. The container keeps running and tries nothing more, so that it does not count as somebody who guesses. Remove it, and start it with a new text.
- **Whoever runs that computer** can read the files that commands use there. To take the runner away, remove it in the settings while it is connected, and then the container and its volume.

### A runner with Compose

`compose.runner.yaml` starts the same with Compose, and also makes the container read-only. Copy that file and the folder `security` from `apps/server` to the other computer, side by side. On a host with AppArmor, load the profile and take the `#` away in front of its line in the file. The join text is what stands after `NH_JOIN=` in the command from the page. In the folder with the file:

```bash
echo "NH_IMAGE=ghcr.io/slate63/newharness-server:edge" > .env
NH_RUNNER_NAME="$(hostname)" NH_JOIN=<text> docker compose -f compose.runner.yaml up -d
```

To update it, which needs no join text, copy the file and the folder again and run:

```bash
docker compose -f compose.runner.yaml pull
docker compose -f compose.runner.yaml up -d
```

To remove it, remove it in the settings first, and then with its volume:

```bash
docker compose -f compose.runner.yaml down -v
```

## Publishing the image

This is for the owner of a copy of the repository on GitHub. The workflow in `.github/workflows/image.yml` runs the tests, builds the Docker image for x86-64 and pushes it to GitHub's container registry as `ghcr.io/<owner>/<repository>-server`. It uses the token GitHub gives each run, so there is no secret to set up. Registry names are in lower case: where this guide says `<owner>/<repository>` after `ghcr.io/`, write both that way, even if the name on GitHub has capitals.

| What you push | Tags you get |
|---|---|
| A commit to `main` | `edge` |
| Nothing: it runs every Monday | `edge`, with the newest system updates |
| A tag such as `v1.2.3` | `1.2.3`, `1.2` and `latest` |

Every build starts afresh with the newest base images and Ubuntu packages. What the code depends on is pinned, so that an update cannot break the server unnoticed: Dependabot proposes newer versions each week as pull requests, and the tests run on them before you merge.

A running server does not update itself. To take a new image, see [Upgrade](#upgrade). GitHub stops the weekly run when a public repository has had no activity for 60 days, and tells the owner first.

To release a version:

1. Set `version` in `apps/server/package.json` and commit it. The tag must match it, or the run stops.
2. Tag that commit and push the tag:

   ```bash
   git tag v1.2.3
   git push origin v1.2.3
   ```

**Once, after the first run,** make the package public if others should be able to pull it. On GitHub open the package, then its settings, and change its visibility. The workflow cannot do this for you, and GitHub does not let a public package become private again.

Each image comes with a signed statement of where it was built. Anyone with GitHub's command-line tool can check it:

```bash
gh attestation verify oci://ghcr.io/<owner>/<repository>-server:1.2.3 --repo <owner>/<repository>
```

### Using a published image

You still need the files in `apps/server`, so clone the repository at the same version. Then put the image in `.env`:

```
NH_IMAGE=ghcr.io/<owner>/<repository>-server:1.2.3
```

```bash
docker compose pull
docker compose up -d
```

Name a full version rather than `latest`, so that the image and the Compose file match and an upgrade happens when you choose. Published images are for x86-64 only. On an Apple silicon Mac such an image starts, but commands and MCP servers that are programs are refused, because the translation layer cannot run the sandbox. Build the image on the Mac instead.
