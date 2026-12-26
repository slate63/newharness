# Limits

The sizes, numbers and times that people meet. "Administrator" in the last column means that an administrator can change it in **Server settings**. "You" means that you can, in your own settings. A dash means that it is fixed.

- [Signing in](#signing-in)
- [Conversations](#conversations)
- [Files and pictures](#files-and-pictures)
- [Side panel, library and sharing](#side-panel-library-and-sharing)
- [Agent work and jobs](#agent-work-and-jobs)
- [Workspaces](#workspaces)
- [Memory, projects, skills and plugins](#memory-projects-skills-and-plugins)
- [Models](#models)
- [The web and research](#the-web-and-research)
- [MCP servers and accounts](#mcp-servers-and-accounts)
- [Speaking and listening](#speaking-and-listening)
- [Notifications](#notifications)
- [The server](#the-server)

## Signing in

| What | Limit | Who can change it |
|---|---|---|
| Password | 10 to 200 characters | – |
| Username | 40 letters, digits, dots, dashes or underscores | – |
| Session | Ends after 7 days without use, and after 30 days in any case | – |
| Setup code | 10 minutes | – |
| Invitation | 7 days, once | – |
| Password reset code | 24 hours, once | – |
| Wrong passwords | From the fifth in a row: 5 seconds of waiting, then twice as long each time, up to 15 minutes. Forgotten after 24 hours | – |
| API keys of one person | 50 | – |
| Requests of one API key at the same time | 20 | – |

## Conversations

| What | Limit | Who can change it |
|---|---|---|
| One message | 400,000 characters | – |
| Files in one message | 20 | – |
| Messages that wait while the model works | 20 | – |
| Conversations of one person that work at the same time | 3 | Administrator, 1 to 100 |
| Instructions for every conversation | 20,000 characters | – |
| A goal | 20,000 characters | – |
| When earlier messages are compacted | At 80% of the model's window | You, 30% to 90% |
| Comments on lines that wait to be sent | 50, each with 2,000 characters | – |

How long a conversation can be depends on the window of the model, not on a number here. See [Chats](../guide/chats.md).

## Files and pictures

| What | Limit | Who can change it |
|---|---|---|
| One attached file | 100 MB | – |
| A picture that a model is shown | 15 MB. Of large pictures a smaller copy is made, see [Pictures](../guide/pictures.md#smaller-copies-for-the-model) | – |
| Pages of a scanned PDF that a model is shown | The first 8 | – |
| Shared to the app from a phone | 20 files and 100 MB together | – |
| All that one person stores | 50 GB | Administrator, 0.001 to 100,000 GB |

## Side panel, library and sharing

| What | Limit | Who can change it |
|---|---|---|
| A file made for download, such as Word or PDF | 50 MB | – |
| What a page keeps that you enter in it | 100 entries, each with 100,000 characters, and 256,000 characters in all | – |
| Things one person shares | 100 | – |
| One shared copy | 3 MB. A chat: 2,000 messages and 50 items | – |
| An address for anyone | Ends after 7, 30 or 90 days. 60 requests a minute for one copy, and 120 from one sender where the server can tell senders apart | – |
| Previews that are open | 10 for one person. One ends 10 minutes after the last page stopped showing it, and after 12 hours in any case | – |

## Agent work and jobs

| What | Limit | Who can change it |
|---|---|---|
| Steps in one task | 200 | Administrator, 1 to 500 |
| Minutes in one job | 240 | Administrator, 1 to 10,000 |
| Jobs of one person that run at the same time | 2 | Administrator, 1 to 50 |
| Tasks handed to helpers at once | 12 | – |
| Helpers at the same time | As many as the model connection takes requests at once: 1 | Whoever manages the connection, up to 16 |
| One command in the sandbox or on a runner | 120 seconds. In the background longer | – |
| One command in the built-in shell | 300 seconds | – |
| Terminals | 4 for one person, 12 on the whole server. One ends after 12 hours without use | – |
| Computers of one person | 20 | – |
| Command for adding a computer | 60 minutes, once | – |
| Job that waits for a computer | Paused after 7 days | – |
| At fixed points | 10 for each point | – |
| Work that starts by itself | Switched off after 5 runs in a row have failed. The last 100 runs are listed | – |
| Reviews that are kept | 100, for 90 days | – |
| Pull requests that are watched | 20 | – |

## Workspaces

| What | Limit | Who can change it |
|---|---|---|
| Size of one workspace | 5 GB | Administrator, 0.001 to 10,000 GB |
| Files in an uploaded archive | 100,000 | – |
| One file added on the page of a workspace | 200 MB, 500 files at once | – |
| A text file that is shown | 3 MB | – |
| A text file that you can edit | 1,000,000 characters | – |
| Files in one download | 300,000 | – |
| Going back to an earlier state | 30 days, for workspaces up to 2 GB and 200,000 files | – |
| A deleted or replaced file that you can bring back | 30 days, up to 50 MB for one file | – |
| Copies of one workspace | 5 | – |
| Folders of the server's machine | The first 50 are shown | – |

## Memory, projects, skills and plugins

| What | Limit | Who can change it |
|---|---|---|
| One memory | 500 characters | – |
| Memories of one person | 2,000 | – |
| File with memories to bring over | 5 MB | – |
| Name of a project | 120 characters | – |
| Instructions of a project | 20,000 characters | – |
| One skill | 50 MB and 2,000 files | – |
| A repository that skills are fetched from | 100 MB and 20,000 files | – |
| Sources of skills | 50 | – |
| A skill offered to others | 5 MB as a zip file | – |
| One plugin | 50 MB and 2,000 files | – |
| The file of a helper | 32 KB | – |

## Models

| What | Limit | Who can change it |
|---|---|---|
| Window of a model | At least 4,096 tokens, better 8,192 or more. Research needs 8,192 | In the model program |
| Requests at once to one connection | 1 | Whoever manages the connection, up to 16 |
| Model names entered by hand | 100 for each connection | – |

## The web and research

| What | Limit | Who can change it |
|---|---|---|
| Searches each month, whole server | 1,000 | Administrator, 10 to 1,000,000 |
| Searches each day, one person | 200 | Administrator, 1 to 10,000 |
| Without asking you, for one message | 5 searches and 8 pages | You are asked, and can allow more |
| Without asking you, in one job | 30 searches and 60 pages | You are asked, and can allow more |
| Web pages in one conversation | 500 | – |
| Sites that are never opened | 500 | – |
| A question for research | 4,000 characters | – |
| Searches, pages and minutes of research | See the [table of sizes](../guide/research.md#starting-it) | You choose the size |

[What it cannot read](../guide/web.md#what-it-cannot-read) names the largest web pages and documents.

## MCP servers and accounts

| What | Limit | Who can change it |
|---|---|---|
| One call of a tool | 5 minutes | – |
| Start of an MCP server | 45 seconds | – |
| Time to finish a sign-in | 15 minutes | – |
| Files given to a tool in one call | 10, each up to 25 MB, 50 MB together | – |
| Files a tool returns in one call | 10, each up to 25 MB, 50 MB together | – |
| List of calls | 90 days, 5,000 calls | – |
| Searches in a registry | 30 a minute for one person, 10 seconds each | – |
| A mail that is sent | 50,000 characters, 50 receivers, 15 MB of files | – |

## Speaking and listening

| What | Limit | Who can change it |
|---|---|---|
| Dictating | Ends after 30 minutes, or after a minute in which nobody speaks | – |
| Quiet that ends what you say, when talking | 0.9 seconds | You, 0.6 to 2 seconds |
| Speed of reading | 1 | You, 0.7 to 1.5 |

## Notifications

| What | Limit | Who can change it |
|---|---|---|
| Devices of one person | 10 | – |
| Hosts that notifications may go to | 20 | – |
| Failures in a row until a device is paused | 5 | – |

## The server

| What | Limit | Who can change it |
|---|---|---|
| Allowed private addresses | 200 | – |
| Hosts that can be offered | 500 | – |
| Audit log and connection log | Never shortened | – |
| Memory of the containers | No limit | In Docker |
| Processes in the `server` container | 2,048, with Compose | In the Compose file |
