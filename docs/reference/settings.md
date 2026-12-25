# All settings

This page lists every page of the settings in the order of the menu. Each part says what a setting does, what it is at first, and how far it goes. The guides that are linked explain the rest.

Open **Settings** at the bottom of the menu. The pages are in three groups: **Assistant**, **Your settings** and **Administration**. Only administrators see the last one. A page is missing when the server does not offer what it is for.

Settings under **Your settings** are kept on the server, so they are the same on every device you sign in on.

**Your password again.** Some changes ask for your password, and for the code of your second factor if you have one. Among them are all of **Server settings**, saving or deleting a model connection, adding a computer, a git host or an API key, installing a skill or plugin, exporting your data, and choosing **Auto-run**.

- [Assistant](#assistant): Skills, Helpers, At fixed points, Plugins, MCP, Memory, Workspaces, Jobs
- [Your settings](#your-settings): General, Phone and notifications, Models, Permissions, Git hosts, Account and sessions, Privacy, Storage, Computers, API
- [Administration](#administration): Users, Server settings, Address, Audit log

## Assistant

These pages hold things rather than single settings. Each has a guide of its own.

| Page | What you do there | Guide |
|---|---|---|
| **Skills** | Switch skills on and off, find, upload and update them | [Skills](../guide/skills.md) |
| **Helpers** | Write helpers that take over a part of the work | [Helpers](../guide/helpers.md) |
| **At fixed points** | Have something happen each time, such as a reminder or a check | [At fixed points](../guide/hooks.md) |
| **Plugins** | Add bundles of skills, helpers and MCP servers | [Plugins](../guide/plugins.md) |
| **MCP** | Connect services, accounts and MCP servers, and choose for each tool **Ask**, **Allow** or **Block** | [Connecting a service](../guide/services.md), [mail, calendar, contacts and files](../guide/accounts.md) |
| **Memory** | See, add and delete what is remembered | [Memory](../guide/memory.md), and [below](#memory) |
| **Workspaces** | Make, upload and download the folders of agent work | [Files and workspaces](../guide/files.md) |
| **Jobs** | See work in the background, and make work that starts by itself | [Work that starts by itself](../guide/starts.md) |

### Memory

| Setting | What it does | At first |
|---|---|---|
| **Use memory** | Off: nothing remembered is given to the model, and nothing new is proposed. What is kept stays until you delete it | on |
| **Ask me before keeping anything** | Off: the assistant keeps things by itself. What came from a file or a web page still asks | on |
| **Look through earlier chats** | Lets the assistant search your earlier chats when you refer to one. See [Finding what was said in an earlier chat](../guide/chats.md#finding-what-was-said-in-an-earlier-chat) | on |

**Add a memory** takes up to 500 characters. [Memory](../guide/memory.md) explains how memories are used. You can also [bring memories over from another assistant](../guide/import.md). **Forget everything** deletes every memory and every open proposal. Notes of projects and of helpers stay.

### The built-in MCP server

Under **MCP**, **Built in** stands the MCP server that is part of NewHarness. With it the assistant can look up how the server is set up and help you. It shows you each change and waits for your answer.

| Setting | Who | What it does | At first |
|---|---|---|---|
| **Use this in my conversations** | everyone | Switches it off for you alone | on |
| **Available on this server** | administrators | Off: nobody can use it, you included | on |

More in [Letting the assistant help with setup](../administration.md#letting-the-assistant-help-with-setup).

## Your settings

### General

While something is left to set up, **Finish setting up** stands at the top. **Hide this** takes it away.

| Setting | What it does | At first and limits |
|---|---|---|
| **Appearance** | **Same as this device**, **White** or **Dark** | Same as this device |
| **Instructions for every conversation** | Given to the model at the start of each new conversation | empty, up to 20,000 characters |
| **Model for new chats** | Also for new agent work, not for jobs. See [A model of your own for new chats](../guide/chats.md#a-model-of-your-own-for-new-chats) | The server's main model |
| **Reasoning effort for new chats** | **Off**, **Low**, **Medium** or **High**, for models that can reason | Medium, as usual |
| **Auto-compact** | When the model's window fills up, earlier messages are replaced by a summary for the model. You still see them all. Jobs always do this | on |
| **Compact when the window is this full** | Lower leaves more room for long replies. Higher keeps the exact words longer | 80%, from 30% to 90% in steps of 5 |

**Speaking and listening.** [The guide](../guide/voice.md) explains all of this. A choice that cannot be used here is not shown.

| Setting | Choices | At first |
|---|---|---|
| **Read aloud with** | **The voices of this device** or **The server's voice**. Shown when the server has a model for speaking | The voices of this device |
| **Voice** | The voices of the device or of the server | Chosen by this device |
| **Speed** | 0.7 to 1.5 | 1 |
| **Dictate with** | **The server's model**, **Recognition on this device** where the browser can do it, or **Nothing, hide the microphone** | The server's model |
| **End of what you say** | For talking: after this much quiet, what you said is sent. 0.6 to 2 seconds | 0.9 seconds |
| **Talk over the voice** | For talking: speaking while the assistant does stops it. Works best with headphones | off |
| **Language** | The one you speak, and the one replies are read in | Recognised each time |

**Notifications** of the browser while a page is open. [The guide](../guide/notices.md) says when they come.

| Setting | What it does | At first |
|---|---|---|
| **Notifications** | Tells you when a reply is ready or something needs your decision while you look elsewhere. Needs an address with https | off |
| **Show the beginning of the reply** | Otherwise a notification only says that there is one | off |
| **Sound** | Two short tones while the page is open | off |

### Phone and notifications

**On this phone**, **On this iPad** or **On this tablet** stands here only on such a device. It says how to put the app on the [home screen](../guide/phone.md).

**Where notifications go** lists what is told when you are not using a page of NewHarness. **Add** takes **This browser**, **ntfy**, **Webhook** or **E-mail**, 10 in all. For each you choose:

| Setting | What it does |
|---|---|
| **Name** | What it is called in the list |
| **How much it says** | **Nothing**, **The title**, or **The title and the beginning** |
| **What it tells you** | Which news: replies, questions, decisions, jobs, work that starts by itself, research, pull requests you watch, and for administrators the server |
| **Quiet hours** | **From**, **To** and **Time zone**. What comes then waits, and one message at the end says how much it was |

**Test** sends a message at once. All of it is explained in [Notifications on a phone](../guide/notifications.md).

**What notifications may use** is for administrators. Nothing is allowed at first.

| Setting | What it does | Limit |
|---|---|---|
| **Push services of browser makers** | Lets the server send to browsers whose page is closed | |
| **Host or address, with its port** | A host that notifications may go to. **This is in my home network** is needed for a private address | 20 hosts |

### Models

**Connections** are the programs that run models. [Connect a model](../../README.md#connect-a-model) shows the usual ones. Administrators make connections for everyone. Members can make their own, but only to addresses that the administrator has listed: private ones under **Allowed private addresses**, others under **Hosts that can be offered**.

| Field | What it means | At first and limits |
|---|---|---|
| **Program or format** | Ollama, LM Studio, llama.cpp server, vLLM, OpenAI-compatible endpoint or Anthropic-compatible endpoint | |
| **Name** | What people see | 80 characters |
| **Address** | Where the program answers. From inside a container the machine itself is `host.docker.internal`, not `localhost` | 500 characters |
| **Key** | Only if the program asks for one. Kept encrypted | 500 characters |
| **Who can use it** | **Everyone on this server** or **Only me**. For administrators | |
| **Allow this private address** | Adds the address to the allowed ones. For administrators | |
| **Switched on** | Off: nobody can choose its models | on |

**Custom settings** in the same form are for programs that differ from the usual:

| Field | What it means | At first and limits |
|---|---|---|
| **API path** | Where the API starts at this address | `/v1` |
| **Model names** | Offered besides those that the program lists. One per line | 100 names |
| **Window, in tokens** | How much text the model can take at once. Empty: the server asks the program | 1,024 to 10,000,000 |
| **Address of the model program itself** | Only if a gateway stands in front of it. The server asks there how long the window is, and nothing else | empty |
| **Requests at once** | With more than 1, helpers or several jobs of one person can work side by side | 1, up to 16 |
| **Extra request fields** | A JSON object that is added to every chat request | empty |
| **Extra headers** | One per line, as `Name: value`. The values are kept encrypted | empty |

Each model has these:

| Button or switch | What it does |
|---|---|
| **Show in the picker** | Whether people can choose it |
| **Check length** | Asks the program how long the window is |
| **Check abilities** | Tries tools, reasoning and images |
| **Adjust** | **This model can see images**, **Context length, in tokens** and **Sampling**. An empty box uses what the model program has |

The boxes under **Sampling** take: **Temperature** 0 to 3, **Top P** 0 to 1, **Top K** 0 to 1,000, **Min P** 0 to 1, **Presence penalty** -2 to 2.

**Which model does what** is for administrators. Only models of connections for everyone can be chosen.

| Task | What it is for |
|---|---|
| **Main** | Answers unless a person picks another model |
| **Utility** | Writes titles and summaries |
| **Search** | Finds related passages in files |
| **Listening** | Writes down what people say |
| **Speaking** | Reads replies aloud. **Test speech** tries both |

### Permissions

**Always allowed** lists commands that no longer ask, each in one workspace. You add one with **Always allow** on a permission request, and take it away here. The list is empty at first.

### Git hosts

Save an access token once, and it is used for every repository of that host. For members, the host has to be on the administrator's list. See [Git hosts](../guide/pulls.md).

### Account and sessions

| Part | What it does | Limits |
|---|---|---|
| **Password** | A new one signs you out everywhere else and ends your API keys | 10 to 200 characters |
| **Second factor** | A code from an authenticator app, asked for along with your password. **Set up a second factor** shows a secret key and a setup address for the app. You cannot remove it while the server requires one | off at first |
| **Where you are signed in** | Lists your sessions. **Sign out** ends one | A session ends after 7 days without use, and after 30 days in any case |

### Privacy

**Connection log** lists every connection the server made to another machine, or refused to make: when, what for, where, the result, and how much was sent and received. You see your own. Administrators see everyone's. [Privacy](../privacy.md) says what is kept and who can see it.

### Storage

| Part | What it does |
|---|---|
| **Your data** | How much you have stored, and how much you may |
| **Export everything** | One file with what the server stores for you. You choose the workspaces. Passwords and private conversations are not in it. See [Taking everything with you](../guide/files.md#taking-everything-with-you) |
| **Delete everything** | Deletes your account and all you have here. You type your username to confirm. This cannot be undone |
| **Encryption of the disk**, **Backup** | For administrators: what protects the data, and how to copy it. See [Backup and restore](../administration.md#backup-and-restore) |

### Computers

Shown only if you may add a computer, or if there is one for you. **Add a runner** shows a command that is valid for 60 minutes, once. A person can have up to 20 computers. **Rename** and **Remove** stand beside each. With **Everyone here** an administrator opens their own computer to everyone with an account. See [Computers](../guide/computers.md).

### API

A key lets a program of yours use the server as you. See [The HTTP API](../api.md).

| Field | What it means | At first and limits |
|---|---|---|
| **Name** | What will use it | 80 characters |
| **What it may do** | **Reading only** or **Reading and changing** | Reading only |
| **Works until (optional)** | The last day. Empty: until you remove it | empty |

One person can have 50 keys.

## Administration

### Users

[Accounts](../administration.md#accounts) in the administration guide explains all of this.

| Button | What it does |
|---|---|
| **Invite someone** | Makes a code that works once, within 7 days |
| **Create an account** | You set the username and password |
| **Withdraw** | Ends an invitation that nobody has used |

The menu beside a person has:

| Entry | What it does |
|---|---|
| **Change to administrator**, **Change to member** | Changes what they may do. There is always at least one administrator |
| **Disable**, **Enable** | Signs them out, stops their work and ends their API keys. Everything else is kept |
| **Make a password reset code** | A code with which they choose a new password, within 24 hours |
| **Remove their second factor** | Their password alone is then enough, until they add a new one |
| **End all sessions** | Signs them out everywhere and ends their API keys |
| **Delete account** | Deletes everything they have here. This cannot be undone |

### Server settings

Every change here needs your password.

| Setting | What it does | At first and limits |
|---|---|---|
| **Offline mode** | Refuses every connection to other machines, except to model programs on private addresses you have listed | off |
| **Check for updates** | Shown only when the container was started with an address to ask. See [Update check](../administration.md#update-check) | asks you once |
| **Require a second factor** | Until a person has set one up, they can do nothing else | off |
| **Allowed private addresses** | The server refuses every other address on a private network. One per line, such as `host.docker.internal:11434` or `nas.lan` | empty, 200 lines |
| **Hosts that can be offered** | The hosts that people can allow for commands, and that members can use for model connections, MCP servers and git. One per line, such as `github.com` or `*.example.com` | empty, 500 lines |
| **Folders of the server's machine** | For each folder **Off**, **Read only** or **May change**, and who may use it. See [Folders you already have](../guide/folders.md) | off, the first 50 folders |
| **People can share copies** | **No**, **With others who have an account here** or **Also with anyone, by an address**. See [Sharing a copy](../guide/shares.md) | No |
| **Who may add computers** | **Nobody**, **Administrators** or **Everyone**. Computers that are there already stay | Administrators |
| **Built-in shell** | Shown only where the command sandbox does not work. Off: commands are refused there. See [The built-in shell](../administration.md#the-built-in-shell) | on |
| **Export diagnostics** | Saves a file for finding a fault. See [Troubleshooting](../troubleshooting.md#how-to-collect-diagnostics) | |

**The web.** The [guide](../guide/web.md#switching-it-on-for-the-server) compares the levels and the services.

| Setting | What it does | At first and limits |
|---|---|---|
| Level | **Off**, **Open pages people name**, or **Search too** | Off |
| **Search service** | **Brave Search**, **Tavily**, **SearXNG** or **Wikipedia** | none |
| **Key** | For services that ask for one. Kept encrypted | |
| **Address**, **Allow this private address** | For your own SearXNG server | |
| **Country** | Two letters, such as `de` | none |
| **Language** | Two or three letters | `en` |
| **Searches each month, whole server** | After that, searches are refused until the next month | 1,000, from 10 to 1,000,000 |
| **Searches each day, one person** | They start again at midnight UTC | 200, from 1 to 10,000 |
| **Never open these sites** | Everything below a site is blocked with it | empty, 500 sites |

**MCP registry.** The [guide](../guide/services.md#a-registry) says what people see.

| Setting | What it does | At first and limits |
|---|---|---|
| **Address of the registry** | Where people may search for MCP servers, such as `https://registry.modelcontextprotocol.io`. Empty: only the list that ships with the app | empty |
| **Allow this private address** | Shown for a registry in your own network | |

**Limits for each person.** [Limits](../administration.md#limits) in the administration guide says what happens when one is reached.

| Setting | What it limits | At first | From | To |
|---|---|---|---|---|
| **Open chats** | Conversations of one person that work at the same time | 3 | 1 | 100 |
| **Running jobs** | Jobs of one person that run at the same time | 2 | 1 | 50 |
| **Steps in one task** | Answers of the model before the work pauses | 200 | 1 | 500 |
| **Minutes in one task** | Time before a job stops. **Resume** lets it go on | 240 | 1 | 10,000 |
| **Workspace size, in GB** | Files in one workspace | 5 | 0.001 | 10,000 |
| **Storage for one person, in GB** | All that a person keeps here | 50 | 0.001 | 100,000 |

### Address

Gives the server an address with https, so that phones can install the app and browsers can show notifications. There are four ways:

- **A name and a certificate, made by this server**
- **The proxy of your NAS**
- **A private network, such as Tailscale**
- **A certificate authority of your own**

A new address is tried for a day before you use it. **Also answer without encryption** keeps the old address going. If the page says "This address is set where the container is started.", change it [there](environment.md#address-and-certificate) instead. [A safe address](../guide/address.md) goes through every step.

### Audit log

Sign-ins and administrator actions, newest first: when, who, what, and a detail. Nothing can be changed here, and the server never shortens the list.
