# Troubleshooting

Look for what you see. Each part says what it means and what to do. Some problems have a table in the guide they belong to, and this page leads there.

**For everyone:** [Signing in](#signing-in) · [The page does not open or does not work](#the-page-does-not-open-or-does-not-work) · [The model does not answer](#the-model-does-not-answer) · [The answer is slow, stops or is cut off](#the-answer-is-slow-stops-or-is-cut-off) · [Commands do not run](#commands-do-not-run) · [MCP servers](#mcp-servers) · [The web](#the-web) · [Notifications](#notifications) · [Files and storage](#files-and-storage)

**For whoever runs the server:** [A private address is refused](#a-private-address-is-refused) · [localhost and host.docker.internal](#localhost-and-hostdockerinternal) · [Certificate and address](#certificate-and-address) · [The container restarts again and again](#the-container-restarts-again-and-again) · [The database](#the-database) · [The disk is full](#the-disk-is-full) · [A runner](#a-runner) · [What the log says](#what-the-log-says) · [How to collect diagnostics](#how-to-collect-diagnostics)

The commands on this page are for Docker Compose, in the folder with `compose.yaml`. If you started the server with `docker run`, write `docker logs newharness` in place of `docker compose logs server`, and `docker exec` with the name of the container in place of `docker compose exec server`. There is then only one container, so what is said here of the log of `network` stands in the same log.

## Signing in

| What you see | What to do |
|---|---|
| "The username or password is wrong." | Look at the keyboard layout and Caps Lock. A disabled account gets the same answer, so ask the administrator if you are sure |
| "Too many attempts. You can try again in …" | Wait. After five wrong passwords in a row the wait is 5 seconds, and it doubles each time up to 15 minutes. Nobody is locked out for good. See [Wrong passwords and the proxy](administration.md#wrong-passwords-and-the-proxy) |
| "That code is wrong or was already used. Wait for the next one." | Each code of an authenticator app works once. If it goes on, set the clock of your phone, and of the server, to automatic time |
| "You have been signed out. Sign in again to carry on." | The session ended: after 7 days without use, after 30 days, or because someone ended it |
| "This account is disabled. Ask the administrator." | An administrator disabled it. Your data is still there |
| "That invitation is wrong, used or expired." | It works once, within 7 days. Ask for a new one |
| "That reset code is wrong, used or expired." | It works once, within 24 hours. Ask for a new one |

### The setup code is wrong or has expired

The code works for 10 minutes. Reload the setup page, and the server writes a new one to its log:

```bash
docker compose logs server | grep "Setup code"
```

Take the last one. If the page says "This server already has an administrator. Sign in instead.", somebody has set the server up already.

### I forgot my password

Ask an administrator for a reset code. On the sign-in page, choose **I have a reset code**. The server sends no e-mail.

**If you are the only administrator,** whoever can use Docker on the machine makes the code:

```bash
docker compose exec server node apps/server/src/reset-password.ts <username>
```

It prints "Reset code: …". The code works for 24 hours. "There is no account named …" means that the username is another one.

### I lost my second factor

An administrator opens **Settings**, **Users**, and chooses **Remove their second factor** in the menu beside your name. If you are the only administrator, add `--remove-second-factor` to the command above. It ends all your sessions and prints a reset code too.

## The page does not open or does not work

| What you see | What to do |
|---|---|
| The browser finds no server | See [the steps below](#the-browser-finds-no-server) |
| "The server is not answering" | The page is there, but its server is not. Look whether the container runs, and whether you are on the right network |
| "The connection to the server is lost." | The page tries again by itself. Your conversations are safe on the server, and work there goes on |
| "This server does not answer to that address." | You opened another address than the one that was set up. Use that one, or change it, see [Certificate and address](#certificate-and-address) |
| "That request did not come from this server's own page." | The address in the browser differs from the one that was set up, perhaps only in the port or in `https`. A proxy in between may also have changed it |
| "This page is out of date" | The server was updated. Reload the page |
| "The server sent something this page does not understand." | Reload the page |
| "This page stopped working." or "Something went wrong in the page." | Reload it. Nothing is lost on the server. If it comes back, [collect diagnostics](#how-to-collect-diagnostics) |
| "Something went wrong on the server. Try again; the container log has the details." | Try again. If it comes back, the administrator finds the reason in [the log](#what-the-log-says) |
| "The server cannot reach its database." | See [The database](#the-database) |

### The browser finds no server

1. Run `docker compose ps`. Both containers should be there and healthy. If not, see [The container restarts again and again](#the-container-restarts-again-and-again).
2. On the machine itself, open `http://localhost:8080`, or the port you chose.
3. If that works and other devices find nothing, use the address of the machine, such as `http://192.168.1.20:8080`. Look whether its firewall lets the port in, and whether `NH_PUBLISH` is `127.0.0.1`, which opens the port to the machine alone.
4. For a phone and an address with https, go through [When a phone finds nothing](guide/address.md#when-a-phone-finds-nothing).

## The model does not answer

Open **Settings**, **Models**, and press **Test connection** beside the connection.

| What you see | What to do |
|---|---|
| "No model is connected, so nothing can answer here." | Add a connection, see [Connect a model](../README.md#connect-a-model) |
| "The model is not ready." | Look at the connection in the settings. The model program may be off, or its model not loaded |
| "The model backend could not be reached: …" | The rest of the sentence says why, see the next table |
| "The model backend stopped mid-reply." | The model program ended or was restarted. It often runs out of memory. Look at its own log, and choose a smaller model or a shorter window |
| "This connection lists no models. Load one in the model program, then test the connection." | Load a model there. For a program that lists none, enter the names under **Edit**, **Custom settings**, **Model names** |
| "the answer was not JSON, so this may not be the right address or API path" | Another program answers at this address. Look at the port, and at **API path** |
| "The answer is not in the Anthropic-style messages format." | The wrong kind was chosen under **Program or format** |
| "The model connection … is switched off. Choose another model." | Choose another, or switch the connection on |

What stands after "could not be reached":

| Words | Meaning |
|---|---|
| "connection refused" or `ECONNREFUSED` | Nothing listens at this address and port. The program is off, the port is wrong, or the program listens on `127.0.0.1` only, see [below](#localhost-and-hostdockerinternal) |
| "connection timed out" | The machine did not answer. It is off or asleep, or a firewall is in the way |
| "… could not be resolved" | The server does not know the name. Use the address in numbers |
| "… is a private address the administrator has not listed" | See [A private address is refused](#a-private-address-is-refused) |
| "the server's offline switch is on" | **Offline mode** is on, and the model runs outside your network |

## The answer is slow, stops or is cut off

| What you see | What it means and what to do |
|---|---|
| "Waiting for the model to be free" | The model works on something else, perhaps for another person. One connection takes one request at a time unless **Requests at once** says more. That helps only if the program can really do it |
| "Reading the conversation" for a long time | The model reads everything before it answers. The first answer of a long chat is the slowest. If **Cache not confirmed** stands beside the model under **Models**, it may read everything again each time |
| Everything is slow | The model may be too large for the machine. Try a smaller one, or a lower **Reasoning effort**. **Performance** in a chat shows the times |
| "The reply was cut off because it reached the length limit." | Write "go on". If it happens often, give the model a longer window in the model program |
| "… is loaded with a window of only … tokens. Load it with at least 8,192." | Load the model with a longer window in the model program |
| "This conversation fills the model's window, and auto-compact is off in your settings." | Type `/compact`, or switch **Auto-compact** on under **General** |
| The assistant forgets what stood further up | The window was full, and earlier messages were summarised. Type `/context` to see what fills it. Look whether the program has the model loaded with a shorter window than it can take |
| "Paused after … steps." | The work reached its limit or did not move. Choose **Go on**, or say what to do differently |
| "You already have … conversations working. Wait for one to finish." | An administrator can raise **Open chats** |
| "Stopped at its time limit of … minutes. Resume it to go on." | Press **Resume** on the page **Jobs** |

## A private address is refused

"… is a private address the administrator has not listed" is no fault. The server reaches machines in your own network only when an administrator has allowed them, so that nobody can use it to look around there.

1. Open **Settings**, **Server settings**, **Allowed private addresses**.
2. Add one line with the name or number and the port, just as it stands in the address: `192.168.1.20:11434`, `nas.lan:8080` or `host.docker.internal:11434`. Without a port, every port of that machine is allowed.
3. Save.

Many forms have a tick that does the same, such as **Allow this private address**.

Some things are never opened, also when the address is listed: [web pages](guide/web.md#what-is-protected-and-what-remains) at private addresses. Notifications have [a list of their own](guide/notifications.md#for-administrators-allowing-a-host), and a runner has [its own](reference/environment.md#the-runner) too.

## localhost and host.docker.internal

The server runs in a container. There, `localhost` means the container, not your machine. To reach a program on the machine that runs Docker, use `host.docker.internal`, such as `http://host.docker.internal:11434`. The address is private, so it has to be allowed.

If the name does not work:

- **On Linux** the program must listen on more than `127.0.0.1`, and the firewall must let the network of Docker in. [Connect a model](../README.md#connect-a-model) shows how for the usual programs.
- **With `docker run`**, Linux knows the name only if the command has `--add-host host.docker.internal:host-gateway`. The Compose file has this already.
- Or use the address of the machine in your network, such as `http://192.168.1.20:11434`.

## Commands do not run

Open **Settings**, **Server settings**, **Commands**. It says whether the command sandbox works, and if not, why. The log says the same:

```bash
docker compose logs server | grep "Command sandbox"
```

| What you see | What to do |
|---|---|
| `Command sandbox: ready` | The sandbox works. The fault is in the command itself |
| `Command sandbox: not available`, and `bwrap: Failed to make / slave: Permission denied` | AppArmor on the host stops it. Load the profile once, and start with `compose.apparmor.yaml`: [AppArmor](administration.md#apparmor-ubuntu-debian-and-others) |
| `Command sandbox: not available` on a NAS | The kernel of many NAS systems cannot do it. Commands run in the [built-in shell](guide/commands.md#what-the-built-in-shell-can-do), with Python but without npm or compilers. For the rest, add [a runner](guide/computers.md) |
| "The command sandbox runs only on Linux, inside the server container." | The server was started without Docker |
| `Built-in shell: not available` | Commands are refused. The reason stands behind it |
| "Commands cannot run on this server. Chat and file tools still work." | Neither of the two works. Look at the reason that follows |
| A command stops after 120 seconds | It is the limit in the sandbox. Ask the assistant to run it in the background |
| A command cannot reach the network | Commands have no network until you allow a host. The administrator has to put it on **Hosts that can be offered** first |

More messages of the built-in shell are explained in [Commands](guide/commands.md#what-the-built-in-shell-can-do), and those of terminals in [The terminal](guide/terminals.md#when-it-does-not-work).

Do not use `privileged`, and do not turn AppArmor off. That takes the protection away instead of mending it.

## MCP servers

The page of an MCP server under **MCP** shows its state.

| State | What to do |
|---|---|
| **Needs values** | Enter the key or password it asks for |
| **Needs your agreement** | Read what it wants to do, and agree. This comes back whenever its command or address changes |
| **Needs sign-in** | Press **Sign in**. A service can end a sign-in at any time |
| **Wants another host** | It wants to reach a host you have not allowed. Review it |
| **Failed** | Look at its log on the same page, then press **Restart** |

| What you see | What to do |
|---|---|
| "… is not on the administrator's list of hosts. Ask them to add it." | An administrator adds the host under **Server settings**, **Hosts that can be offered** |
| "MCP servers that are programs cannot run here: …" | They need the command sandbox. Fix [it](#commands-do-not-run), or let the MCP server [run on a runner](guide/computers.md#mcp-servers-on-a-runner) |
| "… could not be installed. The log says why." | Look at the log on the page of the MCP server. The name of the package may be wrong |
| "This sign-in was not started here, or took too long." | A sign-in has 15 minutes. Start it again |
| "This always asks." | Some tools can never be set to **Allow** |

For the sign-in itself see [If something goes wrong](guide/services.md#if-something-goes-wrong).

## The web

If there is no globe in a conversation, an administrator has not switched **The web** on.

| What you see | What to do |
|---|---|
| "The administrator has not switched the web on." | See [Switching it on for the server](guide/web.md#switching-it-on-for-the-server) |
| "The server's offline mode is on." | An administrator switched all connections off |
| "… refused the key." | Enter the key of the search service again |
| "The allowance at … is used up." or "The limit at … is reached." | The service gives no more for now. Wait, or change your plan there |
| "This server's … searches for … are used up." | An administrator can raise **Searches each month, whole server** |
| "Your … searches for today are used up." | They start again at midnight UTC. An administrator can raise the number |
| "This SearXNG does not give JSON." | Add `json` to `search.formats` in its `settings.yml`, see [the guide](guide/web.md#a-search-server-of-your-own-searxng) |
| "No answer from … within 10 seconds." or "… cannot be reached." | Look whether the search server runs, and whether the address is right |
| "… has no valid certificate." | The search server uses a certificate that is not trusted, or one that has ended |
| A page could not be read | See [What it cannot read](guide/web.md#what-it-cannot-read) |

## Notifications

- **None in the browser:** see [When your browser shows none](guide/notices.md#when-your-browser-shows-none). The usual reason is an address without https.
- **None on the phone:** see [When nothing arrives](guide/notifications.md#when-nothing-arrives). Press **Test** first.

For the microphone and for reading aloud, see [When it does not read](guide/voice.md#when-it-does-not-read) and [Dictating](guide/voice.md#dictating).

## Files and storage

| What you see | What to do |
|---|---|
| "That file is larger than 100 MB." | This is the most for an attached file. Put it into a workspace instead |
| "A message can carry up to 20 files." | Send them in several messages |
| "The model cannot read it", beside a file | The file has no text that can be taken out, or it is a picture and the model cannot see |
| "Your data takes … GB of the … GB you may use on this server." | Delete a workspace or some conversations. An administrator can raise **Storage for one person** |
| "This workspace holds … GB, over its limit of … GB." | Delete something in it. An administrator can raise **Workspace size** |
| "There is no room left. Nothing was changed." | The disk of the server is full, see [below](#the-disk-is-full) |

For uploads see [Uploading a project](guide/files.md#uploading-a-project), and for folders of the server's machine [When something is wrong](guide/folders.md#when-something-is-wrong).

## Certificate and address

| What you see | What to do |
|---|---|
| "This address is set where the container is started." | The address comes from `NH_PUBLIC_URL` or a variable beside it. Change it [there](reference/environment.md#address-and-certificate) |
| The browser warns about the certificate | The certificate is for another name, has ended, or comes from an authority this device does not know |
| "This server does not answer to that address." | The browser's address and the one that was set up differ |

Make a certificate at home, renew it, or repair it: [Other problems](guide/address.md#other-problems) in the guide to a safe address has the messages of the page **Address**.

## The container restarts again and again

The server ends when something is wrong that it cannot mend, and Docker starts it again. Look at the last lines:

```bash
docker compose logs --tail 50 server
docker compose logs --tail 50 network
```

`The server will not start:` is followed by the reason.

| Reason | What to do |
|---|---|
| "Set both NH_CERT_FILE and NH_KEY_FILE, or neither." | One of the two is missing |
| "Any public address other than http://localhost must start with https://." | Leave `NH_PUBLIC_URL` out to use the server at home without a certificate |
| "The public address is …, so the server needs a certificate or a named trusted proxy." | Set `NH_CERT_FILE` and `NH_KEY_FILE`, or `NH_TRUSTED_PROXY` |
| "The trusted proxy … is not an address or range." | Write a number such as `192.168.1.20`, not a name |
| "NH_USER must be a user and a group number that are not 0, such as 1026:100." | Names do not work, and neither does root |
| "… cannot be written by user …" | Give that user the folder, or set `NH_USER` to its owner: [Changing the user](administration.md#changing-the-user) |
| "… must be a whole number from 1 to …" | The variable that is named has a wrong value |

The reasons that name the database are in the next part. All variables are in [Environment, ports and files](reference/environment.md).

## The database

"The server cannot reach its database. Try again in a moment." can appear for a short time after a start, or while your own database server restarts. If it stays, look at the log.

**Inside the container:**

| What the log says | What to do |
|---|---|
| "The database inside the container ended. What it said is above." | Read the lines above it. A full disk is a common reason |
| "the database in … belongs to user …, and the server now runs as user …" | Set `NH_USER` back, or [change the owner of the files](administration.md#changing-the-user) |
| "another server is using the database folder …" | Two containers have the same folder. Stop one of them |
| "the database folder … cannot be locked" | The folder has to be on a local disk or on NFS 4 |
| "the database could not be made in …" | The folder is on a Windows share (SMB), which does not work. Use a local disk or NFS |
| "the database was made by PostgreSQL … and this image has …" | Start the older image, save the database, and restore it: [Upgrade](administration.md#upgrade) |

**Your own PostgreSQL server.** Its messages are in the log of `network`, because only that container has a network:

| What the log says | What to do |
|---|---|
| "The database at … cannot be reached: …" | Look whether it runs, and whether it lets this machine in |
| "The database at … is back." | Nothing |
| "NH_DATABASE=external needs …" | The variables that are named are missing |
| "… for an external database. Set NH_DATABASE=external to use it." | You named a database but did not switch to it |
| "A file named in the database settings cannot be read: …" | The file has to be in the folder that the container sees as `/database-files`, and the server's user must be able to read it |

See [On your own PostgreSQL server](administration.md#on-your-own-postgresql-server). "The database is busy, perhaps with a backup. Try again later." goes away when the other program is done.

## The disk is full

What happens: "There is no room left. Nothing was changed.", or the database ends.

1. See how full the disk is with `df -h`, and what Docker takes with `docker system df`.
2. Make room outside NewHarness first, such as old images: `docker image prune`. Do not delete volumes, because they hold your data.
3. Start the server again with `docker compose up -d`.
4. **Settings**, **Users** shows how much each person has stored. They can delete workspaces and conversations themselves.
5. Lower **Storage for one person** in Server settings if it can happen again. The limit counts for each person, so all together can still fill a disk.

Do not delete files in the folders of the server by hand. The files and the database belong together.

## A runner

| What the log of the runner says | What to do |
|---|---|
| "NH_JOIN is not a join text. Copy the whole command from Settings, Computers." | Part of the command is missing. Copy it again |
| "it was not added to a server yet." | Start it with the whole command of **Add a runner** |
| "This computer cannot confine commands: …" | On Ubuntu, Debian and others, load the [AppArmor profile](guide/computers.md#ubuntu-debian-and-others-with-apparmor). Otherwise its kernel cannot do it, and this computer cannot be a runner |
| "… in NH_RUNNER_PRIVATE is no host." | Write each as `nas.lan` or `nas.lan:5432`, separated by commas |
| "… identity.json cannot be read" | Delete that file and add the runner again |

If it stands as not connected in the settings, see [When it is not connected](guide/computers.md#when-it-is-not-connected).

## What the log says

```bash
docker compose logs server
docker compose logs network
```

These lines are usual and mean nothing bad:

| Line | Meaning |
|---|---|
| `Database: ready (internal)` or `(external)` | The database works |
| `Listening on port 8080` | The server can be reached. In the log of `network` |
| `Command sandbox: ready` | Commands run in the sandbox |
| `Setup code: …` | Nobody has an account yet |
| "The server is open to your home network, without encryption." | You have not set an address with https. At home this is common. Never open the port to the internet like this |

These say that something is missing or went wrong:

| Line | Meaning |
|---|---|
| `Command sandbox: not available` | See [Commands do not run](#commands-do-not-run) |
| "This host's kernel cannot keep the part that holds your data off the network." | The server works. An extra protection is missing, and [On a NAS](../README.md#on-a-nas) says how to get it |
| "This host gives the container no network namespace, so the core is kept off the network by a system call filter." | The server works, and is protected in another way |
| "The storage of … decides itself who can open files" | Look at the rights on your NAS, so that only the right people can open the folder of the database |
| `Model check: …` | A model connection did not answer when the server looked |
| `Connection of a computer: …` | The connection of a runner broke or was refused |
| `Notifications: … failed: …` | A device could not be told. It is tried again |
| `Request …`, `Conversation …`, `Tool …`, `Job …` | Something failed there. The words behind it are for whoever looks for the fault |

## How to collect diagnostics

1. Note what you did, what you saw, and when.
2. An administrator opens **Settings**, **Server settings**, **Diagnostics**, and presses **Export diagnostics**. The file holds versions, settings, and when and where recent errors happened. It does not hold what the errors said.
3. If that is not enough, save the log: `docker compose logs --since 1h > log.txt`.
4. If the server does not start, save the output of `docker compose ps`, `docker version` and `docker info` as well.

**Read everything before you give it to anybody.** The log can hold names, addresses and a setup code. The file with diagnostics holds how many accounts, connections and allowed addresses there are, but not their names. Nothing is sent by itself.
