# Documentation

Start with the part that fits you.

- [Using it](#using-it): you have an account on a server that somebody runs.
- [Running a server](#running-a-server): you look after the server.
- [Looking something up](#looking-something-up): settings, keys, limits, and what an error means.
- [Working on the code](#working-on-the-code): you want to read or change it.

## Using it

**Begin here:** [First steps](guide/first-steps.md) goes from the invitation to the first chat, and shows where things are.

| To | Read |
|---|---|
| Choose a model, write while it answers, find an earlier chat | [Chats](guide/chats.md) |
| Keep a subject together, with instructions and files | [Projects](guide/projects.md) |
| Decide what is remembered about you | [Memory](guide/memory.md), [Bringing memories over](guide/import.md) |
| Write documents, sheets, slides and pages together | [Documents, pages and code in the side panel](guide/items.md) |
| Show something to others, with or without an account | [Sharing a copy](guide/shares.md) |
| Attach or take photos | [Pictures](guide/pictures.md) |
| Dictate, talk, and have replies read aloud | [Speaking and listening](guide/voice.md) |
| Search the web and read pages | [The web](guide/web.md) |
| Get a report on a larger question | [Research](guide/research.md) |
| Be told when something is ready | [Notifications](guide/notices.md), [on a phone](guide/notifications.md) |
| Have it on your phone like an app | [On the home screen of a phone](guide/phone.md) |

**Agent work,** in which the assistant works on files by itself:

| To | Read |
|---|---|
| Understand permissions, plans, going back, `/goal` and `/swarm` | [Agent work](guide/agents.md) |
| Upload, download and export files | [Files and workspaces](guide/files.md) |
| Change files of a workspace yourself | [Files of a workspace](guide/workfiles.md) |
| Work in a folder of your NAS | [Folders you already have](guide/folders.md) |
| Know what commands can do | [Commands](guide/commands.md), [The terminal](guide/terminals.md) |
| Look at a page or program while it is made | [Previews](guide/previews.md) |
| Remark on single lines | [Comments on lines](guide/comments.md) |
| Have changes looked over | [Reviews](guide/reviews.md) |
| Let several agents work side by side | [Work in a copy](guide/copies.md) |
| Push, and open pull requests | [Git hosts](guide/pulls.md) |
| Have work start at a time, or when something is new | [Work that starts by itself](guide/starts.md) |
| Use another computer for commands | [Computers](guide/computers.md) |

**Teaching it more:**

| To | Read |
|---|---|
| Give it instructions for tasks that come back | [Skills](guide/skills.md) |
| Write helpers that take over a part of the work | [Helpers](guide/helpers.md) |
| Have a check or reminder happen each time | [At fixed points](guide/hooks.md) |
| Add several of these at once | [Plugins](guide/plugins.md) |
| Connect a service or an MCP server | [Connecting a service](guide/services.md) |
| Connect mail, calendar, contacts and files | [Connecting mail, calendar, contacts and files](guide/accounts.md) |

## Running a server

1. Install it with the [quickstart](../README.md#quickstart) or [`docker run`](../README.md#start-it-with-docker-run), and [connect a model](../README.md#connect-a-model).
2. Read [Administration](administration.md): accounts, backup, upgrading, and what each part needs.
3. Give it [a safe address](guide/address.md) with https. Phones need one for the app and for notifications.
4. Read [Privacy](privacy.md): what is kept, and what can leave the server.

Then, if you want them: [folders of the machine](guide/folders.md#1-add-the-folder-to-the-container), [the web](guide/web.md#switching-it-on-for-the-server), [models for speech](guide/voice.md#models-for-speech) and [a second computer](guide/computers.md#add-a-runner).

## Looking something up

- [Troubleshooting](troubleshooting.md): problems by what you see, and what the log says.
- [All settings](reference/settings.md): every page and setting, with what it is at first.
- [Commands and keys](reference/commands-and-keys.md): what you can type with `/` and `@`, and every keyboard shortcut.
- [Limits](reference/limits.md): sizes, numbers and times, and who can change them.
- [Environment, ports and files](reference/environment.md): variables, Compose files, ports and volumes.
- [The HTTP API](api.md): using the server from your own programs.

## Working on the code

- [Contributing](../CONTRIBUTING.md): setup, commands, conventions and pull requests. Read this first.
- [Architecture](development/architecture.md): the processes, the packages, and how a message travels.
- [Protocol](development/protocol.md): methods, events, and how to add one.
- [Storage](development/storage.md): the database, the files and the keys.
- [Security model](development/security-model.md): what is trusted, what is not, and what is not protected.
- [Testing](development/testing.md): which test runs when, and how to read a failure.
- [Extending](development/extending.md): adding a model program, a settings page, a skill or a service.
- [Releasing](development/releasing.md): how the image is built and published.
- [Decision records](decisions/): why things are built the way they are.
- [Security](../SECURITY.md): how to report a problem.
